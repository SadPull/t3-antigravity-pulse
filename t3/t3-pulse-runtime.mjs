#!/usr/bin/env node
// Mounts the genuine `antigravity-pulse` (v1.0.24+) Shadow DOM widget directly
// onto T3 Code's composer (`[data-chat-composer-form="true"]`) via Electron's
// loopback DevToolsActivePort, with full disk persistence, live running
// sessions, estimated cost, account quota snapshots, session audit, handoff
// support, panel themes & wallpapers, GitHub Releases self-updater, and
// standalone dashboard panel on http://127.0.0.1:3427/.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOME = homedir();
const APPDATA = process.env.APPDATA || join(HOME, 'AppData', 'Roaming');
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(SCRIPT_PATH);
const PARENT_ROOT = resolve(SCRIPT_DIR, '..');
const CHECK_ONLY = process.argv.includes('--check-only');

function resolvePulseRoot() {
  const candidates = [
    process.env.T3_PULSE_ROOT || '',
    PARENT_ROOT,
    join(PARENT_ROOT, 'upstream'),
    join(HOME, '.t3', 'plugins', 't3-antigravity-pulse'),
    join(HOME, '.gemini', 'config', 'plugins', 'antigravity-pulse'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'compat', 'runtime-ui.mjs')) && existsSync(join(dir, 'sidecars', 'panel', 'metrics.mjs'))) {
      return dir;
    }
  }
  return PARENT_ROOT;
}

const PULSE_ROOT = resolvePulseRoot();
const UPDATE_WORKER = existsSync(join(SCRIPT_DIR, 't3-update-worker.py'))
  ? join(SCRIPT_DIR, 't3-update-worker.py')
  : join(PULSE_ROOT, 't3', 't3-update-worker.py');
const T3_BIN_DIR = join(HOME, '.t3', 'bin');
const T3_USERDATA = join(HOME, '.t3', 'userdata');
const T3_STATE_DB = join(T3_USERDATA, 'statev2.sqlite');
const T3_AGY_ROOT = join(T3_USERDATA, 'providers', 'antigravity');
const T3_PULSE_DATA = join(T3_USERDATA, 'pulse-data');
const SESSIONS_CACHE_DIR = join(T3_PULSE_DATA, 'sessions');
const QUOTA_GROUPS_CACHE_FILE = join(T3_PULSE_DATA, 'quota-groups.json');
const QUOTA_BRIDGE_CACHE_FILE = join(T3_PULSE_DATA, 'quota-cache.json');
const T3_ELECTRON_PROFILE = process.env.T3_PULSE_PROFILE || join(APPDATA, 't3code-v2');
const QUOTA_BRIDGE_PORT = Number(process.env.T3_QUOTA_PORT || 3426);
const RUNTIME_STATUS_PORT = Number(process.env.T3_PULSE_RUNTIME_PORT || 3427);
const DEFAULT_UPDATE_REPO = 'SadPull/t3-antigravity-pulse';

const importPulse = relPath => import(pathToFileURL(join(PULSE_ROOT, relPath)).href);
const optionalImportPulse = async relPath => {
  try {
    return await importPulse(relPath);
  } catch {
    return null;
  }
};
const requirePulse = createRequire(import.meta.url);

const [
  { RuntimeUi, makeRendererSource, validTarget },
  { PreferencesStore },
  { trajectoryMetrics, quotaMetrics },
  { compositionMetrics },
  { TranscriptReader },
  { DesktopUsage, UsageLedger, LOCAL_SCOPE, usageRecords, createUsageModelNormalizer },
  { estimateModelsCost },
  { QuotaSnapshotStore, maskAccountEmail, extractAccountPlanTag },
  { extractLiveActivity },
  { buildSessionAudit, readTranscriptStepEstimates, buildAuditFromTranscript },
  { buildConvLookup, convHashFor, enrichRequestRow, queryRowsInMemory, mergeSparseRequestRow },
  { buildIncomingHandoffPrompt },
  { panelAppSource, panelPageSource },
  { InsightsScanner },
  wallpaperMod,
  accountMgrMod,
] = await Promise.all([
  importPulse('compat/runtime-ui.mjs'),
  importPulse('compat/preferences.mjs'),
  importPulse('sidecars/panel/metrics.mjs'),
  importPulse('sidecars/panel/composition.mjs'),
  importPulse('sidecars/panel/transcript.mjs'),
  importPulse('sidecars/panel/usage.mjs'),
  importPulse('sidecars/panel/pricing.mjs'),
  importPulse('sidecars/panel/quota-snapshots.mjs'),
  importPulse('sidecars/panel/live-sessions.mjs'),
  importPulse('sidecars/panel/audit.mjs'),
  importPulse('sidecars/panel/request-logs.mjs'),
  importPulse('sidecars/panel/handoff.mjs'),
  importPulse('sidecars/panel/panel-source.mjs'),
  importPulse('sidecars/panel/insights.mjs'),
  optionalImportPulse('sidecars/panel/wallpaper-store.mjs'),
  optionalImportPulse('sidecars/panel/account-manager.mjs'),
]);

const WallpaperStore = wallpaperMod?.WallpaperStore || null;
const MAX_WALLPAPER_BYTES = wallpaperMod?.MAX_WALLPAPER_BYTES || (4 * 1024 * 1024);
const AccountManager = accountMgrMod?.AccountManager || null;

const createTheme = requirePulse(join(PULSE_ROOT, 'compat', 'theme.cjs'));
const themeCss = () => createTheme().css(':root');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTRACT_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SEMVER_T3_RE = /^\d+\.\d+\.\d+(?:-t3\.\d+)?$/;

function readPluginManifest() {
  try {
    const raw = readFileSync(join(PULSE_ROOT, 'plugin.json'), 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return { name: 'antigravity-pulse', version: '1.0.24', updateRepo: DEFAULT_UPDATE_REPO };
  }
}

function readPluginVersion() {
  return String(readPluginManifest().version || '1.0.24');
}

function readUpdateRepo() {
  const repo = String(process.env.T3_PULSE_UPDATE_REPO || readPluginManifest().updateRepo || DEFAULT_UPDATE_REPO).trim();
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : DEFAULT_UPDATE_REPO;
}

function esmVersionStamp() {
  const watched = [
    join(PULSE_ROOT, 'plugin.json'),
    join(PULSE_ROOT, 'compat', 'runtime-ui.mjs'),
    join(PULSE_ROOT, 'compat', 'preferences.mjs'),
    join(PULSE_ROOT, 'sidecars', 'panel', 'metrics.mjs'),
    join(PULSE_ROOT, 'sidecars', 'panel', 'usage.mjs'),
    join(PULSE_ROOT, 'sidecars', 'panel', 'composition.mjs'),
    SCRIPT_PATH,
  ];
  return watched
    .map(f => {
      try {
        const st = statSync(f);
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return 'missing';
      }
    })
    .join('|');
}

const BOOT_ESM_STAMP = esmVersionStamp();
const BOOT_PLUGIN_VERSION = readPluginVersion();
const UPDATE_REPO = readUpdateRepo();

// ---------------------------------------------------------------------------
// Self-Contained GitHub Releases Updater (targets SadPull/t3-antigravity-pulse)
// ---------------------------------------------------------------------------

const UPDATE_PROGRESS_PHASES = new Set(['check', 'download', 'verify', 'extract', 'backup', 'install', 'recover', 'complete']);
const UPDATE_ERROR_CODES = new Set(['python', 'network', 'busy', 'verification', 'install', 'rollback', 'location']);
const UPDATE_ERROR_DETAILS = new Set([
  'timeout', 'dns', 'certificate', 'proxy', 'http', 'connection', 'permission',
  'python-version', 'python-missing', 'install-location', 'plugin-conflict',
  'non-native-location', 'linked-location', 'runtime-missing', 'plan-expired',
]);
const safeUpdateCode = v => (UPDATE_ERROR_CODES.has(v) ? v : 'install');
const safeUpdateDetail = v => (UPDATE_ERROR_DETAILS.has(v) ? v : undefined);
const makeUpdateError = (code, detail) => Object.assign(new Error(code), { detail: safeUpdateDetail(detail) });

function safeUpdateProgress(value) {
  if (!value || !UPDATE_PROGRESS_PHASES.has(value.phase)) return null;
  const result = { phase: value.phase };
  if (
    value.phase === 'download'
    && Number.isSafeInteger(value.received) && value.received >= 0
    && Number.isSafeInteger(value.total) && value.total > 0
    && value.total <= 64 * 1024 * 1024
    && value.received <= value.total
  ) {
    result.received = value.received;
    result.total = value.total;
  }
  return result;
}

function pythonUpdateCandidates() {
  if (process.platform === 'win32') return [['python', []], ['py', ['-3']], ['python3', []]];
  return [['python3', []], ['python', []]];
}

async function probePython310(command, prefix, cwd) {
  const probe = 'import json,sys; print(json.dumps({"ok":1,"supported":sys.version_info >= (3,10)}))';
  return new Promise(resolveProbe => {
    let child, out = '', done = false;
    const finish = val => { if (done) return; done = true; clearTimeout(timer); resolveProbe(val); };
    try {
      child = spawn(command, [...prefix, '-B', '-c', probe], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        cwd,
      });
    } catch {
      finish('missing');
      return;
    }
    const timer = setTimeout(() => { finish('missing'); try { child.kill(); } catch {} }, 4000);
    child.stdout.on('data', chunk => { if (out.length <= 2048) out += chunk; });
    child.on('error', () => finish('missing'));
    child.on('close', code => {
      try {
        const parsed = JSON.parse(out.trim());
        finish(code === 0 && parsed.ok === 1 ? (parsed.supported ? 'ready' : 'version') : 'missing');
      } catch {
        finish('missing');
      }
    });
  });
}

async function runT3UpdateWorker(worker, args, { onProgress = null, cwd = T3_BIN_DIR } = {}) {
  if (!existsSync(worker)) throw makeUpdateError('install', 'runtime-missing');
  mkdirSync(cwd, { recursive: true });
  let unsupported = false;
  let selected = null;
  for (const [cmd, prefix] of pythonUpdateCandidates()) {
    const status = await probePython310(cmd, prefix, cwd);
    if (status === 'ready') { selected = [cmd, prefix]; break; }
    if (status === 'version') unsupported = true;
  }
  if (!selected) throw makeUpdateError('python', unsupported ? 'python-version' : 'python-missing');
  const [command, prefix] = selected;
  return new Promise((resolveRun, rejectRun) => {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    const child = spawn(command, [...prefix, '-B', worker, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      cwd,
      env,
    });
    let output = '';
    let overflow = false;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err ? rejectRun(err) : resolveRun(val);
    };
    const timer = args[0] === 'check'
      ? setTimeout(() => { try { child.kill(); } catch {} finish(makeUpdateError('network', 'timeout')); }, 75_000)
      : null;
    child.stdout.on('data', chunk => {
      if (overflow) return;
      output += chunk;
      if (output.length > 32768) {
        overflow = true;
        output = '';
        if (args[0] === 'check') try { child.kill(); } catch {}
      }
    });
    let progressLine = '';
    let discardProgress = false;
    child.stderr.on('data', chunk => {
      for (const part of String(chunk).split(/(\n)/)) {
        if (part === '\n') {
          if (!discardProgress) {
            try {
              const val = JSON.parse(progressLine);
              if (val.event === 'pulse-update-progress') {
                const prog = safeUpdateProgress(val);
                if (prog) onProgress?.(prog);
              }
            } catch {}
          }
          progressLine = '';
          discardProgress = false;
        } else if (!discardProgress) {
          if (progressLine.length + part.length > 1024) {
            progressLine = '';
            discardProgress = true;
          } else {
            progressLine += part;
          }
        }
      }
    });
    child.on('error', err => finish(err));
    child.on('close', code => {
      if (overflow) { finish(makeUpdateError('verification')); return; }
      try {
        const resp = JSON.parse(output.trim());
        if (resp.ok !== true) throw makeUpdateError(safeUpdateCode(resp.code), resp.detail);
        if (code !== 0) throw makeUpdateError('install');
        finish(null, resp.result);
      } catch (err) {
        finish(makeUpdateError(safeUpdateCode(err.message), err.detail));
      }
    });
  });
}

class T3PulseUpdater {
  constructor({ pluginDir, dataDir, worker, repo, onReload = null }) {
    this.pluginDir = resolve(pluginDir);
    this.dataDir = join(resolve(dataDir), 'updates');
    this.worker = resolve(worker);
    this.repo = repo;
    this.onReload = onReload;
    this.state = { state: 'idle', host: 'app', currentVersion: null };
    this.plan = null;
    this.checkPending = null;
    this.passivePending = null;
    this.applyPending = null;
    this.job = null;
    this.lastCheck = 0;
    this.lastPassiveSuccess = null;
    this.lastPassiveFailure = null;
    this.passiveFailures = 0;
    this.lastPassiveError = null;
  }

  publicState() {
    const { state, host, currentVersion, latestVersion, notes, error, errorDetail, progress } = this.state;
    return { state, host, currentVersion, latestVersion, notes, error, errorDetail, progress, repo: this.repo };
  }

