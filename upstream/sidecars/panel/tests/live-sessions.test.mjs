import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractLiveActivity, buildRunningSessions, LIVE_TAIL_PROJECTION } from '../live-sessions.mjs';
import { TrajectoryJson } from '../trajectory-json.mjs';
import { validatedInput } from '../../../compat/runtime-ui.mjs';
import { PreferencesStore } from '../../../compat/preferences.mjs';

test('extractLiveActivity parses latest command, thinking, and update_steps checklist progress', () => {
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      plannerResponse: {
        toolCalls: [
          {
            name: 'update_steps',
            argumentsJson: JSON.stringify({
              steps: [
                { title: 'Check branch', status: 'done' },
                { title: 'Verify live Bento v2', status: 'in_progress' },
                { title: 'Clean up', status: 'pending' },
              ],
            }),
          },
        ],
      },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      runCommand: { commandLine: 'python3 -m pytest tests/test_live.py' },
    },
  ];
  const parsed = extractLiveActivity(steps);
  assert.equal(parsed.activity.kind, 'command');
  assert.match(parsed.activity.detail, /pytest/);
  assert.deepEqual(parsed.stepProgress, { done: 1, total: 3, current: 'Verify live Bento v2' });

  const thinking = extractLiveActivity([
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { thinking: 'Analyzing lock contention in worker' } },
  ]);
  assert.equal(thinking.activity.kind, 'thinking');
  assert.match(thinking.activity.detail, /lock contention/);
  assert.equal(thinking.stepProgress, null);
});

test('buildRunningSessions filters active roots, rolls up subagents, and merges cached metrics', () => {
  const now = Date.parse('2026-12-05T18:00:00.000Z');
  const summaries = [
    {
      id: '11111111-1111-1111-1111-111111111111',
      title: 'Main running task',
      createdAt: '2026-12-05T17:30:00.000Z',
      modifiedAt: '2026-12-05T17:59:50.000Z',
      status: 'CASCADE_RUN_STATUS_RUNNING',
      stepCount: 42,
      isSubagent: false,
      isSidecar: false,
      hideFromList: false,
    },
    {
      id: '22222222-2222-2222-2222-222222222222',
      title: 'Scout helper',
      status: 'CASCADE_RUN_STATUS_RUNNING',
      stepCount: 10,
      isSubagent: true,
      parentConversationId: '11111111-1111-1111-1111-111111111111',
      agentRole: 'worker',
    },
    {
      id: '33333333-3333-3333-3333-333333333333',
      title: 'Finished helper',
      status: 'CASCADE_RUN_STATUS_IDLE',
      stepCount: 8,
      isSubagent: true,
      parentConversationId: '11111111-1111-1111-1111-111111111111',
      agentRole: 'worker',
    },
    {
      id: '44444444-4444-4444-4444-444444444444',
      title: 'Completed root',
      status: 'CASCADE_RUN_STATUS_IDLE',
      stepCount: 12,
      isSubagent: false,
    },
  ];
  const sessions = new Map([
    ['11111111-1111-1111-1111-111111111111', { data: { latest: { tps: 74.14 }, context: { percent: 65.2 } } }],
  ]);
  const tailCache = new Map([
    ['11111111-1111-1111-1111-111111111111', { activity: { kind: 'command', detail: 'npm test' }, stepProgress: { done: 2, total: 3, current: 'Run tests' } }],
  ]);
  const list = buildRunningSessions({ summaries, sessions, tailCache, now });
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Main running task');
  assert.equal(list[0].durationSec, 1800);
  assert.equal(list[0].tps, 74.1);
  assert.equal(list[0].contextPercent, 65);
  assert.equal(list[0].subagentTotal, 2);
  assert.equal(list[0].subagentRunning, 1);
  assert.equal(list[0].subagents.length, 2);
  assert.equal(list[0].activity.kind, 'command');
  assert.equal(list[0].stepProgress.current, 'Run tests');
});

