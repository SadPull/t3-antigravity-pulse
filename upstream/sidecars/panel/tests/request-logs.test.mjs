import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { UsageLedger, usageRecords } from '../usage.mjs';
import {
  enrichRequestRow,
  buildConvLookup,
  roleMatchesFilter,
  mergeSparseRequestRow,
  queryRowsInMemory,
} from '../request-logs.mjs';

const sha = s => createHash('sha256').update(String(s)).digest('hex');
const acctA = sha('request-logs-acct-a');
const acctB = sha('request-logs-acct-b');
const cidMain = '11111111-1111-4111-8111-111111111111';
const cidWorker = '22222222-2222-4222-8222-222222222222';
const cidLegacy = '33333333-3333-4333-8333-333333333333';
const cidBulk = '44444444-4444-4444-8444-444444444444';

async function makeLedger(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ag-reqlogs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return new UsageLedger(dir);
}

function makeGeneratorEntry({
  responseId,
  messageId,
  model = 'gemini-4-carbon-high',
  start = '2026-12-04T08:26:23Z',
  inputTokens = '5644',
  cacheReadTokens = '470000',
  cacheWriteTokens = '0',
  outputTokens = '692',
  responseOutputTokens = '212',
  thinkingOutputTokens = '480',
  streamingDuration = '5.58s',
  timeToFirstToken = '9.9s',
  stepIndices = [2],
} = {}) {
  return {
    stepIndices,
    chatModel: {
      modelDisplayName: model,
      ...(start ? { chatStartMetadata: { createdAt: start } } : {}),
      ...(streamingDuration ? { streamingDuration } : {}),
      ...(timeToFirstToken ? { timeToFirstToken } : {}),
      usage: {
        apiProvider: 'API_PROVIDER_GOOGLE_GEMINI',
        ...(responseId ? { responseId } : {}),
        ...(messageId ? { messageId } : {}),
        inputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        ...(responseOutputTokens !== undefined ? { responseOutputTokens } : {}),
        ...(thinkingOutputTokens !== undefined ? { thinkingOutputTokens } : {}),
      },
    },
  };
}

test('multi-request turn produces distinct rows, deduplicates by stable ID, and never persists raw IDs', async t => {
  const ledger = await makeLedger(t);
  const rawTurn = {
    trajectory: {
      steps: [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', metadata: { createdAt: '2026-12-04T08:25:00Z' } },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: { createdAt: '2026-12-04T08:26:07Z' } },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: { createdAt: '2026-12-04T08:26:23Z' } },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: { createdAt: '2026-12-04T08:26:33Z' } },
      ],
      generatorMetadata: [
        makeGeneratorEntry({
          responseId: 'secret-resp-1',
          model: 'gemini-4-carbon-high',
          start: '2026-12-04T08:26:07Z',
          inputTokens: '3393',
          cacheReadTokens: '467000',
          outputTokens: '243',
          streamingDuration: '1.24s',
          timeToFirstToken: '14.2s',
          stepIndices: [1],
        }),
        makeGeneratorEntry({
          responseId: 'secret-resp-2',
          model: 'gemini-4-carbon-high',
          start: '2026-12-04T08:26:23Z',
          inputTokens: '5644',
          cacheReadTokens: '470000',
          outputTokens: '692',
          streamingDuration: '5.58s',
          timeToFirstToken: '9.9s',
          stepIndices: [2],
        }),
        makeGeneratorEntry({
          messageId: 'secret-msg-3',
          model: 'gemini-4-neon-xhigh',
          start: '2026-12-04T08:26:33Z',
          inputTokens: '5717',
          cacheReadTokens: '163000',
          outputTokens: '454',
          streamingDuration: '6.68s',
          timeToFirstToken: '5.7s',
          stepIndices: [3],
        }),
      ],
    },
  };

  await ledger.ingest(acctA, cidMain, rawTurn, { role: 'main' });
  // Duplicate re-ingest must never duplicate rows
  await ledger.ingest(acctA, cidMain, rawTurn, { role: 'main' });

  const diskText = await readFile(ledger.file(acctA, cidMain), 'utf8');
  assert.equal(diskText.includes(cidMain), false, 'raw conversationId must never be persisted');
  assert.equal(diskText.includes('secret-resp-1'), false, 'raw responseId must never be persisted');
  assert.equal(diskText.includes('secret-msg-3'), false, 'raw messageId must never be persisted');

  const queried = await ledger.queryRequests(acctA, { conversationId: cidMain, page: 1, pageSize: 50 });
  assert.equal(queried.total, 3);
  assert.equal(queried.rows.length, 3);
  assert.deepEqual(queried.models, ['Gemini 4 Carbon (High)', 'Gemini 4 Neon (XHigh)']);
  // Strict descending timestamp order
  assert.ok(queried.rows[0].at > queried.rows[1].at && queried.rows[1].at > queried.rows[2].at);
  assert.equal(queried.rows[0].role, 'main');
  assert.equal(queried.rows[1].duration, 5.58);
  assert.equal(queried.rows[1].ttft, 9.9);
  assert.equal(queried.rows[1].stepIndex, 2);
});