  passiveSummary() {
    return this.state.state === 'available'
      ? { available: true, latestVersion: this.state.latestVersion || null }
      : { available: false, latestVersion: null };
  }

  async current() {
    let raw;
    try {
      raw = await readFile(join(this.pluginDir, 'plugin.json'), 'utf8');
    } catch (e) {
      if (e?.code === 'ENOENT') throw makeUpdateError('install', 'runtime-missing');
      throw e;
    }
    const m = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (m.name !== 'antigravity-pulse' || !SEMVER_T3_RE.test(String(m.version || ''))) {
      throw makeUpdateError('verification');
    }
    return String(m.version);
  }

  async checkPassive({ minIntervalMs = 2 * 60 * 60 * 1000, retryIntervalMs = 5 * 60 * 1000 } = {}) {
    if (this.job || this.applyPending || this.checkPending || ['checking', 'installing', 'installed', 'reloading'].includes(this.state.state)) {
      return this.passiveSummary();
    }
    if (this.passivePending) return this.passivePending;
    const now = Date.now();
    if (this.lastPassiveSuccess !== null && this.passiveFailures === 0 && now - this.lastPassiveSuccess < minIntervalMs) {
      return this.passiveSummary();
    }
    if (this.passiveFailures > 0) {
      const backoff = Math.min(minIntervalMs, retryIntervalMs * (2 ** Math.min(this.passiveFailures - 1, 3)));
      if (this.lastPassiveFailure !== null && now - this.lastPassiveFailure < backoff) return this.passiveSummary();
    }
    this.passivePending = (async () => {
      try {
        const cur = await this.current();
        const result = await runT3UpdateWorker(this.worker, ['check', '--target', this.pluginDir, '--repo', this.repo]);
        if (result?.host !== 'app' || result.currentVersion !== cur) {
          this.passiveFailures++;
          this.lastPassiveFailure = Date.now();
          this.lastPassiveError = 'verification';
          return this.passiveSummary();
        }
        if (this.job || this.applyPending || this.checkPending || ['checking', 'installing', 'installed', 'reloading'].includes(this.state.state)) {
          return this.passiveSummary();
        }
        this.plan = result.hasUpdate ? { ...result, expires: Date.now() + 15 * 60 * 1000 } : null;
        this.state = {
          state: result.hasUpdate ? 'available' : 'current',
          host: 'app',
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion,
          notes: typeof result.notes === 'string' ? result.notes.slice(0, 1800) : '',
        };
        this.lastPassiveSuccess = Date.now();
        this.lastPassiveFailure = null;
        this.passiveFailures = 0;
        this.lastPassiveError = null;
        this.lastCheck = Date.now();
      } catch (err) {
        this.passiveFailures++;
        this.lastPassiveFailure = Date.now();
        this.lastPassiveError = safeUpdateDetail(err?.detail) || safeUpdateCode(err?.message);
      } finally {
        this.passivePending = null;
      }
      return this.passiveSummary();
    })();
    return this.passivePending;
  }

  async check() {
    if (this.job || this.applyPending || ['installed', 'reloading'].includes(this.state.state)) return this.publicState();
    if (this.checkPending) return this.checkPending;
    if (this.lastCheck && Date.now() - this.lastCheck < 15_000 && ['current', 'available'].includes(this.state.state)) {
      return this.publicState();
    }
    this.checkPending = (async () => {
      this.state = { state: 'checking', host: 'app', currentVersion: null, progress: { phase: 'check' } };
      this.plan = null;
      try {
        this.state.currentVersion = await this.current();
        const result = await runT3UpdateWorker(this.worker, ['check', '--target', this.pluginDir, '--repo', this.repo]);
        if (result.host !== 'app' || result.currentVersion !== this.state.currentVersion) {
          throw makeUpdateError('verification');
        }
        this.plan = result.hasUpdate ? { ...result, expires: Date.now() + 15 * 60 * 1000 } : null;
        this.state = {
          state: result.hasUpdate ? 'available' : 'current',
          host: 'app',
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion,
          notes: typeof result.notes === 'string' ? result.notes.slice(0, 1800) : '',
        };
        this.lastPassiveSuccess = Date.now();
        this.lastPassiveFailure = null;
        this.passiveFailures = 0;
        this.lastPassiveError = null;
      } catch (err) {
        this.state = {
          ...this.state,
          state: 'error',
          error: safeUpdateCode(err.message),
          errorDetail: safeUpdateDetail(err.detail),
        };
      }
      this.lastCheck = Date.now();
      return this.publicState();
    })().finally(() => { this.checkPending = null; });
    return this.checkPending;
  }

  async apply(version) {
    if (this.job) return this.publicState();
    if (this.applyPending) return this.applyPending;
    this.applyPending = this._startApply(version);
    try { return await this.applyPending; } finally { this.applyPending = null; }
  }

  async _startApply(version) {
    const plan = this.plan;
    if (!plan || this.state.state !== 'available' || version !== plan.latestVersion) {
      throw makeUpdateError('verification');
    }
    try {
      if (plan.expires <= Date.now()) throw makeUpdateError('verification', 'plan-expired');
      const cur = await this.current();
      this.state.currentVersion = cur;
      if (cur !== plan.currentVersion) throw makeUpdateError('verification', 'plan-expired');
    } catch (err) {
      this.plan = null;
      this.state = {
        ...this.state,
        state: 'error',
        error: safeUpdateCode(err.message),
        errorDetail: safeUpdateDetail(err.detail),
        progress: undefined,
      };
      return this.publicState();
    }
    this.plan = null;
    this.state = { ...this.state, state: 'installing', progress: { phase: 'verify' } };
    this.job = (async () => {
      let planFile;
      try {
        await mkdir(this.dataDir, { recursive: true });
        planFile = join(this.dataDir, `plan-${randomUUID()}.json`);
        await writeFile(planFile, JSON.stringify(plan), { flag: 'wx', mode: 0o600 });
        const result = await runT3UpdateWorker(
          this.worker,
          ['apply', '--target', this.pluginDir, '--plan', planFile, '--updates', this.dataDir, '--repo', this.repo],
          {
            onProgress: val => {
              const prog = safeUpdateProgress(val);
              if (!prog || this.state.state !== 'installing') return;
              const old = this.state.progress;
              if (old?.phase === 'download' && prog.phase === 'download' && old.total === prog.total && prog.received < old.received) {
                return;
              }
              this.state = { ...this.state, progress: prog };
            },
          }
        );
        if (result.verified !== true || result.version !== version || await this.current() !== version) {
          throw makeUpdateError('verification');
        }
        this.state = { ...this.state, state: 'installed', currentVersion: version, progress: { phase: 'complete' } };
      } catch (err) {
        this.state = {
          ...this.state,
          state: 'error',
          error: safeUpdateCode(err.message),
          errorDetail: safeUpdateDetail(err.detail),
        };
      } finally {
        if (planFile) await unlink(planFile).catch(() => {});
      }
    })().finally(() => { this.job = null; });
    return this.publicState();
  }

  async request(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['action', 'version'].includes(k))) {
      throw makeUpdateError('verification');
    }
    if (input.action === 'check' && input.version === undefined) {
      void this.check().catch(() => {});
      return this.publicState();
    }
    if (input.action === 'status' && input.version === undefined) return this.publicState();
    if (input.action === 'apply' && typeof input.version === 'string') return this.apply(input.version);
    if (input.action === 'reload' && input.version === undefined && this.state.state === 'reloading') return this.publicState();
    if (input.action === 'reload' && input.version === undefined && this.state.state === 'installed' && this.onReload) {
      this.state = { ...this.state, state: 'reloading' };
      setTimeout(() => void this.onReload(), 400);
      return this.publicState();
    }
    throw makeUpdateError('verification');
  }
}

function atomicWriteJson(filePath, data) {
  try {
    mkdirSync(join(filePath, '..'), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(data) + '\n', 'utf8');
    try {
      renameSync(tmp, filePath);
    } catch {
      try { unlinkSync(tmp); } catch {}
    }
  } catch {}
}

// ---------------------------------------------------------------------------
// Minimal Protobuf Wire Decoder for Antigravity `.db` (`steps` & `gen_metadata`)
// ---------------------------------------------------------------------------

function pbFields(buf, keepTags = null) {
  const out = new Map();
  if (!buf || !buf.length) return out;
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let off = 0;
  const n = u8.length;

  const readVarint = () => {
    let val = 0n;
    let shift = 0n;
    while (off < n) {
      const b = u8[off++];
      val |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return val;
      shift += 7n;
      if (shift > 70n) return null;
    }
    return null;
  };

  while (off < n) {
    const tag = readVarint();
    if (tag === null) break;
    const fnum = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (fnum <= 0) break;

    if (wire === 0) {
      const v = readVarint();
      if (v === null) break;
      if (!keepTags || keepTags.has(fnum)) {
        let arr = out.get(fnum);
        if (!arr) { arr = []; out.set(fnum, arr); }
        arr.push(Number(v));
      }
    } else if (wire === 1) {
      if (off + 8 > n) break;
      off += 8;
    } else if (wire === 5) {
      if (off + 4 > n) break;
      off += 4;
    } else if (wire === 2) {
      const lenBig = readVarint();
      if (lenBig === null) break;
      const len = Number(lenBig);
      if (len < 0 || off + len > n) break;
      if (!keepTags || keepTags.has(fnum)) {
        let arr = out.get(fnum);
        if (!arr) { arr = []; out.set(fnum, arr); }
        arr.push(u8.subarray(off, off + len));
      }
      off += len;
    } else {
      break;
    }
  }
  return out;
}

const pbInt = (m, k) => {
  const v = m.get(k);
  return v && typeof v[0] === 'number' ? v[0] : undefined;
};

const pbStr = (m, k) => {
  const v = m.get(k);
  if (!v || !(v[0] instanceof Uint8Array)) return '';
  return Buffer.from(v[0]).toString('utf8').trim();
};

function pbPackedVarints(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) return [];
  const out = [];
  let off = 0;
  while (off < bytes.length) {
    let val = 0;
    let shift = 0;
    while (off < bytes.length) {
      const b = bytes[off++];
      val |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        out.push(val);
        break;
      }
      shift += 7;
    }
  }
  return out;
}

function pbTimestampIso(m, k) {
  const v = m.get(k);
  if (!v || !(v[0] instanceof Uint8Array)) return undefined;
  const sub = pbFields(v[0], new Set([1, 2]));
  const secs = pbInt(sub, 1) ?? 0;
  const nanos = pbInt(sub, 2) ?? 0;
  if (secs <= 0) return undefined;
  const ms = secs * 1000 + Math.floor(nanos / 1e6);
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}

function pbDurationObj(m, k) {
  const v = m.get(k);
  if (!v || !(v[0] instanceof Uint8Array)) return undefined;
  const sub = pbFields(v[0], new Set([1, 2]));
  const secs = pbInt(sub, 1) ?? 0;
  const nanos = pbInt(sub, 2) ?? 0;
  if (secs < 0 || nanos < 0) return undefined;
  return { seconds: secs, nanos };
}

const STEP_TYPE_MAP = new Map([
  [14, 'CORTEX_STEP_TYPE_USER_INPUT'],
  [15, 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'],
  [23, 'CORTEX_STEP_TYPE_CHECKPOINT'],
  [101, 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE'],
  [132, 'CORTEX_STEP_TYPE_GENERIC'],
]);

const STEP_STATUS_MAP = new Map([
  [1, 'CORTEX_STEP_STATUS_PENDING'],
  [2, 'CORTEX_STEP_STATUS_RUNNING'],
  [3, 'CORTEX_STEP_STATUS_DONE'],
  [4, 'CORTEX_STEP_STATUS_WAITING'],
  [5, 'CORTEX_STEP_STATUS_GENERATING'],
  [6, 'CORTEX_STEP_STATUS_CANCELED'],
  [7, 'CORTEX_STEP_STATUS_ERROR'],
]);

const TOOL_SOURCE_MAP = new Map([
  [1, 'CORTEX_COMPONENT_SOURCE_BUILTIN'],
  [2, 'CORTEX_COMPONENT_SOURCE_MCP'],
  [3, 'CORTEX_COMPONENT_SOURCE_PROVIDER'],
]);

const LIGHT_ARG_KEYS = [
  'toolSummary',
  'CommandLine',
  'command',
  'Path',
  'AbsolutePath',
  'TargetFile',
  'DirectoryPath',
  'SearchPath',
  'File',
  'cwd',
  'Action',
  'Prompt',
  'CronExpression',
  'Role',
  'TypeName',
  'focus',
  'pattern',
  'question',
];

function extractLightToolArgs(argBytes) {
  if (!(argBytes instanceof Uint8Array) || !argBytes.length) return null;
  const maxSlice = Math.min(argBytes.length, 65536);
  const raw = Buffer.from(argBytes.subarray(0, maxSlice)).toString('utf8');
  if (!raw.trim().startsWith('{')) return null;

  let parsed = null;
  if (argBytes.length <= 65536) {
    try { parsed = JSON.parse(raw); } catch {}
  }

  const out = {};
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const key of LIGHT_ARG_KEYS) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) {
        out[key] = parsed[key].replace(/[\r\n\t]+/g, ' ').trim().slice(0, 220);
      }
    }
    if (parsed.IsDaemon === true) out.IsDaemon = true;
    if (Array.isArray(parsed.steps) && parsed.steps.length) {
      out.steps = parsed.steps.slice(0, 16).map(s => ({
        title: typeof s?.title === 'string' ? s.title.slice(0, 96) : '',
        status: typeof s?.status === 'string' ? s.status.slice(0, 24) : 'pending',
      }));
    }
    if (Array.isArray(parsed.questions) && parsed.questions.length) {
      out.questions = parsed.questions.slice(0, 4).map(q => ({
        question: typeof q?.question === 'string' ? q.question.slice(0, 120) : '',
      }));
    }
  } else {
    for (const key of LIGHT_ARG_KEYS) {
      const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(raw);
      if (!m) continue;
      let val = '';
      try { val = JSON.parse(`"${m[1]}"`); } catch { val = m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"'); }
      if (val) out[key] = String(val).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 220);
    }
    if (/"IsDaemon"\s*:\s*true\b/.test(raw)) out.IsDaemon = true;
  }

  return Object.keys(out).length ? out : null;
}

