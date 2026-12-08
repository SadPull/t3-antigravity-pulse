// Per-request log enrichment, rate-quality evaluation, cost estimation, and
// bounded in-memory merge helpers (Issue #187). Never persists raw IDs or text.
import { createHash } from 'node:crypto';
import { classifySample } from './rate-quality.mjs';
import { estimateTokenCost } from './pricing.mjs';
import { createUsageModelNormalizer } from './usage.mjs';
import { classifyAgentRole } from './swarm.mjs';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
export const convHashFor = id => sha256(String(id || '').toLowerCase());

const nonNegInt = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const nonNegNum = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const cleanTitle = value => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
  : '';

export function roleMatchesFilter(role, filter) {
  if (!filter || filter === 'all') return true;
  if (filter === 'main') return role === 'main' || role === 'coordinator';
  if (filter === 'worker') return role === 'worker' || role === 'monitor' || role === 'sidecar';
  return role === filter;
}

export function buildConvLookup(summaries, extraEntries = []) {
  const map = new Map();
  const add = (id, title, meta) => {
    if (typeof id !== 'string' || !GUID.test(id)) return;
    const norm = id.toLowerCase();
    const key = sha256(norm);
    const prev = map.get(key);
    const isSubagent = Boolean(meta?.parentConversationId || meta?.subagentSpec || (Number(meta?.nestingDepth) > 0));
    const isSidecar = Boolean(meta?.sourceMetadata?.sidecar);
    const derivedRole = meta
      ? (isSidecar ? 'sidecar' : isSubagent ? (classifyAgentRole({ isRoot: false, subagentSpec: meta?.subagentSpec, agentScript: meta?.agentScript, sourceMetadata: meta?.sourceMetadata }) || 'worker') : 'main')
      : null;
    map.set(key, {
      id: norm,
      title: cleanTitle(title) || prev?.title || null,
      role: derivedRole || prev?.role || null,
    });
  };
  if (summaries && typeof summaries === 'object') {
    const entries = Array.isArray(summaries)
      ? summaries.map(s => [s?.id, s])
      : Object.entries(summaries);
    for (const [id, item] of entries) {
      if (!item || typeof item !== 'object') continue;
      add(id || item.id, item.summary || item.title || '', item.trajectoryMetadata || null);
      if (map.size >= 2048) break;
    }
  }
  for (const extra of extraEntries || []) {
    if (extra?.id) add(extra.id, extra.title || '', extra.meta || null);
  }
  return map;
}

export function enrichRequestRow(row, { convMap = null, normalizeModel = createUsageModelNormalizer() } = {}) {
  const model = normalizeModel(row?.model || '');
  const uncached = nonNegInt(row?.uncached);
  const cacheRead = nonNegInt(row?.cacheRead);
  const cacheWrite = nonNegInt(row?.cacheWrite);
  const output = nonNegInt(row?.output);
  const responseOutput = nonNegInt(row?.responseOutput);
  const thinkingOutput = nonNegInt(row?.thinkingOutput);
  const duration = nonNegNum(row?.duration);
  const ttft = nonNegNum(row?.ttft);
  const stepIndex = nonNegInt(row?.stepIndex);

  const hasInput = uncached !== null || cacheRead !== null || cacheWrite !== null;
  const inputTokens = hasInput ? (uncached ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0) : null;
  const totalTokens = (uncached ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0) + (output ?? 0);
  const cacheHitRate = inputTokens !== null && inputTokens > 0 && cacheRead !== null
    ? cacheRead / inputTokens
    : null;

  const streamTokens = output ?? (responseOutput !== null && thinkingOutput !== null
    ? responseOutput + thinkingOutput
    : responseOutput);
  const rawTps = duration !== null && duration > 0 && streamTokens !== null ? streamTokens / duration : null;
  let rateStatus = 'unavailable';
  let rateReasons = [];
  if (duration !== null && streamTokens !== null) {
    const sample = classifySample({
      tps: rawTps ?? 0,
      duration,
      ttft: ttft ?? 0,
      outputTokens: output ?? undefined,
      responseTokens: responseOutput ?? 0,
      toolOnly: false,
      reasons: [],
    });
    rateStatus = sample.status;
    rateReasons = sample.reasons;
  }
  const tps = rateStatus === 'ok' && Number.isFinite(rawTps) && rawTps > 0
    ? Math.round(rawTps * 10) / 10
    : null;
  const rawDecodeTps = Number.isFinite(rawTps) && rawTps > 0
    ? Math.round(rawTps * 10) / 10
    : null;
  const e2eTps = rateStatus === 'ok' && ttft !== null && (ttft + duration) > 0 && streamTokens !== null
    ? Math.round((streamTokens / (ttft + duration)) * 10) / 10
    : null;

  const cost = estimateTokenCost(
    model,
    {
      uncached: uncached ?? 0,
      cacheRead: cacheRead ?? 0,
      cacheWrite: cacheWrite ?? 0,
      output: output ?? 0,
      requests: 1,
    },
    { date: row?.at ?? undefined },
  );

  const conv = row?.convHash && convMap instanceof Map ? convMap.get(row.convHash) || null : null;
  const role = row?.role || conv?.role || null;

  return {
    id: String(row?.id || ''),
    at: Number.isSafeInteger(row?.at) ? row.at : null,
    timeBasis: typeof row?.timeBasis === 'string' ? row.timeBasis : 'unknown',
    conversationId: conv?.id || null,
    sessionTitle: conv?.title || null,
    model,
    role,
    uncached,
    cacheRead,
    cacheWrite,
    inputTokens,
    output,
    responseOutput,
    thinkingOutput,
    totalTokens,
    cacheHitRate,
    duration,
    ttft,
    tps,
    rawDecodeTps,
    e2eTps,
    rateStatus,
    rateReasons,
    estimatedCostUsd: cost ? cost.totalUsd : null,
    costBreakdown: cost ? {
      inputUsd: cost.inputUsd,
      cacheReadUsd: cost.cacheReadUsd,
      cacheWriteUsd: cost.cacheWriteUsd,
      outputUsd: cost.outputUsd,
      rateKey: cost.rateKey,
    } : null,
    priced: Boolean(cost),
    stepIndex,
    partial: row?.partial === true,
  };
}

