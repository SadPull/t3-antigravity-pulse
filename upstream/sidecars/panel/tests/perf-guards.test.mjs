import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { dateKey, UsageLedger } from '../usage.mjs';
import { estimateTextTokens } from '../trajectory-json.mjs';
import { TrajectoryReader } from '../trajectory-reader.mjs';
import { MetricsStore } from '../store.mjs';
import { readHostTheme } from '../../../compat/host-theme.mjs';
import { readHostOrchestrator } from '../../../compat/host-orchestrator.mjs';
import { PreferencesStore } from '../../../compat/preferences.mjs';
import { RuntimeUi } from '../../../compat/runtime-ui.mjs';
import { ideTargets } from '../../../ide/runtime.mjs';
import { InsightsScanner } from '../insights.mjs';
import { SessionAuditService, buildSessionAudit, readTranscriptStepEstimates } from '../audit.mjs';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const createHostI18n = require(join(ROOT, 'compat', 'host-i18n.cjs'));
const createHostSettings = require(join(ROOT, 'compat', 'host-settings.cjs'));
const createUsageUi = require(join(ROOT, 'compat', 'usage-ui.cjs'));
const installAgPulseIpc = require(join(ROOT, 'compat', 'ipc-host.cjs'));

const makeTempDir = async (t, prefix = 'ag-perf-') => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('1. UsageLedger bounds summary caches & retries, and dateKey handles multi-timezone caching', () => {
  const ledger = new UsageLedger('/tmp/unused-ledger');
  for (let i = 0; i < 20; i++) {
    ledger.putCache(`scope${i}:day`, { key: `scope${i}:day`, value: i });
    ledger.putDiskRetry(`retry${i}:day`, { key: `retry${i}:day`, at: i });
  }
  assert.equal(ledger.caches.size, 8);
  assert.ok(!ledger.caches.has('scope0:day'));
  assert.ok(ledger.caches.has('scope19:day'));
  assert.equal(ledger.diskSummaryRetries.size, 16);
  assert.ok(!ledger.diskSummaryRetries.has('retry0:day'));
  assert.ok(ledger.diskSummaryRetries.has('retry19:day'));

  const zones = ['UTC', 'Asia/Shanghai', 'America/New_York', 'Europe/London', 'Asia/Tokyo', 'Pacific/Auckland'];
  for (let round = 0; round < 3; round++) {
    for (const tz of zones) {
      assert.match(dateKey(1735689600000, tz), /^\d{4}-\d{2}-\d{2}$/);
    }
  }
  assert.equal(dateKey(Date.UTC(2026, 0, 15, 12, 0, 0), 'UTC'), '2026-01-15');
});

test('2. TrajectoryJson zero-alloc estimateTextTokens matches ASCII, CJK, and emoji math', () => {
  const legacyEstimate = text => {
    const other = (text.match(/[^\x00-\x7f]/g) || []).length;
    return Math.ceil((text.length - other) / 4 + other / 1.5);
  };
  for (const sample of [
    '',
    'hello world from antigravity dashboard',
    '中文性能测试 with mixed ASCII tokens and numbers 12345',
    '🚀🎉 emoji surrogates and café résumé naïve',
    'x'.repeat(512) + '测'.repeat(120),
  ]) {
    assert.equal(estimateTextTokens(sample), legacyEstimate(sample));
  }
});