function inferApiProvider(modelText, providerEnum) {
  const low = String(modelText || '').toLowerCase();
  if (/claude|sonnet|opus|haiku|anthropic/.test(low)) return 'API_PROVIDER_ANTHROPIC';
  if (/gpt|openai|o1|o3|o4/.test(low)) return 'API_PROVIDER_OPENAI';
  if (providerEnum === 2) return 'API_PROVIDER_OPENAI';
  if (providerEnum === 3) return 'API_PROVIDER_ANTHROPIC';
  return 'API_PROVIDER_GOOGLE_GEMINI';
}

function decodeStepRow(stepTypeNum, statusNum, metaBlob) {
  let type = STEP_TYPE_MAP.get(stepTypeNum) || `CORTEX_STEP_TYPE_${stepTypeNum}`;
  const status = STEP_STATUS_MAP.get(statusNum) || 'CORTEX_STEP_STATUS_DONE';
  const metadata = {};
  let lightArgs = null;

  if (metaBlob && metaBlob.length) {
    const m = pbFields(metaBlob, new Set([1, 4, 6, 7, 8, 38]));
    const createdAt = pbTimestampIso(m, 1);
    const startedAt = pbTimestampIso(m, 6);
    const completedAt = pbTimestampIso(m, 8) || pbTimestampIso(m, 7);
    if (createdAt) metadata.createdAt = createdAt;
    if (startedAt) metadata.startedAt = startedAt;
    if (completedAt) metadata.completedAt = completedAt;

    const srcEnum = pbInt(m, 38);
    if (srcEnum && TOOL_SOURCE_MAP.has(srcEnum)) {
      metadata.toolSource = TOOL_SOURCE_MAP.get(srcEnum);
    }

    const tcBytes = m.get(4)?.[0];
    if (tcBytes instanceof Uint8Array) {
      const tc = pbFields(tcBytes, new Set([1, 2, 3]));
      const name = pbStr(tc, 2);
      const argBytes = tc.get(3)?.[0];
      const argTokens = argBytes instanceof Uint8Array ? Math.ceil(argBytes.length / 4) : 0;
      lightArgs = extractLightToolArgs(argBytes);
      metadata.toolCall = {
        id: pbStr(tc, 1) || undefined,
        name: name || 'tool',
        argumentsJson: argTokens,
        ...(lightArgs ? { args: lightArgs } : {}),
      };
      if (!STEP_TYPE_MAP.has(stepTypeNum)) type = 'CORTEX_STEP_TYPE_TOOL';
    }
  }

  const step = { type, status, metadata };
  if (lightArgs) {
    step.generic = { args: lightArgs };
  }
  if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') {
    step.plannerResponse = { response: 'ok' };
  } else if (type === 'CORTEX_STEP_TYPE_CHECKPOINT') {
    step.checkpoint = { sessionSummary: '<CONTEXT_SUMMARY>' };
  }
  return step;
}

