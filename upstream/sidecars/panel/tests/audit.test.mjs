import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AntigravityClient } from '../client.mjs';
import { MetricsStore } from '../store.mjs';
import { SessionHistory } from '../history.mjs';
import { TranscriptReader } from '../transcript.mjs';
import { makeFoldCache, buildSessionAudit, SessionAuditService, resolveAuditModel, classifyStepSpike } from '../audit.mjs';

const CID = '11111111-2222-3333-4444-555555555555';

test('makeFoldCache enforces maxEntries LRU and idle auto-sweep', async () => {
  let clock = 1000;
  const cache = makeFoldCache({ maxEntries: 4, idleMs: 40, now: () => clock });
  cache.set('a', 1, 'm1');
  cache.set('b', 2, 'm1');
  cache.set('c', 3, 'm1');
  cache.set('d', 4, 'm1');
  assert.equal(cache.get('a', 'm1'), 1); // touches a -> oldest is b
  cache.set('e', 5, 'm1');
  assert.equal(cache.size, 4);
  assert.equal(cache.get('b', 'm1'), undefined);
  assert.equal(cache.get('a', 'wrong-mark'), undefined);

  clock += 50;
  await new Promise(resolve => setTimeout(resolve, 65));
  assert.equal(cache.size, 0);
  cache.dispose();
});

test('buildSessionAudit aggregates file activity, commands, and step filters cleanly', () => {
  const steps = [
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: '2026-11-21T08:00:00Z' }, userInput: { items: true } },
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: {
        createdAt: '2026-11-21T08:00:01Z',
        generatorModel: 'Gemini 4 Neon (High)',
        modelUsage: { inputTokens: '1000', thinkingOutputTokens: '400', responseOutputTokens: '100', outputTokens: '500', cacheReadTokens: '2000' },
      },
      plannerResponse: { thinking: true, response: true, toolCalls: [{ id: 't1', name: 'read_file' }] },
    },
    {
      type: 'CORTEX_STEP_TYPE_VIEW_FILE',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { toolCall: { id: 't1', name: 'read_file' } },
      viewFile: { absolutePathUri: 'file:///repo/src/app.js' },
    },
    {
      type: 'CORTEX_STEP_TYPE_CODE_ACTION',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { toolCall: { id: 't2', name: 'edit_file' } },
      codeAction: { actionResult: { edit: { absoluteUri: 'file:///repo/src/app.js' } }, diffStats: { additions: 12, deletions: 4 } },
    },
    {
      type: 'CORTEX_STEP_TYPE_GENERIC',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { toolCall: { id: 't3', name: 'grep_search' } },
      generic: { args: { SearchPath: '"/repo/src"' } },
    },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { startedAt: '2026-11-21T08:00:05.000Z', completedAt: '2026-11-21T08:00:06.500Z' },
      runCommand: { commandLine: 'npm test', cwd: '/repo', exitCode: 0, shellName: 'zsh' },
    },
    { type: 'CORTEX_STEP_TYPE_COMPACTION', status: 'CORTEX_STEP_STATUS_DONE', metadata: {} },
  ];
  const generators = [
    { stepIndices: [1], chatModel: { modelDisplayName: 'Gemini 4 Neon (High)', usage: { messageId: 'm1', inputTokens: '1000', cacheReadTokens: '2000', outputTokens: '500' } } },
  ];
  const transcriptSteps = new Map([[0, { tokens: 120 }]]);
  const audit = buildSessionAudit({ conversationId: CID, steps, generators, transcriptSteps });

  assert.equal(audit.totalSteps, 7);
  assert.equal(audit.totalFiles, 2);
  assert.equal(audit.totalCommands, 1);
  assert.deepEqual(audit.counts, { user: 1, thinking: 1, tools: 5, answer: 1, compactions: 1 });

  const appFile = audit.files.find(f => f.name === 'app.js');
  assert.equal(appFile.reads, 1);
  assert.equal(appFile.edits, 1);
  assert.equal(appFile.additions, 12);
  assert.equal(appFile.deletions, 4);
  assert.deepEqual(appFile.stepIndices, [2, 3]);

  const searchDir = audit.files.find(f => f.name === 'src');
  assert.equal(searchDir.path, '/repo/src');
  assert.equal(searchDir.searches, 1);

  assert.equal(audit.commands[0].command, 'npm test');
  assert.equal(audit.commands[0].exitCode, 0);
  assert.equal(audit.commands[0].durationMs, 1500);

  assert.equal(audit.steps[0].contextDeltaTokens, 120);
  assert.equal(audit.steps[0].deltaEstimated, true);
  assert.equal(audit.steps[1].contextDeltaTokens, 3000);
  assert.ok(audit.steps[1].categories.includes('thinking'));
  assert.ok(audit.steps[1].categories.includes('answer'));
  assert.ok(audit.steps[1].categories.includes('tools'));
});