test('3. TrajectoryReader uses O(1) summaryKeys lookup and tracks incremental stepBytes/genBytes', async () => {
  const cidUpper = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const cidLower = cidUpper.toLowerCase();
  const makeStep = label => ({ type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: label }] } });
  const makeGen = indices => ({
    stepIndices: indices,
    chatModel: {
      modelDisplayName: 'Fixture',
      streamingDuration: '1s',
      chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 1000, maxContextTokens: 100000 } },
      usage: { inputTokens: 800, cacheReadTokens: 100, outputTokens: 100, responseOutputTokens: 100 },
    },
  });

  let stepData = [makeStep('s0'), makeStep('s1'), makeStep('s2')];
  let genData = [makeGen([0]), makeGen([1, 2])];
  let status = 'CASCADE_RUN_STATUS_RUNNING';
  const stepOffsets = [];
  const metaOffsets = [];

  const reader = new TrajectoryReader({
    server: { pid: 1, port: 1, csrf: 'c' },
    now: () => 10_000,
    discover: async () => ({ pid: 1, port: 1, csrf: 'c' }),
    call: async (method, payload) => {
      if (method === 'GetAllCascadeTrajectories') {
        return {
          trajectorySummaries: {
            [cidUpper]: { stepCount: stepData.length, lastModifiedTime: `t:${stepData.length}`, status },
          },
        };
      }
      if (method === 'GetCascadeTrajectorySteps') {
        stepOffsets.push(payload.stepOffset);
        return { steps: stepData.slice(payload.stepOffset) };
      }
      if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
        metaOffsets.push(payload.generatorMetadataOffset);
        return { generatorMetadata: genData.slice(payload.generatorMetadataOffset) };
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  });

  const summary = await reader.summary(cidLower, null, true);
  assert.equal(summary.stepCount, 3);
  assert.equal(reader.summaryKeys.get(cidLower), cidUpper);

  await reader.read(cidUpper, { summary, force: true });
  const entry = reader.entries.get(cidUpper);
  assert.ok(entry);
  assert.equal(entry.stepBytes.length, 3);
  assert.equal(entry.genBytes.length, 2);

  // Append a new step + generator and trigger incremental poll
  stepData = [...stepData, makeStep('s3')];
  genData = [...genData, makeGen([3])];
  status = 'CASCADE_RUN_STATUS_IDLE';
  const nextSummary = { stepCount: 4, lastModifiedTime: 't:4', status };
  const second = await reader.read(cidUpper, { summary: nextSummary, force: false });
  assert.equal(second.numTotalSteps, 4);
  assert.equal(entry.stepBytes.length, 4);
  assert.equal(entry.genBytes.length, 3);
  const expectedBytes = 32 + entry.stepBytes.reduce((a, b) => a + b, 0) + entry.genBytes.reduce((a, b) => a + b, 0);
  assert.equal(entry.bytes, expectedBytes);
  assert.ok(stepOffsets.at(-1) > 0, 'expected incremental step offset > 0');
});