function decodeGeneratorRow(genBlob) {
  if (!genBlob || !genBlob.length) return null;
  const root = pbFields(genBlob, new Set([1, 2]));
  const chatBytes = root.get(1)?.[0];
  if (!(chatBytes instanceof Uint8Array)) return null;

  const stepIndicesRaw = root.get(2) || [];
  const stepIndices = [];
  for (const item of stepIndicesRaw) {
    if (typeof item === 'number') stepIndices.push(item);
    else if (item instanceof Uint8Array) stepIndices.push(...pbPackedVarints(item));
  }

  const cm = pbFields(chatBytes, new Set([3, 4, 9, 11, 12, 19, 21]));
  const responseModel = pbStr(cm, 3);
  const model = pbStr(cm, 19);
  const modelDisplayName = pbStr(cm, 21);
  const timeToFirstToken = pbDurationObj(cm, 11);
  const streamingDuration = pbDurationObj(cm, 12);

  let chatStartMetadata;
  const csmBytes = cm.get(9)?.[0];
  if (csmBytes instanceof Uint8Array) {
    const csm = pbFields(csmBytes, new Set([1, 2, 10]));
    const createdAt = pbTimestampIso(csm, 2) || pbTimestampIso(csm, 1);
    const cwmBytes = csm.get(10)?.[0];
    let contextWindowMetadata;
    if (cwmBytes instanceof Uint8Array) {
      const cwm = pbFields(cwmBytes, new Set([1, 4]));
      const est = pbInt(cwm, 1);
      const max = pbInt(cwm, 4);
      if (est !== undefined || max !== undefined) {
        contextWindowMetadata = {
          ...(est !== undefined ? { estimatedTokensUsed: est } : {}),
          ...(max !== undefined ? { maxContextTokens: max } : {}),
        };
      }
    }
    if (createdAt || contextWindowMetadata) {
      chatStartMetadata = {
        ...(createdAt ? { createdAt } : {}),
        ...(contextWindowMetadata ? { contextWindowMetadata } : {}),
      };
    }
  }

  let usage;
  const usageBytes = cm.get(4)?.[0];
  if (usageBytes instanceof Uint8Array) {
    const u = pbFields(usageBytes, new Set([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12]));
    const inputTokens = pbInt(u, 2) ?? 0;
    const rawOut = pbInt(u, 3) ?? 0;
    const cacheWriteTokens = pbInt(u, 4) ?? 0;
    const cacheReadTokens = pbInt(u, 5) ?? 0;
    const thinkingOutputTokens = pbInt(u, 9);
    const responseOutputTokens = pbInt(u, 10);
    const combinedOut = (thinkingOutputTokens ?? 0) + (responseOutputTokens ?? 0);
    const outputTokens = Math.max(rawOut, combinedOut);
    const responseId = pbStr(u, 11) || pbStr(u, 12) || pbStr(u, 7);
    const apiProvider = inferApiProvider(
      modelDisplayName || responseModel || model,
      pbInt(u, 6)
    );
    usage = {
      model: model || responseModel || modelDisplayName,
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      apiProvider,
      ...(thinkingOutputTokens !== undefined ? { thinkingOutputTokens } : {}),
      ...(responseOutputTokens !== undefined ? { responseOutputTokens } : {}),
      ...(responseId ? { responseId } : {}),
    };
  }

  return {
    stepIndices,
    chatModel: {
      ...(model ? { model } : {}),
      ...(responseModel ? { responseModel } : {}),
      ...(modelDisplayName ? { modelDisplayName } : {}),
      ...(timeToFirstToken ? { timeToFirstToken } : {}),
      ...(streamingDuration ? { streamingDuration } : {}),
      ...(chatStartMetadata ? { chatStartMetadata } : {}),
      ...(usage ? { usage } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Incremental SQLite Conversation Trajectory Cache + Disk Persistence
// ---------------------------------------------------------------------------

function discoverAcpDirs() {
  if (!existsSync(T3_AGY_ROOT)) return [];
  const out = [];
  for (const entry of readdirSync(T3_AGY_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const acp = join(T3_AGY_ROOT, entry.name, 'antigravity-acp');
    if (existsSync(join(acp, 'conversations'))) out.push(acp);
  }
  return out;
}

function readActiveAccountIdentity() {
  for (const acpDir of discoverAcpDirs()) {
    const tokFile = join(acpDir, 'antigravity-oauth-token');
    if (!existsSync(tokFile)) continue;
    try {
      const parsed = JSON.parse(readFileSync(tokFile, 'utf8'));
      const email = typeof parsed?.id_token_email === 'string' ? parsed.id_token_email.trim() : '';
      if (email) {
        return {
          email,
          identity: createHash('sha256').update(email).digest('hex'),
          label: maskAccountEmail(email),
        };
      }
    } catch {}
  }
  return { email: null, identity: null, label: null };
}

function statSignature(filePath) {
  let m1 = 0, s1 = 0, m2 = 0, s2 = 0;
  try { const a = statSync(filePath); m1 = a.mtimeMs; s1 = a.size; } catch {}
  try { const b = statSync(`${filePath}-wal`); m2 = b.mtimeMs; s2 = b.size; } catch {}
  return `${m1}:${s1}:${m2}:${s2}`;
}

function attachEstimatedCost(speed) {
  if (!speed || typeof speed !== 'object' || speed.estimatedCost) return speed;
  const toCostBuckets = list => list.map(m => ({
    model: m.model,
    uncached: m.uncachedTokens ?? 0,
    cacheRead: m.cachedTokens ?? 0,
    cacheWrite: m.cacheWriteTokens ?? 0,
    output: m.outputTokens ?? 0,
    requests: m.requests ?? 0,
  }));
  try {
    const hasBreakdown = Array.isArray(speed.modelBreakdown) && speed.modelBreakdown.length > 0;
    const est = hasBreakdown
      ? estimateModelsCost(toCostBuckets(speed.modelBreakdown), { date: speed.lastActiveAt || undefined })
      : (speed.model && speed.tokens ? estimateModelsCost({
          [speed.model]: {
            uncached: speed.tokens.uncachedTokens ?? speed.counts?.input ?? 0,
            cacheRead: speed.tokens.cachedTokens ?? speed.counts?.cacheRead ?? 0,
            cacheWrite: speed.tokens.cacheWriteTokens ?? speed.counts?.cacheWrite ?? 0,
            output: speed.tokens.outputTokens ?? speed.counts?.output ?? 0,
            requests: speed.tokens.measuredRequests ?? speed.requests ?? 0,
          },
        }, { date: speed.lastActiveAt || undefined }) : null);
    if (est?.hasPriced) return { ...speed, estimatedCost: est };
  } catch {}
  return speed;
}

const KNOWN_HANDOFF_MODELS = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (XHigh)', tag: 'Gemini' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', tag: 'Gemini' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (High)', tag: 'Gemini' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (High)', tag: 'Gemini' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon (High)', tag: 'Gemini' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tag: 'Claude' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tag: 'Claude' },
];

class T3TrajectoryStore {
  constructor() {
    this.convCache = new Map();
    this.transcriptReaders = new Map();
    this.savedSessionsMem = new Map();
    this.savedSessionSigs = new Map();
    this.quotaGroups = [];
    this.quotaUpdatedAt = null;
    this.quotaFetchedMs = 0;
    this.quotaPending = null;
    this.accountInfo = readActiveAccountIdentity();
    this.accountCheckMs = Date.now();
    this.quotaSnapshots = new QuotaSnapshotStore({ directory: T3_PULSE_DATA, owns: () => true });

    const firstAcp = discoverAcpDirs()[0];
    this.insightsScanner = firstAcp
      ? new InsightsScanner({
          brainRoot: join(firstAcp, 'brain'),
          cacheDir: join(T3_PULSE_DATA, 'insights-cache-v1'),
        })
      : null;

    this.loadPersistedQuotas();

    const storeShim = {
      identity: this.accountInfo.identity,
      epoch: 1,
      usagePersistenceError: false,
      setUsagePersistenceError: () => {},
      sessions: new Map(),
      listConversations: async () => this.listConversationEntries(),
      client: {
        discover: async () => ({ pid: process.pid, port: QUOTA_BRIDGE_PORT, csrf: 'local' }),
        listConversations: async () => this.listAllLocalConversations(),
        trajectory: async id => this.readAgyConversationById(id),
      },
    };
    this.storeShim = storeShim;
    this.usage = new DesktopUsage(storeShim, new UsageLedger(join(T3_PULSE_DATA, 'usage-v1')), {
      host: 'app',
      owns: () => true,
      discoverLocal: async () => {
        const all = this.listAllLocalConversations();
        const conversations = Object.entries(all).map(([id, s]) => ({
          id,
          hasDb: true,
          modifiedAtMs: Date.parse(s.lastModifiedTime),
          signature: s.lastModifiedTime,
        }));
        return { conversations, errors: 0 };
      },
    });
  }

  refreshAccountIdentity() {
    if (Date.now() - this.accountCheckMs < 30_000) return;
    this.accountCheckMs = Date.now();
    const next = readActiveAccountIdentity();
    if (next.identity !== this.accountInfo.identity) {
      this.accountInfo = next;
      this.storeShim.identity = next.identity;
      this.storeShim.epoch++;
    }
  }

  loadPersistedQuotas() {
    try {
      if (existsSync(QUOTA_GROUPS_CACHE_FILE)) {
        const parsed = JSON.parse(readFileSync(QUOTA_GROUPS_CACHE_FILE, 'utf8'));
        if (Array.isArray(parsed?.groups) && parsed.groups.length) {
          this.quotaGroups = parsed.groups;
          this.quotaUpdatedAt = parsed.quotaUpdatedAt || parsed.savedAt || new Date().toISOString();
          return;
        }
      }
      if (existsSync(QUOTA_BRIDGE_CACHE_FILE)) {
        const bridge = JSON.parse(readFileSync(QUOTA_BRIDGE_CACHE_FILE, 'utf8'));
        if (Array.isArray(bridge?.accounts) && bridge.accounts.length) {
          const groups = bridge.accounts.map(acc => {
            const isClaude = /claude|gpt|3p/i.test(String(acc.id || ''));
            const fam = isClaude ? 'claude' : 'gemini';
            return {
              displayName: isClaude ? 'Claude and GPT models' : 'Gemini Models',
              buckets: (acc.windows || [])
                .filter(w => w.kind === 'session' || w.kind === 'weekly')
                .map(w => ({
                  bucketId: `${fam}-${w.kind === 'session' ? '5h' : 'weekly'}`,
                  window: w.kind === 'session' ? '5h' : 'weekly',
                  remainingFraction: Math.max(0, Math.min(1, (100 - Number(w.usedPercent || 0)) / 100)),
                  ...(w.resetsAt ? { resetTime: w.resetsAt } : {}),
                })),
            };
          });
          this.quotaGroups = quotaMetrics({ groups });
          this.quotaUpdatedAt = bridge.savedAt || new Date().toISOString();
        }
      }
    } catch {}
  }

  persistQuotas() {
    if (!this.quotaGroups.length) return;
    atomicWriteJson(QUOTA_GROUPS_CACHE_FILE, {
      version: 1,
      savedAt: new Date().toISOString(),
      quotaUpdatedAt: this.quotaUpdatedAt,
      groups: this.quotaGroups,
    });
    if (this.accountInfo.identity && this.quotaSnapshots) {
      void this.quotaSnapshots.save(this.accountInfo.identity, {
        label: this.accountInfo.label,
        groups: this.quotaGroups,
        accountCredits: null,
        quotaUpdatedAt: this.quotaUpdatedAt || new Date().toISOString(),
      }).catch(() => {});
    }
  }

  sessionFilePath(threadUuid) {
    return join(SESSIONS_CACHE_DIR, `${threadUuid.toLowerCase()}.json`);
  }

  loadPersistedSession(threadUuid) {
    if (!GUID_RE.test(threadUuid || '')) return null;
    const key = threadUuid.toLowerCase();
    if (this.savedSessionsMem.has(key)) return this.savedSessionsMem.get(key);
    const fp = this.sessionFilePath(key);
    if (!existsSync(fp)) return null;
    try {
      const parsed = JSON.parse(readFileSync(fp, 'utf8'));
      if (parsed?.version === 1 && parsed?.speed && typeof parsed.speed === 'object') {
        parsed.speed = attachEstimatedCost(parsed.speed);
        this.savedSessionsMem.set(key, parsed);
        return parsed;
      }
    } catch {}
    return null;
  }

  persistSession(threadUuid, agyConvId, speed) {
    if (!GUID_RE.test(threadUuid || '') || !speed || typeof speed !== 'object') return;
    const key = threadUuid.toLowerCase();
    const sig = JSON.stringify([
      speed.steps,
      speed.rounds,
      speed.requests,
      speed.measuredRequests,
      speed.tokens?.totalTokens,
      speed.context?.usedTokens,
      speed.context?.maxTokens,
      speed.transcriptStats?.matchedSteps,
      Boolean(speed.contextComposition),
      speed.estimatedCost?.totalUsd ?? null,
    ]);
    if (this.savedSessionSigs.get(key) === sig) return;
    this.savedSessionSigs.set(key, sig);

    const savedAt = new Date().toISOString();
    const record = {
      version: 1,
      savedAt,
      threadUuid: key,
      agyConvId: agyConvId || null,
      speed: { ...speed, conversationId: key },
    };
    this.savedSessionsMem.set(key, record);
    atomicWriteJson(this.sessionFilePath(key), record);
  }

  getTranscriptReader(acpDir) {
    let r = this.transcriptReaders.get(acpDir);
    if (!r) {
      r = new TranscriptReader({ root: join(acpDir, 'brain') });
      this.transcriptReaders.set(acpDir, r);
    }
    return r;
  }

  findConversationDb(agyConvId) {
    if (!GUID_RE.test(agyConvId || '')) return null;
    const lower = agyConvId.toLowerCase();
    for (const acpDir of discoverAcpDirs()) {
      const dbPath = join(acpDir, 'conversations', `${lower}.db`);
      if (existsSync(dbPath)) return { acpDir, dbPath, id: lower };
    }
    return null;
  }

  listAllLocalConversations() {
    const summaries = {};
    for (const acpDir of discoverAcpDirs()) {
      const convDir = join(acpDir, 'conversations');
      let files = [];
      try { files = readdirSync(convDir); } catch { continue; }
      for (const fn of files) {
        if (!fn.endsWith('.db')) continue;
        const id = fn.slice(0, -3).toLowerCase();
        if (!GUID_RE.test(id)) continue;
        try {
          const st = statSync(join(convDir, fn));
          summaries[id] = {
            lastModifiedTime: new Date(st.mtimeMs).toISOString(),
            status: 'CORTEX_TRAJECTORY_STATUS_IDLE',
          };
        } catch {}
      }
    }
    return summaries;
  }

  listConversationEntries() {
    const all = this.listAllLocalConversations();
    return Object.entries(all)
      .map(([id, info]) => ({
        id,
        title: id.slice(0, 8),
        modifiedAt: info.lastModifiedTime,
        lastModifiedTime: info.lastModifiedTime,
        status: info.status,
      }))
      .sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  }

  readAgyConversationById(agyConvId, isRunning = false) {
    const found = this.findConversationDb(agyConvId);
    if (!found) return null;
    const { acpDir, dbPath, id } = found;
    const sig = statSignature(dbPath);
    let entry = this.convCache.get(dbPath);

    if (!entry || entry.sig !== sig) {
      const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout = 150');
        const maxStepRow = db.prepare('SELECT MAX(rowid) AS m FROM steps').get();
        const maxGenRow = db.prepare('SELECT MAX(rowid) AS m FROM gen_metadata').get();
        const maxStep = Number(maxStepRow?.m || 0);
        const maxGen = Number(maxGenRow?.m || 0);

        if (!entry || maxStep < entry.lastStepRow || maxGen < entry.lastGenRow) {
          entry = { lastStepRow: 0, lastGenRow: 0, steps: [], genMap: new Map(), lastMaxCtx: 0, sig: '' };
        }

        const stepFrom = Math.max(0, entry.lastStepRow - 8);
        const stepRows = db
          .prepare('SELECT rowid, idx, step_type, status, metadata FROM steps WHERE rowid >= ? ORDER BY idx ASC')
          .all(stepFrom);
        for (const r of stepRows) {
          const rid = Number(r.rowid);
          if (rid > entry.lastStepRow) entry.lastStepRow = rid;
          const idx = Number(r.idx);
          entry.steps[idx] = decodeStepRow(Number(r.step_type), Number(r.status), r.metadata);
        }

        const genFrom = Math.max(0, entry.lastGenRow - 4);
        const genRows = db
          .prepare('SELECT rowid, idx, data FROM gen_metadata WHERE rowid >= ? ORDER BY idx ASC')
          .all(genFrom);
        for (const r of genRows) {
          const rid = Number(r.rowid);
          if (rid > entry.lastGenRow) entry.lastGenRow = rid;
          const gIdx = Number(r.idx ?? rid);
          const g = decodeGeneratorRow(r.data);
          if (g) {
            const cwm = g.chatModel?.chatStartMetadata?.contextWindowMetadata;
            if (cwm?.maxContextTokens > 0) {
              entry.lastMaxCtx = cwm.maxContextTokens;
            } else if (cwm && !cwm.maxContextTokens && entry.lastMaxCtx > 0) {
              cwm.maxContextTokens = entry.lastMaxCtx;
            }
            if (!g.chatModel?.chatStartMetadata?.createdAt && Array.isArray(g.stepIndices)) {
              for (const si of g.stepIndices) {
                const stCreated = entry.steps[si]?.metadata?.createdAt;
                if (stCreated) {
                  g.chatModel.chatStartMetadata = {
                    ...(g.chatModel.chatStartMetadata || {}),
                    createdAt: stCreated,
                  };
                  break;
                }
              }
            }
            entry.genMap.set(gIdx, g);
          }
        }

        entry.generators = [...entry.genMap.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, val]) => val);
        entry.sig = sig;
        this.convCache.set(dbPath, entry);
      } finally {
        db.close();
      }
    }

    const denseSteps = [];
    for (let i = 0; i < entry.steps.length; i++) {
      denseSteps.push(entry.steps[i] || { type: 'CORTEX_STEP_TYPE_OTHER', status: 'CORTEX_STEP_STATUS_DONE', metadata: {} });
    }

    const status = isRunning ? 'CORTEX_TRAJECTORY_STATUS_RUNNING' : 'CORTEX_TRAJECTORY_STATUS_IDLE';
    return {
      acpDir,
      id,
      status,
      numTotalGeneratorMetadata: entry.generators.length,
      summary: {
        stepCount: denseSteps.length,
        status,
        lastModifiedTime: new Date().toISOString(),
      },
      trajectory: {
        steps: denseSteps,
        generatorMetadata: entry.generators,
      },
    };
  }

  resolveThreadFromT3Db(threadUuid) {
    if (!GUID_RE.test(threadUuid || '') || !existsSync(T3_STATE_DB)) return null;
    const lowerUuid = threadUuid.toLowerCase();
    const db = new DatabaseSync(T3_STATE_DB, { open: true, readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 150');
      let threadRow = db
        .prepare(
          'SELECT thread_id, project_id, title, default_provider, provider_instance_id, created_at, updated_at, payload_json ' +
          'FROM orchestration_v2_projection_threads WHERE thread_id = ?'
        )
        .get(lowerUuid);
      if (!threadRow) {
        threadRow = db
          .prepare(
            'SELECT thread_id, project_id, title, default_provider, provider_instance_id, created_at, updated_at, payload_json ' +
            'FROM orchestration_v2_projection_threads WHERE thread_id LIKE ? LIMIT 1'
          )
          .get(`%:${lowerUuid}`);
      }
      if (!threadRow) return null;

      const fullThreadId = String(threadRow.thread_id);
      let model = '';
      let workspaceRoot = '';
      let branch = '';
      try {
        const pj = JSON.parse(threadRow.payload_json || '{}');
        model = String(pj?.modelSelection?.model || '');
        branch = String(pj?.branch || '');
      } catch {}

      if (threadRow.project_id) {
        try {
          const proj = db
            .prepare('SELECT workspace_root, title FROM projection_projects WHERE project_id = ?')
            .get(threadRow.project_id);
          if (proj?.workspace_root) workspaceRoot = String(proj.workspace_root);
        } catch {}
      }

      const turns = db
        .prepare(
          'SELECT provider_turn_id, started_at, completed_at, status, payload_json ' +
          'FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? ORDER BY ordinal ASC'
        )
        .all(fullThreadId);

      const isRunning = Boolean(turns.length && turns[turns.length - 1].completed_at === null);
      let agyConvId = null;
      for (let i = turns.length - 1; i >= 0; i--) {
        const raw = decodeURIComponent(String(turns[i].provider_turn_id || ''));
        if (raw.includes('antigravity:')) {
          const m = raw.match(EXTRACT_UUID_RE);
          if (m) {
            agyConvId = m[0].toLowerCase();
            break;
          }
        }
      }
      return {
        threadUuid: lowerUuid,
        fullThreadId,
        projectId: threadRow.project_id || null,
        title: String(threadRow.title || ''),
        workspaceRoot,
        branch,
        provider: String(threadRow.provider_instance_id || threadRow.default_provider || ''),
        model,
        isRunning,
        turns,
        agyConvId,
      };
    } finally {
      db.close();
    }
  }

  listRunningT3Sessions() {
    if (!existsSync(T3_STATE_DB)) return [];
    const now = Date.now();
    const db = new DatabaseSync(T3_STATE_DB, { open: true, readOnly: true });
    let rows = [];
    let pendingReqs = [];
    let subRows = [];
    try {
      db.exec('PRAGMA busy_timeout = 150');
      rows = db.prepare(`
        SELECT t.thread_id, t.title, t.default_provider, t.provider_instance_id, t.created_at, t.updated_at, t.payload_json,
               pt.provider_turn_id, pt.started_at
        FROM orchestration_v2_projection_provider_turns pt
        JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
        WHERE pt.completed_at IS NULL AND t.deleted_at IS NULL AND t.archived_at IS NULL
        ORDER BY pt.started_at DESC
        LIMIT 16
      `).all();

      try {
        pendingReqs = db.prepare(`
          SELECT thread_id, kind, status, created_at, payload_json
          FROM orchestration_v2_projection_runtime_requests
          WHERE resolved_at IS NULL
        `).all();
      } catch {}

      try {
        subRows = db.prepare(`
          SELECT subagent_id, thread_id, child_thread_id, status, started_at, completed_at, payload_json
          FROM orchestration_v2_projection_subagents
          WHERE completed_at IS NULL OR started_at >= ?
        `).all(new Date(now - 3600_000).toISOString());
      } catch {}
    } finally {
      db.close();
    }

    const reqByThread = new Map();
    for (const req of pendingReqs) {
      const tid = String(req.thread_id || '').toLowerCase();
      if (!tid || reqByThread.has(tid)) continue;
      let detail = '';
      try {
        const p = JSON.parse(req.payload_json || '{}');
        detail = String(p?.question || p?.questions?.[0]?.question || p?.command || p?.summary || '').trim().slice(0, 96);
      } catch {}
      reqByThread.set(tid, {
        kind: /question|ask/i.test(String(req.kind || '')) ? 'question' : 'approval',
        detail,
        since: req.created_at || null,
      });
    }

    const subsByThread = new Map();
    for (const s of subRows) {
      const parentTid = String(s.thread_id || '').toLowerCase();
      if (!parentTid) continue;
      let title = 'Subagent';
      let role = 'worker';
      try {
        const p = JSON.parse(s.payload_json || '{}');
        if (p?.role || p?.title) title = String(p.role || p.title).slice(0, 64);
        if (p?.typeName) role = String(p.typeName).slice(0, 24);
      } catch {}
      const list = subsByThread.get(parentTid) || [];
      list.push({
        id: String(s.child_thread_id || s.subagent_id || ''),
        title,
        role,
        running: s.completed_at === null && /run|start|wait|work/i.test(String(s.status || 'running')),
        stepCount: 0,
      });
      subsByThread.set(parentTid, list);
    }

    const seen = new Set();
    const out = [];
    for (const r of rows) {
      const fullTid = String(r.thread_id || '');
      const m = fullTid.match(EXTRACT_UUID_RE);
      if (!m) continue;
      const tid = m[0].toLowerCase();
      if (seen.has(tid)) continue;
      seen.add(tid);

      // Skip subagent threads themselves
      if (fullTid.startsWith('thread:subagent:')) continue;

      let agyConvId = null;
      const decodedTurn = decodeURIComponent(String(r.provider_turn_id || ''));
      if (decodedTurn.includes('antigravity:')) {
        const am = decodedTurn.match(EXTRACT_UUID_RE);
        if (am) agyConvId = am[0].toLowerCase();
      }

      let raw = null;
      let tail = null;
      let cachedSpeed = this.savedSessionsMem.get(tid)?.speed || null;
      if (agyConvId) {
        try {
          raw = this.readAgyConversationById(agyConvId, true);
          if (raw?.trajectory?.steps?.length) {
            const tailSteps = raw.trajectory.steps.slice(-24).map(st =>
              st?.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && st?.plannerResponse?.response === 'ok'
                ? { ...st, plannerResponse: { ...st.plannerResponse, response: '' } }
                : st
            );
            tail = extractLiveActivity(tailSteps);
          }
        } catch {}
      }

      const blocker = reqByThread.get(fullTid.toLowerCase()) || reqByThread.get(tid) || tail?.waitingBlocker || null;
      const subs = subsByThread.get(fullTid.toLowerCase()) || subsByThread.get(tid) || [];
      const runningSubs = subs.filter(item => item.running);
      const startedMs = Date.parse(r.started_at || r.updated_at || r.created_at || '');
      const durationSec = Number.isFinite(startedMs) ? Math.max(0, Math.floor((now - startedMs) / 1000)) : null;

      const tpsRaw = cachedSpeed?.latestTps ?? cachedSpeed?.tps ?? null;
      const tps = typeof tpsRaw === 'number' && Number.isFinite(tpsRaw) && tpsRaw > 0 ? Number(tpsRaw.toFixed(1)) : null;
      const ctxFrac = cachedSpeed?.context?.usedFraction;
      const contextPercent = typeof ctxFrac === 'number' && Number.isFinite(ctxFrac)
        ? Math.min(100, Math.round(ctxFrac * 100))
        : null;

      const activity = blocker
        ? { kind: 'waiting', detail: blocker.detail }
        : (tail?.activity || { kind: 'running', detail: '' });

      out.push({
        id: tid,
        title: String(r.title || 'Untitled').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) || 'Untitled',
        startedAt: r.started_at || r.created_at || null,
        modifiedAt: r.updated_at || r.started_at || null,
        durationSec,
        stepCount: raw?.trajectory?.steps?.length || cachedSpeed?.steps || 0,
        tps,
        contextPercent,
        activity,
        stepProgress: tail?.stepProgress || null,
        waitingBlocker: blocker,
        backgroundProcesses: Array.isArray(tail?.backgroundProcesses) ? tail.backgroundProcesses : [],
        subagentTotal: subs.length,
        subagentRunning: runningSubs.length,
        subagents: subs.slice(0, 8),
      });
      if (out.length >= 12) break;
    }
    return out;
  }

  buildFallbackSpeedFromT3Turns(threadInfo) {
    const turns = threadInfo.turns || [];
    if (!turns.length) return null;
    let totalIn = 0, totalCached = 0, totalOut = 0, measured = 0;
    const recentTps = [];
    let latestTps = null, streamSecSum = 0, streamTokSum = 0;

    for (const t of turns) {
      let d;
      try { d = JSON.parse(t.payload_json || '{}'); } catch { continue; }
      const tu = d?.turnTokenUsage;
      if (!tu || tu.usageStatus !== 'complete') continue;
      const inp = Number(tu.inputTokens || 0);
      const cached = Math.min(inp, Number(tu.cachedInputTokens || 0));
      const out = Number(tu.outputTokens || 0);
      if (inp + out <= 0) continue;
      measured++;
      totalIn += inp;
      totalCached += cached;
      totalOut += out;
      if (t.started_at && t.completed_at && out >= 20) {
        const dur = (Date.parse(t.completed_at) - Date.parse(t.started_at)) / 1000;
        if (dur >= 0.5 && out / dur <= 600) {
          latestTps = out / dur;
          streamSecSum += dur;
          streamTokSum += out;
          recentTps.push(Math.round(latestTps * 10) / 10);
        }
      }
    }
    if (!measured) return null;
    const avgTps = streamSecSum > 0 ? streamTokSum / streamSecSum : latestTps;
    const hitRate = totalIn > 0 ? totalCached / totalIn : null;
    return attachEstimatedCost({
      conversationId: threadInfo.threadUuid,
      status: threadInfo.isRunning ? 'RUNNING' : 'IDLE',
      tps: avgTps,
      latestTps,
      e2eTps: avgTps,
      peakTps: recentTps.length ? Math.max(...recentTps) : latestTps,
      recentTps: recentTps.slice(-16),
      latestRateStatus: latestTps ? 'ok' : 'missing',
      rateBasis: 'all-output',
      rounds: turns.length,
      steps: turns.length,
      requests: measured,
      measuredRequests: measured,
      streamingSeconds: streamSecSum,
      modelSeconds: streamSecSum,
      toolSeconds: 0,
      ttftSeconds: null,
      ttftMedianSeconds: null,
      latestTtftSeconds: null,
      counts: { input: totalIn - totalCached, output: totalOut, responseOutput: totalOut, thinkingOutput: 0, cacheRead: totalCached, cacheWrite: 0 },
      cache: {
        hitRate,
        inputTokens: totalIn,
        cachedTokens: totalCached,
        cacheWriteTokens: 0,
        uncachedTokens: totalIn - totalCached,
        outputTokens: totalOut,
        totalTokens: totalIn + totalOut,
        measuredRequests: measured,
      },
      tokens: {
        inputTokens: totalIn,
        cachedTokens: totalCached,
        cacheWriteTokens: 0,
        uncachedTokens: totalIn - totalCached,
        outputTokens: totalOut,
        totalTokens: totalIn + totalOut,
        measuredRequests: measured,
        inputRequests: measured,
        outputRequests: measured,
        uncachedRequests: measured,
        cachedRequests: measured,
        cacheWriteRequests: measured,
      },
      stepBreakdown: { user: turns.length, planner: measured, tool: 0, compaction: 0, other: 0 },
      model: threadInfo.model || threadInfo.provider || 'Model',
      context: null,
      turns: [],
      totalCompletedTurns: measured,
      complete: true,
    });
  }

  computeSessionSpeed(threadUuid) {
    const key = threadUuid.toLowerCase();
    const persisted = this.loadPersistedSession(key);
    let threadInfo = null;
    try {
      threadInfo = this.resolveThreadFromT3Db(key);
    } catch {}

    let speed = null;
    const agyId = threadInfo?.agyConvId || persisted?.agyConvId || null;

    if (agyId) {
      try {
        const raw = this.readAgyConversationById(agyId, Boolean(threadInfo?.isRunning));
        if (raw && (raw.trajectory.steps.length > 0 || raw.trajectory.generatorMetadata.length > 0)) {
          speed = trajectoryMetrics(raw, null, {});
          if (speed) {
            speed.status = threadInfo?.isRunning ? 'RUNNING' : 'IDLE';
            speed.conversationId = key;
            try {
              const tr = this.getTranscriptReader(raw.acpDir);
              let txStats = tr.request(this.storeShim.identity || LOCAL_SCOPE, raw.id, raw);
              if (
                (!txStats || txStats.status === 'loading' || txStats.matchedSteps === 0) &&
                persisted?.speed?.transcriptStats?.matchedSteps > 0
              ) {
                txStats = persisted.speed.transcriptStats;
              }
              if (txStats) speed.transcriptStats = txStats;
              if (speed.context) {
                const comp = compositionMetrics({
                  context: speed.context,
                  steps: raw.trajectory.steps,
                  generators: raw.trajectory.generatorMetadata,
                  transcript: txStats,
                });
                if (comp) speed.contextComposition = comp;
              }
            } catch {}
            speed = attachEstimatedCost(speed);
            try {
              void Promise.resolve(
                this.usage.ingestLive(this.storeShim.identity || LOCAL_SCOPE, raw.id, raw, { isCurrent: () => true })
              ).catch(() => {});
            } catch {}
            this.persistSession(key, agyId, speed);
          }
        }
      } catch {}
    }

    if (!speed && threadInfo) {
      speed = this.buildFallbackSpeedFromT3Turns(threadInfo);
      if (speed) this.persistSession(key, null, speed);
    }

    if (!speed && persisted?.speed) {
      speed = attachEstimatedCost({
        ...persisted.speed,
        conversationId: key,
        status: threadInfo?.isRunning ? 'RUNNING' : 'IDLE',
        restoredFromHistory: true,
        savedAt: persisted.savedAt || null,
      });
    }

    return speed;
  }

  async getSessionAudit(input = {}) {
    let cid = typeof input?.conversationId === 'string' && GUID_RE.test(input.conversationId)
      ? input.conversationId.toLowerCase()
      : null;
    if (!cid) {
      const running = this.listRunningT3Sessions();
      cid = running[0]?.id || null;
    }
    if (!cid) {
      return {
        version: 1,
        conversationId: null,
        totalSteps: 0,
        totalFiles: 0,
        totalCommands: 0,
        counts: { user: 0, thinking: 0, tools: 0, answer: 0, compactions: 0 },
        truncated: false,
        files: [],
        commands: [],
        steps: [],
      };
    }

    const threadInfo = this.resolveThreadFromT3Db(cid);
    const persisted = this.loadPersistedSession(cid);
    const agyId = threadInfo?.agyConvId || persisted?.agyConvId || (this.findConversationDb(cid) ? cid : null);
    if (!agyId) {
      return {
        version: 1,
        conversationId: cid,
        totalSteps: 0,
        totalFiles: 0,
        totalCommands: 0,
        counts: { user: 0, thinking: 0, tools: 0, answer: 0, compactions: 0 },
        truncated: false,
        files: [],
        commands: [],
        steps: [],
      };
    }

    const raw = this.readAgyConversationById(agyId, Boolean(threadInfo?.isRunning));
    if (raw) {
      const brainRoot = join(raw.acpDir, 'brain');
      const txSteps = await readTranscriptStepEstimates(brainRoot, raw.id).catch(() => null);
      const auditSteps = raw.trajectory.steps.map(st =>
        st?.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'
          ? { ...st, plannerResponse: { ...st.plannerResponse, response: true } }
          : st
      );
      return buildSessionAudit({
        conversationId: cid,
        steps: auditSteps,
        generators: raw.trajectory.generatorMetadata,
        transcriptSteps: txSteps,
      });
    }

    for (const acpDir of discoverAcpDirs()) {
      const fallback = await buildAuditFromTranscript(join(acpDir, 'brain'), agyId).catch(() => null);
      if (fallback) return { ...fallback, conversationId: cid };
    }
    return {
      version: 1,
      conversationId: cid,
      totalSteps: 0,
      totalFiles: 0,
      totalCommands: 0,
      counts: { user: 0, thinking: 0, tools: 0, answer: 0, compactions: 0 },
      truncated: false,
      files: [],
      commands: [],
      steps: [],
    };
  }

  async getHandoffModels(input = {}) {
    const cid = typeof input?.conversationId === 'string' && GUID_RE.test(input.conversationId)
      ? input.conversationId.toLowerCase()
      : null;
    const threadInfo = cid ? this.resolveThreadFromT3Db(cid) : null;
    const currentModelId = threadInfo?.model || KNOWN_HANDOFF_MODELS[0].id;
    const models = [...KNOWN_HANDOFF_MODELS];
    if (currentModelId && !models.some(m => m.id.toLowerCase() === currentModelId.toLowerCase())) {
      models.unshift({ id: currentModelId, label: currentModelId, tag: 'Current' });
    }
    return {
      ok: true,
      models,
      defaultModelId: KNOWN_HANDOFF_MODELS[0].id,
      currentModelId,
    };
  }

  async spawnHandoff(input = {}) {
    const cid = typeof input?.sourceConversationId === 'string' && GUID_RE.test(input.sourceConversationId)
      ? input.sourceConversationId.toLowerCase()
      : null;
    const locale = ['en', 'zh-CN', 'zh-TW'].includes(input?.locale) ? input.locale : 'zh-CN';
    const goal = typeof input?.goal === 'string' ? input.goal.trim() : '';
    const threadInfo = cid ? this.resolveThreadFromT3Db(cid) : null;
    const persisted = cid ? this.loadPersistedSession(cid) : null;
    const agyId = threadInfo?.agyConvId || persisted?.agyConvId || null;

    const taskParts = [];
    if (threadInfo?.workspaceRoot) taskParts.push(threadInfo.workspaceRoot);
    if (threadInfo?.branch) taskParts.push(`(branch: ${threadInfo.branch})`);
    const taskAddress = taskParts.join(' ');

    const prefs = await preferences.snapshot().catch(() => ({}));
    let prompt = buildIncomingHandoffPrompt({
      sourceConversationId: agyId || cid || '',
      goal,
      taskAddress,
      locale,
      useSkill: prefs?.handoffSkill === true,
    });

    if (agyId) {
      const found = this.findConversationDb(agyId);
      if (found) {
        const realTranscript = join(found.acpDir, 'brain', agyId, '.system_generated', 'logs', 'transcript.jsonl');
        prompt = prompt.replace(
          new RegExp(`~/.gemini/antigravity/brain/${agyId}/\\.system_generated/logs/transcript\\.jsonl`, 'gi'),
          realTranscript
        );
      }
    }

    const msg = locale === 'en'
      ? 'Handoff prompt generated for T3 Code — copy and paste it into a new thread.'
      : locale === 'zh-TW'
        ? '已為 T3 Code 生成交接提示詞，請點擊下方複製並貼上到新對話。'
        : '已为 T3 Code 生成交接提示词，请点击下方复制并粘贴到新会话。';

    return {
      ok: false,
      error: msg,
      fallbackPrompt: prompt,
    };
  }

  async getRequestLogs(input = {}) {
    const reqScope = ['session', 'local', 'account'].includes(input?.scope) ? input.scope : 'session';
    const page = Math.max(1, Number.parseInt(input?.page, 10) || 1);
    const pageSize = Math.max(10, Math.min(100, Number.parseInt(input?.pageSize, 10) || 50));
    const model = typeof input?.model === 'string' ? input.model.trim().slice(0, 120) : '';
    const role = ['all', 'main', 'worker'].includes(input?.role) ? input.role : 'all';
    const cid = typeof input?.conversationId === 'string' && GUID_RE.test(input.conversationId)
      ? input.conversationId.toLowerCase()
      : null;

    const identity = this.storeShim.identity || null;
    const accountAvailable = Boolean(identity);
    const normalizeModel = createUsageModelNormalizer();
    const convMap = buildConvLookup(this.listAllLocalConversations(), cid ? [{ id: cid }] : []);
    const convRoles = Object.fromEntries([...convMap.entries()].filter(([, v]) => v?.role).map(([k, v]) => [k, v.role]));

    if (reqScope === 'account' && !identity) {
      return { version: 1, scope: 'account', accountAvailable: false, conversationId: cid, page: 1, pageSize, total: 0, totalPages: 1, models: [], items: [], unreadableFiles: 0 };
    }

    const ledgerTarget = reqScope === 'account' ? identity : 'all';
    let targetAgyId = null;
    if (reqScope === 'session' && cid) {
      const info = this.resolveThreadFromT3Db(cid);
      const persisted = this.loadPersistedSession(cid);
      targetAgyId = info?.agyConvId || persisted?.agyConvId || (this.findConversationDb(cid) ? cid : null);
    }

    if (targetAgyId) {
      const raw = this.readAgyConversationById(targetAgyId, false);
      if (raw) {
        const convHash = convHashFor(targetAgyId);
        const liveRows = usageRecords(raw, targetAgyId, { role: 'main' }).map(r => ({ ...r, convHash }));
        if (liveRows.length) {
          const paged = queryRowsInMemory(liveRows, { model, role, page, pageSize, convMap, normalizeModel });
          return { version: 1, scope: reqScope, accountAvailable, conversationId: cid, ...paged, unreadableFiles: 0 };
        }
      }
    }

    const disk = await this.usage.ledger.queryRequests(ledgerTarget, {
      conversationId: targetAgyId,
      model,
      role,
      page,
      pageSize,
      convRoles,
    });
    if (!disk) {
      return { version: 1, scope: reqScope, accountAvailable, conversationId: cid, page: 1, pageSize, total: 0, totalPages: 1, models: [], items: [], unreadableFiles: 0 };
    }
    return {
      version: 1,
      scope: reqScope,
      accountAvailable,
      conversationId: cid,
      page: disk.page,
      pageSize: disk.pageSize,
      total: disk.total,
      totalPages: disk.totalPages,
      models: disk.models,
      items: disk.rows.map(r => enrichRequestRow(r, { convMap, normalizeModel })),
      unreadableFiles: disk.unreadableFiles || 0,
    };
  }

  warmAllThreads() {
    if (!existsSync(T3_STATE_DB)) return 0;
    let warmed = 0;
    const db = new DatabaseSync(T3_STATE_DB, { open: true, readOnly: true });
    let rows = [];
    try {
      db.exec('PRAGMA busy_timeout = 150');
      rows = db
        .prepare('SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL')
        .all();
    } finally {
      db.close();
    }
    for (const r of rows) {
      const m = String(r.thread_id || '').match(EXTRACT_UUID_RE);
      if (!m) continue;
      try {
        const sp = this.computeSessionSpeed(m[0].toLowerCase());
        if (sp) warmed++;
      } catch {}
    }
    return warmed;
  }

  async fetchQuotas(force = false) {
    const now = Date.now();
    if (!force && this.quotaGroups.length && now - this.quotaFetchedMs < 25_000 && this.quotaFetchedMs > 0) {
      return this.quotaGroups;
    }
    if (!force && this.quotaPending) return this.quotaGroups.length ? this.quotaGroups : this.quotaPending;
    const run = (async () => {
      try {
        const path = force ? '/quotas-pulse?force=1' : '/quotas-pulse';
        const raw = await new Promise((resolve, reject) => {
          const req = httpRequest(
            { hostname: '127.0.0.1', port: QUOTA_BRIDGE_PORT, path, method: 'GET' },
            res => {
              let body = '';
              res.setEncoding('utf8');
              res.on('data', chunk => { body += chunk; });
              res.on('end', () => {
                try {
                  if (res.statusCode !== 200) reject(new Error(`HTTP ${res.statusCode}`));
                  else resolve(JSON.parse(body));
                } catch (e) { reject(e); }
              });
            }
          );
          req.on('error', reject);
          req.setTimeout(22_000, () => req.destroy(new Error('Quota timeout')));
          req.end();
        });
        if (raw && Array.isArray(raw.groups) && raw.groups.length) {
          this.quotaGroups = quotaMetrics(raw);
          this.quotaUpdatedAt = new Date().toISOString();
          this.quotaFetchedMs = Date.now();
          this.persistQuotas();
        }
      } catch {}
      return this.quotaGroups;
    })().finally(() => { this.quotaPending = null; });
    this.quotaPending = run;
    if (!force && this.quotaGroups.length) return this.quotaGroups;
    return run;
  }

  async snapshot(input = {}) {
    this.refreshAccountIdentity();
    const prefs = await preferences.snapshot();
    const quotaFetch = prefs?.quotaFetch !== false;
    const groups = quotaFetch ? await this.fetchQuotas(Boolean(input.force || input.quotaRefresh)) : [];
    const requestedScope = (input.usageScope === 'local' || input.usageScope === 'account')
      ? input.usageScope
      : (prefs?.usageScope || 'local');

    const account = this.accountInfo.identity
      ? {
          id: this.accountInfo.identity.slice(0, 12),
          label: this.accountInfo.label,
          planName: null,
          tierName: null,
          planTag: extractAccountPlanTag(null),
        }
      : null;

    const accountQuotas = quotaFetch && this.quotaSnapshots
      ? await this.quotaSnapshots.list(
          this.accountInfo.identity,
          this.accountInfo.identity && groups.length && this.quotaUpdatedAt
            ? {
                label: this.accountInfo.label,
                planName: null,
                tierName: null,
                planTag: null,
                quotaUpdatedAt: this.quotaUpdatedAt,
                groups,
                accountCredits: null,
              }
            : null
        ).catch(() => [])
      : [];

    const liveTheme = runtimeUi?.rendererTheme || {};
    const theme = (liveTheme.fontFamily || liveTheme.monoFontFamily) ? liveTheme : {};

    if (input.usageOnly === true) {
      const usageSnap = await this.usage.snapshot({
        sync: Boolean(input.usageSync),
        scope: requestedScope,
        groups,
      }).catch(() => null);
      return {
        connection: 'live',
        serverTime: new Date().toISOString(),
        groups,
        account,
        accountQuotas,
        accountCredits: null,
        quotaUpdatedAt: this.quotaUpdatedAt,
        speed: null,
        usage: usageSnap,
        preferences: prefs,
        theme,
        integration: runtimeUi.health,
        update: updater.passiveSummary(),
      };
    }

    const threadId = input.conversationId;
    const speed = threadId && GUID_RE.test(threadId) ? this.computeSessionSpeed(threadId) : null;

    if (input.usageSync === true) {
      void this.usage.sync(true).catch(() => {});
    }
    const usageSnap = await this.usage.snapshot({
      sync: Boolean(input.usageSync),
      scope: requestedScope,
      groups,
    }).catch(() => null);

    const runningSessions = input.includeLiveSessions === true
      ? this.listRunningT3Sessions()
      : [];

    return {
      connection: 'live',
      serverTime: new Date().toISOString(),
      groups,
      account,
      accountQuotas,
      accountCredits: null,
      quotaUpdatedAt: this.quotaUpdatedAt,
      speed,
      runningSessions,
      usage: usageSnap,
      preferences: prefs,
      theme,
      integration: runtimeUi.health,
      update: updater.passiveSummary(),
      source: 'T3 Code Antigravity Pulse',
      ...(input.composerModel ? { composerModel: input.composerModel } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// T3 Code Surface Adapter (Supports Hash & Web Routes, Inline / Footer / Topbar)
// ---------------------------------------------------------------------------

function buildT3SurfaceScript() {
  return `
if (!window.__t3PulseHashHook) {
  window.__t3PulseHashHook = true;
  const notifyRoute = () => window.dispatchEvent(new Event('resize'));
  window.addEventListener('hashchange', notifyRoute);
  window.addEventListener('popstate', notifyRoute);
}
window.__t3PulseNavigateThread = function(cid) {
  if (!cid) return false;
  const lower = String(cid).trim().toLowerCase();
  const rawHash = typeof location.hash === 'string' ? location.hash : '';
  const hm = rawHash.match(/^#\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\//i);
  if (hm) {
    location.hash = '#/' + hm[1] + '/' + lower;
    return true;
  }
  const pm = String(location.pathname || '').match(/^\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\//i);
  if (pm) {
    location.assign('/' + pm[1] + '/' + lower);
    return true;
  }
  return false;
};
window.__agPulseSurface = {
  useSharedComposer: false,
  usageHostLabel: 'T3 Code',
  setMarkup(element, markup) {
    element.innerHTML = markup;
    for (const btn of element.querySelectorAll('button:not([type])')) {
      btn.setAttribute('type', 'button');
    }
  },
  conversationId() {
    const rawHash = typeof location.hash === 'string' && location.hash.startsWith('#/')
      ? location.hash.slice(1).split('?')[0]
      : '';
    const route = rawHash || location.pathname || '';
    const m = route.match(/^\\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\/([^/?#]+)/i);
    if (!m) return null;
    let seg = m[1];
    try { seg = decodeURIComponent(seg); } catch {}
    const uid = seg.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    return uid ? uid[0].toLowerCase() : null;
  },
  conversationState() {
    const id = this.conversationId();
    return { status: id ? 'active' : 'new' };
  },
  findComposers() {
    const visible = el => Boolean(
      el && el.isConnected && !el.closest('[hidden],[inert]') &&
      el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
    );
    const forms = Array.from(document.querySelectorAll('[data-chat-composer-form="true"]')).filter(visible);
    const out = [];
    for (const form of forms) {
      const composerFooter = form.querySelector('[data-chat-composer-footer="true"]');
      const fallbackRow = form.querySelector(':scope > div.relative') || form.firstElementChild;
      const useFooterRow = Boolean(composerFooter && visible(composerFooter) && composerFooter.firstElementChild);
      const row = useFooterRow ? composerFooter : fallbackRow;
      if (!row || !visible(row)) continue;
      const editor = form.querySelector('.composer-tiptap[contenteditable="true"], [contenteditable="true"], textarea') || row;
      const modelLabel = form.querySelector('[data-chat-provider-model-picker-label="true"]');
      const model = (modelLabel && modelLabel.closest('button,[role="button"],[data-slot="select-trigger"]'))
        || form.querySelector('[data-slot="select-trigger"], button[aria-haspopup]')
        || null;
      const branch = useFooterRow ? composerFooter.firstElementChild : (model || row);
      out.push({
        editor,
        model,
        row,
        branch,
        box: form,
        distance: 1,
        kind: 'main',
      });
    }
    return out;
  }
};
`;
}

const preferences = new PreferencesStore();
const collector = new T3TrajectoryStore();
const updater = new T3PulseUpdater({
  pluginDir: PULSE_ROOT,
  dataDir: T3_PULSE_DATA,
  worker: UPDATE_WORKER,
  repo: UPDATE_REPO,
});

const wallpaperStore = WallpaperStore
  ? new WallpaperStore({ dir: dirname(preferences.file || join(T3_PULSE_DATA, 'preferences.json')) })
  : null;
const MAX_WALLPAPER_BODY_BYTES = Math.ceil(MAX_WALLPAPER_BYTES * 4 / 3) + 65536;

const accountManager = AccountManager
  ? new AccountManager({
      dataDir: T3_PULSE_DATA,
      profileDir: T3_ELECTRON_PROFILE,
      quotaSnapshots: collector.quotaSnapshots,
      getLiveActiveQuota: () => {
        if (!collector.accountInfo.identity || !Array.isArray(collector.quotaGroups) || !collector.quotaGroups.length) {
          return null;
        }
        return {
          identityHash: collector.accountInfo.identity,
          planTag: extractAccountPlanTag(null),
          planName: null,
          tierName: null,
          quotaUpdatedAt: collector.quotaUpdatedAt || null,
          groups: collector.quotaGroups,
        };
      },
      refreshActiveQuota: () => collector.fetchQuotas(true),
      owns: () => true,
      relaunch: async () => ({ scheduled: false, reason: 't3-manual-relaunch' }),
    })
  : null;

async function handleAccountRequest(input = {}) {
  const prefs = await preferences.snapshot().catch(() => ({}));
  if (!accountManager || prefs?.accountSwitcher !== true) {
    const action = typeof input?.action === 'string' ? input.action : 'status';
    if (action === 'status') {
      return {
        ok: true,
        enabled: false,
        supported: Boolean(accountManager),
        accounts: [],
        currentAccountId: null,
        restartRequired: false,
        switchIncomplete: false,
        uncollectedLogin: null,
        stashedLogin: null,
        activeLogin: null,
        lastLoginOutcome: null,
        activePick: null,
        lastPickOutcome: null,
      };
    }
    return {
      ok: false,
      code: 'ACCOUNT_SWITCHER_DISABLED',
      error: 'Local manual account switcher is turned off in Settings.',
    };
  }
  return accountManager.request(input);
}

async function handleWallpaperGet(query = {}) {
  if (!wallpaperStore) {
    return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Wallpaper unsupported' }) };
  }
  const item = await wallpaperStore.read();
  if (!item) {
    return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'No custom wallpaper stored' }) };
  }
  return {
    status: 200,
    contentType: item.mime,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': query?.v ? 'private, max-age=31536000, immutable' : 'no-store',
    },
    body: item.buffer,
  };
}

async function handleWallpaperPost(data = {}) {
  if (!wallpaperStore) {
    return { status: 400, body: { ok: false, error: 'Wallpaper store unavailable' } };
  }
  const action = typeof data?.action === 'string' ? data.action : '';
  if (action === 'upload') {
    try {
      const stored = await wallpaperStore.saveFromBase64(data?.dataBase64);
      const current = (await preferences.get().catch(() => ({}))).panelWallpaper || {};
      const saved = await preferences.set({
        panelWallpaper: {
          type: 'custom',
          scrim: current.scrim ?? 68,
          blur: current.blur ?? 4,
          cardOpacity: current.cardOpacity ?? 82,
          rev: stored.rev,
        },
      });
      void runtimeUi.pushPreferences?.(saved);
      return { status: 200, body: { ok: true, mime: stored.mime, bytes: stored.bytes, rev: stored.rev, preferences: saved } };
    } catch (err) {
      return { status: 400, body: { ok: false, error: err?.message || 'Invalid wallpaper upload' } };
    }
  }
  if (action === 'delete') {
    await wallpaperStore.remove();
    const current = (await preferences.get().catch(() => ({}))).panelWallpaper || {};
    const saved = await preferences.set({
      panelWallpaper: {
        type: 'none',
        scrim: current.scrim ?? 68,
        blur: current.blur ?? 4,
        cardOpacity: current.cardOpacity ?? 82,
        rev: 0,
      },
    });
    void runtimeUi.pushPreferences?.(saved);
    return { status: 200, body: { ok: true, preferences: saved } };
  }
  return { status: 400, body: { ok: false, error: 'Invalid wallpaper action' } };
}

function extractCommonJs(filePath, transform = null) {
  let s = readFileSync(filePath, 'utf8');
  if (typeof transform === 'function') s = transform(s);
  const marker = 'module.exports = ';
  const idx = s.indexOf(marker);
  if (idx < 0) throw new Error(`Missing module.exports in ${filePath}`);
  return s.slice(idx + marker.length).trim().replace(/;$/, '');
}

let cachedBundle = '';
let cachedStamp = '';

function getRendererSource() {
  const files = [
    join(PULSE_ROOT, 'compat', 'i18n.cjs'),
    join(PULSE_ROOT, 'compat', 'inline-widget.cjs'),
    join(PULSE_ROOT, 'compat', 'theme.cjs'),
    join(PULSE_ROOT, 'compat', 'host-settings.cjs'),
    join(PULSE_ROOT, 'compat', 'usage-ui.cjs'),
    join(PULSE_ROOT, 'compat', 'update-ui.cjs'),
    join(PULSE_ROOT, 'plugin.json'),
  ];
  const stamp = files
    .map(f => {
      try { const st = statSync(f); return `${st.mtimeMs}:${st.size}`; } catch { return '0'; }
    })
    .join('|');
  if (cachedBundle && stamp === cachedStamp) return cachedBundle;

  const i18nRaw = readFileSync(files[0], 'utf8');
  const widgetRaw = readFileSync(files[1], 'utf8').replace(
    "repoLink.href='https://github.com/wycocoyu/agy-context-dashboard'",
    `repoLink.href=${JSON.stringify(`https://github.com/${UPDATE_REPO}`)}`
  );
  const themeRaw = readFileSync(files[2], 'utf8');
  const pluginVersion = readPluginVersion();
  const updateUiExpr = extractCommonJs(files[5], src =>
    src
      .replaceAll('https://github.com/wycocoyu/agy-context-dashboard/releases/', `https://github.com/${UPDATE_REPO}/releases/`)
      .replace(
        'const newerVer=(a,b)=>{const p=s=>/^(\\d+)\\.(\\d+)\\.(\\d+)$/.exec(String(s||\'\'));const x=p(a),y=p(b);if(!x||!y)return false;for(let i=1;i<=3;i++){const d=Number(x[i])-Number(y[i]);if(d)return d>0;}return false;};',
        'const newerVer=(a,b)=>{const p=s=>/^(\\d+)\\.(\\d+)\\.(\\d+)(?:-t3\\.(\\d+))?$/.exec(String(s||\'\'));const x=p(a),y=p(b);if(!x||!y)return false;for(let i=1;i<=4;i++){const d=Number(x[i]||0)-Number(y[i]||0);if(d)return d>0;}return false;};'
      )
  );

  // Wrap hostSettingsFactory so live-session clicks navigate to T3 Code threads cleanly
  const hostSettingsWrapper = `
  window.__agPulseHostSettingsFactory = (function(origFactory) {
    return function(opts) {
      const ctrl = typeof origFactory === 'function' ? origFactory(opts) : { sync() {}, dispose() {} };
      return {
        ...ctrl,
        openDashboardForConversation(cid) {
          if (typeof window.__t3PulseNavigateThread === 'function' && window.__t3PulseNavigateThread(cid)) {
            return true;
          }
          return typeof ctrl?.openDashboardForConversation === 'function' ? ctrl.openDashboardForConversation(cid) : false;
        },
      };
    };
  })(${extractCommonJs(files[3])});`;

  const extraSource =
    buildT3SurfaceScript() +
    `window.__agPulseVersion=${JSON.stringify(pluginVersion)};` +
    `window.__agPulseUpdateRepo=${JSON.stringify(UPDATE_REPO)};` +
    `window.__agPulsePanelUrl=${JSON.stringify(`http://127.0.0.1:${RUNTIME_STATUS_PORT}/`)};` +
    `window.__agPulseUpdateFactory=(${updateUiExpr});` +
    `window.__agPulseUsageFactory=(${extractCommonJs(files[4])});` +
    hostSettingsWrapper;

  // Generation 5 cleanly supersedes older v4 runtime injections
  cachedBundle = makeRendererSource(i18nRaw, widgetRaw, themeRaw, 't3pulse', 5, extraSource);
  cachedStamp = stamp;
  return cachedBundle;
}

// ---------------------------------------------------------------------------
// Discover T3 Code Electron Main Window Targets (excluding preview tabs)
// ---------------------------------------------------------------------------

async function discoverT3Targets() {
  const portFile = join(T3_ELECTRON_PROFILE, 'DevToolsActivePort');
  const text = await readFile(portFile, 'utf8');
  const port = Number(text.split(/\r?\n/)[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid DevToolsActivePort');
  }
  const targets = await new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path: '/json/list', method: 'GET' }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) reject(new Error(`CDP HTTP ${res.statusCode}`));
          else resolve(JSON.parse(body));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('CDP discovery timeout')));
    req.end();
  });

  if (!Array.isArray(targets)) return [];
  return targets.filter(t => {
    if (t.type !== 'page') return false;
    try {
      const ws = new URL(t.webSocketDebuggerUrl);
      if (ws.protocol !== 'ws:' || ws.hostname !== '127.0.0.1' || Number(ws.port) !== port) return false;
      const u = String(t.url || '');
      const title = String(t.title || '');
      if (u.startsWith('devtools://') || u.startsWith('about:')) return false;
      if (validTarget(t, port)) return true;
      if (u.startsWith('t3code://') || u.startsWith('t3code-dev://') || title.includes('T3 Code')) return true;
      return false;
    } catch {
      return false;
    }
  });
}