test('enrichRequestRow enforces rate-quality validity, cache-hit denominator, 4-decimal cost, and unpriced transparency', () => {
  const convMap = buildConvLookup({
    [cidMain]: { summary: 'Main Architecture Session', trajectoryMetadata: {} },
    [cidWorker]: { summary: 'Scout Worker', trajectoryMetadata: { parentConversationId: cidMain } },
  });

  // 1. Qualified Gemini 4 Carbon (High) request
  const qualified = enrichRequestRow({
    id: sha('q1'),
    at: Date.parse('2026-12-04T08:26:23Z'),
    timeBasis: 'request-start',
    model: 'gemini-4-carbon-high',
    convHash: sha(cidMain),
    role: 'main',
    uncached: 5644,
    cacheRead: 470000,
    cacheWrite: 0,
    output: 692,
    responseOutput: 212,
    thinkingOutput: 480,
    duration: 5.58,
    ttft: 9.9,
    stepIndex: 2,
    partial: false,
  }, { convMap });

  assert.equal(qualified.model, 'Gemini 4 Carbon (High)');
  assert.equal(qualified.conversationId, cidMain);
  assert.equal(qualified.sessionTitle, 'Main Architecture Session');
  assert.equal(qualified.role, 'main');
  assert.equal(qualified.rateStatus, 'ok');
  assert.equal(qualified.tps, 124); // 692 / 5.58 = 124.01 -> 124.0
  assert.equal(qualified.e2eTps, 44.7); // 692 / (9.9 + 5.58) = 44.70
  assert.equal(qualified.inputTokens, 475644);
  assert.ok(Math.abs(qualified.cacheHitRate - 470000 / 475644) < 1e-9);
  assert.equal(qualified.priced, true);
  assert.ok(Math.abs(qualified.estimatedCostUsd - 0.1304) < 0.0002);

  // 2. Short-burst request (< 1s or < 30 tokens): rateStatus === 'short', tps === null, rawDecodeTps preserved
  const shortBurst = enrichRequestRow({
    id: sha('q2'),
    at: Date.parse('2026-12-04T08:26:40Z'),
    timeBasis: 'request-start',
    model: 'gemini-4-neon-xhigh',
    convHash: sha(cidWorker),
    uncached: 500,
    cacheRead: 10000,
    cacheWrite: 0,
    output: 18,
    duration: 0.4,
    ttft: 1.2,
    partial: false,
  }, { convMap });
  assert.equal(shortBurst.role, 'worker');
  assert.equal(shortBurst.rateStatus, 'short');
  assert.equal(shortBurst.tps, null);
  assert.equal(shortBurst.e2eTps, null);
  assert.equal(shortBurst.rawDecodeTps, 45);

  // 3. Historical legacy row missing timing & unpriced model
  const legacyUnpriced = enrichRequestRow({
    id: sha('q3'),
    at: Date.parse('2026-12-04T08:20:00Z'),
    timeBasis: 'planner-created',
    model: 'gpt-6.2-astra',
    convHash: sha(cidLegacy),
    uncached: 1255,
    cacheRead: 409000,
    cacheWrite: 0,
    output: 467,
    partial: false,
  }, { convMap });
  assert.equal(legacyUnpriced.duration, null);
  assert.equal(legacyUnpriced.ttft, null);
  assert.equal(legacyUnpriced.responseOutput, null);
  assert.equal(legacyUnpriced.thinkingOutput, null);
  assert.equal(legacyUnpriced.tps, null);
  assert.equal(legacyUnpriced.rateStatus, 'unavailable');
  assert.equal(legacyUnpriced.priced, false);
  assert.equal(legacyUnpriced.estimatedCostUsd, null);
  assert.equal(legacyUnpriced.costBreakdown, null);
});