test('SessionAuditService streams steps without buffering text bodies and caches in fold cache', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-audit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, CID, '.system_generated', 'logs'), { recursive: true });
  await writeFile(join(dir, CID, '.system_generated', 'logs', 'transcript.jsonl'), '{"step_index":0,"type":"USER_INPUT","content":"hello world"}\n');

  let stepCalls = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const method = req.url.split('/').at(-1);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (method === 'GetAllCascadeTrajectories') {
      res.end(JSON.stringify({ trajectorySummaries: { [CID]: { stepCount: 2, lastModifiedTime: '2026-11-21T08:00:00Z', status: 'CASCADE_RUN_STATUS_IDLE' } } }));
      return;
    }
    if (method === 'GetCascadeTrajectorySteps') {
      stepCalls++;
      if (input.stepOffset === 0) {
        res.end(JSON.stringify({
          steps: [
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', metadata: {}, userInput: { items: [{ text: 'SECRET_USER_TEXT_' + 'x'.repeat(30000) }] } },
            { type: 'CORTEX_STEP_TYPE_RUN_COMMAND', metadata: { startedAt: '2026-11-21T08:00:00Z', completedAt: '2026-11-21T08:00:01Z' }, runCommand: { commandLine: 'echo ok', exitCode: 0, combinedOutput: 'SECRET_STDOUT_' + 'y'.repeat(30000) } },
          ],
        }));
      } else {
        res.end(JSON.stringify({ steps: [] }));
      }
      return;
    }
    res.end(JSON.stringify({ generatorMetadata: [] }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  const client = new AntigravityClient({
    paths: () => ({ log: 'fixture' }),
    readLog: async () => `listening on random port at ${port} for HTTP\n`,
    processes: async () => [{ ProcessId: 77, CommandLine: 'language_server --standalone --csrf_token=tok', Ports: [port] }],
  });

  const service = new SessionAuditService(client, { transcriptRoot: dir, idleMs: 5000 });
  t.after(() => service.dispose());
  const first = await service.getAudit(CID);
  assert.equal(first.commands.length, 1);
  assert.equal(first.commands[0].command, 'echo ok');
  assert.equal(JSON.stringify(first).includes('SECRET_'), false);

  const callsAfterFirst = stepCalls;
  await service.getAudit(CID);
  assert.equal(stepCalls, callsAfterFirst);
});

test('AntigravityClient.streamContextWindowUsage extracts frame-0 tokenGroups while discarding heavy trajectory data', async t => {
  const rpcStats = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) {}
    const payload = JSON.stringify({
      update: {
        conversationId: CID,
        mainTrajectoryUpdate: { blob: 'Z'.repeat(512 * 1024) },
        contextWindowUsage: {
          generatorMetadataIndex: 5,
          lastStepIndex: 12,
          estimatedTokensUsed: 10000,
          maxContextTokens: 512000,
          tokenGroups: [
            { name: 'System Prompt', type: 'TOKEN_TYPE_SYSTEM_PROMPT', numTokens: 2000 },
            { name: 'Chat Messages', type: 'TOKEN_TYPE_CHAT_MESSAGES', numTokens: 8000 },
          ],
        },
        creditUsageSummary: {
          consumedCredits: [{ firstStepIndex: 0, lastStepIndex: 12, credits: [{ creditType: 'GOOGLE_ONE_AI', creditAmount: 10 }] }],
        },
      },
    });
    const frame = Buffer.allocUnsafe(5 + Buffer.byteLength(payload));
    frame[0] = 0;
    frame.writeUInt32BE(Buffer.byteLength(payload), 1);
    frame.write(payload, 5, 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/connect+json' });
    res.write(frame.subarray(0, 100));
    res.write(frame.subarray(100));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  const client = new AntigravityClient({
    onRpc: s => rpcStats.push(s),
    paths: () => ({ log: 'fixture' }),
    readLog: async () => `listening on random port at ${port} for HTTP\n`,
    processes: async () => [{ ProcessId: 88, CommandLine: 'language_server --standalone --csrf_token=tok', Ports: [port] }],
  });
  const update = await client.streamContextWindowUsage(CID);
  assert.equal(update.contextWindowUsage.estimatedTokensUsed, 10000);
  assert.equal(update.contextWindowUsage.tokenGroups.length, 2);
  assert.equal(update.creditUsageSummary.consumedCredits[0].credits[0].creditAmount, 10);
  assert.ok(rpcStats[0].bytes > 500_000);
  assert.ok(rpcStats[0].retainedBytes < 4096);
});