const runtimeUi = new RuntimeUi({
  snapshot: input => collector.snapshot(input),
  preferences,
  updater,
  sessionAudit: input => collector.getSessionAudit(input),
  handoffModels: input => collector.getHandoffModels(input),
  handoffSpawn: input => collector.spawnHandoff(input),
  accounts: handleAccountRequest,
  owner: 't3pulse',
  owns: async () => true,
  enabled: async () => true,
  profile: T3_ELECTRON_PROFILE,
  dataDir: T3_PULSE_DATA,
  discover: discoverT3Targets,
  source: getRendererSource(),
  sourceForTarget: getRendererSource,
  targetOrigin: target => {
    try {
      const u = new URL(target.url);
      return u.origin !== 'null' ? u.origin : `${u.protocol}//${u.host}`;
    } catch {
      return 'http://127.0.0.1';
    }
  },
  interval: 2000,
});

// Customize `compact-chat` for T3 Code's `.composer-tiptap` editor
const origEvent = runtimeUi.event.bind(runtimeUi);
runtimeUi.event = async function patchedEvent(connection, message) {
  if (message?.method === 'Runtime.bindingCalled' && message?.params?.name === this.binding) {
    try {
      const parsed = JSON.parse(message.params.payload || '{}');
      if (parsed?.type === 'compact-chat') {
        await connection.command('Runtime.evaluate', {
          expression: `(() => {
            const ed = document.querySelector('[data-chat-composer-form="true"] .composer-tiptap[contenteditable="true"], [data-chat-composer-form="true"] [contenteditable="true"]');
            if (ed) ed.focus();
          })()`,
        });
        await connection.command('Input.insertText', { text: '/compact' });
        await new Promise(r => setTimeout(r, 120));
        await connection.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await connection.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        const resolveExpr = this.rendererGuard(`window.__agPulseRuntimeBridge?.resolve(${Number(parsed.id)},{"ok":true})`);
        await connection.command('Runtime.evaluate', {
          expression: resolveExpr,
          contextId: message.params.executionContextId,
        });
        return;
      }
    } catch {}
  }
  return origEvent(connection, message);
};

