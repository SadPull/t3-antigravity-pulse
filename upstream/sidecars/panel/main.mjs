import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { MetricsStore } from './store.mjs';
import { DesktopUsage, usageRecords, createUsageModelNormalizer } from './usage.mjs';
import { buildConvLookup, convHashFor, enrichRequestRow, queryRowsInMemory, mergeSparseRequestRow } from './request-logs.mjs';
import { SessionAuditService } from './audit.mjs';
import { listHandoffModels, spawnHandoffConversation } from './handoff.mjs';
import { InsightsScanner } from './insights.mjs';
import { trajectoryMetrics } from './metrics.mjs';
import { compositionMetrics } from './composition.mjs';
import { loadSidecarSdk } from './sdk.mjs';
import { RuntimeUi, makeRendererSource } from '../../compat/runtime-ui.mjs';
import { agentExecutables, isRemoteHeadlessHost, platformPaths } from '../../compat/platform.mjs';
import { inspectHostArchive, inspectDesktopLaunch, ensureDesktopLaunchConfig } from '../../compat/launch-config.mjs';
import { PreferencesStore } from '../../compat/preferences.mjs';
import createI18n from '../../compat/i18n.cjs';
import { SidecarOwner } from '../../compat/sidecar-owner.mjs';
import { readHostTheme } from '../../compat/host-theme.mjs';
import { readHostOrchestrator } from '../../compat/host-orchestrator.mjs';
import { panelAppSource,panelPageSource } from './panel-source.mjs';
import { AppUpdater, releaseRuntimeDirectory } from './updater.mjs';
import { WallpaperStore, MAX_WALLPAPER_BYTES } from './wallpaper-store.mjs';
import { extractAccountPlanTag } from './quota-snapshots.mjs';
import { scheduleHostRelaunch } from '../../compat/debug-relaunch.mjs';
import {
  sanitizeRemoteHost,
  resolveRemoteEndpoint,
  fetchRemoteMetrics,
  mergeRemoteMetrics,
  buildRemoteFallbackMetrics,
  validateBridgePort,
  startRemoteBridgeServer,
  createUnreachableTracker,
  normalizeRendererTrajectory,
} from '../../compat/remote-ssh.mjs';