test('resolveAuditModel maps host placeholders and runtime aliases cleanly', () => {
  assert.equal(resolveAuditModel('MODEL_PLACEHOLDER_M525'), 'Gemini 4 Hydrogen (High)');
  assert.equal(resolveAuditModel('word/MODEL_PLACEHOLDER_M532'), 'Gemini 4 Neon (High)');
  assert.equal(resolveAuditModel('MODEL_PLACEHOLDER_M999', new Map([['model_placeholder_m999', 'Future Model (Pro)']])), 'Future Model (Pro)');
});

test('SessionAuditService and MetricsStore recover unindexed archived sessions via direct RPC and transcript fallback', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-archived-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rpcCid = 'aaaaaaaa-2222-3333-4444-555555555555';
  const coldCid = 'bbbbbbbb-2222-3333-4444-555555555555';
  await mkdir(join(dir, coldCid, '.system_generated', 'logs'), { recursive: true });
  await writeFile(join(dir, coldCid, '.system_generated', 'logs', 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-11-20T08:00:00Z', content: 'audit me' }) + '\n' +
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-20T08:00:05Z',
      model: 'MODEL_PLACEHOLDER_M525',
      input_tokens: 4000,
      cache_read_tokens: 16000,
      output_tokens: 300,
      content: 'fixed it',
      thinking: 'thinking trace',
      tool_calls: [
        { name: 'edit_file', args: { Path: '/repo/src/mod.js' } },
        { name: 'run_command', args: { CommandLine: 'npm test', cwd: '/repo' } },
      ],
    }) + '\n');

  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const input = body ? JSON.parse(body) : {};
    const method = req.url.split('/').at(-1);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (method === 'GetUserStatus') {
      res.end(JSON.stringify({ userStatus: { email: 'test@example.com' } }));
      return;
    }
    if (method === 'RetrieveUserQuotaSummary') {
      res.end(JSON.stringify({ groups: [] }));
      return;
    }
    if (method === 'GetAllCascadeTrajectories') {
      res.end(JSON.stringify({ trajectorySummaries: {} })); // Unindexed archived sessions!
      return;
    }
    if (method === 'GetCascadeTrajectorySteps') {
      if (input.cascadeId === rpcCid && input.stepOffset === 0) {
        res.end(JSON.stringify({
          steps: [
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', metadata: { createdAt: '2026-11-21T01:00:00Z' } },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: { createdAt: '2026-11-21T01:00:02Z', generatorModel: 'MODEL_PLACEHOLDER_M525', modelUsage: { inputTokens: '1000', outputTokens: '200' } }, plannerResponse: { response: true } },
          ],
        }));
      } else {
        res.end(JSON.stringify({ steps: [] }));
      }
      return;
    }
    if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      if (input.cascadeId === rpcCid && input.generatorMetadataOffset === 0) {
        res.end(JSON.stringify({
          generatorMetadata: [{
            stepIndices: [1],
            chatModel: {
              modelDisplayName: 'Gemini 4 Hydrogen (High)',
              streamingDuration: '2s',
              chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 50000, maxContextTokens: 1048576 } },
              usage: { messageId: 'arch-1', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', inputTokens: '1000', cacheReadTokens: '49000', outputTokens: '200', responseOutputTokens: '200' },
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({ generatorMetadata: [] }));
      }
      return;
    }
    res.end(JSON.stringify({}));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  const client = new AntigravityClient({
    paths: () => ({ log: 'fixture' }),
    readLog: async () => `listening on random port at ${port} for HTTP\n`,
    processes: async () => [{ ProcessId: 91, CommandLine: 'language_server --standalone --csrf_token=tok', Ports: [port] }],
  });

  const store = new MetricsStore(client, {
    history: new SessionHistory(join(dir, 'history')),
    transcripts: new TranscriptReader({ root: dir }),
    background: null,
  });
  const auditService = new SessionAuditService(client, { transcriptRoot: dir });
  t.after(() => { store.dispose(); auditService.dispose(); });

  const rpcSnap = await store.snapshot({ conversationId: rpcCid, force: true });
  assert.equal(rpcSnap.sessionError, null);
  assert.equal(rpcSnap.speed.archivedFallback, 'rpc');
  assert.equal(rpcSnap.speed.model, 'Gemini 4 Hydrogen (High)');
  assert.equal(rpcSnap.speed.context.usedTokens, 50200);
  assert.equal(rpcSnap.speed.context.maxTokens, 1048576);

  const coldSnap = await store.snapshot({ conversationId: coldCid, force: true });
  assert.equal(coldSnap.sessionError, null);
  assert.equal(coldSnap.speed.archivedFallback, 'transcript');
  assert.equal(coldSnap.speed.model, 'Gemini 4 Hydrogen (High)');
  assert.equal(coldSnap.speed.context.usedTokens, 20000);
  assert.equal(coldSnap.speed.context.maxTokens, 1048576);

  const coldAudit = await auditService.getAudit(coldCid, { force: true });
  assert.equal(coldAudit.archivedFallback, 'transcript');
  assert.equal(coldAudit.files[0].name, 'mod.js');
  assert.equal(coldAudit.commands[0].command, 'npm test');
  assert.equal(coldAudit.steps[1].model, 'Gemini 4 Hydrogen (High)');
});

test('buildSessionAudit prioritizes >=5-edit thrashing files, attaches command outputTokens, and classifies step spikes', () => {
  const steps = [];
  // Step 0: normal small initial request (<100K)
  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:00:00Z', generatorModel: 'Gemini 4 Neon (High)' },
    plannerResponse: { response: true },
  });
  // Steps 1..6: 6 edits on thrash.js (old steps) + 1 recent edit on fresh.js later
  for (let k = 1; k <= 6; k++) {
    steps.push({
      type: 'CORTEX_STEP_TYPE_CODE_ACTION',
      status: 'CORTEX_STEP_STATUS_DONE',
      metadata: { createdAt: `2026-12-01T08:00:0${k}Z`, toolCall: { name: 'edit_file' } },
      codeAction: { actionResult: { edit: { absoluteUri: 'file:///repo/thrash.js' } }, diffStats: { additions: 1, deletions: 1 } },
    });
  }
  // Step 7: warm request before model switch
  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:00:10Z', generatorModel: 'Gemini 4 Neon (High)' },
    plannerResponse: { thinking: true },
  });
  // Step 8: model switch Neon -> Hydrogen causing warm-to-cold miss
  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:00:15Z', generatorModel: 'Gemini 4 Hydrogen (High)' },
    plannerResponse: { toolCalls: [{ id: 'c1', name: 'run_command' }] },
  });
  // Step 9: heavy command step with transcript tokens
  steps.push({
    type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { startedAt: '2026-12-01T08:00:16Z', completedAt: '2026-12-01T08:00:18Z', toolCall: { name: 'run_command' } },
    runCommand: { commandLine: 'cat huge.log', cwd: '/repo', exitCode: 0 },
  });
  // Step 10: user pauses 5 minutes (>120s) before sending input
  steps.push({
    type: 'CORTEX_STEP_TYPE_USER_INPUT',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:05:20Z' },
  });
  // Step 11: idle-gap cache miss immediately after slow USER_INPUT
  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:05:21Z', generatorModel: 'Gemini 4 Hydrogen (High)' },
    plannerResponse: { response: true },
  });
  // Step 12: compaction marker (should NOT self-flag as a spike)
  steps.push({
    type: 'CORTEX_STEP_TYPE_COMPACTION',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:05:22Z' },
  });
  // Step 13: post-compaction rebuild
  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:05:24Z', generatorModel: 'Gemini 4 Hydrogen (High)' },
    plannerResponse: { response: true },
  });
  // Step 14: uncached cold miss without switch/idle/compaction
  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:05:30Z', generatorModel: 'Gemini 4 Hydrogen (High)' },
    plannerResponse: { response: true },
  });
  // Step 15: recent single edit on fresh.js (lastStepIndex higher than thrash.js, but not thrashing)
  steps.push({
    type: 'CORTEX_STEP_TYPE_CODE_ACTION',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { createdAt: '2026-12-01T08:05:35Z', toolCall: { name: 'edit_file' } },
    codeAction: { actionResult: { edit: { absoluteUri: 'file:///repo/fresh.js' } }, diffStats: { additions: 2, deletions: 0 } },
  });

  const generators = [
    { stepIndices: [0], chatModel: { modelDisplayName: 'Gemini 4 Neon (High)', usage: { messageId: 'g0', inputTokens: '5000', cacheReadTokens: '15000' } } },
    { stepIndices: [7], chatModel: { modelDisplayName: 'Gemini 4 Neon (High)', usage: { messageId: 'g7', inputTokens: '5000', cacheReadTokens: '75000' } } },
    { stepIndices: [8], chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (High)', usage: { messageId: 'g8', inputTokens: '82000', cacheReadTokens: '0' } } },
    { stepIndices: [11], chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (High)', usage: { messageId: 'g11', inputTokens: '85000', cacheReadTokens: '0' } } },
    { stepIndices: [13], chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (High)', usage: { messageId: 'g13', inputTokens: '60000', cacheReadTokens: '0' } } },
    { stepIndices: [14], chatModel: { modelDisplayName: 'Gemini 4 Hydrogen (High)', usage: { messageId: 'g14', inputTokens: '65000', cacheReadTokens: '5000' } } },
  ];
  const transcriptSteps = new Map([[9, { tokens: 16400 }]]);
  const audit = buildSessionAudit({ conversationId: CID, steps, generators, transcriptSteps });

  // Thrashing file floats ahead of more recent single-edit file
  assert.equal(audit.files[0].name, 'thrash.js');
  assert.equal(audit.files[0].edits, 6);
  assert.equal(audit.files[0].thrashing, true);
  assert.equal(audit.files[1].name, 'fresh.js');
  assert.equal(audit.files[1].edits, 1);
  assert.equal(audit.files[1].thrashing, false);

  // Command captures transcript token weight
  assert.equal(audit.commands[0].command, 'cat huge.log');
  assert.equal(audit.commands[0].outputTokens, 16400);

  // Exact counts keys preserved
  assert.deepEqual(Object.keys(audit.counts).sort(), ['answer', 'compactions', 'thinking', 'tools', 'user']);

  // Spikes detection & attribution
  assert.equal(audit.steps[0].spike, undefined);
  assert.equal(audit.steps[7].spike.kind, 'context-jump'); // +60K jump from 20K -> 80K
  assert.deepEqual(audit.steps[8].spike, {
    kind: 'cache-miss',
    cause: 'model-switch',
    uncachedTokens: 82000,
    fromModel: 'Gemini 4 Neon (High)',
    toModel: 'Gemini 4 Hydrogen (High)',
  });
  assert.equal(audit.steps[11].spike.kind, 'cache-miss');
  assert.equal(audit.steps[11].spike.cause, 'idle-gap');
  assert.ok(audit.steps[11].spike.idleSeconds >= 300);
  assert.equal(audit.steps[12].spike, undefined); // compaction itself excluded
  assert.deepEqual(audit.steps[13].spike, { kind: 'cache-miss', cause: 'post-compaction', uncachedTokens: 60000 });
  assert.deepEqual(audit.steps[14].spike, { kind: 'cache-miss', cause: 'uncached', uncachedTokens: 65000 });
  assert.equal(audit.spikeCount, 5);
  assert.equal(audit.steps.filter(s => s.categories.includes('spikes')).length, 5);
  assert.equal(classifyStepSpike({ reqMetrics: null, contextDeltaTokens: 19999, idleGapSec: 500, sawCompaction: false, isCompaction: false }), null);
});