test('legacy usage-v1 JSON files without timing/role fields stay compatible and support convRoles filtering', async t => {
  const ledger = await makeLedger(t);
  await mkdir(join(ledger.directory, acctA), { recursive: true });
  const legacyJson = {
    schema: 1,
    account: acctA,
    records: [
      {
        id: sha('legacy-1'),
        at: Date.parse('2026-12-03T10:00:00Z'),
        model: 'claude-sonnet-4-6-thinking',
        uncached: 1200,
        cacheRead: 8800,
        cacheWrite: 300,
        output: 400,
        partial: false,
        timeBasis: 'request-start',
      },
    ],
  };
  await writeFile(ledger.file(acctA, cidLegacy), JSON.stringify(legacyJson));
  await ledger.ingest(acctA, cidWorker, {
    trajectory: {
      steps: [{ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: { createdAt: '2026-12-04T08:00:00Z' } }],
      generatorMetadata: [makeGeneratorEntry({ responseId: 'worker-r1', model: 'gemini-4-neon-xhigh', stepIndices: [0] })],
    },
  }, { role: 'worker' });

  const convMap = buildConvLookup({
    [cidLegacy]: { summary: 'Legacy Main Chat', trajectoryMetadata: {} },
    [cidWorker]: { summary: 'Worker Subagent', trajectoryMetadata: { parentConversationId: cidLegacy } },
  });
  const convRoles = Object.fromEntries([...convMap.entries()].filter(([, v]) => v?.role).map(([k, v]) => [k, v.role]));

  // All rows across account
  const allRes = await ledger.queryRequests(acctA, { page: 1, pageSize: 50, convRoles });
  assert.equal(allRes.total, 2);
  const legacyRow = allRes.rows.find(r => r.id === sha('legacy-1'));
  assert.equal(legacyRow.duration, undefined);
  assert.equal(enrichRequestRow(legacyRow, { convMap }).rateStatus, 'unavailable');

  // Filtering by role='main' resolves legacy row via convRoles!
  const mainOnly = await ledger.queryRequests(acctA, { role: 'main', page: 1, pageSize: 50, convRoles });
  assert.equal(mainOnly.total, 1);
  assert.equal(mainOnly.rows[0].id, sha('legacy-1'));

  // Filtering by role='worker' returns only worker row
  const workerOnly = await ledger.queryRequests(acctA, { role: 'worker', page: 1, pageSize: 50, convRoles });
  assert.equal(workerOnly.total, 1);
  assert.equal(workerOnly.rows[0].role, 'worker');

  // Single-conversation JSON fast-path also honors convRoles
  const fastMain = await ledger.queryRequests(acctA, { conversationId: cidLegacy, role: 'main', page: 1, pageSize: 50, convRoles });
  assert.equal(fastMain.total, 1);
  const fastWorker = await ledger.queryRequests(acctA, { conversationId: cidLegacy, role: 'worker', page: 1, pageSize: 50, convRoles });
  assert.equal(fastWorker.total, 0);
});