test('4. MetricsStore evicts LRU sessions <= 32, caps hostContextFailedAt <= 64, clears on dispose, omits conversations on selectLatest:false', async () => {
  const store = new MetricsStore({
    discover: async () => ({ pid: 1 }),
    call: async method => {
      if (method === 'GetUserStatus') return { userStatus: { email: 'user@example.test' } };
      if (method === 'RetrieveUserQuotaSummary') return {};
      return { trajectorySummaries: { parent: { lastModifiedTime: '2026-10-30T00:00:00Z' } } };
    },
    trajectory: async id => ({ trajectory: { cascadeId: id, steps: [], generatorMetadata: [] } }),
  }, { transcripts: null, history: null });

  for (let i = 0; i < 40; i++) {
    const id = `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
    store.touchSession(id, { id });
  }
  store.trimSessions();
  assert.equal(store.sessions.size, 32);
  assert.ok(!store.sessions.has('00000000-0000-0000-0000-000000000000'));
  assert.ok(store.sessions.has('00000000-0000-0000-0000-000000000039'));

  for (let i = 0; i < 80; i++) {
    store.recordHostContextFailure(`fail-${i}`, 1000 + i);
  }
  assert.equal(store.hostContextFailedAt.size, 64);
  assert.ok(!store.hostContextFailedAt.has('fail-0'));
  assert.ok(store.hostContextFailedAt.has('fail-79'));

  await store.snapshot();
  assert.ok(store.summaries.length > 0);
  const inlineSnap = await store.snapshot({ conversationId: null, selectLatest: false, force: true });
  assert.deepEqual(inlineSnap.conversations, []);

  store.dispose();
  assert.equal(store.sessions.size, 0);
  assert.equal(store.hostContextFailedAt.size, 0);
});

test('5. readHostTheme, readHostOrchestrator, and PreferencesStore stat-cache, copy-isolate, and invalidate on edit', async t => {
  const dir = await makeTempDir(t, 'ag-config-cache-');
  const cfgFile = join(dir, 'config.json');
  const prefFile = join(dir, 'preferences.json');

  await writeFile(cfgFile, JSON.stringify({
    userSettings: {
      themeMode: 'dark',
      fontFamily: 'Inter',
      orchestratorModel: 'MODEL_CLAUDE_4_SONNET',
    },
  }));

  const theme1 = await readHostTheme({ file: cfgFile });
  theme1.mode = 'mutated';
  const theme2 = await readHostTheme({ file: cfgFile });
  assert.equal(theme2.mode, 'dark', 'cache must return isolated copy');

  const orch1 = await readHostOrchestrator({ file: cfgFile });
  assert.equal(orch1.orchestratorModel, 'Claude Sonnet 4');
  orch1.orchestratorModel = 'tampered';
  const orch2 = await readHostOrchestrator({ file: cfgFile });
  assert.equal(orch2.orchestratorModel, 'Claude Sonnet 4');

  await new Promise(r => setTimeout(r, 15));
  await writeFile(cfgFile, JSON.stringify({
    userSettings: {
      themeMode: 'light',
      orchestratorModel: 'MODEL_GEMINI_2_5_PRO',
    },
  }));
  const theme3 = await readHostTheme({ file: cfgFile });
  const orch3 = await readHostOrchestrator({ file: cfgFile });
  assert.equal(theme3.mode, 'light');
  assert.equal(orch3.orchestratorModel, 'MODEL_GEMINI_2_5_PRO');

  const store = new PreferencesStore({ file: prefFile });
  await writeFile(prefFile, JSON.stringify({
    schema: 1,
    language: 'en',
    barOrder: ['speed', 'cache', 'quota', 'context'],
    revision: 1,
  }));
  const p1 = await store.get();
  p1.barOrder.push('tampered');
  const p2 = await store.get();
  assert.deepEqual(p2.barOrder, ['speed', 'cache', 'quota', 'context']);

  await new Promise(r => setTimeout(r, 15));
  await writeFile(prefFile, JSON.stringify({
    schema: 1,
    language: 'zh-CN',
    barOrder: ['quota', 'speed', 'cache', 'context'],
    revision: 2,
  }));
  const p3 = await store.get();
  assert.equal(p3.language, 'zh-CN');
  assert.deepEqual(p3.barOrder, ['quota', 'speed', 'cache', 'context']);
});

test('6. RuntimeUi setHealth throttles repeated integration-state writes to 10s and backs off ENOENT up to 30s', async t => {
  const dir = await makeTempDir(t, 'ag-runtime-throttle-');
  const stateFile = join(dir, 'integration-state.json');

  const ui = new RuntimeUi({
    dataDir: dir,
    source: '',
    snapshot: async () => ({}),
    discover: async () => {
      const err = new Error('missing port');
      err.code = 'ENOENT';
      throw err;
    },
    interval: 1000,
  });
  t.after(() => ui.stop());

  await ui.setHealth('waiting', 'Waiting for renderer');
  const firstMtime = (await stat(stateFile)).mtimeMs;
  await new Promise(r => setTimeout(r, 20));
  await ui.setHealth('waiting', 'Waiting for renderer');
  const secondMtime = (await stat(stateFile)).mtimeMs;
  assert.equal(secondMtime, firstMtime, 'identical health within 10s must skip disk write');

  await ui.setHealth('mounted', 'Attached');
  const changed = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(changed.state, 'mounted');

  for (let i = 0; i < 6; i++) {
    await ui.tick();
  }
  assert.equal(ui.missingPortStreak, 6);
  const backoffDelay = ui.nextTickAt - Date.now();
  assert.ok(backoffDelay > 15_000 && backoffDelay <= 30_500, `expected <=30s backoff, got ${backoffDelay}`);

  ui.discover = async () => [];
  await ui.tick();
  assert.equal(ui.missingPortStreak, 0);
  assert.equal(ui.nextTickAt, 0);
});

test('7. host-i18n lazy init & pattern index parity + host-settings rAF cancel + usage-ui scoped modal guards', async () => {
  const dict = JSON.parse(await readFile(join(ROOT, 'compat', 'host-i18n-dict.json'), 'utf8'));
  // Parity verification across all dict patterns + tricky cases like ^File(s)?$ & ^Foo.bar$
  const augmentedDict = {
    exact: { ...(dict.exact || {}) },
    scoped: dict.scoped,
    patterns: [
      ...(dict.patterns || []),
      { source: '^Zzzwidget(s)?$', replacement: '部件$1' },
      { source: '^Foo.bar$', replacement: '点通配' },
    ],
  };
  const i18n = createHostI18n({ dictionary: augmentedDict, enabled: false });
  assert.equal(i18n.enabled, false);
  assert.equal(i18n.translate('3 tools enabled'), '已启用 3 个工具');
  assert.equal(i18n.translate('Zzzwidgets'), '部件s');
  assert.equal(i18n.translate('Foodbar'), '点通配');
  assert.equal(i18n.translate('Reset\u00A0Agent\u00A0to default'), '将智能体恢复为默认设置');

  // Verify scoped badge keys never get shadowed in non-badge vs badge elements
  const badgeEl = { nodeType: 1, closest: sel => sel === '.rounded-full' ? { closest: () => null } : null };
  const plainEl = { nodeType: 1, closest: () => null };
  const badgeKeys = Object.keys(dict.scoped?.badge || {});
  if (badgeKeys.length) {
    const sampleBadgeKey = badgeKeys[0];
    const plainRes = i18n.translate(sampleBadgeKey, { element: plainEl });
    const badgeRes = i18n.translate(sampleBadgeKey, { element: badgeEl });
    assert.equal(badgeRes, dict.scoped.badge[sampleBadgeKey]);
    assert.notEqual(plainRes, badgeRes);
  }

  // Verify WeakSet ref deduplication on repeated DOM node re-translation
  const textNode = { nodeType: 3, nodeValue: 'Settings', parentElement: null };
  const el = { nodeType: 1, tagName: 'DIV', childNodes: [textNode], attributes: new Map(), hasAttribute: () => false, getAttribute: () => null, setAttribute() {} };
  textNode.parentElement = el;
  const i18nDom = createHostI18n({ dictionary: augmentedDict, document: { body: el } });
  i18nDom.setEnabled(true);
  const firstCount = i18nDom.stats().translatedTextNodes;
  textNode.nodeValue = 'General';
  textNode.parentElement = el;
  i18nDom.setOverrides({ General: '常规-覆写' });
  assert.equal(i18nDom.stats().translatedTextNodes, firstCount);
  i18nDom.dispose();
  i18n.dispose();

  // host-settings rAF coalescing & cancelAnimationFrame on dispose
  let rafCallbacks = [];
  let canceledIds = [];
  let nextId = 1;
  const observers = [];
  const fakeDoc = {
    head: { appendChild() {} },
    body: { tagName: 'BODY' },
    documentElement: { tagName: 'HTML' },
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ type: '', className: '', style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }),
  };
  const fakeWin = {
    requestAnimationFrame: cb => { const id = nextId++; rafCallbacks.push({ id, cb }); return id; },
    cancelAnimationFrame: id => { canceledIds.push(id); },
  };
  fakeWin.top = fakeWin;
  class FakeMO {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
  }
  const hs = createHostSettings({ document: fakeDoc, window: fakeWin, MutationObserver: FakeMO });
  observers[0].cb([]);
  observers[0].cb([]);
  assert.equal(rafCallbacks.length, 1, 'multiple DOM mutations must coalesce to one rAF');
  hs.dispose();
  assert.deepEqual(canceledIds, [1]);

  // usage-ui modal guards only attached while open
  const docListeners = new Map();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevMO = globalThis.MutationObserver;
  const makeNode = (id = '', localName = 'div', namespaceURI = 'http://www.w3.org/1999/xhtml') => {
    const styleObj = { setProperty() {}, removeProperty() {} };
    const node = {
      id,
      localName,
      namespaceURI,
      open: false,
      hidden: false,
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      tabIndex: 0,
      isConnected: true,
      style: styleObj,
      dataset: {},
      children: [],
      childNodes: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      listeners: new Map(),
      attributes: new Map(),
      addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); },
      removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
      setAttribute(k, v) { this.attributes.set(k, v); if (k === 'open') this.open = true; if (k === 'id') this.id = v; },
      removeAttribute(k) { this.attributes.delete(k); if (k === 'open') this.open = false; },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      showPopover() { this._popOpen = true; },
      hidePopover() { this._popOpen = false; },
      matches(sel) { return sel === ':popover-open' && Boolean(this._popOpen); },
      focus() {},
      remove() {},
      contains() { return true; },
      querySelector() { return makeNode(); },
      querySelectorAll() { return []; },
      append(...items) {
        for (const item of items) {
          if (item && item.localName === '#fragment') this.children.push(...item.children);
          else this.children.push(item);
        }
      },
      prepend(...items) { this.children.unshift(...items); },
      appendChild(c) { this.children.push(c); return c; },
      before() {},
      after() {},
      replaceChildren(...items) {
        this.children = [];
        this.append(...items);
      },
      get firstElementChild() { return this.children.find(c => c && c.localName && c.nodeType !== 3) || null; },
      scrollWidth: 0,
      clientWidth: 0,
      scrollLeft: 0,
      scrollTop: 0,
      getContext: () => ({ clearRect() {}, fillStyle: '', fillRect() {}, getImageData: () => ({ data: [0, 0, 0, 255] }) }),
      animate() { return { cancel() {}, finished: Promise.resolve() }; },
      getClientRects() { return [1]; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }; },
      closest() { return null; },
    };
    node.attachShadow = () => {
      const rootNode = makeNode('shadow');
      const findById = (cur, targetId) => {
        if (!cur) return null;
        if (cur.id === targetId || cur.attributes?.get('id') === targetId) return cur;
        for (const child of cur.children || []) {
          const hit = findById(child, targetId);
          if (hit) return hit;
        }
        return null;
      };
      rootNode.getElementById = qid => findById(rootNode, qid) || makeNode(qid);
      rootNode.querySelector = sel => makeNode('', 'button');
      rootNode.querySelectorAll = () => [];
      rootNode.activeElement = null;
      return rootNode;
    };
    return node;
  };
  globalThis.document = {
    documentElement: makeNode('html', 'html'),
    body: makeNode('body', 'body'),
    createElement: tag => makeNode('', tag.toLowerCase()),
    createElementNS: (ns, tag) => makeNode('', tag.toLowerCase(), ns),
    createDocumentFragment: () => makeNode('', '#fragment'),
    createTextNode: text => ({ nodeType: 3, textContent: text }),
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, new Set()); docListeners.get(type).add(fn); },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
  };
  globalThis.window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', getPropertyValue: () => '' }),
  };
  const prevMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.getComputedStyle = globalThis.window.getComputedStyle;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  try {
    const ui = createUsageUi({
      root: makeNode('root'),
      language: {
        language: 'en',
        t: k => k,
        mountLanguagePicker: () => ({ update() {}, close() {}, dispose() {} }),
      },
      embedded: false,
    });
    assert.equal(docListeners.get('wheel')?.size || 0, 0, 'wheel listener must not be attached when modal is closed');
    ui.open({ updatedAt: '2026-10-30T00:00:00Z', days: [] });
    assert.equal(docListeners.get('wheel')?.size, 1);
    assert.equal(docListeners.get('touchmove')?.size, 1);
    assert.equal(docListeners.get('keydown')?.size, 1);
    ui.close();
    assert.equal(docListeners.get('wheel')?.size, 0, 'wheel listener must detach on close');
    assert.equal(docListeners.get('touchmove')?.size, 0);
    assert.equal(docListeners.get('keydown')?.size, 0);
    ui.open({ updatedAt: '2026-10-30T00:00:00Z', days: [] });
    assert.equal(docListeners.get('wheel')?.size, 1);
    ui.dispose();
    assert.equal(docListeners.get('wheel')?.size, 0, 'wheel listener must detach on dispose while open');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.MutationObserver = prevMO;
    if (prevMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = prevMatchMedia;
    delete globalThis.ResizeObserver;
    delete globalThis.getComputedStyle;
  }
});

test('8. ideTargets caches webviews for 30s TTL, invalidates on signature change or explicit invalidate()', async () => {
  const port = 9455;
  const wb = {
    id: 'wb-1',
    type: 'page',
    url: 'vscode-file://vscode-app/opt/ide/resources/app/out/vs/code/electron-browser/workbench/workbench.html',
    webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/wb-1`,
  };
  let iframes = [{ id: 'if-1', type: 'iframe', url: 'http://127.0.0.1:4000/#t=abc', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/if-1` }];
  let probeCalls = 0;
  let now = 100_000;
  const discoverWebviews = async () => {
    probeCalls++;
    return [{ ...iframes[0], ideWebview: true }];
  };
  const opts = {
    read: async () => `${port}\nabc\n`,
    fetchFn: async () => new Response(JSON.stringify([wb, ...iframes]), { status: 200 }),
    discoverWebviews,
    now: () => now,
  };

  ideTargets.invalidate(port);
  await ideTargets('prof-cache', opts);
  await ideTargets('prof-cache', opts);
  assert.equal(probeCalls, 1, 'second poll within 30s with unchanged signature must hit cache');

  now += 31_000;
  await ideTargets('prof-cache', opts);
  assert.equal(probeCalls, 2, 'TTL expiration triggers re-probe');

  iframes = [{ id: 'if-2', type: 'iframe', url: 'http://127.0.0.1:4001/#t=def', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/if-2` }];
  await ideTargets('prof-cache', opts);
  assert.equal(probeCalls, 3, 'iframe signature change invalidates cache');

  ideTargets.invalidate(port);
  await ideTargets('prof-cache', opts);
  assert.equal(probeCalls, 4, 'explicit invalidate forces fresh probe');
  ideTargets.invalidate(port);
});

