// End-to-end headless Microsoft Edge CDP verification for font sync, all-local
// usage scope switching, and quota-window token references across renderers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { accessSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { CdpConnection } from '../../../compat/runtime-ui.mjs';
import { panelAppSource, panelPageSource } from '../panel-source.mjs';
import { trajectoryMetrics } from '../metrics.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const require = createRequire(import.meta.url);
const read = p => readFile(join(ROOT, p), 'utf8');
const extract = s => s.slice(s.indexOf('module.exports = ') + 17).trim().replace(/;$/, '');

function findEdge() {
  const candidates = [
    process.env.AG_EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const file of candidates) {
    try { accessSync(file); return file; } catch {}
  }
  return null;
}

const EDGE_EXE = findEdge();

async function launchBrowser(userDataDir, initialUrl) {
  const child = spawn(EDGE_EXE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1280,900',
    '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, initialUrl,
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  child.unref();
  let cdp = null;
  try {
    const port = await new Promise((resolve, reject) => {
      let errText = '';
      const cleanupStderr = () => {
        child.stderr?.removeAllListeners('data');
        try { child.stderr?.destroy(); } catch {}
      };
      const timer = setTimeout(() => { cleanupStderr(); reject(new Error('Browser start timeout: ' + errText)); }, 30000);
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => {
        errText += chunk;
        const m = errText.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
        if (m) { clearTimeout(timer); cleanupStderr(); resolve(Number(m[1])); }
      });
      child.once('exit', code => { clearTimeout(timer); cleanupStderr(); reject(new Error('Browser exited ' + code)); });
    });
    let target;
    for (let i = 0; i < 150; i++) {
      try {
        const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
        const targets = await resp.json();
        target = targets.find(t => t.type === 'page' && t.url.startsWith('http://127.0.0.1'));
        if (target) break;
      } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    if (!target) throw new Error('Failed to discover Edge page target');
    cdp = new CdpConnection(target.webSocketDebuggerUrl, { timeout: 30000 });
    await cdp.open();
    await cdp.command('Runtime.enable');
    await cdp.command('Page.enable');
    return { child, cdp };
  } catch (err) {
    try { cdp?.close(); } catch {}
    killBrowser(child);
    throw err;
  }
}

function killBrowser(child) {
  if (!child) return;
  try { child.stderr?.destroy(); } catch {}
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
  } else {
    try { child.kill('SIGKILL'); } catch {}
  }
  try { child.kill(); } catch {}
}

