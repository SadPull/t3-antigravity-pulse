// Read-only local per-account quota snapshot cache (Issue #130, Option A).
// Stores strictly masked account labels, plan tier names, and sanitized quota windows;
// never persists raw email addresses, credentials, or account-switching tokens.
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const SCHEMA_VERSION = 1;
const MAX_ACCOUNTS = 16;
const MAX_GROUPS = 16;
const HASH = /^[a-f0-9]{64}$/;

const cleanText = (value, max = 64) => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max)
  : '';

const isoStamp = value => typeof value === 'string' && /^20\d\d-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(Date.parse(value)).toISOString()
  : null;

const fraction = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
const nonNegInt = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export function maskAccountEmail(email) {
  const cleaned = cleanText(email, 256);
  if (!cleaned) return null;
  const at = cleaned.indexOf('@');
  if (at > 0 && at < cleaned.length - 1) {
    const local = cleaned.slice(0, at);
    const domain = cleaned.slice(at + 1).slice(0, 64);
    if (!domain || /[\s@]/.test(domain)) return null;
    const head = [...local][0] || '*';
    return `${head}***@${domain}`;
  }
  const head = [...cleaned][0] || '*';
  return `${head}***`;
}

export function extractAccountPlanTag(accountCredits) {
  if (!accountCredits || typeof accountCredits !== 'object') return null;
  const raw = cleanText(accountCredits.tierName || accountCredits.planName || '', 64);
  if (!raw) return null;
  if (/\bultra\b/i.test(raw)) return 'Ultra';
  if (/\bpro\b/i.test(raw)) return 'Pro';
  if (/\benterprise\b/i.test(raw)) return 'Enterprise';
  if (/\bteams?\b/i.test(raw)) return 'Team';
  if (/\bfree\b/i.test(raw)) return 'Free';
  return raw.slice(0, 24);
}

function isSafeMaskedLabel(label) {
  const cleaned = cleanText(label, 80);
  if (!cleaned || !cleaned.includes('***')) return false;
  const at = cleaned.indexOf('@');
  if (at > 0) {
    const local = cleaned.slice(0, at);
    if (!local.endsWith('***') || local.length > 5) return false;
  }
  return true;
}

function safeWindow(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { available: false };
  if (raw.available !== true) return { available: false };
  return {
    available: true,
    remaining: fraction(raw.remaining),
    resetAt: isoStamp(raw.resetAt),
    disabled: raw.disabled === true,
  };
}

function safeGroups(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const g of raw) {
    if (!g || typeof g !== 'object' || Array.isArray(g)) continue;
    const id = cleanText(g.id, 64);
    const name = cleanText(g.name, 64);
    if (!id || !name) continue;
    out.push({
      id,
      name,
      windows: {
        '5h': safeWindow(g.windows?.['5h']),
        weekly: safeWindow(g.windows?.weekly),
      },
    });
    if (out.length >= MAX_GROUPS) break;
  }
  return out;
}

function safeCredits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const availablePromptCredits = nonNegInt(raw.availablePromptCredits);
  const availableFlowCredits = nonNegInt(raw.availableFlowCredits);
  if (availablePromptCredits === null && availableFlowCredits === null) return null;
  return { availablePromptCredits, availableFlowCredits, hasCredits: true };
}

export function safeAccountQuotaEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const key = typeof raw.key === 'string' && HASH.test(raw.key) ? raw.key : null;
  if (!key) return null;
  const label = isSafeMaskedLabel(raw.label) ? cleanText(raw.label, 80) : null;
  const quotaUpdatedAt = isoStamp(raw.quotaUpdatedAt);
  const groups = safeGroups(raw.groups);
  if (!quotaUpdatedAt || !groups.length) return null;
  const planName = cleanText(raw.planName, 64) || null;
  const tierName = cleanText(raw.tierName, 64) || null;
  const planTag = cleanText(raw.planTag, 24) || extractAccountPlanTag({ planName, tierName });
  const accountCredits = safeCredits(raw.accountCredits);
  return {
    key,
    id: key.slice(0, 12),
    label,
    planName,
    tierName,
    planTag,
    quotaUpdatedAt,
    groups,
    accountCredits,
  };
}