export function mergeSparseRequestRow(incoming, existing) {
  if (!existing) return incoming;
  const keys = ['uncached', 'cacheRead', 'cacheWrite', 'output'];
  const tot = r => keys.reduce((n, k) => n + (r[k] ?? 0), 0);
  const primary = tot(incoming) >= tot(existing) ? incoming : existing;
  const secondary = primary === incoming ? existing : incoming;
  const out = {
    ...secondary,
    ...primary,
    at: primary.at ?? secondary.at ?? null,
    timeBasis: primary.at === null && secondary.at !== null && secondary.at !== undefined ? secondary.timeBasis : primary.timeBasis,
  };
  for (const k of [...keys, 'responseOutput', 'thinkingOutput', 'duration', 'ttft', 'stepIndex', 'role', 'convHash']) {
    const val = primary[k] ?? secondary[k];
    if (val !== undefined && val !== null) out[k] = val;
    else if (keys.includes(k)) out[k] = null;
    else delete out[k];
  }
  return out;
}

export function compareRequestOrder(a, b) {
  const aNull = a.at === null || a.at === undefined ? 1 : 0;
  const bNull = b.at === null || b.at === undefined ? 1 : 0;
  if (aNull !== bNull) return aNull - bNull;
  if ((b.at ?? 0) !== (a.at ?? 0)) return (b.at ?? 0) - (a.at ?? 0);
  return String(b.id || '').localeCompare(String(a.id || ''));
}

export function queryRowsInMemory(allRows, { model = '', role = 'all', page = 1, pageSize = 50, convMap = null, normalizeModel = createUsageModelNormalizer() } = {}) {
  const dedup = new Map();
  for (const row of allRows || []) {
    if (!row || !row.id) continue;
    dedup.set(row.id, mergeSparseRequestRow(row, dedup.get(row.id)));
  }
  const modelsSet = new Set();
  const matched = [];
  const normFilterModel = model ? normalizeModel(model) : '';
  for (const row of dedup.values()) {
    const normModel = normalizeModel(row.model || '');
    modelsSet.add(normModel);
    const effectiveRole = row.role || (row.convHash && convMap instanceof Map ? convMap.get(row.convHash)?.role : null) || null;
    if (normFilterModel && normModel !== normFilterModel) continue;
    if (!roleMatchesFilter(effectiveRole, role)) continue;
    matched.push(row);
  }
  matched.sort(compareRequestOrder);
  const safeSize = Math.max(10, Math.min(100, Number.isInteger(pageSize) ? pageSize : 50));
  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Math.max(1, Math.min(totalPages, Number.isInteger(page) ? page : 1));
  const offset = (safePage - 1) * safeSize;
  const items = matched.slice(offset, offset + safeSize).map(r => enrichRequestRow(r, { convMap, normalizeModel }));
  return {
    total,
    page: safePage,
    pageSize: safeSize,
    totalPages,
    models: [...modelsSet].sort().slice(0, 256),
    items,
  };
}