const { isLanguage } = createI18n();
const HERE = dirname(fileURLToPath(import.meta.url));
// The host starts this sidecar in sidecars/panel. Windows holds the process's
// current directory open; release that handle before an update renames sidecars.
try { releaseRuntimeDirectory(join(HERE,'..','..')); } catch {}
const createTheme=createRequire(import.meta.url)('../../compat/theme.cjs');
const themeCss=()=>createTheme().css(':root');
let pluginVersion = '';
try { pluginVersion = JSON.parse(readFileSync(join(HERE, '..', '..', 'plugin.json'), 'utf8').replace(/^\uFEFF/, '')).version || ''; } catch {}
const paths=platformPaths();
const ownership=process.env.ANTIGRAVITY_SIDECAR_WEB_PORT?new SidecarOwner(paths.data):null;
let settingsCache={},settingsAt=-Infinity;
const owns=()=>(!ownership||ownership.owns())&&settingsCache.enabled!==false;
const store = new MetricsStore(undefined,{owns,multiAccountQuotaEnabled:false});
const usage=new DesktopUsage(store,undefined,{host:'app',owns});
const auditService = new SessionAuditService(store.client);
const insightsScanner = new InsightsScanner();
store.onTrajectory=async(scope,id,raw,options={})=>{
  const {isCurrent=()=>true}=options;
  if(isCurrent()!==true)return;
  if((!ownership||await ownership.isOwner())&&isCurrent()===true)return usage.ingestLive(scope,id,raw,{...options,isCurrent});
};
store.onBackgroundResult=(scope,id,file,options)=>usage.ingestDisk(scope,id,file,options);
const preferences=new PreferencesStore();
const wallpaperStore = new WallpaperStore({ dir: dirname(preferences.file || paths.settings) });
const MAX_WALLPAPER_BODY_BYTES = Math.ceil(MAX_WALLPAPER_BYTES * 4 / 3) + 65536;
const handleWallpaperGet = async (query = {}) => {
  const item = await wallpaperStore.read();
  if (!item) return { status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'No custom wallpaper stored' }) };
  return {
    status: 200,
    contentType: item.mime,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': query?.v ? 'private, max-age=31536000, immutable' : 'no-store',
    },
    body: item.buffer,
  };
};
const handleWallpaperPost = async (data = {}) => {
  if (ownership && !await ownership.isOwner()) {
    return { status: 403, body: { ok: false, error: 'Sidecar ownership changed' } };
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
      void integration.pushPreferences?.(saved);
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
    void integration.pushPreferences?.(saved);
    return { status: 200, body: { ok: true, preferences: saved } };
  }
  return { status: 400, body: { ok: false, error: 'Invalid wallpaper action' } };
};
const updater=new AppUpdater({pluginDir:join(HERE,'..','..'),dataDir:paths.data});
const makeDisabledAccountStatus = () => ({
  ok: true,
  enabled: false,
  supported: true,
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
});
let accountManager = null;
let accountManagerLoad = null;
const teardownAccountManager = () => {
  accountManagerLoad = null;
  const active = accountManager;
  accountManager = null;
  active?.dispose();
};
const syncAccountSwitcherState = prefs => {
  const enabled = prefs?.accountSwitcher === true;
  store.setMultiAccountQuotaEnabled?.(enabled);
  if (!enabled && (accountManager || accountManagerLoad)) teardownAccountManager();
  return enabled;
};
const getOrCreateAccountManager = async () => {
  if (accountManager && !accountManager.disposed) return accountManager;
  if (!accountManagerLoad) {
    const load = import('./account-manager.mjs').then(({ AccountManager }) => {
      const mgr = new AccountManager({
        dataDir: paths.data,
        profileDir: paths.profile,
        quotaSnapshots: store.quotaSnapshots,
        isEnabled: () => store.multiAccountQuotaEnabled === true,
        getLiveActiveQuota: () => {
          if (!store.identity || !Array.isArray(store.quota) || !store.quota.length) return null;
          return {
            identityHash: store.identity,
            planTag: extractAccountPlanTag(store.accountCredits),
            planName: store.accountCredits?.planName || null,
            tierName: store.accountCredits?.tierName || null,
            quotaUpdatedAt: store.quotaAt ? new Date(store.quotaAt).toISOString() : null,
            groups: store.quota,
          };
        },
        refreshActiveQuota: () => store.refreshQuota(true),
        owns,
        relaunch: () => relaunchHost('manual'),
      });
      if (accountManagerLoad !== load || store.multiAccountQuotaEnabled !== true) {
        mgr.dispose();
        return null;
      }
      accountManager = mgr;
      return mgr;
    }).finally(() => {
      if (accountManagerLoad === load) accountManagerLoad = null;
    });
    accountManagerLoad = load;
  }
  return accountManagerLoad;
};
const handleAccountRequest = async (input = {}) => {
  if (ownership && !await ownership.isOwner()) {
    return { ok: false, code: 'NOT_OWNER', error: 'Sidecar ownership changed' };
  }
  runtimeSettings();
  const readPrefs = typeof preferences.get === 'function' ? preferences.get() : preferences.snapshot();
  const prefs = await Promise.resolve(readPrefs).catch(() => ({}));
  if (!syncAccountSwitcherState(prefs)) {
    const action = typeof input?.action === 'string' ? input.action : 'status';
    if (action === 'status') return makeDisabledAccountStatus();
    if (action === 'login-cancel') return { ok: true, cancelled: true, status: makeDisabledAccountStatus() };
    return {
      ok: false,
      code: 'ACCOUNT_SWITCHER_DISABLED',
      error: 'Local manual account switcher is turned off in Settings.',
    };
  }
  const mgr = await getOrCreateAccountManager();
  if (!mgr) return makeDisabledAccountStatus();
  return mgr.request(input);
};
let liveComposerModel = null;
const remoteBackoff = createUnreachableTracker();
const metrics = async input => {
  if(ownership&&!await ownership.isOwner())throw Error('Sidecar ownership changed');
  runtimeSettings();
  const [prefs, hostTheme, orchestratorSettings] = await Promise.all([
    preferences.snapshot(),
    readHostTheme({ file: paths.pluginConfig }),
    readHostOrchestrator({ file: paths.pluginConfig }),
  ]);
  syncAccountSwitcherState(prefs);
  const liveTheme=integration.rendererTheme;
  const theme=(liveTheme?.fontFamily||liveTheme?.monoFontFamily)?{...liveTheme,...hostTheme}:hostTheme;
  const update = typeof updater?.passiveSummary==='function' ? updater.passiveSummary() : { available: false, latestVersion: null };
  const quotaFetch = prefs?.quotaFetch !== false;
  if(input?.usageOnly===true){
    if(!store.serverPid&&!store.identity){try{await store.snapshot({conversationId:null,force:false,quotaFetch,selectLatest:false,orchestratorSettings});}catch{}}
    const requestedScope=(input.usageScope==='local'||input.usageScope==='account')?input.usageScope:(prefs?.usageScope||'local');
    const groups=quotaFetch?(store.quota||[]):[];
    return {connection:quotaFetch?(store.quota?'live':'stale'):'live',groups,speed:null,usage:await usage.snapshot({sync:false,scope:requestedScope,groups}),preferences:prefs,theme,orchestratorSettings,integration:integration.health,update};
  }
  const remoteHost = sanitizeRemoteHost(input?.remoteHost);
  if (remoteHost) {
    const settings = runtimeSettings();
    const resolved = resolveRemoteEndpoint(remoteHost, settings);
    if (resolved && (input?.force === true || !remoteBackoff.isCoolingDown(resolved.endpoint.origin))) {
      const remoteRes = await fetchRemoteMetrics(resolved.endpoint, input);
      if (remoteRes.ok) {
        remoteBackoff.markOk(resolved.endpoint.origin);
        let localBase = null;
        if (!Array.isArray(remoteRes.data?.groups) || !remoteRes.data.groups.length) {
          localBase = await store.snapshot({ conversationId: null, force: false, quotaFetch, selectLatest: false, orchestratorSettings }).catch(() => null);
        }
        return mergeRemoteMetrics({
          remoteData: remoteRes.data,
          localBase,
          remoteHost,
          liveComposerModel,
          transport: 'loopback-bridge',
          preferences: prefs,
          theme,
          orchestratorSettings,
          integration: integration.health,
          update,
        });
      }
      remoteBackoff.markFailed(resolved.endpoint.origin);
    }
    if (typeof input?.fetchRemoteTrajectory === 'function' && input?.conversationId) {
      const projected = await input.fetchRemoteTrajectory(input.conversationId).catch(() => null);
      const normalized = normalizeRendererTrajectory(projected, input.conversationId);
      if (normalized) {
        const speed = trajectoryMetrics(normalized, null, { orchestratorSettings });
        if (speed && (speed.requests > 0 || speed.steps > 0 || speed.context)) {
          if (speed.context) {
            const comp = compositionMetrics({
              context: speed.context,
              steps: normalized.trajectory.steps,
              generators: normalized.trajectory.generatorMetadata,
              hostUsage: normalized.hostUsage || null,
            });
            if (comp) speed.contextComposition = comp;
          }
          speed.conversationId = input.conversationId.toLowerCase();
          const localBase = await store.snapshot({ conversationId: null, force: input?.force === true, quotaRefresh: input?.quotaRefresh === true, quotaFetch, selectLatest: false, orchestratorSettings }).catch(() => null);
          return mergeRemoteMetrics({
            remoteData: { connection: 'live', groups: [], speed },
            localBase,
            remoteHost,
            liveComposerModel,
            transport: 'renderer-rpc',
            preferences: prefs,
            theme,
            orchestratorSettings,
            integration: integration.health,
            update,
          });
        }
      }
    }
    const localBase = await store.snapshot({ conversationId: null, force: input?.force === true, quotaRefresh: input?.quotaRefresh === true, quotaFetch, selectLatest: false, orchestratorSettings }).catch(() => null);
    return buildRemoteFallbackMetrics({
      localBase,
      remoteHost,
      reason: resolved ? 'unreachable' : 'unconfigured',
      preferences: prefs,
      theme,
      orchestratorSettings,
      integration: integration.health,
      update,
    });
  }
  const base=await store.snapshot({...input,quotaFetch,orchestratorSettings});if(input?.usageSync===true)void usage.sync(true);
  const requestedScope=(input?.usageScope==='local'||input?.usageScope==='account')?input.usageScope:(prefs?.usageScope||'local');
  return {...base,...(liveComposerModel?{composerModel:liveComposerModel}:{}),usage:await usage.snapshot({sync:input?.usageSync===true,scope:requestedScope,groups:base.groups}),preferences:prefs,theme,orchestratorSettings,integration:integration.health,update};
};
const sessionAudit = async input => {
  if (ownership && !await ownership.isOwner()) throw Error('Sidecar ownership changed');
  runtimeSettings();
  let conversationId = input?.conversationId || null;
  if (!conversationId) {
    const list = await store.listConversations(input?.force === true).catch(() => store.summaries || []);
    conversationId = list[0]?.id || null;
  }
  if (!conversationId) return { version: 1, conversationId: null, totalSteps: 0, totalFiles: 0, totalCommands: 0, counts: { user: 0, thinking: 0, tools: 0, answer: 0, compactions: 0 }, truncated: false, files: [], commands: [], steps: [] };
  return auditService.getAudit(conversationId, { force: input?.force === true });
};
const requestLogs = async input => {
  if (ownership && !await ownership.isOwner()) throw Error('Sidecar ownership changed');
  runtimeSettings();
  const reqScope = ['session', 'local', 'account'].includes(input?.scope) ? input.scope : 'session';
  const page = Math.max(1, Number.parseInt(input?.page, 10) || 1);
  const pageSize = Math.max(10, Math.min(100, Number.parseInt(input?.pageSize, 10) || 50));
  const model = typeof input?.model === 'string' ? input.model.trim().slice(0, 120) : '';
  const role = ['all', 'main', 'worker'].includes(input?.role) ? input.role : 'all';
  let conversationId = typeof input?.conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(input.conversationId) ? input.conversationId.toLowerCase() : null;
  let liveSummaries = store.client.reader?.summaries || null;
  try {
    const list = await store.listConversations(false);
    liveSummaries = store.client.reader?.summaries || liveSummaries;
    if (reqScope === 'session' && !conversationId) conversationId = list[0]?.id?.toLowerCase() || null;
  } catch {}
  if (!store.serverPid && !store.identity) {
    try { await store.snapshot({ conversationId: null, force: false, quotaFetch: false, selectLatest: false }); } catch {}
  }
  const identity = store.identity || null;
  const accountAvailable = Boolean(identity);
  const convMap = buildConvLookup(liveSummaries, conversationId ? [{ id: conversationId }] : []);
  const convRoles = Object.fromEntries([...convMap.entries()].filter(([, v]) => v?.role).map(([k, v]) => [k, v.role]));
  const normalizeModel = createUsageModelNormalizer();
  if (reqScope === 'account' && !identity) {
    return { version: 1, scope: 'account', accountAvailable: false, conversationId, page: 1, pageSize, total: 0, totalPages: 1, models: [], items: [], unreadableFiles: 0 };
  }
  const ledgerTarget = reqScope === 'account' ? identity : 'all';
  const targetCid = reqScope === 'session' ? conversationId : null;
  // Overlay live in-memory trajectory records for the targeted session so fresh
  // timing (duration/TTFT) and thinking/visible splits appear immediately even
  // before historical records are re-ingested on disk.
  let liveRows = [];
  if (targetCid) {
    try {
      const raw = await store.client.trajectory(targetCid, { force: input?.force === true, summaryTtlMs: 3000 });
      const convHash = convHashFor(targetCid);
      const convRole = convMap.get(convHash)?.role || null;
      liveRows = usageRecords(raw, targetCid, { role: convRole }).map(r => ({ ...r, convHash }));
    } catch {}
  }
  if (targetCid && !liveRows.length) {
    const disk = await usage.ledger.queryRequests(ledgerTarget, { conversationId: targetCid, model, role, page, pageSize, convRoles });
    if (!disk) return { version: 1, scope: reqScope, accountAvailable, conversationId, page: 1, pageSize, total: 0, totalPages: 1, models: [], items: [], unreadableFiles: 0 };
    return {
      version: 1, scope: reqScope, accountAvailable, conversationId,
      page: disk.page, pageSize: disk.pageSize, total: disk.total, totalPages: disk.totalPages,
      models: disk.models,
      items: disk.rows.map(r => enrichRequestRow(r, { convMap, normalizeModel })),
      unreadableFiles: disk.unreadableFiles || 0,
    };
  }
  if (targetCid && liveRows.length) {
    const disk = await usage.ledger.queryRequests(ledgerTarget, { conversationId: targetCid, model, role, page, pageSize, convRoles });
    if (!disk || disk.total <= 100) {
      const allDisk = disk && !model && role === 'all' && page === 1 && disk.total <= pageSize
        ? disk
        : await usage.ledger.queryRequests(ledgerTarget, { conversationId: targetCid, model: '', role: 'all', page: 1, pageSize: 100, convRoles });
      const combined = new Map();
      for (const r of allDisk?.rows || []) combined.set(r.id, r);
      for (const r of liveRows) combined.set(r.id, mergeSparseRequestRow(r, combined.get(r.id)));
      const paged = queryRowsInMemory([...combined.values()], { model, role, page, pageSize, convMap, normalizeModel });
      return { version: 1, scope: reqScope, accountAvailable, conversationId, ...paged, unreadableFiles: allDisk?.unreadableFiles || 0 };
    }
    if (liveRows.length >= disk.total) {
      const paged = queryRowsInMemory(liveRows, { model, role, page, pageSize, convMap, normalizeModel });
      return { version: 1, scope: reqScope, accountAvailable, conversationId, ...paged, unreadableFiles: disk.unreadableFiles || 0 };
    }
    const liveById = new Map(liveRows.map(r => [r.id, r]));
    const items = disk.rows.map(r => enrichRequestRow(mergeSparseRequestRow(liveById.get(r.id) || r, r), { convMap, normalizeModel }));
    return { version: 1, scope: reqScope, accountAvailable, conversationId, page: disk.page, pageSize: disk.pageSize, total: disk.total, totalPages: disk.totalPages, models: disk.models, items, unreadableFiles: disk.unreadableFiles || 0 };
  }
  const disk = await usage.ledger.queryRequests(ledgerTarget, { conversationId: null, model, role, page, pageSize, convRoles });
  if (!disk) return { version: 1, scope: reqScope, accountAvailable, conversationId, page: 1, pageSize, total: 0, totalPages: 1, models: [], items: [], unreadableFiles: 0 };
  return {
    version: 1, scope: reqScope, accountAvailable, conversationId,
    page: disk.page, pageSize: disk.pageSize, total: disk.total, totalPages: disk.totalPages,
    models: disk.models,
    items: disk.rows.map(r => enrichRequestRow(r, { convMap, normalizeModel })),
    unreadableFiles: disk.unreadableFiles || 0,
  };
};
const sessionInsights = async input => {
  if (ownership && !await ownership.isOwner()) throw Error('Sidecar ownership changed');
  runtimeSettings();
  let liveSummaries = store.client.reader?.summaries || null;
  try {
    await store.listConversations(input?.force === true);
    liveSummaries = store.client.reader?.summaries || liveSummaries;
  } catch {}
  const prefs = await preferences.snapshot().catch(() => null);
  syncAccountSwitcherState(prefs);
  if (prefs?.quotaFetch !== false && !store.accountCredits) {
    try { await store.refreshQuota(false); } catch {}
  }
  return insightsScanner.overview({
    force: input?.force === true,
    liveSummaries,
    accountCredits: store.accountCredits || null,
    status: ['all', 'active', 'archived'].includes(input?.status) ? input.status : 'all',
    sort: ['recent', 'tokens', 'context', 'cost'].includes(input?.sort) ? input.sort : 'recent',
    query: typeof input?.query === 'string' ? input.query.slice(0, 80) : '',
    date: typeof input?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : '',
  });
};
const usageSource=()=>{const s=readFileSync(join(HERE,'..','..','compat','usage-ui.cjs'),'utf8');return `window.__agPulseUsageFactory=(${s.slice(s.indexOf('module.exports = ')+17).trim().replace(/;$/,'')});`;};
const updateSource=()=>{const s=readFileSync(join(HERE,'..','..','compat','update-ui.cjs'),'utf8');return `window.__agPulseUpdateFactory=(${s.slice(s.indexOf('module.exports = ')+17).trim().replace(/;$/,'')});`;};
const hostI18nSource=()=>{const s=readFileSync(join(HERE,'..','..','compat','host-i18n.cjs'),'utf8');let dict={};try{dict=JSON.parse(readFileSync(join(HERE,'..','..','compat','host-i18n-dict.json'),'utf8').replace(/^\uFEFF/,''));}catch{}return `window.__agPulseHostI18nDict=${JSON.stringify(dict)};window.__agPulseHostI18nFactory=(${s.slice(s.indexOf('module.exports = ')+17).trim().replace(/;$/,'')});`;};
const hostSettingsSource=()=>{const s=readFileSync(join(HERE,'..','..','compat','host-settings.cjs'),'utf8');const panelWebPort=process.env.ANTIGRAVITY_SIDECAR_WEB_PORT;const panelUiToken=process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;const panelBaseUrl=(panelWebPort&&panelUiToken)?`plugin://antigravity-pulse--panel-${encodeURIComponent(panelWebPort)}/?token=${encodeURIComponent(panelUiToken)}`:'';return `window.__agPulseVersion=${JSON.stringify(pluginVersion)};window.__agPulsePanelUrl=${JSON.stringify(panelBaseUrl)};window.__agPulseHostSettingsFactory=(${s.slice(s.indexOf('module.exports = ')+17).trim().replace(/;$/,'')});`;};
const staticFiles = { '/': ['index.html', 'text/html'], '/styles.css': ['styles.css', 'text/css'], '/format.mjs': ['format.mjs', 'text/javascript'] };
const inlineSource=()=>{
  const file=readFileSync(join(HERE,'..','..','compat','inline-widget.cjs'),'utf8');
  const i18n=readFileSync(join(HERE,'..','..','compat','i18n.cjs'),'utf8');
  const theme=readFileSync(join(HERE,'..','..','compat','theme.cjs'),'utf8');
  const extract=s=>s.slice(s.indexOf('module.exports = ')+'module.exports = '.length).trim().replace(/;$/,'');
  return updateSource()+usageSource()+hostI18nSource()+hostSettingsSource()+`window.__agPulseI18nFactory=(${extract(i18n)});window.__agPulseThemeFactory=(${extract(theme)});(${extract(file)})();`;
};
const i18nModule=()=>{const s=readFileSync(join(HERE,'..','..','compat','i18n.cjs'),'utf8');return 'export const createI18n='+s.slice(s.indexOf('module.exports = ')+'module.exports = '.length);};
const themeModule=()=>{const s=readFileSync(join(HERE,'..','..','compat','theme.cjs'),'utf8');return 'export const createTheme='+s.slice(s.indexOf('module.exports = ')+'module.exports = '.length);};
let settingsStatStamp = '';
const statStamp = files => files.map(f => {
  try {
    const st = statSync(f, { bigint: true });
    return `${st.mtimeNs ?? st.mtimeMs}:${st.ctimeNs ?? st.ctimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}).join('|');
const runtimeSettings = () => {
  if(Date.now()-settingsAt<1000)return settingsCache;
  const stamp = statStamp([paths.settings, paths.pluginConfig]);
  if (stamp === settingsStatStamp) { settingsAt = Date.now(); return settingsCache; }
  let settings = {};
  try { settings = JSON.parse(readFileSync(paths.settings,'utf8').replace(/^\uFEFF/,'')); } catch {}
  try { if (JSON.parse(readFileSync(paths.pluginConfig,'utf8').replace(/^\uFEFF/,'')).plugins?.['antigravity-pulse']?.enabled === false) settings.enabled = false; } catch {}
  settingsCache=settings;settingsAt=Date.now();settingsStatStamp=stamp;return settings;
};
let sidecarStartedAt = Date.now();
const AUTO_RELAUNCH_WINDOW_MS = process.platform === 'win32' ? 60000 : 20000;
let autoRelaunchTriggered = false;
let missingPortTicks = 0, lastLaunchRepairAt = 0, cachedLaunch = null;
const resolveHostResources = () => {
  const s = runtimeSettings();
  if (typeof s.appResources === 'string' && s.appResources) return s.appResources;
  try {
    for (const exe of agentExecutables()) {
      const res = dirname(dirname(exe));
      if (existsSync(join(res, 'app.asar'))) return res;
    }
  } catch {}
  return null;
};
const syncLaunchConfig = async (force = false) => {
  const s = runtimeSettings();
  if (!owns() || s.enabled === false || s.inline === false || s.mode === 'legacy' || s.autoConfigureLaunch === false) {
    return inspectDesktopLaunch();
  }
  if (force || !cachedLaunch || Date.now() - lastLaunchRepairAt >= 60000) {
    lastLaunchRepairAt = Date.now();
    cachedLaunch = await ensureDesktopLaunchConfig({
      settingsPath: paths.settings,
      appResources: resolveHostResources(),
    });
  }
  return cachedLaunch;
};
const RENDERER_FILES=[join(HERE,'..','..','compat','i18n.cjs'),join(HERE,'..','..','compat','inline-widget.cjs'),join(HERE,'..','..','compat','theme.cjs'),join(HERE,'..','..','compat','host-settings.cjs')];
const RENDERER_STAT_FILES=[...RENDERER_FILES,join(HERE,'..','..','compat','update-ui.cjs'),join(HERE,'..','..','compat','usage-ui.cjs'),join(HERE,'..','..','compat','host-i18n.cjs'),join(HERE,'..','..','compat','host-i18n-dict.json'),join(HERE,'..','..','plugin.json')];
let cachedSourceStamp='',cachedRendererCode='';
const rendererSource=()=>{
  try{
    const stamp=statStamp(RENDERER_STAT_FILES);
    if(stamp!==cachedSourceStamp||!cachedRendererCode){
      const parts=RENDERER_FILES.map(f=>readFileSync(f,'utf8'));
      cachedRendererCode=makeRendererSource(parts[0],parts[1],parts[2],ownership?.token,ownership?.startedAt,updateSource()+usageSource()+hostI18nSource()+hostSettingsSource());
      cachedSourceStamp=stamp;
    }
  }catch{}
  return cachedRendererCode;
};
const integration = new RuntimeUi({
  // Composer identity is authoritative. Unknown/new inline inputs request quota
  // only; SDK/HTTP panels keep the store's automatic most-recent selection.
  snapshot: input => {
    if (input && Object.hasOwn(input, 'composerModel')) liveComposerModel = input.composerModel || null;
    return metrics({...input,selectLatest:false});
  },
  preferences,
  onPreferencesSaved: saved => { syncAccountSwitcherState(saved); },
  updater,
  sessionAudit,
  handoffModels: input => listHandoffModels({ client: store.client, conversationId: input?.conversationId || null }),
  handoffSpawn: async input => spawnHandoffConversation({ client: store.client, sourceConversationId: input?.sourceConversationId || null, goal: input?.goal || '', model: input?.model || '', locale: input?.locale || 'en', useSkill: (await preferences.get().catch(() => ({}))).handoffSkill === true }),
  accounts: handleAccountRequest,
  owner:ownership?.token,owns:()=>ownership?ownership.isOwner():true,
  source: rendererSource(),
  sourceForTarget: rendererSource,
  dataDir: paths.data,
  enabled: () => { const s = runtimeSettings(); return s.enabled !== false && s.inline !== false && s.mode !== 'legacy'; },
  onTargets: () => { missingPortTicks = 0; },
  diagnoseError: async error => {
    if (error?.code !== 'ENOENT') { missingPortTicks = 0; return null; }
    const hostResources = resolveHostResources();
    if (isRemoteHeadlessHost({ server: store.client?.server, hasLocalHostApp: Boolean(hostResources) })) {
      missingPortTicks = 0;
      return {
        state: 'unavailable',
        reason: 'remote-hub',
        message: 'Running in a remote SSH/WSL hub; the inline composer widget requires a local desktop renderer, while the side panel remains available.',
      };
    }
    missingPortTicks++;
    const host = await inspectHostArchive(hostResources);
    const launch = await syncLaunchConfig();
    if (host.requiresDebugFlag || (missingPortTicks >= 2 && store.serverPid)) {
      const configured = Boolean(launch?.configured);
      const launchHintCmd = process.platform === 'win32' ? 'python manage.py launch' : 'python3 manage.py launch';
      return {
        reason: 'debug-port-disabled',
        ...(host.version ? { hostVersion: host.version } : {}),
        launchConfigured: configured,
        message: configured
          ? `Host started without --remote-debugging-port=0; launch shortcuts are configured—fully quit and reopen Antigravity (or run ${launchHintCmd}).`
          : `Antigravity 2.33+ requires --remote-debugging-port=0 --remote-debugging-address=127.0.0.1 (or ${launchHintCmd}) for the inline widget.`,
      };
    }
    return null;
  },
  onMissingDebugPort: async () => {
    if (autoRelaunchTriggered) return;
    if (Date.now() - sidecarStartedAt > AUTO_RELAUNCH_WINDOW_MS) return;
    if (ownership && !await ownership.isOwner()) return;
    const prefs = await preferences.snapshot();
    if (!prefs || prefs.error || prefs.autoRelaunchDebug === false) return;
    const result = await relaunchHost('auto');
    if (result?.scheduled) autoRelaunchTriggered = true;
  },
});

const relaunchHost = async reason => {
  if (ownership && !await ownership.isOwner()) return { scheduled: false, reason: 'not-owner' };
  return scheduleHostRelaunch({
    dataDir: paths.data,
    appResources: runtimeSettings().appResources,
    reason,
  });
};

if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
  const { SidecarApp, Response } = await loadSidecarSdk();
  if(!await ownership.claim())process.exit(0);
  void preferences.syncBundledHandoffSkill?.().catch(() => {});
  if (!isRemoteHeadlessHost({ server: store.client?.server, hasLocalHostApp: Boolean(resolveHostResources()) })) {
    void syncLaunchConfig(true).catch(() => {});
  }
  const app = new SidecarApp();
  for (const [path, [file, type]] of Object.entries(staticFiles)) app.api(path, () => new Response(path==='/'?panelPageSource():readFileSync(join(HERE, file), 'utf8'), { contentType: type,headers:{'Cache-Control':'no-store'} }), 'GET');
  app.page('/app.js',()=>new Response(panelAppSource(),{contentType:'application/javascript',headers:{'Cache-Control':'no-store'}}));
  app.page('/i18n.js',i18nModule);
  app.page('/theme.js',themeModule);
  app.api('/theme.css',()=>new Response(themeCss(),{contentType:'text/css'}),'GET');
  app.api('/api/metrics', data => metrics({ conversationId: data.conversationId || null, force: data.force === true || data.force === '1', quotaRefresh: data.quotaRefresh === true || data.quotaRefresh === '1', ...(data.contextDetail === true || data.contextDetail === '1' ? { contextDetail: true } : {}), ...(data.includeLiveSessions === true || data.includeLiveSessions === '1' ? { includeLiveSessions: true } : {}), ...(data.usageSync === true || data.usageSync === '1' ? { usageSync: true } : {}), ...(data.usageOnly === true || data.usageOnly === '1' ? { usageOnly: true } : {}), ...(data.usageScope === 'local' || data.usageScope === 'account' ? { usageScope: data.usageScope } : {}) }), 'GET');
  app.api('/api/session-audit', data => sessionAudit({ conversationId: data.conversationId || null, force: data.force === true || data.force === '1' }), 'GET');
  app.api('/api/handoff-models', data => listHandoffModels({ client: store.client, conversationId: data.conversationId || null }), 'GET');
  app.api('/api/handoff', async data => {
    if (ownership && !await ownership.isOwner()) return new Response(JSON.stringify({ ok: false, error: 'Sidecar ownership changed' }), { status: 403, contentType: 'application/json' });
    const useSkill = (await preferences.get().catch(() => ({}))).handoffSkill === true;
    return await spawnHandoffConversation({
      client: store.client,
      sourceConversationId: data?.conversationId || null,
      goal: typeof data?.goal === 'string' ? data.goal : '',
      model: typeof data?.model === 'string' ? data.model : '',
      locale: isLanguage(data?.locale) ? data.locale : 'en',
      useSkill,
    });
  }, 'POST');
  app.api('/api/insights', data => sessionInsights({ force: data.force === true || data.force === '1', status: data.status, sort: data.sort, query: data.query, date: data.date }), 'GET');
  app.api('/api/request-logs', data => requestLogs({ scope: data.scope, conversationId: data.conversationId || null, model: data.model || '', role: data.role || 'all', page: data.page, pageSize: data.pageSize, force: data.force === true || data.force === '1' }), 'GET');
  app.api('/api/integration', () => integration.health, 'GET');
  app.api('/api/preferences',()=>preferences.snapshot(),'GET');
  app.api('/api/preferences',async data=>{try{const saved=await preferences.set(data);syncAccountSwitcherState(saved);void integration.pushPreferences?.(saved);return saved;}catch{return new Response(JSON.stringify({error:'Language preference could not be saved'}),{status:400,contentType:'application/json'});}},'POST');
  app.api('/api/relaunch-debug',async()=>{
    if(ownership&&!await ownership.isOwner())return new Response(JSON.stringify({error:'Sidecar ownership changed'}),{status:403,contentType:'application/json'});
    try{return await relaunchHost('manual');}
    catch{return new Response(JSON.stringify({error:'Relaunch failed'}),{status:500,contentType:'application/json'});}
  },'POST');
  app.api('/api/accounts', () => handleAccountRequest({ action: 'status' }), 'GET');
  app.api('/api/accounts', data => handleAccountRequest(data), 'POST');
  app.api('/api/wallpaper', async data => {
    const out = await handleWallpaperGet(data);
    return new Response(out.body, { status: out.status, contentType: out.contentType, headers: out.headers });
  }, 'GET');
  app.api('/api/wallpaper', async data => {
    const out = await handleWallpaperPost(data);
    return new Response(JSON.stringify(out.body), { status: out.status, contentType: 'application/json' });
  }, 'POST');
  app.run();
  sidecarStartedAt = Date.now();
  integration.start();
  const bridgePort = validateBridgePort(process.env.AG_PULSE_REMOTE_BRIDGE_PORT ?? runtimeSettings().remoteBridgePort);
  const remoteBridge = bridgePort
    ? startRemoteBridgeServer({
        port: bridgePort,
        metrics,
        health: () => ({ ok: true, mode: 'sidecar-bridge', port: bridgePort }),
      })
    : null;
  const passiveUpdateBoot=setTimeout(()=>{if(owns()&&typeof updater?.checkPassive==='function')void updater.checkPassive().catch(()=>{});},4000);passiveUpdateBoot.unref?.();
  const passiveUpdateTimer=setInterval(()=>{if(owns()&&typeof updater?.checkPassive==='function')void updater.checkPassive().catch(()=>{});},5*60*1000);passiveUpdateTimer.unref?.();
  const shutdown=async()=>{
    clearTimeout(passiveUpdateBoot);clearInterval(passiveUpdateTimer);
    try { remoteBridge?.close(); } catch {}
    teardownAccountManager();
    auditService.dispose();insightsScanner.dispose();usage.dispose();store.dispose();
    const exitTimer=setTimeout(()=>process.exit(0),2000);exitTimer.unref();
    await integration.stop();ownership.stop();process.exit(0);
  };
  ownership.watch(shutdown);
  updater.onReload=()=>void shutdown();
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal, () => {
    void shutdown();
  });
} else {
  // A dependency-free local preview uses the same collector and frontend.
  const port = Number(process.env.AG_PULSE_PORT || 17891);
  const server = createServer(async (req, res) => {
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) { res.writeHead(403); res.end(); return; }
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname === '/api/preferences') {
      const sameOrigin=req.headers.origin===`http://${host}`;
      if(req.headers.origin&&!sameOrigin){res.writeHead(403);res.end();return;}
      res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
      if(req.method==='GET'){res.end(JSON.stringify(await preferences.snapshot()));return;}
      if(req.method==='POST'&&sameOrigin&&String(req.headers['content-type']).startsWith('application/json')){
        let body='';
        try {for await(const chunk of req){body+=chunk;if(body.length>4096)throw new Error('Preference payload too large');}
          const saved=await preferences.set(JSON.parse(body));syncAccountSwitcherState(saved);void integration.pushPreferences?.(saved);res.end(JSON.stringify(saved));
        }catch{res.writeHead(400);res.end(JSON.stringify({error:'Language preference could not be saved'}));}
        return;
      }
      res.writeHead(405);res.end();return;
    }
    if (url.pathname === '/api/handoff') {
      const sameOrigin = req.headers.origin === `http://${host}`;
      if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
      res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method === 'POST' && sameOrigin && String(req.headers['content-type']).startsWith('application/json')) {
        let body = '';
        try {
          for await (const chunk of req) { body += chunk; if (body.length > 8192) throw new Error('Payload too large'); }
          const data = JSON.parse(body || '{}');
          const useSkill = (await preferences.get().catch(() => ({}))).handoffSkill === true;
          const result = await spawnHandoffConversation({
            client: store.client,
            sourceConversationId: data?.conversationId || null,
            goal: typeof data?.goal === 'string' ? data.goal : '',
            model: typeof data?.model === 'string' ? data.model : '',
            locale: isLanguage(data?.locale) ? data.locale : 'en',
            useSkill,
          });
          res.end(JSON.stringify(result));
        } catch { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid handoff request' })); }
        return;
      }
      res.writeHead(405); res.end(); return;
    }
    if (url.pathname === '/api/relaunch-debug') {
      const sameOrigin = req.headers.origin === `http://${host}`;
      if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
      res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method === 'POST' && sameOrigin) {
        try { res.end(JSON.stringify(await relaunchHost('manual'))); }
        catch { res.writeHead(500); res.end(JSON.stringify({ error: 'Relaunch failed' })); }
        return;
      }
      res.writeHead(405); res.end(); return;
    }
    if (url.pathname === '/api/accounts') {
      const sameOrigin = req.headers.origin === `http://${host}`;
      if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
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
        } catch { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: 'Invalid account request' })); }
        return;
      }
      res.writeHead(405); res.end(); return;
    }
    if (url.pathname === '/api/wallpaper') {
      const sameOrigin = req.headers.origin === `http://${host}`;
      if (req.headers.origin && !sameOrigin) { res.writeHead(403); res.end(); return; }
      if (req.method === 'GET') {
        const out = await handleWallpaperGet({ v: url.searchParams.get('v') });
        res.writeHead(out.status, { 'Content-Type': out.contentType, ...(out.headers || {}) });
        res.end(out.body);
        return;
      }
      if (req.method === 'POST' && sameOrigin && String(req.headers['content-type']).startsWith('application/json')) {
        let body = '';
        try {
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body, 'utf8') > MAX_WALLPAPER_BODY_BYTES) throw new Error('Payload too large');
          }
          const out = await handleWallpaperPost(JSON.parse(body || '{}'));
          res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(JSON.stringify(out.body));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid wallpaper request' }));
        }
        return;
      }
      res.writeHead(405); res.end(); return;
    }
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (url.pathname === '/api/metrics') {
      if (req.headers.origin && req.headers.origin !== `http://${host}`) { res.writeHead(403); res.end(); return; }
      try { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); const scopeParam = url.searchParams.get('usageScope'); res.end(JSON.stringify(await metrics({ conversationId: url.searchParams.get('conversationId'), force: url.searchParams.get('force') === '1', quotaRefresh: url.searchParams.get('quotaRefresh') === '1', ...(url.searchParams.get('contextDetail') === '1' ? { contextDetail: true } : {}), ...(url.searchParams.get('includeLiveSessions') === '1' ? { includeLiveSessions: true } : {}), ...(url.searchParams.get('usageSync') === '1' ? { usageSync: true } : {}), ...(url.searchParams.get('usageOnly') === '1' ? { usageOnly: true } : {}), ...(scopeParam === 'local' || scopeParam === 'account' ? { usageScope: scopeParam } : {}) }))); }
      catch { res.writeHead(500); res.end('{"error":"数据暂时不可用"}'); }
      return;
    }
    if (url.pathname === '/api/handoff-models') {
      if (req.headers.origin && req.headers.origin !== `http://${host}`) { res.writeHead(403); res.end(); return; }
      try {
        const result = await listHandoffModels({ client: store.client, conversationId: url.searchParams.get('conversationId') || null });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      } catch { res.writeHead(500); res.end(JSON.stringify({ ok: false, models: [] })); }
      return;
    }
    if (url.pathname === '/api/session-audit') {
      if (req.headers.origin && req.headers.origin !== `http://${host}`) { res.writeHead(403); res.end(); return; }
      try {
        const result = await sessionAudit({ conversationId: url.searchParams.get('conversationId'), force: url.searchParams.get('force') === '1' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      } catch (err) {
        const badId = /无效/.test(err?.message || '');
        res.writeHead(badId ? 400 : 500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: badId ? '会话标识无效' : '审计数据暂时不可用' }));
      }
      return;
    }
    if (url.pathname === '/api/insights') {
      if (req.headers.origin && req.headers.origin !== `http://${host}`) { res.writeHead(403); res.end(); return; }
      try {
        const result = await sessionInsights({
          force: url.searchParams.get('force') === '1',
          status: url.searchParams.get('status') || 'all',
          sort: url.searchParams.get('sort') || 'recent',
          query: url.searchParams.get('query') || '',
          date: url.searchParams.get('date') || '',
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      } catch {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '洞察数据暂时不可用' }));
      }
      return;
    }
    if (url.pathname === '/api/request-logs') {
      if (req.headers.origin && req.headers.origin !== `http://${host}`) { res.writeHead(403); res.end(); return; }
      try {
        const result = await requestLogs({
          scope: url.searchParams.get('scope') || 'session',
          conversationId: url.searchParams.get('conversationId') || null,
          model: url.searchParams.get('model') || '',
          role: url.searchParams.get('role') || 'all',
          page: url.searchParams.get('page'),
          pageSize: url.searchParams.get('pageSize'),
          force: url.searchParams.get('force') === '1',
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      } catch {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '请求日志暂时不可用' }));
      }
      return;
    }
    if (url.pathname === '/api/integration') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(integration.health)); return; }
    if (url.pathname === '/preload.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('// Standalone preview: no host bridge.'); return; }
    if(url.pathname==='/i18n.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(i18nModule());return;}
    if(url.pathname==='/theme.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(themeModule());return;}
    if(url.pathname==='/theme.css'){res.writeHead(200,{'Content-Type':'text/css; charset=utf-8'});res.end(themeCss());return;}
    if(url.pathname==='/inline-widget.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(inlineSource());return;}
    if(url.pathname==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(panelAppSource());return;}
    if(url.pathname.startsWith('/toolbar-preview')){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(readFileSync(join(HERE,'toolbar-preview.html')));return;}
    const file = staticFiles[url.pathname];
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': `${file[1]}; charset=utf-8` }); res.end(url.pathname==='/'?panelPageSource():readFileSync(join(HERE, file[0])));
  });
  server.listen(port, '127.0.0.1', () => console.log(`Antigravity Dashboard: http://127.0.0.1:${port}`));
}