test('runtime bridge passes includeLiveSessions explicitly and inline widget exposes live popover & dual jump', async () => {
  assert.equal(validatedInput({ conversationId: null, includeLiveSessions: true }).includeLiveSessions, true);
  assert.equal(validatedInput({ conversationId: null }).includeLiveSessions, undefined);

  const widgetSrc = await readFile(new URL('../../../compat/inline-widget.cjs', import.meta.url), 'utf8');
  assert.ok(widgetSrc.includes('id="live-sessions-chip"') && widgetSrc.includes('id="live-card"'));
  assert.ok(widgetSrc.includes('id="live-pin-btn"') && widgetSrc.includes('function navigateToConversation(') && widgetSrc.includes('function openSessionDetail('));
  assert.ok(widgetSrc.includes('data-i18n="liveSessionsHideBtn"') && widgetSrc.includes("focusSetting:'liveSessions'"));
  assert.ok(widgetSrc.includes("pillStyleTip.id='pill-style-tip'") && widgetSrc.includes('id="pill-style-tip-btn"') && widgetSrc.includes("focusSetting:'barVisualStyle'") && widgetSrc.includes("null,'barVisualStyle'"));

  const hostSettingsSrc = await readFile(new URL('../../../compat/host-settings.cjs', import.meta.url), 'utf8');
  assert.ok(hostSettingsSrc.includes('openDashboardForConversation(') && hostSettingsSrc.includes('ag-pulse-inspect-conversation'));
  assert.ok(hostSettingsSrc.includes('data-live-sessions-choice'));

  const panelCss = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
  assert.ok(panelCss.includes('.composition-legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))'));

  assert.ok(widgetSrc.includes('.live-item.is-current{') && widgetSrc.includes('.live-item.is-current::before{'));
  assert.ok(widgetSrc.includes("item.dataset.current='true'") && widgetSrc.includes("item.setAttribute('aria-current','true')"));
  assert.ok(widgetSrc.includes('.live-item:not(.is-current):hover .live-item-name{color:var(--pulse-foreground)}'));

  assert.ok(widgetSrc.includes(':host([data-visual-style=pill]) .strip-toggle{border-radius:999px;margin:0 2px 0 0}'));
  assert.ok(widgetSrc.includes(':host([data-visual-style=pill]:not(.compact-text):not(.snug-rounds):not(.mini-rounds):not(.icons-only)) .live-chip{padding:1px 7px;gap:6px}'));

  assert.ok(widgetSrc.includes("$('live-sessions-chip')?.addEventListener('click',()=>show('live'));"));
  assert.equal(widgetSrc.includes('bar-thinking-indicator'),false);

  assert.ok(widgetSrc.includes('<svg class="live-icon" id="live-sessions-dot"'));
  assert.ok(widgetSrc.includes('.live-icon-ring{fill:none;stroke:currentColor;stroke-width:1.25;'));

  const panelHtml = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(panelHtml.includes('id="panel-live-sessions"') && panelHtml.includes('id="panel-live-list"'));
  const panelApp = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.ok(panelApp.includes('function renderPanelLiveSessions(') && panelApp.includes("params.set('includeLiveSessions','1')"));
  assert.ok(panelApp.includes("isCur ? 'session-row is-current' : 'session-row'"));
  assert.ok(panelCss.includes('.panel-live-item.is-current{') && panelCss.includes('.session-row.is-current{'));

  const i18nSrc = await readFile(new URL('../../../compat/i18n.cjs', import.meta.url), 'utf8');
  assert.ok(i18nSrc.includes("liveSessionsHere:'Current'"));
  assert.ok(i18nSrc.includes("liveSessionsHere:'本会话'"));
  assert.ok(i18nSrc.includes("liveSessionsHere:'本工作階段'"));
  assert.ok(i18nSrc.includes("liveSessionsJump:'Open chat'") && i18nSrc.includes("liveSessionsJump:'跳转对话'") && i18nSrc.includes("liveSessionsJump:'跳轉對話'"));

  const navFnMatch = widgetSrc.match(/function navigateToConversation\(cid\)\{[\s\S]*?\n  \}\n  function openSessionDetail\(cid[^\n]*\)\{[\s\S]*?\n  \}/);
  assert.ok(navFnMatch, 'navigateToConversation and openSessionDetail must exist');
  const [navBlock, detailBlock] = navFnMatch[0].split(/function openSessionDetail\(cid[^\n]*\)\{/);
  assert.equal(navBlock.includes('openDashboardForConversation'), false, 'navigateToConversation must never silently fall back to Dashboard token detail');
  assert.ok(detailBlock.includes('openDashboardForConversation'), 'openSessionDetail must still open Dashboard token detail');
  assert.ok(widgetSrc.includes('live-cid-chip') && panelApp.includes('panel-cid-chip') && panelHtml.includes('id="session-context-bar"'));
  assert.ok(i18nSrc.includes("panelViewInspectedSession:'Selected session'") && i18nSrc.includes("panelViewInspectedSession:'已选会话'") && i18nSrc.includes("panelViewInspectedSession:'已選工作階段'"));
  assert.ok(i18nSrc.includes("liveSessionsCopyIdTip:'Click to copy full Conversation ID'") && i18nSrc.includes("liveSessionsIdLabel:'ID: {id}'") && i18nSrc.includes("liveSessionsIdLabel:'会话 ID：{id}'") && i18nSrc.includes("liveSessionsIdCopied:'Copied'"));
  assert.ok(panelApp.includes("_initialUrlParams?.get('hostNav') === '1'") || panelApp.includes("new URLSearchParams(window.location.search).get('hostNav') === '1'"));
  assert.ok(panelApp.includes("type: 'ag-pulse-navigate-conversation'"));
  const storeSrc = await readFile(new URL('../store.mjs', import.meta.url), 'utf8');
  assert.ok(storeSrc.includes('conversationTitle'), 'store snapshot must expose conversationTitle for session identity bar');
});

test('PreferencesStore persists liveSessions and quotaForecast boolean toggles independently', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-pulse-live-pref-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new PreferencesStore({ file: join(dir, 'preferences.json') });
  assert.equal((await store.get()).liveSessions, undefined);
  assert.equal((await store.get()).quotaForecast, undefined);
  await store.set({ liveSessions: false, quotaForecast: true });
  let saved = await store.get();
  assert.equal(saved.liveSessions, false);
  assert.equal(saved.quotaForecast, true);
  await store.set({ liveSessions: true, quotaForecast: false });
  saved = await store.get();
  assert.equal(saved.liveSessions, true);
  assert.equal(saved.quotaForecast, false);
  await assert.rejects(store.set({ liveSessions: 'off' }));
  await assert.rejects(store.set({ quotaForecast: 'on' }));
});