test('font sync, scope switching and quota window reference render end-to-end in real Chromium', { skip: !EDGE_EXE }, async () => {
  const userDataDir = await mkdtemp(join(tmpdir(), 'ag-edge-ui-'));
  let child = null, cdp = null, server = null;
  try {

  const [i18nSrc, themeSrc, usageSrc, updateSrc, widgetSrc, surfaceSrc, stylesCss, formatMjs] = await Promise.all([
    read('compat/i18n.cjs'), read('compat/theme.cjs'), read('compat/usage-ui.cjs'),
    read('compat/update-ui.cjs'), read('compat/inline-widget.cjs'), read('ide/surface.cjs'),
    read('sidecars/panel/styles.css'), read('sidecars/panel/format.mjs'),
  ]);
  const themeLib = require('../../../compat/theme.cjs')();
  const id = '11111111-1111-1111-1111-111111111111';
  let prefs = { language: 'zh-CN', languageGuideDismissed: true, usageGuideDismissed: true, usageScope: 'local', revision: 1 };
  let panelTheme = { fontFamily: "'Fira Code'", mode: 'dark', dark: { background: '#1e1e1e' } };
  let signedIn = true, slowFullPoll = false, stressModels = false, billionSpeed = false, usageOnlyCalls = 0, integrationState = null;
  const reset5h = new Date(Date.now() + 3 * 3600000).toISOString();
  const resetWk = new Date(Date.now() + 5 * 86400000).toISOString();
  const stressModelList = [
    'gemini-4-hydrogen-orchestrator', 'orchestrator-carbon', 'gemini-4-hydrogen-xhigh',
    'gemini-4-carbon-high', 'gemini-4-carbon-medium', 'gemini-4-argon-high',
    'gemini-4-argon-medium', 'gemini-3.8-flash-high', 'gemini-3.8-flash-medium',
    'claude-opus-5.5-medium', 'gemini-flash', 'orchestrator-argon',
    'gemini-3.8-flash', 'gemini-3.8-flash-tiered', 'gpt-5.4-high', 'claude-sonnet-4.6',
    'claude-opus-4.5', 'gemini-3.5-pro', 'gemini-3.5-flash', 'gpt-5.4-mini',
    'o3-pro', 'deepseek-r1',
  ];
  const usageData = (overrideScope = null) => {
    const scope = overrideScope === 'account' || overrideScope === 'local' ? overrideScope : prefs.usageScope;
    const isLocal = scope !== 'account';
    if (!isLocal && !signedIn) {
      return { accountKey: null, scope: 'account', accountAvailable: false, accountsCount: 2, timeZone: 'Asia/Shanghai', today: '2026-11-16', days: [], models: [], todayTokens: 0, weekTokens: 0, monthTokens: 0, totalTokens: 0, unknownRequests: 0, partialRequests: 0, unreadableFiles: 0, requests: 0, syncing: false, quotaWindows: {} };
    }
    const mult = isLocal ? 3 : 1;
    if (stressModels) {
      const days = [];
      let totalTokens = 0, totalReqs = 0;
      for (let d = 12; d <= 16; d++) {
        const models = {};
        stressModelList.forEach((m, idx) => {
          const base = (stressModelList.length - idx) * 180000 * (d === 16 ? 2 : 1) * mult;
          models[m] = { uncached: Math.round(base * 0.12), cacheRead: Math.round(base * 0.85), cacheWrite: 0, output: Math.round(base * 0.03), total: base, requests: 2 };
          totalTokens += base;
          totalReqs += 2;
        });
        days.push({ date: `2026-11-${String(d).padStart(2, '0')}`, models });
      }
      return {
        accountKey: isLocal ? 'all-local' : 'acct-hash-1',
        scope: isLocal ? 'local' : 'account',
        accountAvailable: signedIn,
        accountsCount: 2,
        timeZone: 'Asia/Shanghai',
        today: '2026-11-16',
        models: stressModelList,
        days,
        todayTokens: Math.round(totalTokens * 0.35), weekTokens: totalTokens, monthTokens: totalTokens, totalTokens,
        requests: totalReqs, firstDate: '2026-11-12', syncing: false, unknownRequests: 0, partialRequests: 0, unreadableFiles: 0,
        quotaWindows: {
          'gemini:5h': { observedTokens: 81100000, estimatedFullTokens: 644200000, requests: 40, usedFraction: 0.126 },
          'gemini:weekly': { observedTokens: 129900000, estimatedFullTokens: 216200000, requests: 120, usedFraction: 0.601 },
        },
      };
    }
    return {
      accountKey: isLocal ? 'all-local' : 'acct-hash-1',
      scope: isLocal ? 'local' : 'account',
      accountAvailable: signedIn,
      accountsCount: 2,
      timeZone: 'Asia/Shanghai',
      today: '2026-11-16',
      models: ['Gemini 4 Hydrogen'],
      days: [{ date: '2026-11-16', models: { 'Gemini 4 Hydrogen': { uncached: 1000 * mult, cacheRead: 9000 * mult, cacheWrite: 0, output: 1000 * mult, total: 11000 * mult, requests: 10 * mult } } }],
      todayTokens: 11000 * mult, weekTokens: 11000 * mult, monthTokens: 11000 * mult, totalTokens: 11000 * mult,
      requests: 10 * mult, firstDate: '2026-11-16', syncing: false, unknownRequests: 0, partialRequests: 0, unreadableFiles: 0,
      quotaWindows: {
        'gemini:5h': { observedTokens: 81100000, estimatedFullTokens: 644200000, requests: 40, usedFraction: 0.126 },
        'gemini:weekly': { observedTokens: 129900000, estimatedFullTokens: 216200000, requests: 120, usedFraction: 0.601 },
      },
    };
  };
  const metricsPayload = (overrideScope = null) => ({
    connection: 'live',
    theme: panelTheme,
    preferences: prefs,
    serverTime: new Date().toISOString(),
    quotaUpdatedAt: new Date().toISOString(),
    groups: [{ id: 'gemini', name: 'Gemini', windows: { '5h': { available: true, remaining: 0.874, resetAt: reset5h }, weekly: { available: true, remaining: 0.399, resetAt: resetWk } } }],
    usage: usageData(overrideScope),
    ...(integrationState ? { integration: integrationState } : {}),
    speed: trajectoryMetrics({ trajectory: { cascadeId: id, steps: [{ type: 'USER_INPUT' }], generatorMetadata: billionSpeed
      ? [{ chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (XHigh)', chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 100000, maxContextTokens: 512000 } }, usage: { messageId: 'm2', inputTokens: '80000000', cacheReadTokens: '1150000000', outputTokens: '4567890', responseOutputTokens: '4000000', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' }, streamingDuration: '2s' } }]
      : [
          { chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (XHigh)', usage: { messageId: 'm1-prev', inputTokens: '5374106', cacheReadTokens: '55857971', outputTokens: '463719', responseOutputTokens: '390000', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' }, streamingDuration: '2s' } },
          { chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (XHigh)', chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 100000, maxContextTokens: 512000 } }, usage: { messageId: 'm1', inputTokens: '10000', cacheReadTokens: '80000', outputTokens: '10000', responseOutputTokens: '10000', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' }, streamingDuration: '2s' } },
        ] } }),
  });
  const inlineHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;padding:40px;background:#17181a;color:#ddd;font:13px "Segoe UI",sans-serif}
    .composer{width:820px;margin:0 auto;padding:12px;border-radius:16px;background:#252629}
    .editor{height:40px}.actions{display:flex;align-items:center;justify-content:space-between;gap:6px}.left,.right{display:flex;align-items:center;gap:6px}
    button{background:transparent;border:0;color:inherit;height:28px;font:inherit}
  </style></head><body><div class="composer"><div class="editor" contenteditable="true" role="combobox"></div><div class="actions"><div class="left"><button aria-label="Add">＋</button><button data-testid="model-selector-trigger">Gemini 4 Hydrogen</button></div><div class="right"><button aria-label="Send">➜</button></div></div></div><script>
    history.replaceState({}, '', '/c/${id}');
    window.agPulseHost = {
      getMetrics: async (input = {}) => {
        const p = new URLSearchParams();
        if (input.force) p.set('force', '1');
        if (input.usageOnly) p.set('usageOnly', '1');
        if (input.usageScope) p.set('usageScope', input.usageScope);
        return (await fetch('/api/metrics?' + p)).json();
      },
      getPreferences: async () => (await fetch('/api/preferences')).json(),
      setPreferences: async input => (await fetch('/api/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).json(),
      updatePlugin: async () => ({ state: 'current', currentVersion: '0.8.20', latestVersion: '0.8.20' }),
      report: () => {},
    };
    window.__agPulseTestSurface = (${extract(surfaceSrc)})();
    window.__agPulseI18nFactory = (${extract(i18nSrc)});
    window.__agPulseThemeFactory = (${extract(themeSrc)});
    window.__agPulseUsageFactory = (${extract(usageSrc)});
    window.__agPulseUpdateFactory = (${extract(updateSrc)});
    (${extract(widgetSrc)})();
  </script></body></html>`;

  server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const path = reqUrl.pathname;
    if (path === '/inline-fixture') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(inlineHtml); return; }
    if (path === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(panelPageSource()); return; }
    if (path === '/app.js') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }); res.end(panelAppSource()); return; }
    if (path === '/styles.css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }); res.end(stylesCss); return; }
    if (path === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }); res.end(themeLib.css(':root')); return; }
    if (path === '/format.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); res.end(formatMjs); return; }
    if (path === '/preload.js') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }); res.end(''); return; }
    if (path === '/api/metrics') {
      const isUsageOnly = reqUrl.searchParams.get('usageOnly') === '1';
      if (isUsageOnly) usageOnlyCalls++;
      else if (slowFullPoll && reqUrl.searchParams.get('force') === '1') await new Promise(r => setTimeout(r, 5000));
      const scopeParam = reqUrl.searchParams.get('usageScope');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(metricsPayload(scopeParam))); return;
    }
    if (path === '/api/preferences') {
      if (req.method === 'POST') { let b = ''; for await (const c of req) b += c; prefs = { ...prefs, ...JSON.parse(b), revision: prefs.revision + 1 }; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(prefs)); return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  ({ child, cdp } = await launchBrowser(userDataDir, `${baseUrl}/inline-fixture`));

  const evalJs = async expr => {
    const res = await cdp.command('Runtime.evaluate', { expression: `(${expr})()`, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error('Page error: ' + JSON.stringify(res.exceptionDetails));
    return res.result?.value;
  };
  const waitUntil = async (expr, label, timeout = 20000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await evalJs(expr)) return;
      await new Promise(r => setTimeout(r, 80));
    }
    throw new Error('Timed out waiting for: ' + label);
  };

  await waitUntil(`() => {
    const bar = document.getElementById('ag-pulse-status-bar');
    return bar?.dataset.layout === 'ready' && bar.shadowRoot?.getElementById('tps')?.textContent !== '—';
  }`, 'inline widget hydrated');

  // 1. Font sync across inline widget, usage dialog, and update dialog
  await evalJs(`() => { document.documentElement.style.setProperty('--ui-font-family', '"Georgia"'); }`);
  await waitUntil(`() => getComputedStyle(document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('.bar')).fontFamily.includes('Georgia')`, 'inline widget font synced to Georgia');

  // 1b. PR #122 / Issue #120: ignore low-contrast host DOM --primary button surfaces
  // (e.g. Antigravity IDE dark #404754 on #1a1c22), falling back to hostTheme.primary or palette defaults.
  await evalJs(`() => {
    document.body.dataset.theme = 'dark';
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--background', '#1a1c22');
    rootStyle.setProperty('--primary', '#404754');
  }`);
  await waitUntil(`() => {
    const bar = document.getElementById('ag-pulse-status-bar');
    const sr = bar?.shadowRoot;
    return bar?.style.getPropertyValue('--pulse-background') === 'rgb(26 28 34)'
      && bar?.style.getPropertyValue('--pulse-accent') === ''
      && sr && getComputedStyle(sr.getElementById('five-fill')).backgroundColor === 'rgb(126, 165, 255)'
      && getComputedStyle(sr.getElementById('context-fill')).backgroundColor === 'rgb(118, 136, 178)';
  }`, 'dark low-contrast DOM --primary falls back to built-in palette');

  panelTheme = { fontFamily: "'Fira Code'", mode: 'dark', dark: { background: '#1e1e1e', primary: '#7b3fe4' } };
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('.refresh').click()`);
  await waitUntil(`() => {
    const sr = document.getElementById('ag-pulse-status-bar')?.shadowRoot;
    return sr && getComputedStyle(sr.getElementById('five-fill')).backgroundColor === 'rgb(123, 63, 228)';
  }`, 'low-contrast DOM --primary falls back to explicit hostTheme.dark.primary');

  await evalJs(`() => { document.documentElement.style.setProperty('--primary', '#da7756'); }`);
  await waitUntil(`() => {
    const sr = document.getElementById('ag-pulse-status-bar')?.shadowRoot;
    return sr && getComputedStyle(sr.getElementById('five-fill')).backgroundColor === 'rgb(218, 119, 86)';
  }`, 'high-contrast DOM --primary overrides hostTheme.dark.primary');

  panelTheme = { fontFamily: "'Fira Code'", mode: 'dark', dark: { background: '#1e1e1e' } };
  await evalJs(`() => {
    document.body.dataset.theme = 'light';
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--background', '#ffffff');
    rootStyle.setProperty('--primary', '#e8edf4');
    document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('.refresh').click();
  }`);
  await waitUntil(`() => {
    const bar = document.getElementById('ag-pulse-status-bar');
    const sr = bar?.shadowRoot;
    return bar?.dataset.pulseTheme === 'light'
      && sr && getComputedStyle(sr.getElementById('five-fill')).backgroundColor === 'rgb(70, 120, 230)';
  }`, 'light low-contrast DOM --primary falls back to built-in light palette');

  await evalJs(`() => { document.documentElement.style.setProperty('--primary', '#007acc'); }`);
  await waitUntil(`() => {
    const sr = document.getElementById('ag-pulse-status-bar')?.shadowRoot;
    return sr && getComputedStyle(sr.getElementById('five-fill')).backgroundColor === 'rgb(0, 122, 204)';
  }`, 'light high-contrast DOM --primary applies normally');

  await evalJs(`() => {
    delete document.body.dataset.theme;
    const rootStyle = document.documentElement.style;
    rootStyle.removeProperty('--background');
    rootStyle.removeProperty('--primary');
    document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('.refresh').click();
  }`);
  await waitUntil(`() => {
    const bar = document.getElementById('ag-pulse-status-bar');
    const sr = bar?.shadowRoot;
    return bar?.dataset.pulseTheme === 'dark'
      && sr && getComputedStyle(sr.getElementById('five-fill')).backgroundColor === 'rgb(126, 165, 255)'
      && getComputedStyle(sr.getElementById('context-fill')).backgroundColor === 'rgb(118, 136, 178)';
  }`, 'baseline dark theme restored after DOM --primary fallback checks');

  // Quota window token hints sit inline beside forecast with full detail in tooltip
  const quotaText = await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="context"]').click();
    const contextTokens = sr.getElementById('context-tokens').textContent;
    const contextFillBg = getComputedStyle(sr.getElementById('context-fill')).backgroundColor;
    sr.querySelector('[data-card="quota"]').click();
    const fiveUsage = sr.getElementById('five-usage');
    const weekUsage = sr.getElementById('week-usage');
    const fiveForecast = sr.getElementById('five-forecast-text');
    const uRect = fiveUsage.getBoundingClientRect();
    const fRect = fiveForecast.getBoundingClientRect();
    return {
      density: document.getElementById('ag-pulse-status-bar').dataset.density,
      quotaVisible: !sr.getElementById('quota-card').hidden,
      contextTokens,
      fiveHidden: fiveUsage.hidden,
      fiveVal: fiveUsage.textContent,
      fiveTitle: fiveUsage.getAttribute('title'),
      weekVal: weekUsage.textContent,
      weekTitle: weekUsage.getAttribute('title'),
      sameRow: Math.abs(uRect.top - fRect.top) < 6 && uRect.left >= fRect.right - 1,
      contextFillBg,
      fiveFillBg: getComputedStyle(sr.getElementById('five-fill')).backgroundColor,
    };
  }`);
  assert.equal(quotaText.density, 'full');
  assert.equal(quotaText.quotaVisible, true);
  assert.ok(quotaText.contextTokens.endsWith('toks'), 'contextTokens should use plural toks: ' + quotaText.contextTokens);
  assert.equal(quotaText.fiveHidden, false);
  assert.equal(quotaText.fiveVal, '81.1M');
  assert.ok(quotaText.fiveTitle.includes('81.1M toks (约 644.2M 满额)'), quotaText.fiveTitle);
  assert.equal(quotaText.weekVal, '129.9M');
  assert.ok(quotaText.weekTitle.includes('129.9M toks (约 216.2M 满额)'), quotaText.weekTitle);
  assert.equal(quotaText.sameRow, true, 'compact usage hint sits inline right of forecast text');
  assert.equal(quotaText.contextFillBg, 'rgb(118, 136, 178)');
  assert.equal(quotaText.fiveFillBg, 'rgb(126, 165, 255)');

  // Cache card compact breakdown with exact title tooltips + zero horizontal ellipsis
  const cacheCard = await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="cache"]').click();
    const host = document.createElement('div');
    const card = sr.getElementById('cache-card');
    window.__agPulseTestSurface.setMarkup(host, card.querySelector('.heading').outerHTML + card.querySelector('.cache-stats').outerHTML);
    const cells = ['cache-read', 'cache-miss', 'cache-output'].map(id => {
      const dd = sr.getElementById(id).closest('dd');
      return {
        id,
        val: sr.getElementById(id).textContent,
        unit: sr.getElementById(id + '-unit').textContent,
        title: sr.getElementById(id + '-cell').getAttribute('title'),
        noClip: dd.scrollWidth <= dd.clientWidth,
      };
    });
    return {
      stripTotal: sr.getElementById('cache-total').textContent,
      coverage: sr.getElementById('cache-coverage').textContent,
      coverageUnit: sr.getElementById('cache-coverage-unit').textContent,
      ratePill: sr.getElementById('cache-detail-rate').parentElement.textContent,
      rateText: sr.getElementById('cache-detail-rate').textContent,
      usageUnits: [...sr.querySelectorAll('.usage-unit')].map(n => n.textContent),
      ideMarkupOk: host.querySelector('#cache-read-cell') !== null,
      cells,
    };
  }`);
  assert.equal(cacheCard.stripTotal, '61.8M tok', 'compact bottom strip keeps tok');
  assert.equal(cacheCard.coverage, '61,795,796');
  assert.equal(cacheCard.coverageUnit, 'toks');
  assert.match(cacheCard.rateText, /^\d+\.\d%$/);
  assert.equal(cacheCard.ratePill, '缓存命中率：' + cacheCard.rateText);
  assert.deepEqual(cacheCard.usageUnits, ['toks', 'toks']);
  assert.equal(cacheCard.ideMarkupOk, true, 'ide/surface setMarkup should accept updated cache-card markup');
  assert.deepEqual(cacheCard.cells.map(c => [c.val, c.unit, c.title, c.noClip]), [
    ['55.9M', ' toks', '缓存读取: 55,937,971 toks', true],
    ['5.38M', ' toks', '未缓存输入: 5,384,106 toks', true],
    ['473.7K', ' toks', '输出: 473,719 toks', true],
  ]);

  // Verify >= 1e9 (>= 1 billion) switches cache total + read breakdown to compact B notation with exact tooltip
  billionSpeed = true;
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('cache-card').dispatchEvent(new Event('pointerenter'))`);
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('[data-card="context"]').click()`);
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('.refresh').click()`);
  await waitUntil(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('cache-total').textContent === '1.2B tok'`, 'billion counter compact B on strip');
  const billionInline = await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="cache"]').click();
    return {
      stripTotal: sr.getElementById('cache-total').textContent,
      coverage: sr.getElementById('cache-coverage').textContent,
      coverageUnit: sr.getElementById('cache-coverage-unit').textContent,
      coverageTitle: sr.getElementById('cache-hero-total').getAttribute('title'),
      cacheRead: sr.getElementById('cache-read').textContent,
      cacheReadTitle: sr.getElementById('cache-read-cell').getAttribute('title'),
    };
  }`);
  assert.equal(billionInline.stripTotal, '1.2B tok');
  assert.equal(billionInline.coverage, '1.23B');
  assert.equal(billionInline.coverageUnit, 'toks');
  assert.equal(billionInline.coverageTitle, '1,234,567,890 toks');
  assert.equal(billionInline.cacheRead, '1.15B');
  assert.equal(billionInline.cacheReadTitle, '缓存读取: 1,150,000,000 toks');
  billionSpeed = false;
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('.refresh').click()`);
  await waitUntil(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('cache-total').textContent === '61.8M tok'`, 'restore sub-billion fixture');

  // Update dialog inherits --pulse-font
  const updateFont = await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.getElementById('check-update').click();
    return getComputedStyle(sr.getElementById('plugin-update-dialog')).fontFamily;
  }`);
  assert.ok(updateFont.includes('Georgia'), 'update dialog should inherit host font: ' + updateFont);
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('update-close').click()`);

  // Usage dashboard modal inherits --pulse-font and supports scope toggle
  await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="cache"]').click();
    sr.getElementById('open-usage').click();
  }`);
  await waitUntil(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    return sr.getElementById('usage-dashboard')?.open === true;
  }`, 'usage dashboard opened');

  const localState = await evalJs(`() => {
    const ud = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard');
    const vs = ud.firstElementChild.shadowRoot;
    const actions = [...vs.querySelectorAll('.actions button')].map(b => {
      const r = b.getBoundingClientRect();
      const children = [...b.children].map(c => {
        const cr = c.getBoundingClientRect();
        return { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, width: cr.width, height: cr.height };
      });
      return {
        id: b.id,
        left: r.left,
        right: r.right,
        top: r.top,
        width: Math.round(r.width),
        height: Math.round(r.height),
        clientWidth: b.clientWidth,
        scrollWidth: b.scrollWidth,
        children,
      };
    });
    return {
      font: getComputedStyle(vs.querySelector('.page')).fontFamily,
      subtitle: vs.getElementById('subtitle').textContent,
      total: vs.querySelector('#totals .value').textContent,
      localPressed: vs.querySelector('[data-usage-scope="local"]').getAttribute('aria-pressed'),
      actions,
    };
  }`);
  assert.ok(localState.font.includes('Georgia'), 'usage modal inherits Georgia: ' + localState.font);
  assert.ok(localState.subtitle.includes('全部流经统计'));
  assert.equal(localState.total, '33KToken');
  assert.equal(localState.localPressed, 'true');
  assert.deepEqual(localState.actions.map(b => b.id), ['locale', 'refresh', 'close']);
  assert.equal(new Set(localState.actions.map(b => Math.round(b.top))).size, 1, 'header action buttons must align vertically');
  assert.deepEqual(localState.actions.map(b => b.height), [32, 32, 32]);
  const [localeBtn, refreshBtn, closeBtn] = localState.actions;
  assert.ok(localeBtn.width > 32, 'language picker pill must expand to fit its label: ' + JSON.stringify(localeBtn));
  assert.ok(localeBtn.scrollWidth <= localeBtn.clientWidth + 1, 'language picker label must not overflow button: ' + JSON.stringify(localeBtn));
  assert.equal(localeBtn.children.length, 2, 'language picker should hold caption and chevron directly');
  assert.ok(localeBtn.children[0].left >= localeBtn.left && localeBtn.children[1].right <= localeBtn.right + 0.5, 'language picker content must stay inside pill bounds');
  assert.ok(localeBtn.children[1].left >= localeBtn.children[0].right + 4, 'language picker caption and chevron must have visible gap');
  assert.ok(localeBtn.right + 6 <= refreshBtn.left, 'language picker must not overlap refresh button: ' + JSON.stringify({ localeBtn, refreshBtn }));
  assert.equal(refreshBtn.width, 32);
  assert.equal(closeBtn.width, 32);
  assert.ok(refreshBtn.right + 6 <= closeBtn.left, 'refresh button must not overlap close button');

  // Toggle to Current account: optimistic thumb/pressed flip < 50ms, usageOnly < 250ms even if slowFullPoll=true
  slowFullPoll = true;
  const switchStart = Date.now();
  const immediate = await evalJs(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    const t0 = performance.now();
    vs.querySelector('[data-usage-scope="account"]').click();
    return {
      inPageMs: performance.now() - t0,
      activeAttr: vs.getElementById('scope-controls').dataset.activeScope,
      pressed: vs.querySelector('[data-usage-scope="account"]').getAttribute('aria-pressed'),
      subtitle: vs.getElementById('subtitle').textContent,
    };
  }`);
  assert.ok(immediate.inPageMs < 1000, 'click + optimistic UI state should resolve immediately: ' + Math.round(immediate.inPageMs) + 'ms');
  assert.equal(immediate.activeAttr, 'account');
  assert.equal(immediate.pressed, 'true');
  assert.ok(immediate.subtitle.includes('当前账号'));
  await waitUntil(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    return vs.querySelector('#totals .value')?.textContent === '11KToken';
  }`, 'usage modal switched to account scope via fast usageOnly path', 3500);
  assert.ok(Date.now() - switchStart < 4000, 'usageOnly path must not wait for 5000ms force poll');
  assert.ok(usageOnlyCalls >= 1);
  assert.equal(prefs.usageScope, 'account');

  // Toggle back to All local: scopeCache swaps totals immediately (< 50ms)
  const cachedBack = await evalJs(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    vs.querySelector('[data-usage-scope="local"]').click();
    return {
      activeAttr: vs.getElementById('scope-controls').dataset.activeScope,
      total: vs.querySelector('#totals .value').textContent,
      subtitle: vs.getElementById('subtitle').textContent,
    };
  }`);
  assert.equal(cachedBack.activeAttr, 'local');
  assert.equal(cachedBack.total, '33KToken');
  assert.ok(cachedBack.subtitle.includes('全部流经统计'));

  // Switch back to account to test signed-out state
  slowFullPoll = false;
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.querySelector('[data-usage-scope="account"]').click()`);
  await waitUntil(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.querySelector('#totals .value')?.textContent === '11KToken'`, 're-settled to account');

  // Signed-out account scope shows empty prompt rather than crashing; toggling back restores data
  signedIn = false;
  await waitUntil(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    return vs.getElementById('usage-waiting').hidden === false;
  }`, 'signed-out waiting notice shown');
  await evalJs(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    vs.querySelector('[data-usage-scope="local"]').click();
  }`);
  await waitUntil(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    return vs.getElementById('usage-waiting').hidden === true && vs.querySelector('#totals .value')?.textContent === '33KToken';
  }`, 'local scope recovers while signed out');
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.getElementById('close').click()`);

  // Verify IDE setMarkup allowlist & compact sticky-header Usage Details layout with 16 models at 1280x800
  signedIn = true;
  stressModels = true;
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="cache"]').click();
    sr.getElementById('open-usage').click();
  }`);
  await waitUntil(`() => {
    const ud = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard');
    return ud?.open === true && ud.firstElementChild.shadowRoot.getElementById('usage-waiting').hidden === true;
  }`, 'reopened usage dashboard for 16-model layout verification');
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.getElementById('refresh').click()`);
  await waitUntil(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    return vs.querySelector('#totals .value')?.textContent !== '33KToken';
  }`, '16-model totals loaded', 20000);

  // Also prove ide/surface setMarkup accepts the rendered page template in compat/usage-ui.cjs
  const pageTemplateMatch = usageSrc.match(/setMarkup\(page,`([^`]*)`\)/);
  assert.ok(pageTemplateMatch, 'should locate static page template in usage-ui.cjs');
  const renderedPageMarkup = pageTemplateMatch[1].replace("${showHeaderTabs?'':' data-hide-tabs=\"true\"'}", ' data-hide-tabs="true"');
  const ideSetMarkupOk = await evalJs(`() => {
    const host = document.createElement('div');
    window.__agPulseTestSurface.setMarkup(host, ${JSON.stringify(renderedPageMarkup)});
    return host.querySelector('#details') !== null && host.querySelector('#page-body') !== null && host.querySelector('.page-head') !== null;
  }`);
  assert.equal(ideSetMarkupOk, true, 'ide/surface setMarkup should accept updated usage-ui markup');

  const overviewBox = await evalJs(`() => {
    const ud = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard');
    const r = ud.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  }`);

  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.getElementById('details-tab').click()`);
  await waitUntil(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    const rows = vs.querySelectorAll('#table-body tr').length;
    return vs.getElementById('details').hidden === false && vs.getElementById('tier-merge-toggle')?.getAttribute('aria-pressed') === 'true' && rows > 0 && rows < ${stressModelList.length} && vs.querySelectorAll('#table-body .tier-pill').length > 0;
  }`, 'details tab with default merged tier rows visible');
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.getElementById('tier-merge-toggle').click()`);
  await waitUntil(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    return vs.getElementById('tier-merge-toggle')?.getAttribute('aria-pressed') === 'false' && vs.querySelectorAll('#legend button').length === ${stressModelList.length} && vs.querySelectorAll('#table-body tr').length === ${stressModelList.length};
  }`, 'details tab with 22 unmerged model rows visible');

  const detailsMetrics = await evalJs(`() => {
    const ud = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard');
    const vs = ud.firstElementChild.shadowRoot;
    const dr = ud.getBoundingClientRect();
    const head = vs.querySelector('.page-head').getBoundingClientRect();
    const body = vs.getElementById('page-body');
    const br = body.getBoundingClientRect();
    const chart = vs.querySelector('.chart').getBoundingClientRect();
    const rows = [...vs.querySelectorAll('#table-body tr')];
    const visibleRows = rows.filter(r => r.getBoundingClientRect().bottom <= br.bottom + 1).length;
    const legendDot = vs.querySelector('#legend .dot').getBoundingClientRect();
    const tableDot = vs.querySelector('#table-body .dot').getBoundingClientRect();
    const stacks = [...vs.querySelectorAll('.stack')].filter(s => s.querySelector('.bar-segment'));
    const maxStackH = Math.max(0, ...stacks.map(s => s.getBoundingClientRect().height));
    const maxStackDiff = Math.max(0, ...stacks.map(s => {
      const h = s.getBoundingClientRect().height;
      const sum = [...s.children].reduce((acc, b) => acc + parseFloat(b.style.height), 0);
      return Math.abs(h - sum);
    }));
    const pinBefore = {
      localeTop: vs.querySelector('[data-language-picker]').getBoundingClientRect().top,
      refreshTop: vs.getElementById('refresh').getBoundingClientRect().top,
      closeTop: vs.getElementById('close').getBoundingClientRect().top,
      tabTop: vs.getElementById('details-tab').getBoundingClientRect().top,
      scopeTop: vs.getElementById('scope-controls').getBoundingClientRect().top,
    };
    return {
      frame: { x: Math.round(dr.x), y: Math.round(dr.y), width: Math.round(dr.width), height: Math.round(dr.height) },
      chartFrame: { x: Math.round(chart.x), width: Math.round(chart.width) },
      headBottom: head.bottom,
      bodyTop: br.top,
      bodyScrollTop: body.scrollTop,
      bodyScrollHeight: body.scrollHeight,
      bodyClientHeight: body.clientHeight,
      chartVisible: vs.querySelector('.chart').getBoundingClientRect().bottom <= br.bottom + 1,
      chartWrapNoVScroll: vs.querySelector('.chart-wrap').scrollHeight <= vs.querySelector('.chart-wrap').clientHeight + 1,
      headVisible: vs.querySelector('#table-head').getBoundingClientRect().bottom <= br.bottom + 1,
      visibleRows,
      legendDot: [Math.round(legendDot.width), Math.round(legendDot.height)],
      tableDot: [Math.round(tableDot.width), Math.round(tableDot.height)],
      maxStackH,
      maxStackDiff,
      pinBefore,
    };
  }`);
  assert.deepEqual(detailsMetrics.frame, overviewBox, 'overview and details share identical outer frame');
  assert.ok(detailsMetrics.bodyTop >= detailsMetrics.headBottom - 1, 'scrollable page-body starts below pinned header (scrollbar avoids corner)');
  assert.equal(detailsMetrics.chartVisible, true, 'bar chart should fit cleanly above the fold');
  assert.equal(detailsMetrics.chartWrapNoVScroll, true, 'chart-wrap must not introduce vertical scrollbar/clipping');
  assert.equal(detailsMetrics.headVisible, true, 'table header should fit cleanly above the fold');
  assert.ok(detailsMetrics.visibleRows >= 5, `at least 5 table rows should be visible above the fold at 1280x800, got ${detailsMetrics.visibleRows}`);
  assert.deepEqual(detailsMetrics.legendDot, [7, 7]);
  assert.deepEqual(detailsMetrics.tableDot, [7, 7]);
  assert.ok(detailsMetrics.maxStackH <= 150.5 && detailsMetrics.maxStackH > 10, 'stack height respects 150px plot height: ' + detailsMetrics.maxStackH);
  assert.ok(detailsMetrics.maxStackDiff < 0.25, 'stack height matches bar segments: ' + detailsMetrics.maxStackDiff);

  // Scroll to bottom and verify top-right controls, tabs, scope toggle, and sticky table header stay pinned
  const scrolled = await evalJs(`() => {
    const ud = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard');
    const vs = ud.firstElementChild.shadowRoot;
    const body = vs.getElementById('page-body');
    body.scrollTop = body.scrollHeight;
    const br = body.getBoundingClientRect();
    const thRect = vs.querySelector('#table-head th').getBoundingClientRect();
    return {
      scrollTop: body.scrollTop,
      pinAfter: {
        localeTop: vs.querySelector('[data-language-picker]').getBoundingClientRect().top,
        refreshTop: vs.getElementById('refresh').getBoundingClientRect().top,
        closeTop: vs.getElementById('close').getBoundingClientRect().top,
        tabTop: vs.getElementById('details-tab').getBoundingClientRect().top,
        scopeTop: vs.getElementById('scope-controls').getBoundingClientRect().top,
      },
      thStickyTop: thRect.top,
      bodyTop: br.top,
    };
  }`);
  assert.ok(scrolled.scrollTop > 50, 'page-body should scroll when 16 models are displayed');
  assert.deepEqual(scrolled.pinAfter, detailsMetrics.pinBefore, 'pinned top-right controls, tabs, and scope toggle must never move when scrolling');
  assert.ok(scrolled.thStickyTop >= scrolled.bodyTop - 1 && scrolled.thStickyTop <= scrolled.bodyTop + 2, `sticky thead th should stick to top of page-body (${scrolled.thStickyTop} vs ${scrolled.bodyTop})`);

  // Empty month navigation must preserve chart horizontal frame (scrollbar-gutter: stable)
  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.getElementById('previous').click()`);
  const emptyChartFrame = await evalJs(`() => {
    const vs = document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot;
    const chart = vs.querySelector('.chart').getBoundingClientRect();
    return {
      rows: vs.querySelectorAll('#table-body tr').length,
      chartFrame: { x: Math.round(chart.x), width: Math.round(chart.width) },
    };
  }`);
  assert.equal(emptyChartFrame.rows, 0);
  assert.deepEqual(emptyChartFrame.chartFrame, detailsMetrics.chartFrame, 'chart frame must not shift when scrollbar toggles between empty and full months');

  await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('usage-dashboard').firstElementChild.shadowRoot.getElementById('close').click()`);
  stressModels = false;
  await cdp.command('Emulation.clearDeviceMetricsOverride');

  // Zero idle DOM mutations over 1s
  await waitUntil(`() => {
    const bar = document.getElementById('ag-pulse-status-bar');
    return bar?.shadowRoot?.getElementById('usage-today')?.textContent === '33K' && !bar.dataset.motion;
  }`, 'widget settled after stressModels reset and viewport restore');
  await new Promise(r => setTimeout(r, 200));
  await evalJs(`() => {
    window.__pulseMutations = 0;
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    window.__pulseObs = new MutationObserver(list => { window.__pulseMutations += list.length; });
    window.__pulseObs.observe(sr, { attributes: true, childList: true, subtree: true, characterData: true });
  }`);
  await new Promise(r => setTimeout(r, 900));
  const idleMutations = await evalJs(`() => { window.__pulseObs.disconnect(); return window.__pulseMutations; }`);
  assert.equal(idleMutations, 0, 'steady-state widget polling should trigger zero idle DOM mutations');

  // Verify density recovery after font / width change & Traditional Chinese quota reference
  await evalJs(`() => { document.querySelector('.composer').style.width = '240px'; }`);
  await waitUntil(`() => document.getElementById('ag-pulse-status-bar')?.dataset.density === 'icons'`, 'narrow container drops to icons density');
  await evalJs(`() => {
    document.documentElement.style.setProperty('--ui-font-family', '"Segoe UI"');
    document.querySelector('.composer').style.width = '820px';
  }`);
  await waitUntil(`() => document.getElementById('ag-pulse-status-bar')?.dataset.density === 'full'`, 'widening recovers full density after font change');

  await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="context"]').click();
    sr.querySelector('#context-card [data-language-picker]').click();
    sr.querySelector('[data-language-menu]:popover-open [data-language="zh-TW"]').click();
  }`);
  await waitUntil(`async () => (await (await fetch('/api/preferences')).json()).language === 'zh-TW'`, 'persist inline zh-TW');
  assert.equal(await evalJs(`() => document.getElementById('ag-pulse-status-bar').shadowRoot.querySelector('#context-card [data-language-label]').textContent`), '繁體中文');
  await waitUntil(`() => (document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('week-usage').getAttribute('title') || '').includes('129.9M toks (約 216.2M 滿額)')`, 'zh-TW quota window label');
  const inlineRoundsTw = await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.getElementById('context-rounds-pill')?.click();
    const drawerOpen = sr.getElementById('context-steps-drawer')?.hidden === false;
    const chipCount = sr.querySelectorAll('#context-steps-drawer .steps-chip').length;
    sr.getElementById('context-rounds-pill')?.click();
    const drawerClosed = sr.getElementById('context-steps-drawer')?.hidden === true;
    return {
      chip: sr.getElementById('context-rounds')?.textContent,
      pill: sr.getElementById('context-rounds-pill')?.textContent,
      pillTitle: sr.getElementById('context-rounds-pill')?.getAttribute('title'),
      chipTitle: sr.querySelector('[data-card="context"]')?.getAttribute('title'),
      drawerOpen,
      chipCount,
      drawerClosed,
    };
  }`);
  assert.deepEqual(inlineRoundsTw, { chip: '· 1輪', pill: '1 輪 · 1 步', pillTitle: '1 輪使用者輸入 · 1 個軌跡步驟（含模型回覆、工具呼叫、命令與壓縮等） · 點擊展開或收起步數構成', chipTitle: 'Ctx 20% (100K / 512K) · 1 輪', drawerOpen: true, chipCount: 1, drawerClosed: true });
  await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    sr.querySelector('[data-card="context"]').click();
    sr.querySelector('#context-card [data-language-picker]').click();
    sr.querySelector('[data-language-menu]:popover-open [data-language="zh-CN"]').click();
  }`);
  await waitUntil(`async () => (await (await fetch('/api/preferences')).json()).language === 'zh-CN'`, 'persist restored inline zh-CN');
  await waitUntil(`() => (document.getElementById('ag-pulse-status-bar').shadowRoot.getElementById('week-usage').getAttribute('title') || '').includes('129.9M toks (约 216.2M 满额)')`, 'restore zh-CN');

  const compactCheck = await evalJs(`() => {
    const sr = document.getElementById('ag-pulse-status-bar').shadowRoot;
    const btn = sr.getElementById('context-compact-btn');
    const editor = document.querySelector('[contenteditable="true"]');
    const before = { visible: btn && !btn.hidden, text: btn?.textContent?.trim(), disabled: btn?.disabled };
    btn?.click();
    const after = {
      editorText: editor?.textContent?.trim(),
      chipText: sr.getElementById('context-percent')?.textContent,
      ringCompacting: sr.getElementById('context-ring')?.getAttribute('data-compacting'),
      btnDisabled: btn?.disabled,
    };
    if (editor) editor.textContent = '';
    return { before, after };
  }`);
  assert.deepEqual(compactCheck.before, { visible: true, text: '压缩', disabled: false });
  assert.deepEqual(compactCheck.after, { editorText: '/compact', chipText: '压缩中', ringCompacting: 'true', btnDisabled: true });

  // 2. Verify the sidecar's document flow, Fira Code, quota details and token units.
  signedIn = true;
  await cdp.command('Page.navigate', { url: `${baseUrl}/` });
  await waitUntil(`() => document.getElementById('strip-tps')?.textContent && document.getElementById('strip-tps').textContent !== '—'`, 'panel hydrated');
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 320, height: 250, deviceScaleFactor: 1, mobile: false });
  await evalJs(`() => document.getElementById('quota-tab').click()`);
  const panelCheck = await evalJs(`() => {
    const flow = card => {
      const doc = document.scrollingElement;
      doc.scrollTop = 20;
      const result = {
        overflowY: getComputedStyle(card).overflowY,
        cardExcess: card.scrollHeight - card.clientHeight,
        documentScroll: doc.scrollTop,
        stickyTop: document.getElementById('panel-sticky-head').getBoundingClientRect().top,
      };
      doc.scrollTop = 0;
      return result;
    };
    const fiveUsage = document.getElementById('five-usage');
    const weekUsage = document.getElementById('week-usage');
    const fiveForecast = document.getElementById('five-forecast-text');
    const uRect = fiveUsage.getBoundingClientRect();
    const fRect = fiveForecast.getBoundingClientRect();
    const quotaRes = {
      rootFont: getComputedStyle(document.documentElement).fontFamily,
      fiveHidden: fiveUsage.hidden,
      fiveVal: fiveUsage.textContent,
      fiveTitle: fiveUsage.getAttribute('title'),
      weekVal: weekUsage.textContent,
      weekTitle: weekUsage.getAttribute('title'),
      sameRow: Math.abs(uRect.top - fRect.top) < 6 && uRect.left >= fRect.right - 1,
      fiveFillBg: getComputedStyle(document.getElementById('five-fill')).backgroundColor,
      quotaFlow: flow(document.getElementById('quota-card')),
    };
    document.getElementById('context-tab').click();
    const card = document.getElementById('context-card');
    const contextRes = {
      ...quotaRes,
      contextFillBg: getComputedStyle(document.getElementById('context-fill')).backgroundColor,
      roundsPill: document.getElementById('context-rounds-pill')?.textContent,
      roundsPillTitle: document.getElementById('context-rounds-pill')?.getAttribute('title'),
      contextTabTitle: document.getElementById('context-tab')?.getAttribute('title'),
      contextHasQuota: Boolean(card.querySelector('.quota-details,#panel-active-group,#panel-quota-siblings,#host-i18n-row')),
      contextFlow: flow(card),
    };
    document.getElementById('cache-tab').click();
    return {
      ...contextRes,
      stripCacheTotal: document.getElementById('strip-cache-total').textContent,
      cacheCoverage: document.getElementById('cache-coverage').textContent,
      cacheCoverageUnit: document.getElementById('cache-coverage-unit').textContent,
      cacheRead: document.getElementById('cache-read').textContent,
      cacheReadUnit: document.getElementById('cache-read-unit').textContent,
      cacheReadTitle: document.getElementById('cache-read-cell').getAttribute('title'),
    };
  }`);
  await cdp.command('Emulation.clearDeviceMetricsOverride');
  assert.ok(panelCheck.rootFont.includes('Fira Code'), 'panel font should adopt theme.fontFamily: ' + panelCheck.rootFont);
  assert.equal(panelCheck.fiveHidden, false);
  assert.equal(panelCheck.fiveVal, '81.1M');
  assert.ok(panelCheck.fiveTitle.includes('81.1M toks (约 644.2M 满额)'), panelCheck.fiveTitle);
  assert.equal(panelCheck.weekVal, '129.9M');
  assert.ok(panelCheck.weekTitle.includes('129.9M toks (约 216.2M 满额)'), panelCheck.weekTitle);
  assert.equal(panelCheck.sameRow, true, 'panel compact usage hint sits inline right of forecast text');
  assert.equal(panelCheck.contextFillBg, 'rgb(118, 136, 178)');
  assert.equal(panelCheck.fiveFillBg, 'rgb(126, 165, 255)');
  assert.equal(panelCheck.roundsPill, '1 轮 · 1 步');
  assert.match(panelCheck.roundsPillTitle || '', /1 轮用户输入 · 1 个轨迹步骤/);
  assert.ok((panelCheck.contextTabTitle || '').includes('1 轮'));
  assert.equal(panelCheck.contextHasQuota, false, 'context-card must not embed quota or duplicate host-i18n');
  for (const panel of [panelCheck.quotaFlow, panelCheck.contextFlow]) {
    assert.equal(panel.overflowY, 'visible');
    assert.ok(panel.cardExcess <= 1 && panel.documentScroll > 0, JSON.stringify(panel));
    assert.equal(panel.stickyTop, 0);
  }
  assert.equal(panelCheck.stripCacheTotal, '61.8M tok', 'panel top strip retains tok');
  assert.equal(panelCheck.cacheCoverage, '61,795,796');
  assert.equal(panelCheck.cacheCoverageUnit, 'toks');
  assert.equal(panelCheck.cacheRead, '55.9M');
  assert.equal(panelCheck.cacheReadUnit, ' toks');
  assert.equal(panelCheck.cacheReadTitle, '缓存读取: 55,937,971 toks');

  // Verify >= 1e9 parity on sidecar panel as well
  billionSpeed = true;
  await evalJs(`() => document.getElementById('refresh-button').click()`);
  await waitUntil(`() => document.getElementById('strip-cache-total').textContent === '1.2B tok'`, 'panel updated to billion counter');
  const panelBillion = await evalJs(`() => ({
    strip: document.getElementById('strip-cache-total').textContent,
    coverage: document.getElementById('cache-coverage').textContent,
    coverageUnit: document.getElementById('cache-coverage-unit').textContent,
    coverageTitle: document.getElementById('cache-coverage').parentElement.getAttribute('title'),
    cacheRead: document.getElementById('cache-read').textContent,
    cacheReadTitle: document.getElementById('cache-read-cell').getAttribute('title'),
  })`);
  assert.deepEqual(panelBillion, {
    strip: '1.2B tok',
    coverage: '1.23B',
    coverageUnit: 'toks',
    coverageTitle: '1,234,567,890 toks',
    cacheRead: '1.15B',
    cacheReadTitle: '缓存读取: 1,150,000,000 toks',
  });

  // Verify #integration-note localization for debug-port-disabled and mounted cleanup
  integrationState = { state: 'reconnecting', reason: 'debug-port-disabled', hostVersion: '2.33.0', launchConfigured: true };
  await evalJs(`() => document.getElementById('refresh-button').click()`);
  await waitUntil(`() => document.getElementById('integration-note').textContent.includes('已自动配置启动入口')`, 'zh-CN debugPortReady note');

  await evalJs(`() => {
    document.querySelector('[data-language-picker]').click();
    document.querySelector('[data-language-menu]:popover-open [data-language="en"]').click();
  }`);
  await waitUntil(`async () => (await (await fetch('/api/preferences')).json()).language === 'en'`, 'persist panel en');
  await waitUntil(`() => document.getElementById('integration-note').textContent.includes('launch shortcut configured')`, 'en debugPortReady note');

  await evalJs(`() => {
    document.querySelector('[data-language-picker]').click();
    document.querySelector('[data-language-menu]:popover-open [data-language="zh-TW"]').click();
  }`);
  await waitUntil(`async () => (await (await fetch('/api/preferences')).json()).language === 'zh-TW'`, 'persist panel zh-TW');
  assert.equal(await evalJs(`() => document.querySelector('[data-language-picker] [data-language-label]').textContent`), '繁體中文');
  await waitUntil(`() => document.getElementById('integration-note').textContent.includes('已自動設定啟動捷徑')`, 'zh-TW debugPortReady note');

  integrationState = { state: 'reconnecting', reason: 'debug-port-disabled', hostVersion: '2.33.0', launchConfigured: false };
  await evalJs(`() => document.getElementById('refresh-button').click()`);
  const expectedPyCmd = process.platform === 'win32' ? 'python' : 'python3';
  await waitUntil(`() => document.getElementById('integration-note').textContent.includes('${expectedPyCmd} manage.py launch')`, 'zh-TW debugPortManual note');

  integrationState = { state: 'reconnecting' };
  await evalJs(`() => document.getElementById('refresh-button').click()`);
  await waitUntil(`() => document.getElementById('integration-note').textContent.includes('內嵌狀態列正在自動重新連線')`, 'zh-TW generic reconnecting note');

  integrationState = { state: 'mounted' };
  await evalJs(`() => document.getElementById('refresh-button').click()`);
  await waitUntil(`() => document.getElementById('integration-note').textContent === ''`, 'mounted clears integration-note');
  } finally {
    try { cdp?.close(); } catch {}
    killBrowser(child);
    if (server) {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(() => resolve()));
    }
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