export class QuotaSnapshotStore {
  constructor({ directory = null, owns = () => true, maxAccounts = MAX_ACCOUNTS } = {}) {
    this.file = typeof directory === 'string' && directory ? join(directory, 'quota-snapshots-v1.json') : null;
    this.directory = typeof directory === 'string' && directory ? directory : null;
    this.owns = () => owns() === true;
    this.maxAccounts = Number.isInteger(maxAccounts) && maxAccounts > 0 ? Math.min(maxAccounts, 32) : MAX_ACCOUNTS;
    this.entries = new Map();
    this.loaded = false;
    this.loadPending = null;
    this.writeQueue = Promise.resolve();
  }

  async ensureLoaded() {
    if (this.loaded) return;
    if (this.loadPending) return this.loadPending;
    this.loadPending = (async () => {
      if (!this.file) { this.loaded = true; return; }
      try {
        const text = await readFile(this.file, 'utf8');
        if (Buffer.byteLength(text) <= 512 * 1024) {
          const parsed = JSON.parse(text);
          if (parsed?.schema === SCHEMA_VERSION && Array.isArray(parsed.accounts)) {
            for (const item of parsed.accounts) {
              const safe = safeAccountQuotaEntry(item);
              if (safe && !this.entries.has(safe.key)) this.entries.set(safe.key, safe);
              if (this.entries.size >= this.maxAccounts) break;
            }
          }
        }
      } catch {}
      this.loaded = true;
    })().finally(() => { this.loadPending = null; });
    return this.loadPending;
  }

  clearMemory() {
    this.entries.clear();
    this.loaded = false;
    this.loadPending = null;
  }

  trim() {
    if (this.entries.size <= this.maxAccounts) return;
    const sorted = [...this.entries.values()].sort((a, b) => Date.parse(b.quotaUpdatedAt) - Date.parse(a.quotaUpdatedAt));
    this.entries.clear();
    for (const item of sorted.slice(0, this.maxAccounts)) this.entries.set(item.key, item);
  }

  async save(identity, { label = null, groups = [], accountCredits = null, quotaUpdatedAt = null } = {}, { isCurrent = () => true } = {}) {
    if (typeof identity !== 'string' || !HASH.test(identity)) return null;
    await this.ensureLoaded();
    if (!this.owns() || isCurrent() !== true) return null;
    const safe = safeAccountQuotaEntry({
      key: identity,
      label,
      planName: accountCredits?.planName || null,
      tierName: accountCredits?.tierName || null,
      planTag: extractAccountPlanTag(accountCredits),
      quotaUpdatedAt: quotaUpdatedAt || new Date().toISOString(),
      groups,
      accountCredits,
    });
    if (!safe) return null;
    this.entries.set(identity, safe);
    this.trim();
    if (this.file && this.directory) {
      const payload = JSON.stringify({ schema: SCHEMA_VERSION, accounts: [...this.entries.values()] });
      this.writeQueue = this.writeQueue.then(async () => {
        if (!this.owns() || isCurrent() !== true) return;
        await mkdir(this.directory, { recursive: true });
        const tmp = `${this.file}.${randomUUID()}.tmp`;
        try {
          await writeFile(tmp, payload, 'utf8');
          if (!this.owns() || isCurrent() !== true) { await unlink(tmp).catch(() => {}); return; }
          await rename(tmp, this.file);
        } catch {
          await unlink(tmp).catch(() => {});
        }
      }).catch(() => {});
      await this.writeQueue;
    }
    return safe;
  }

  async list(activeIdentity = null, liveEntry = null) {
    await this.ensureLoaded();
    const map = new Map();
    for (const [key, item] of this.entries) map.set(key, item);
    if (activeIdentity && HASH.test(activeIdentity) && liveEntry) {
      const safeLive = safeAccountQuotaEntry({ key: activeIdentity, ...liveEntry });
      if (safeLive) map.set(activeIdentity, safeLive);
    }
    const items = [...map.values()].map(item => ({
      id: item.id,
      label: item.label,
      planName: item.planName,
      tierName: item.tierName,
      planTag: item.planTag,
      active: Boolean(activeIdentity && item.key === activeIdentity),
      quotaUpdatedAt: item.quotaUpdatedAt,
      groups: item.groups,
      accountCredits: item.accountCredits,
    }));
    items.sort((a, b) => (a.active ? -1 : b.active ? 1 : Date.parse(b.quotaUpdatedAt) - Date.parse(a.quotaUpdatedAt)));
    return items.slice(0, this.maxAccounts);
  }
}