test('LIVE_TAIL_PROJECTION survives oversized write_file argumentsJson and extracts checklist, blockers, and background processes (issue #211)', () => {
  const hugeContent = 'x'.repeat(24 * 1024);
  const rawResponse = JSON.stringify({
    steps: [
      {
        type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
        status: 'CORTEX_STEP_STATUS_RUNNING',
        runCommand: { commandLine: 'npm run dev -- --port 3000', isDaemon: true },
        metadata: { toolCall: { name: 'run_command', argumentsJson: JSON.stringify({ CommandLine: 'npm run dev -- --port 3000', IsDaemon: true }) } },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        plannerResponse: {
          toolCalls: [
            { name: 'write_file', argumentsJson: JSON.stringify({ Path: '/tmp/big.txt', Content: hugeContent }) },
            {
              name: 'update_steps',
              argumentsJson: JSON.stringify({
                steps: [
                  { title: 'Add projection', status: 'done' },
                  { title: 'Verify tail extraction', status: 'in_progress' },
                  { title: 'Run UI suite', status: 'pending' },
                ],
              }),
            },
          ],
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_SCHEDULE',
        status: 'CORTEX_STEP_STATUS_RUNNING',
        metadata: { toolCall: { name: 'schedule', argumentsJson: JSON.stringify({ CronExpression: '*/5 * * * *', Prompt: 'Check deploy health' }) } },
      },
      {
        type: 'CORTEX_STEP_TYPE_ASK_QUESTION',
        status: 'CORTEX_STEP_STATUS_WAITING',
        metadata: { toolCall: { name: 'ask_question', argumentsJson: JSON.stringify({ questions: [{ question: 'Should we deploy to staging now?' }] }) } },
      },
    ],
  });

  const parser = new TrajectoryJson({ projection: LIVE_TAIL_PROJECTION, maxRetainedBytes: 256 * 1024 });
  parser.write(rawResponse);
  const projected = parser.end();
  assert.equal(projected.steps.length, 4);
  const writeCall = projected.steps[1].plannerResponse.toolCalls[0];
  assert.ok(writeCall.argumentsJson.length <= 2048, 'snippet mode caps huge strings without throwing budgetError');

  const extracted = extractLiveActivity(projected.steps);
  assert.equal(extracted.activity.kind, 'waiting');
  assert.match(extracted.activity.detail, /deploy to staging/);
  assert.equal(extracted.waitingBlocker?.kind, 'question');
  assert.equal(extracted.waitingBlocker?.detail, 'Should we deploy to staging now?');
  assert.deepEqual(extracted.stepProgress, { done: 1, total: 3, current: 'Verify tail extraction' });
  assert.equal(extracted.backgroundProcesses.length, 2);
  const daemonProc = extracted.backgroundProcesses.find(p => p.kind === 'daemon');
  const schedProc = extracted.backgroundProcesses.find(p => p.kind === 'schedule');
  assert.ok(daemonProc && /npm run dev/.test(daemonProc.label));
  assert.ok(schedProc && /\*\/5 \* \* \* \*/.test(schedProc.label));
});

test('extractLiveActivity detects approval blocker and ignores trailing system messages (issue #211)', () => {
  const extracted = extractLiveActivity([
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_WAITING',
      runCommand: { commandLine: 'rm -rf /tmp/build-cache' },
    },
    {
      type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
      status: 'CORTEX_STEP_STATUS_DONE',
    },
  ]);
  assert.equal(extracted.activity.kind, 'waiting');
  assert.equal(extracted.waitingBlocker?.kind, 'approval');
  assert.match(extracted.waitingBlocker?.detail || '', /rm -rf/);
});