test('9. InsightsScanner streams shards, hits shard cache, evicts idle summaries, and cleans up on dispose', async t => {
  const dir = await makeTempDir(t, 'ag-insights-stream-');
  const brainRoot = join(dir, 'brain');
  const cacheDir = join(dir, 'cache');
  const ids = [
    '11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',
    '33333333-3333-3333-3333-333333333333',
    '44444444-4444-4444-4444-444444444444',
  ];
  for (const id of ids) {
    const logDir = join(brainRoot, id, '.system_generated', 'logs');
    await mkdir(logDir, { recursive: true });
    await writeFile(join(logDir, 'transcript.jsonl'), `${JSON.stringify({
      step_index: 0,
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      created_at: '2026-10-30T10:00:00Z',
      content: 'hi',
    })}\n`);
  }

  const scanner = new InsightsScanner({ brainRoot, cacheDir, useWorker: false, cacheTtlMs: 0, idleEvictMs: 30 });
  const first = await scanner.scan({ force: true });
  assert.equal(first.cacheInfo.totalScanned, 4);
  assert.equal(first.cacheInfo.parsedNow, 4);
  assert.equal(first.cacheInfo.cacheHits, 0);

  const second = await scanner.scan({ force: true });
  assert.equal(second.cacheInfo.totalScanned, 4);
  assert.equal(second.cacheInfo.parsedNow, 0);
  assert.equal(second.cacheInfo.cacheHits, 4);
  assert.ok(scanner.lastSummaries);

  await new Promise(r => setTimeout(r, 60));
  assert.equal(scanner.lastSummaries, null, 'idle eviction timer should clear retained summaries');
  assert.equal(scanner.lastCacheInfo, null);

  await scanner.scan({ force: true });
  assert.ok(scanner.lastSummaries);
  scanner.dispose();
  assert.equal(scanner.disposed, true);
  assert.equal(scanner.lastSummaries, null);
  assert.equal(scanner._idleTimer, null);
});