test('bounded worker-side SQLite pagination handles 1,250+ mixed-account records with filters and zero overlap', async t => {
  const ledger = await makeLedger(t);
  const baseAt = Date.parse('2026-12-01T00:00:00Z');
  const bulkRecords = [];
  for (let i = 0; i < 1200; i++) {
    const isWorker = i % 4 === 0;
    const model = i % 3 === 0 ? 'Gemini 4 Carbon (High)' : i % 3 === 1 ? 'Gemini 4 Neon (High)' : 'Claude Sonnet 4.6 (Thinking)';
    bulkRecords.push({
      id: sha(`bulk-${i}`),
      at: i === 0 ? null : baseAt + i * 1000,
      model,
      uncached: 500 + (i % 100),
      cacheRead: 20000 + i * 10,
      cacheWrite: 0,
      output: 120 + (i % 50),
      partial: false,
      timeBasis: i === 0 ? 'unknown' : 'request-start',
      duration: 2.5,
      ttft: 1.8,
      role: isWorker ? 'worker' : 'main',
    });
  }
  // Persist 1,200 rows as SQLite ledger under acctA
  await ledger.ingestDiskRows(acctA, cidBulk, { records: bulkRecords });
  assert.equal(await ledger.diskExists(acctA, cidBulk), true);

  // Persist 50 additional rows as JSON ledger under acctB
  const acctBRows = [];
  for (let i = 0; i < 50; i++) {
    acctBRows.push({
      id: sha(`acctb-${i}`),
      at: baseAt + (2000 + i) * 1000,
      model: 'Gemini 4 Neon (High)',
      uncached: 300,
      cacheRead: 10000,
      cacheWrite: 0,
      output: 90,
      partial: false,
      timeBasis: 'request-start',
      duration: 1.5,
      ttft: 0.9,
      role: 'main',
    });
  }
  await ledger.ingestRows(acctB, cidMain, acctBRows);

  // Page 1 across all-local (1,250 total -> 25 pages of 50)
  const p1 = await ledger.queryRequests('all', { page: 1, pageSize: 50 });
  assert.equal(p1.total, 1250);
  assert.equal(p1.totalPages, 25);
  assert.equal(p1.page, 1);
  assert.equal(p1.rows.length, 50);
  assert.deepEqual(p1.models, ['Claude Sonnet 4.6 (Thinking)', 'Gemini 4 Carbon (High)', 'Gemini 4 Neon (High)']);
  // Newest 50 rows come from acctB (timestamps baseAt + 2049s .. baseAt + 2000s)
  assert.equal(p1.rows[0].at, baseAt + 2049 * 1000);
  assert.equal(p1.rows[49].at, baseAt + 2000 * 1000);

  // Page 2 has zero overlap with Page 1 and continues descending from acctA SQLite
  const p2 = await ledger.queryRequests('all', { page: 2, pageSize: 50 });
  const p1Ids = new Set(p1.rows.map(r => r.id));
  assert.equal(p2.rows.every(r => !p1Ids.has(r.id)), true);
  assert.equal(p2.rows[0].at, baseAt + 1199 * 1000);

  // Last page (Page 25) places undated row (`at: null`) last
  const pLast = await ledger.queryRequests('all', { page: 25, pageSize: 50 });
  assert.equal(pLast.rows.at(-1).at, null);

  // Model + role combined filtering
  const filtered = await ledger.queryRequests('all', { model: 'Gemini 4 Carbon (High)', role: 'worker', page: 1, pageSize: 50 });
  assert.equal(filtered.total, 100); // i % 12 === 0 in 0..1199 -> 100 rows
  assert.equal(filtered.totalPages, 2);
  assert.equal(filtered.rows.every(r => r.model === 'Gemini 4 Carbon (High)' && r.role === 'worker'), true);

  // Session-scoped query on SQLite ledger isolates cidBulk (1,200 rows)
  const sessSqlite = await ledger.queryRequests('all', { conversationId: cidBulk, page: 1, pageSize: 50 });
  assert.equal(sessSqlite.total, 1200);
  assert.equal(sessSqlite.rows.length, 50);

  // Account-scoped query on acctB isolates 50 rows
  const acctBOnly = await ledger.queryRequests(acctB, { page: 1, pageSize: 50 });
  assert.equal(acctBOnly.total, 50);
});

test('mergeSparseRequestRow and queryRowsInMemory preserve richer timing fields and filter cleanly', () => {
  const diskRow = {
    id: sha('r-merge'),
    at: Date.parse('2026-12-04T09:00:00Z'),
    model: 'Gemini 4 Carbon (High)',
    uncached: 2000,
    cacheRead: 50000,
    cacheWrite: 0,
    output: 300,
    partial: false,
    timeBasis: 'request-start',
  };
  const liveRow = {
    ...diskRow,
    duration: 3.0,
    ttft: 2.1,
    responseOutput: 120,
    thinkingOutput: 180,
    role: 'main',
    convHash: sha(cidMain),
  };
  const merged = mergeSparseRequestRow(liveRow, diskRow);
  assert.equal(merged.duration, 3.0);
  assert.equal(merged.ttft, 2.1);
  assert.equal(merged.role, 'main');

  assert.equal(roleMatchesFilter('coordinator', 'main'), true);
  assert.equal(roleMatchesFilter('monitor', 'worker'), true);
  assert.equal(roleMatchesFilter('sidecar', 'worker'), true);
  assert.equal(roleMatchesFilter('main', 'worker'), false);

  const paged = queryRowsInMemory([diskRow, liveRow], { role: 'main', page: 1, pageSize: 10 });
  assert.equal(paged.total, 1);
  assert.equal(paged.items[0].tps, 100);
});