// ---------------------------------------------------------------------------
// Local Status + Full Antigravity Pulse v1.0.22 Web Dashboard on 127.0.0.1:3427
// ---------------------------------------------------------------------------

const PANEL_DIR = join(PULSE_ROOT, 'sidecars', 'panel');
const i18nModule = () => {
  const s = readFileSync(join(PULSE_ROOT, 'compat', 'i18n.cjs'), 'utf8');
  return 'export const createI18n=' + s.slice(s.indexOf('module.exports = ') + 'module.exports = '.length);
};
const themeModule = () => {
  const s = readFileSync(join(PULSE_ROOT, 'compat', 'theme.cjs'), 'utf8');
  return 'export const createTheme=' + s.slice(s.indexOf('module.exports = ') + 'module.exports = '.length);
};

const statusServer = createServer(async (req, res) => {
  const host = req.headers.host || `127.0.0.1:${RUNTIME_STATUS_PORT}`;
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
    res.writeHead(403);
    res.end();
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const url = new URL(req.url || '/', `http://${host}`);

  if (url.pathname === '/health') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    let persistedCount = 0;
    try {
      persistedCount = existsSync(SESSIONS_CACHE_DIR)
        ? readdirSync(SESSIONS_CACHE_DIR).filter(f => f.endsWith('.json')).length
        : 0;
    } catch {}
    res.end(JSON.stringify({
      ok: true,
      pluginVersion: BOOT_PLUGIN_VERSION,
      updateRepo: UPDATE_REPO,
      pluginRoot: PULSE_ROOT,
      update: updater.publicState(),
      binding: runtimeUi.binding,
      integration: runtimeUi.health,
      windows: runtimeUi.sessions.size,
      persistedSessions: persistedCount,
      quotaCached: existsSync(QUOTA_GROUPS_CACHE_FILE),
      accountLabel: collector.accountInfo.label,
      devToolsPortPresent: existsSync(join(T3_ELECTRON_PROFILE, 'DevToolsActivePort')),
    }));
    return;
  }

  if (url.pathname === '/api/update') {
    const sameOrigin = req.headers.origin === `http://${host}`;
    if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'GET') {
      res.end(JSON.stringify(updater.publicState()));
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      try {
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2048) throw new Error('Payload too large');
        }
        const data = JSON.parse(body || '{"action":"check"}');
        res.end(JSON.stringify(await updater.request(data)));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: safeUpdateCode(err?.message) }));
      }
      return;
    }
    res.writeHead(405);
    res.end();
    return;
  }

  if (url.pathname === '/api/accounts') {
    const sameOrigin = req.headers.origin === `http://${host}`;
    if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'GET') {
      try { res.end(JSON.stringify(await handleAccountRequest({ action: 'status' }))); }
      catch { res.writeHead(500); res.end(JSON.stringify({ ok: false, error: 'Account service unavailable' })); }
      return;
    }
    if (req.method === 'POST' && sameOrigin && String(req.headers['content-type']).startsWith('application/json')) {
      let body = '';
      try {
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body, 'utf8') > 8192) throw new Error('Payload too large');
        }
        res.end(JSON.stringify(await handleAccountRequest(JSON.parse(body || '{}'))));
      } catch {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'Invalid account request' }));
      }
      return;
    }
    res.writeHead(405);
    res.end();
    return;
  }

  if (url.pathname === '/api/wallpaper') {
    const sameOrigin = req.headers.origin === `http://${host}`;
    if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
    if (req.method === 'GET') {
      try {
        const out = await handleWallpaperGet({ v: url.searchParams.get('v') || '' });
        res.writeHead(out.status, { 'Content-Type': out.contentType, ...(out.headers || {}) });
        res.end(out.body);
      } catch {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Wallpaper unavailable' }));
      }
      return;
    }
    if (req.method === 'POST' && sameOrigin && String(req.headers['content-type']).startsWith('application/json')) {
      let body = '';
      try {
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body, 'utf8') > MAX_WALLPAPER_BODY_BYTES) throw new Error('Wallpaper too large');
        }
        const out = await handleWallpaperPost(JSON.parse(body || '{}'));
        res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out.body));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid wallpaper request' }));
      }
      return;
    }
    res.writeHead(405);
    res.end();
    return;
  }

  if (url.pathname === '/test-snapshot') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const tid = url.searchParams.get('threadId');
      const snap = await collector.snapshot({
        conversationId: tid,
        includeLiveSessions: url.searchParams.get('live') !== '0',
      });
      res.end(JSON.stringify(snap));
    } catch (e) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: String(e?.message || e) }));
    }
    return;
  }

  if (url.pathname === '/api/preferences') {
    const sameOrigin = req.headers.origin === `http://${host}`;
    if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'GET') {
      res.end(JSON.stringify(await preferences.snapshot()));
      return;
    }
    if (req.method === 'POST' && sameOrigin && String(req.headers['content-type']).startsWith('application/json')) {
      let body = '';
      try {
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 4096) throw new Error('Preference payload too large');
        }
        const saved = await preferences.set(JSON.parse(body));
        void runtimeUi.pushPreferences?.(saved);
        res.end(JSON.stringify(saved));
      } catch {
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'Preference could not be saved' }));
      }
      return;
    }
    res.writeHead(405);
    res.end();
    return;
  }

  if (url.pathname === '/api/handoff') {
    const sameOrigin = req.headers.origin === `http://${host}`;
    if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (req.method === 'POST' && sameOrigin) {
      let body = '';
      try {
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 8192) throw new Error('Payload too large');
        }
        const data = JSON.parse(body || '{}');
        res.end(JSON.stringify(await collector.spawnHandoff({
          sourceConversationId: data?.conversationId || null,
          goal: typeof data?.goal === 'string' ? data.goal : '',
          model: typeof data?.model === 'string' ? data.model : '',
          locale: ['en', 'zh-CN', 'zh-TW'].includes(data?.locale) ? data.locale : 'zh-CN',
        })));
      } catch {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'Invalid handoff request' }));
      }
      return;
    }
    res.writeHead(405);
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    res.writeHead(405);
    res.end();
    return;
  }

  if (url.pathname === '/api/metrics') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const scopeParam = url.searchParams.get('usageScope');
      res.end(JSON.stringify(await collector.snapshot({
        conversationId: url.searchParams.get('conversationId'),
        force: url.searchParams.get('force') === '1',
        quotaRefresh: url.searchParams.get('quotaRefresh') === '1',
        includeLiveSessions: url.searchParams.get('includeLiveSessions') === '1',
        usageSync: url.searchParams.get('usageSync') === '1',
        usageOnly: url.searchParams.get('usageOnly') === '1',
        ...(scopeParam === 'local' || scopeParam === 'account' ? { usageScope: scopeParam } : {}),
      })));
    } catch {
      res.writeHead(500);
      res.end('{"error":"数据暂时不可用"}');
    }
    return;
  }

  if (url.pathname === '/api/session-audit') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      res.end(JSON.stringify(await collector.getSessionAudit({
        conversationId: url.searchParams.get('conversationId'),
        force: url.searchParams.get('force') === '1',
      })));
    } catch {
      res.writeHead(500);
      res.end('{"error":"审计数据暂时不可用"}');
    }
    return;
  }

  if (url.pathname === '/api/handoff-models') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      res.end(JSON.stringify(await collector.getHandoffModels({
        conversationId: url.searchParams.get('conversationId') || null,
      })));
    } catch {
      res.writeHead(500);
      res.end('{"ok":false,"models":[]}');
    }
    return;
  }

  if (url.pathname === '/api/request-logs') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      res.end(JSON.stringify(await collector.getRequestLogs({
        scope: url.searchParams.get('scope') || 'session',
        conversationId: url.searchParams.get('conversationId') || null,
        model: url.searchParams.get('model') || '',
        role: url.searchParams.get('role') || 'all',
        page: url.searchParams.get('page'),
        pageSize: url.searchParams.get('pageSize'),
        force: url.searchParams.get('force') === '1',
      })));
    } catch {
      res.writeHead(500);
      res.end('{"error":"请求日志暂时不可用"}');
    }
    return;
  }

  if (url.pathname === '/api/insights') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      if (!collector.insightsScanner) {
        res.end(JSON.stringify({ sessions: [], totals: {} }));
        return;
      }
      const result = await collector.insightsScanner.overview({
        force: url.searchParams.get('force') === '1',
        liveSummaries: collector.listAllLocalConversations(),
        accountCredits: null,
        status: ['all', 'active', 'archived'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'all',
        sort: ['recent', 'tokens', 'context', 'cost'].includes(url.searchParams.get('sort')) ? url.searchParams.get('sort') : 'recent',
        query: (url.searchParams.get('query') || '').slice(0, 80),
        date: /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : '',
      });
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(500);
      res.end('{"error":"洞察数据暂时不可用"}');
    }
    return;
  }

  if (url.pathname === '/api/integration') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(runtimeUi.health));
    return;
  }

  try {
    if (url.pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(panelPageSource());
      return;
    }
    if (url.pathname === '/app.js') {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(panelAppSource());
      return;
    }
    if (url.pathname === '/styles.css') {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.end(readFileSync(join(PANEL_DIR, 'styles.css'), 'utf8'));
      return;
    }
    if (url.pathname === '/format.mjs') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.end(readFileSync(join(PANEL_DIR, 'format.mjs'), 'utf8'));
      return;
    }
    if (url.pathname === '/i18n.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.end(i18nModule());
      return;
    }
    if (url.pathname === '/theme.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.end(themeModule());
      return;
    }
    if (url.pathname === '/theme.css') {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.end(themeCss());
      return;
    }
    if (url.pathname === '/preload.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.end('// T3 Code Pulse standalone panel');
      return;
    }
  } catch {
    res.writeHead(500);
    res.end('Panel asset unavailable');
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end('{"error":"not found"}');
});