test('10. audit bounds fileMap/streamBytes/generators and ipc-host tails sidecar.log, caches config, caps widget.log', async t => {
  // audit fileMap 4096 cap
  const steps = Array.from({ length: 4200 }, (_, i) => ({
    type: 'CORTEX_STEP_TYPE_VIEW_FILE',
    metadata: {},
    viewFile: { absolutePathUri: `file:///tmp/repo/file-${i}.mjs` },
  }));
  const auditRes = buildSessionAudit({ steps });
  assert.equal(auditRes.totalFiles, 4096);

  // audit streamTranscriptJsonl maxBytes truncation discards partial trailing line
  const root = await makeTempDir(t, 'ag-audit-trunc-');
  const cid = '55555555-5555-5555-5555-555555555555';
  const logDir = join(root, cid, '.system_generated', 'logs');
  await mkdir(logDir, { recursive: true });
  const row0 = JSON.stringify({ step_index: 0, content: 'alpha' }) + '\n';
  const row1 = JSON.stringify({ step_index: 1, content: 'beta-very-long-payload-' + 'z'.repeat(120) }) + '\n';
  await writeFile(join(logDir, 'transcript.jsonl'), row0 + row1);
  const est = await readTranscriptStepEstimates(root, cid, { maxBytes: Buffer.byteLength(row0) + 25 });
  assert.equal(est.size, 1);
  assert.ok(est.has(0));
  assert.ok(!est.has(1));

  // audit fetchAllGenerators 16384 cap
  const svc = new SessionAuditService({
    reader: { summary: async () => ({ stepCount: 1, lastModifiedTime: 't0', status: 'IDLE' }) },
    streamTrajectoryPage: async (_m, payload, opts) => {
      if (payload.generatorMetadataOffset >= 20000) return;
      for (let i = 0; i < 6000; i++) opts.onRecord('gen', i, { stepIndices: [] });
    },
  });
  const gens = await svc.fetchAllGenerators(cid);
  assert.equal(gens.length, 16384);
  svc.dispose();

  // compat/ipc-host.cjs: sidecar.log tail read, 1s config cache, 2 MiB widget.log cap
  const ipcHome = await makeTempDir(t, 'ag-ipc-home-');
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.HOME = ipcHome;
  process.env.USERPROFILE = ipcHome;
  process.env.LOCALAPPDATA = join(ipcHome, 'AppData', 'Local');
  process.env.XDG_DATA_HOME = join(ipcHome, '.local', 'share');

  const logDirIpc = join(ipcHome, '.gemini', 'antigravity', 'sidecar_data', 'antigravity-pulse', 'panel', 'logs');
  await mkdir(logDirIpc, { recursive: true });
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ connection: 'live', groups: [] }));
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => srv.close(() => resolve())));
  const srvPort = srv.address().port;

  // Put stale port before >512 KiB filler so naive full-file wrong offset isn't used; tail 256 KiB holds srvPort
  const sidecarLog = join(logDirIpc, 'sidecar.log');
  await writeFile(sidecarLog, `[sidecar] listening on 127.0.0.1:1\n` + 'x'.repeat(600 * 1024) + `\n[sidecar] listening on 127.0.0.1:${srvPort}\n`);

  const handlers = {};
  const ons = {};
  installAgPulseIpc({
    ipcMain: {
      handle(ch, fn) { handlers[ch] = fn; },
      on(ch, fn) { ons[ch] = fn; },
    },
  }, new Map());

  const fakeEvent = { senderFrame: { url: 'http://127.0.0.1:17891/' }, sender: { getURL: () => 'http://127.0.0.1:17891/' } };
  const liveResp = await handlers['ag-pulse:metrics'](fakeEvent, {});
  assert.equal(liveResp.connection, 'live');

  // Write disabled setting and verify 1s TTL caches old enabled=true state temporarily, then flips after >1s
  const settingsDir = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA, 'AntigravityPulse')
    : process.platform === 'darwin'
      ? join(ipcHome, 'Library', 'Application Support', 'AntigravityPulse')
      : join(process.env.XDG_DATA_HOME, 'AntigravityPulse');
  await mkdir(settingsDir, { recursive: true });
  await writeFile(join(settingsDir, 'settings.json'), JSON.stringify({ enabled: false }));
  const cachedResp = await handlers['ag-pulse:metrics'](fakeEvent, {});
  assert.equal(cachedResp.connection, 'live', 'within 1s config cache TTL should avoid re-reading disk');
  await new Promise(r => setTimeout(r, 1050));
  const disabledResp = await handlers['ag-pulse:metrics'](fakeEvent, {});
  assert.equal(disabledResp.enabled, false, 'after 1s TTL stale stat triggers disabled state');

  // Verify 2 MiB widget.log cap overwrites instead of appending unboundedly
  const widgetLog = join(logDirIpc, 'widget.log');
  await writeFile(widgetLog, 'y'.repeat(2 * 1024 * 1024 + 64));
  ons['ag-pulse:diagnostic'](fakeEvent, { stage: 'mounted', hostFound: true });
  const cappedSize = (await stat(widgetLog)).size;
  assert.ok(cappedSize < 512, `expected widget.log truncation on >=2 MiB, got ${cappedSize}`);
});