function signalBridgeReload() {
  return new Promise(resolveReload => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: QUOTA_BRIDGE_PORT,
        path: '/reload',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': '2' },
      },
      res => {
        res.resume();
        resolveReload(res.statusCode === 200);
      }
    );
    req.on('error', () => resolveReload(false));
    req.setTimeout(1500, () => { req.destroy(); resolveReload(false); });
    req.write('{}');
    req.end();
  });
}

let updateWatchTimer = null;
let passiveUpdateBoot = null;
let passiveUpdateTimer = null;

async function shutdownRuntime({ notifyBridge = false } = {}) {
  clearInterval(updateWatchTimer);
  clearTimeout(passiveUpdateBoot);
  clearInterval(passiveUpdateTimer);
  try { accountManager?.dispose?.(); } catch {}
  if (notifyBridge) {
    await signalBridgeReload().catch(() => false);
  }
  try { await runtimeUi.stop(); } catch {}
  try { statusServer.close(); } catch {}
  process.exit(0);
}

updater.onReload = () => void shutdownRuntime({ notifyBridge: true });

if (CHECK_ONLY) {
  const bundle = getRendererSource();
  if (!bundle || !bundle.includes('window.__agPulseUpdateFactory') || !bundle.includes(UPDATE_REPO)) {
    throw new Error('Renderer source verification failed');
  }
  console.log(JSON.stringify({
    ok: true,
    pluginVersion: BOOT_PLUGIN_VERSION,
    updateRepo: UPDATE_REPO,
    pulseRoot: PULSE_ROOT,
    bundleBytes: bundle.length,
    hasWallpaperStore: Boolean(WallpaperStore),
    hasAccountManager: Boolean(AccountManager),
  }));
  process.exit(0);
}

// Auto-restart cleanly if `antigravity-pulse` or T3 runtime modules update on disk;
// `antigravity-quota-bridge.pyw` supervises and respawns us within ~3 seconds.
updateWatchTimer = setInterval(async () => {
  if (esmVersionStamp() !== BOOT_ESM_STAMP) {
    await shutdownRuntime({ notifyBridge: false });
  }
}, 30_000);
updateWatchTimer.unref?.();

passiveUpdateBoot = setTimeout(() => {
  void updater.checkPassive().catch(() => {});
}, 6_000);
passiveUpdateBoot.unref?.();

passiveUpdateTimer = setInterval(() => {
  void updater.checkPassive().catch(() => {});
}, 5 * 60 * 1000);
passiveUpdateTimer.unref?.();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    void shutdownRuntime({ notifyBridge: false });
  });
}

statusServer.listen(RUNTIME_STATUS_PORT, '127.0.0.1', () => {
  runtimeUi.start();
  setTimeout(() => {
    try { collector.warmAllThreads(); } catch {}
    void collector.usage.sync(false).catch(() => {});
    void collector.fetchQuotas(false).catch(() => {});
  }, 200);
});
