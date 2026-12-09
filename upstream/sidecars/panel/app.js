import { percent, rate, count, smallCount, elapsed, countdown, resetDate, apportionContextCells, adjustCompositionWidths, extractTopContextItems, buildContextReport, compositionDrilldownItems, buildHandoffSkillPrompt } from './format.mjs';
import { createI18n } from './i18n.js';
import { createTheme } from './theme.js';
function initPanel(){
if(!document.querySelector('.widget')||window.__agPulsePanelInstalled)return;
window.__agPulsePanelInstalled=true;
const theme=createTheme();
let themeController=theme.attach(document.documentElement);
window.addEventListener('pagehide',()=>themeController.dispose());
window.addEventListener('pageshow',event=>{if(event.persisted)themeController=theme.attach(document.documentElement);});
const localGet=key=>{try{return localStorage.getItem(key);}catch{return null;}};
const localSet=(key,value)=>{try{localStorage.setItem(key,value);}catch{}};
const language=createI18n(localGet('ag-pulse-language'));
const t=language.t;

const $ = id => document.getElementById(id);
const text=(id,value)=>{const element=$(id);if(element&&element.textContent!==String(value))element.textContent=String(value);};
const hidden=(id,value)=>{const element=$(id);if(element&&element.hidden!==value)element.hidden=value;};
const setAttr=(el,name,value)=>{if(!el)return;if(value===null){if(el.hasAttribute(name))el.removeAttribute(name);}else if(el.getAttribute(name)!==String(value))el.setAttribute(name,String(value));};
const setTip=(el,tip)=>setAttr(el,'title',tip);
const compact=n=>{if(typeof n!=='number'||!Number.isFinite(n))return '—';for(const [base,suffix,nextBase,nextSuffix]of [[1e12,'T',0,''],[1e9,'B',1e12,'T'],[1e6,'M',1e9,'B'],[1e3,'K',1e6,'M']])if(n>=base){const scaled=n/base,rounded=Number(scaled.toFixed(1));return nextBase&&rounded*base>=nextBase?`1${nextSuffix}`:`${rounded}${suffix}`;}return String(n);};
const tokUnit=n=>n===1?'tok':'toks';
const compactDetail=n=>{if(typeof n!=='number'||!Number.isFinite(n))return '—';for(const [base,suffix,nextBase,nextSuffix]of [[1e12,'T',0,''],[1e9,'B',1e12,'T'],[1e6,'M',1e9,'B'],[1e3,'K',1e6,'M']])if(n>=base){const scaled=n/base,rounded=Number(scaled.toFixed(scaled<10?2:1));return nextBase&&rounded*base>=nextBase?`1${nextSuffix}`:`${rounded}${suffix}`;}return String(n);};
const formatUsd=n=>{if(typeof n!=='number'||!Number.isFinite(n)||n<0)return '—';if(n>0&&n<0.01)return '<$0.01';if(n>=100)return `$${n.toFixed(0)}`;return `$${n.toFixed(2)}`;};
const formatReqUsd=n=>{if(typeof n!=='number'||!Number.isFinite(n)||n<0)return '—';if(n===0)return '$0.0000';if(n>=10)return `$${n.toFixed(2)}`;if(n>=1)return `$${n.toFixed(3)}`;return `$${n.toFixed(4)}`;};
const chips = [...document.querySelectorAll('[data-card]')];
const viewTabs = [...document.querySelectorAll('[data-panel-view]')];
let snapshot = null, selectedGroup = null, group = null, autoGroupId = null, lastModelSig = null;
let pending = false, timer = null, countdownTimer = null, pageHidden = false, serverOffset = 0, lastExpiredRefresh = 0;
let panelView='session',selectedCard='speed',cardMotion=null;
const _parseGuid = raw => (typeof raw === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw.trim()) ? raw.trim().toLowerCase() : null);
const _initialUrlParams = (() => {
  try { return new URLSearchParams(window.location.search); }
  catch { return null; }
})();
const _initialInspectParam = _parseGuid(_initialUrlParams?.get('inspect'));
const _initialConvParam = _parseGuid(_initialUrlParams?.get('conversationId'));
const hostNavEnabled = Boolean(_initialUrlParams?.get('hostNav') === '1' && window.parent && window.parent !== window);
let hostConversationId = _initialInspectParam ? null : _initialConvParam;
let inspectedConversationId = _initialInspectParam, inspectedConversationTitle = '', lastContextDetailAt = 0;
let refreshEpoch=0,inFlightRefreshEpoch=-1,inFlightNeedDetail=false,inFlightUsageSync=false,queuedRefresh=false,queuedRefreshForce=false,queuedRefreshUsageSync=false;
let insightsEpoch=0,queuedInsights=false,queuedInsightsForce=false;
let auditEpoch=0,scopeRequestEpoch=0,didInitialUsageSync=false,didSyncUsageScope=false,usageGuideDismissed=false;
const PANEL_COMPOSITION_VIEWS=['pie','bar','list','map'];
const storedPanelCompositionView=localGet('ag-pulse-panel-composition-view');
let compositionView=PANEL_COMPOSITION_VIEWS.includes(storedPanelCompositionView)?storedPanelCompositionView:'pie',trendMode='total',tokenBaseExpanded=false,stepsDrawerOpen=false,swarmRosterFilter='active',quotaBarMode=localGet('ag-pulse-quota-bar-mode')==='used'?'used':'remaining',quotaResetMode=localGet('ag-pulse-quota-reset-mode')==='exact'?'exact':'countdown';
let panelPieReadoutState={summary:null,byId:new Map(),memberToBucket:new Map(),bucketMembers:new Map()};
const expandedDrilldownGroups=new Set(['Rules']);
const expandedDrilldownMore=new Set();
const expandedMcpServers=new Set();
let auditOpen=false,auditTab='files',auditStepFilter='all',auditData=null,auditConvId=null,auditLoading=false,auditError=null,highlightedStepIndex=null;
let requestsEpoch=0,requestsData=null,requestsLoading=false,requestsError=null,requestsScope='session',requestsModel='',requestsRole='all',requestsPage=1,selectedRequestId=null;
const INSIGHTS_SESSIONS_STEP=12;
let insightsData=null,insightsLoading=false,insightsError=null,insightsSearchTimer=null,insightsSessionsLimit=INSIGHTS_SESSIONS_STEP;
let refreshRequest=null,manualRequest=null;
let relaunchBusy=false,relaunchStatusKey='',autoRelaunchState={busy:false,error:false,revision:-1,value:true};
const host = window.sidecar;
if (!host) document.body.classList.add('standalone');
const transportFetch=(url,init)=>(host?.fetch?host.fetch.bind(host):fetch)(url,init);
let usageDashboard=null;
let handoffPref=null,handoffSkillPref=null;
let serverPreferencesState=null,pendingHostPreferences=null,hostBridgeWriteInFlight=0;
const BRIDGE_PANEL_THEMES=['host','tokyo-night','catppuccin','nord','warm-paper','matcha'];
const BRIDGE_WALLPAPER_PRESETS=['aurora','dawn','nebula','paper-grain'];
const BRIDGE_BAR_COLOR_KEYS=['speed','token','quota','context','cacheHit','cacheHitHigh','cacheHitMid','cacheHitLow','cacheHitCold'];
const extractBridgeablePreferences=(raw)=>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  const out={};
  if(language.isLanguage(raw.language))out.language=raw.language;
  if(['minimal','bolt'].includes(raw.speedStyle))out.speedStyle=raw.speedStyle;
  if(['both','auto','compact','weekly'].includes(raw.quotaDisplay))out.quotaDisplay=raw.quotaDisplay;
  if(typeof raw.hostUiLocalization==='boolean')out.hostUiLocalization=raw.hostUiLocalization;
  if(['auto','light','dark'].includes(raw.themeMode))out.themeMode=raw.themeMode;
  if(BRIDGE_PANEL_THEMES.includes(raw.panelTheme))out.panelTheme=raw.panelTheme;
  if(raw.panelWallpaper&&typeof raw.panelWallpaper==='object'&&!Array.isArray(raw.panelWallpaper)){
    const wp=raw.panelWallpaper;
    if(wp.type==='none'||(wp.type==='preset'&&BRIDGE_WALLPAPER_PRESETS.includes(wp.id))){
      out.panelWallpaper={
        type:wp.type,
        ...(wp.type==='preset'?{id:wp.id}:{}),
        ...(typeof wp.scrim==='number'&&Number.isFinite(wp.scrim)?{scrim:wp.scrim}:{}),
        ...(typeof wp.blur==='number'&&Number.isFinite(wp.blur)?{blur:wp.blur}:{}),
        ...(typeof wp.cardOpacity==='number'&&Number.isFinite(wp.cardOpacity)?{cardOpacity:wp.cardOpacity}:{}),
        rev:Number.isSafeInteger(wp.rev)&&wp.rev>=0?wp.rev:0,
      };
    }
  }
  if(raw.barColors&&typeof raw.barColors==='object'&&!Array.isArray(raw.barColors)){
    const colors={};
    for(const k of BRIDGE_BAR_COLOR_KEYS){
      const val=raw.barColors[k];
      if(typeof val==='string'&&/^#[0-9a-fA-F]{6}$/.test(val.trim()))colors[k]=val.trim().toLowerCase();
    }
    out.barColors=colors;
  }
  if(['local','account'].includes(raw.usageScope))out.usageScope=raw.usageScope;
  if(typeof raw.handoff==='boolean')out.handoff=raw.handoff;
  if(typeof raw.handoffSkill==='boolean')out.handoffSkill=raw.handoffSkill;
  if(raw.languageGuideDismissed===true)out.languageGuideDismissed=true;
  if(raw.usageGuideDismissed===true)out.usageGuideDismissed=true;
  return out;
};
const syncUsageGuide=value=>{
  if(value?.usageGuideDismissed===true){
    usageGuideDismissed=true;
    usageDashboard?.syncGuideDismissed();
  }
  if(value&&typeof value==='object'){
    handoffPref?.sync(value);
    handoffSkillPref?.sync(value);
  }
};
let flushPendingHostPreferences=()=>{};
const preferenceRequest=async(input,options={})=>{
  const fromHostBridge=options?.fromHostBridge===true;
  const response=await transportFetch('/api/preferences',input?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{cache:'no-store'});
  if(!response.ok)throw new Error('Preferences unavailable');
  const saved=await response.json();
  if(saved&&typeof saved==='object'&&!saved.error){
    serverPreferencesState=saved;
  }
  syncUsageGuide(saved);
  if(input&&!fromHostBridge&&window.parent&&window.parent!==window){
    try{window.parent.postMessage({type:'ag-pulse-preferences-updated',patch:input,preferences:saved},'*');}catch{}
  }
  if(!input)flushPendingHostPreferences();
  return saved;
};
const connectPreferences=()=>language.connectPreferences({read:()=>preferenceRequest(),write:preferenceRequest,
  cache:value=>localSet('ag-pulse-language',value),changed:()=>{localize();render();renderRequestsView();renderInsightsView();renderAuditSection();updateCountdowns();usageDashboard?.renderIfVisible?.();}});
let languagePicker=null;
let preferences=connectPreferences();
const speedStyle=language.connectSpeedStyle({initial:localGet('ag-pulse-speed-style'),cache:value=>localSet('ag-pulse-speed-style',value),write:preferenceRequest,
  changed:()=>{applySpeedStyle();localize();render();}});
const hostUiLocalization=language.connectHostUiLocalization({initial:localGet('ag-pulse-host-ui-localization')==='true',cache:value=>localSet('ag-pulse-host-ui-localization',value?'true':'false'),write:preferenceRequest,
  changed:()=>{localize();}});
const readBarColorsCache=()=>{try{const raw=localGet('ag-pulse-bar-colors');return raw?JSON.parse(raw):null;}catch{return null;}};
const barColorsPref=language.connectBarColors({initial:readBarColorsCache(),cache:value=>localSet('ag-pulse-bar-colors',JSON.stringify(value)),write:preferenceRequest,
  changed:()=>{themeController?.setBarColors?.(barColorsPref.colors);}});
const themeModePref=language.connectThemeMode({initial:localGet('ag-pulse-theme-mode'),cache:value=>localSet('ag-pulse-theme-mode',value),write:preferenceRequest,
  changed:()=>{themeController?.setThemeMode?.(themeModePref.value);}});
const panelThemePref=language.connectPanelTheme({initial:localGet('ag-pulse-panel-theme'),cache:value=>localSet('ag-pulse-panel-theme',value),write:preferenceRequest,
  changed:()=>{themeController?.setPanelTheme?.(panelThemePref.value);renderAppearancePopover();}});
const readPanelWallpaperCache=()=>{try{const raw=localGet('ag-pulse-panel-wallpaper');return raw?JSON.parse(raw):null;}catch{return null;}};
const panelWallpaperPref=language.connectPanelWallpaper({initial:readPanelWallpaperCache(),cache:value=>localSet('ag-pulse-panel-wallpaper',JSON.stringify(value)),write:preferenceRequest,
  changed:()=>{applyPanelWallpaper();renderAppearancePopover();}});
themeController?.setThemeMode?.(themeModePref.value);
themeController?.setPanelTheme?.(panelThemePref.value);
themeController?.setBarColors?.(barColorsPref.colors);
const usageScope=language.connectUsageScope({initial:localGet('ag-pulse-usage-scope'),cache:value=>localSet('ag-pulse-usage-scope',value),write:preferenceRequest,
  changed:()=>{usageDashboard?.renderIfVisible?.();}});
const storedHandoffPref=localGet('ag-pulse-handoff');
handoffPref=language.connectHandoff({initial:storedHandoffPref==='false'?false:storedHandoffPref==='true'?true:null,cache:value=>localSet('ag-pulse-handoff',value?'true':'false'),write:preferenceRequest,
  changed:()=>{syncHandoffVisibility();}});
const storedHandoffSkillPref=localGet('ag-pulse-handoff-skill');
handoffSkillPref=language.connectHandoffSkill({initial:storedHandoffSkillPref==='false'?false:storedHandoffSkillPref==='true'?true:null,cache:value=>localSet('ag-pulse-handoff-skill',value?'true':'false'),write:preferenceRequest,
  changed:()=>{syncHandoffVisibility();}});
const applyFullPreferencesSnapshot=snap=>{
  if(!snap||typeof snap!=='object'||snap.error)return;
  serverPreferencesState=snap;
  didSyncUsageScope=true;
  syncUsageGuide(snap);
  preferences.sync(snap);
  speedStyle.sync(snap);
  hostUiLocalization.sync(snap);
  barColorsPref.sync(snap);
  themeModePref.sync(snap);
  panelThemePref.sync(snap);
  panelWallpaperPref.sync(snap);
  usageScope.sync(snap);
};
const syncHostPreferencesIntoPanel=rawPrefs=>{
  const incoming=extractBridgeablePreferences(rawPrefs);
  if(!Object.keys(incoming).length)return;
  if(!serverPreferencesState){
    pendingHostPreferences=incoming;
    return;
  }
  const diff={};
  for(const [key,val]of Object.entries(incoming)){
    const cur=key==='hostUiLocalization'?Boolean(serverPreferencesState.hostUiLocalization):(serverPreferencesState[key]??null);
    if(JSON.stringify(cur)!==JSON.stringify(val))diff[key]=val;
  }
  if(!Object.keys(diff).length)return;
  const optimistic={...serverPreferencesState,...diff,revision:Math.max(Date.now(),(serverPreferencesState.revision||0)+1)};
  applyFullPreferencesSnapshot(optimistic);
  hostBridgeWriteInFlight++;
  void preferenceRequest(diff,{fromHostBridge:true}).then(saved=>{
    applyFullPreferencesSnapshot(saved);
  }).catch(()=>{}).finally(()=>{
    hostBridgeWriteInFlight=Math.max(0,hostBridgeWriteInFlight-1);
  });
};
flushPendingHostPreferences=()=>{
  if(!pendingHostPreferences||!serverPreferencesState)return;
  const queued=pendingHostPreferences;
  pendingHostPreferences=null;
  syncHostPreferencesIntoPanel(queued);
};
const usageFactory=typeof createUsageDashboard==='function'?createUsageDashboard:window.__agPulseUsageFactory;
const usagePanelRoot=$('usage-panel-view');
if(usageFactory&&usagePanelRoot){
  usageDashboard=usageFactory({
    root:usagePanelRoot,
    language,
    hostLabel:'Antigravity',
    embedded:true,
    showHeaderTabs:true,
    themeHost:document.documentElement,
    guideDismissed:usageGuideDismissed,
    onDismissGuide:async()=>{
      const saved=await preferenceRequest({usageGuideDismissed:true});
      if(saved?.usageGuideDismissed!==true)throw new Error('Usage guide could not be saved');
    },
    onLanguage:next=>preferences.choose(next),
    onRefresh:()=>refreshManually(true),
    onTabChange:()=>{
      if(document.scrollingElement)document.scrollingElement.scrollTop=0;
      else window.scrollTo?.(0,0);
    },
    onScope:async next=>{
      didSyncUsageScope=true;
      const ticket=++scopeRequestEpoch,save=usageScope.choose(next);
      try{
        const params=new URLSearchParams({usageOnly:'1',usageScope:next});
        const response=await transportFetch(`/api/metrics?${params}`,{cache:'no-store'});
        if(response.ok){
          const result=await response.json();
          if(ticket===scopeRequestEpoch&&result?.usage){
            if(snapshot)snapshot={...snapshot,usage:result.usage};
            renderUsageSummary(result.usage);
            usageDashboard?.update(result.usage);
          }
        }
      }finally{
        await save;
      }
    },
  });
}
function applySpeedStyle(){
  document.documentElement.dataset.speedStyle=speedStyle.style;
  $('speed-hero-icon')?.setAttribute('href',speedStyle.style==='bolt'?'#bolt':'#pulse');
  $('speed-tab-icon')?.setAttribute('href',speedStyle.style==='bolt'?'#bolt':'#gauge');
}
async function copyTextToClipboard(str) {
  if (!str) return false;
  let copied = false;
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(str); copied = true; } } catch {}
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.append(ta);
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    } catch {}
  }
  return copied;
}
function activeConversationId(){
  return inspectedConversationId||host?.conversationId||hostConversationId||null;
}
function setInspectedConversation(id, title = ''){
  inspectedConversationId=id||null;
  inspectedConversationTitle=id&&typeof title==='string'?title.trim():'';
  swarmRosterFilter='active';
  expandedDrilldownMore.clear();
  auditOpen=false;auditData=null;auditConvId=null;auditError=null;highlightedStepIndex=null;
  renderAuditSection();
  lastContextDetailAt=0;
  refreshEpoch+=1;auditEpoch+=1;
  renderSessionContextBar();
}
function resolveConversationTitle(cid) {
  if (!cid) return '';
  const lower = String(cid).toLowerCase();
  if (inspectedConversationId && inspectedConversationId === lower && inspectedConversationTitle) return inspectedConversationTitle;
  const snapCid = String(snapshot?.speed?.conversationId || '').toLowerCase();
  if (snapshot?.conversationTitle && (!snapCid || snapCid === lower)) return snapshot.conversationTitle;
  const fromLive = Array.isArray(snapshot?.runningSessions)
    ? snapshot.runningSessions.find(item => String(item?.id || '').toLowerCase() === lower)?.title
    : '';
  if (fromLive) return fromLive;
  const fromConv = Array.isArray(snapshot?.conversations)
    ? snapshot.conversations.find(item => String(item?.id || '').toLowerCase() === lower)?.title
    : '';
  if (fromConv) return fromConv;
  const fromInsights = Array.isArray(insightsData?.sessions)
    ? insightsData.sessions.find(item => String(item?.id || '').toLowerCase() === lower)?.title
    : '';
  return fromInsights || '';
}
function renderSessionContextBar() {
  const tab = $('view-session-tab');
  const inspecting = Boolean(inspectedConversationId);
  if (tab) {
    const label = t(inspecting ? 'panelViewInspectedSession' : 'panelViewSession');
    if (tab.textContent !== label) tab.textContent = label;
  }
  hidden('session-usage-overview', !(panelView === 'session' && Boolean(snapshot?.usage) && !inspecting));
  const bar = $('session-context-bar');
  if (!bar) return;
  const cid = String(activeConversationId() || snapshot?.speed?.conversationId || '').toLowerCase();
  const visible = panelView === 'session' && Boolean(cid);
  bar.hidden = !visible;
  if (!visible) return;
  bar.classList.toggle('is-inspected', inspecting);
  text('session-context-badge', t(inspecting ? 'panelInspectingBadge' : 'panelActiveSessionBadge'));
  const titleText = resolveConversationTitle(cid);
  const titleEl = $('session-context-title');
  if (titleEl) {
    titleEl.hidden = !titleText;
    if (titleText) {
      if (titleEl.textContent !== titleText) titleEl.textContent = titleText;
      titleEl.title = titleText;
    }
  }
  const cidBtn = $('session-context-cid');
  if (cidBtn) {
    const cidLabel = t('liveSessionsIdLabel', { id: cid.slice(0, 8) });
    cidBtn.hidden = false;
    cidBtn.dataset.cid = cid;
    if (cidBtn.dataset.copied !== 'true' && cidBtn.textContent !== cidLabel) cidBtn.textContent = cidLabel;
    cidBtn.title = `Conversation ID: ${cid} · ${t('liveSessionsCopyIdTip')}`;
  }
  const actions = $('session-context-actions');
  const jumpBtn = $('session-context-jump');
  const resetBtn = $('session-context-reset');
  const showJump = inspecting && hostNavEnabled;
  const showReset = inspecting;
  if (jumpBtn) {
    jumpBtn.hidden = !showJump;
    if (showJump) jumpBtn.textContent = `${t('panelJumpToChat')} ↗`;
  }
  if (resetBtn) {
    resetBtn.hidden = !showReset;
    if (showReset) resetBtn.textContent = t('panelBackToActive');
  }
  if (actions) actions.hidden = !(showJump || showReset);
}

function showPanelView(nextView,{fromUsageUi=false}={}){
  const requestedUsageTab=nextView==='activity'?'overview':nextView==='models'?'details':null;
  const resolvedView=nextView==='activity'?'models':nextView;
  if(!['session','sessions','requests','models','insights'].includes(resolvedView))return;
  const prevView=panelView;
  panelView=resolvedView;
  for(const tab of viewTabs){
    const active=tab.dataset.panelView===resolvedView;
    tab.setAttribute('aria-selected',String(active));
    tab.tabIndex=active?0:-1;
  }
  const isSession=resolvedView==='session';
  const isSessions=resolvedView==='sessions';
  const isRequests=resolvedView==='requests';
  const isUsage=resolvedView==='models';
  const isInsights=resolvedView==='insights';
  if(!isRequests)closeReqDropdowns(false);
  if(!isUsage)usageDashboard?.closeMenus?.();
  if(prevView!==resolvedView){
    if(document.scrollingElement)document.scrollingElement.scrollTop=0;
    else window.scrollTo?.(0,0);
  }
  hidden('session-usage-overview',!(isSession&&Boolean(snapshot?.usage)&&!inspectedConversationId));
  hidden('session-status-strip',!isSession);
  hidden('session-card-stage',!isSession);
  renderSessionContextBar();
  hidden('sessions-view',!isSessions);
  hidden('requests-view',!isRequests);
  const wasUsage=prevView==='models';
  const targetUsageTab=requestedUsageTab||'details';
  if(isUsage&&!wasUsage&&!fromUsageUi)usageDashboard?.setTab(targetUsageTab);
  hidden('usage-panel-view',!isUsage);
  hidden('insights-view',!isInsights);
  if(isRequests){void loadRequestLogs(false);return;}
  if(isInsights||isSessions){
    if(isSessions){renderPanelLiveSessions();void refresh(false);}
    if(!insightsData&&!insightsLoading)void loadInsights(false);
    else renderInsightsView();
    return;
  }
  if(isUsage){
    $('usage-panel-view')?.setAttribute('aria-labelledby','view-models-tab');
    if(wasUsage){if(!fromUsageUi)usageDashboard?.setTab(targetUsageTab);}
    else usageDashboard?.open(snapshot?.usage||null);
    const needSync=!didInitialUsageSync||!snapshot?.usage;
    didInitialUsageSync=true;
    void refresh(false,needSync?{usageSync:true}:{});
    return;
  }
  void refresh(false);
}
for(const tab of viewTabs){
  tab.addEventListener('click',()=>showPanelView(tab.dataset.panelView));
  tab.addEventListener('keydown',event=>{
    const current=viewTabs.indexOf(tab);let next;
    if(event.key==='ArrowRight')next=(current+1)%viewTabs.length;else if(event.key==='ArrowLeft')next=(current+viewTabs.length-1)%viewTabs.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=viewTabs.length-1;else return;
    event.preventDefault();showPanelView(viewTabs[next].dataset.panelView);viewTabs[next].focus();
  });
}

function showCard(name,animate=false,{preserveScroll=false}={}) {
  const cards=['speed','cache','quota','context'];
  if(!cards.includes(name))return;
  const changed=selectedCard!==name;selectedCard=name;
  cardMotion?.cancel();cardMotion=null;
  for (const chip of chips){const selected=chip.dataset.card===name;chip.setAttribute('aria-selected',String(selected));chip.tabIndex=selected?0:-1;}
  for (const nameKey of cards) $(`${nameKey}-card`).hidden = name !== nameKey;
  if(changed&&!preserveScroll){
    const targetCard=$(`${name}-card`);
    if(name==='speed'){
      if(document.scrollingElement)document.scrollingElement.scrollTop=0;
      else window.scrollTo?.(0,0);
    }else if(targetCard?.scrollIntoView){
      const stickyBottom=document.querySelector('.panel-sticky-head')?.getBoundingClientRect().bottom||0;
      const rect=targetCard.getBoundingClientRect();
      if(!(rect.top>=stickyBottom&&rect.bottom<=window.innerHeight)){
        targetCard.scrollIntoView({behavior:animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches?'smooth':'auto',block:'start'});
      }
    }
  }
  if(changed&&animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches)cardMotion=$(`${name}-card`).animate([{opacity:.6,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],{duration:160,easing:'cubic-bezier(.23,1,.32,1)'});
  if(name==='context'&&changed){
    lastContextDetailAt=0;
    void refresh(false);
  }
}
for (const cardName of ['speed','cache','quota','context']) {
  $(`${cardName}-card`)?.addEventListener('pointerdown', () => {
    if (selectedCard !== cardName) showCard(cardName, false, { preserveScroll: true });
  });
}
for (const chip of chips) {
  chip.addEventListener('click', event => showCard(chip.dataset.card,event.detail>0));
  chip.addEventListener('keydown',event=>{
    const current=chips.indexOf(chip);let next;
    if(event.key==='ArrowRight')next=(current+1)%chips.length;else if(event.key==='ArrowLeft')next=(current+chips.length-1)%chips.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=chips.length-1;else return;
    event.preventDefault();showCard(chips[next].dataset.card);chips[next].focus();
  });
}
function localize(){
  document.documentElement.lang=language.language;
  for(const e of document.querySelectorAll('[data-i18n]')){const value=t(e.dataset.i18n);if(e.textContent!==value)e.textContent=value;}
  for(const e of document.querySelectorAll('[data-i18n-aria]')){const value=t(e.dataset.i18nAria);if(e.getAttribute('aria-label')!==value)e.setAttribute('aria-label',value);}
  for(const e of document.querySelectorAll('[data-i18n-aria][title]')){const value=t(e.dataset.i18nAria);if(e.title!==value)e.title=value;}
  for(const e of document.querySelectorAll('[data-i18n-placeholder]')){const value=t(e.dataset.i18nPlaceholder);if(e.getAttribute('placeholder')!==value)e.setAttribute('placeholder',value);}
  languagePicker?.update();$('language-toggle').dataset.saveFailed=String(preferences.error);if(preferences.error)$('language-toggle').title+=' · '+t('languageSaveFailed');
  for(const button of document.querySelectorAll('[data-speed-style-choice]')){
    const value=button.dataset.speedStyleChoice,name=t(value==='bolt'?'styleBolt':'styleMinimal'),failed=speedStyle.error&&speedStyle.style===value;
    button.setAttribute('aria-label',name);button.title=failed?`${name} · ${t('styleSaveFailed')}`:name;
    button.setAttribute('aria-pressed',String(speedStyle.style===value));button.dataset.saveFailed=String(failed);
  }
  const hostI18nHint=t('hostUiLocalizationHint');
  const hostI18nToggle=$('host-i18n-toggle');
  if(hostI18nToggle){
    const active=hostUiLocalization.enabled,actionLabel=t(active?'hostUiLocalizationDisableAction':'hostUiLocalizationEnableAction');
    hostI18nToggle.setAttribute('aria-pressed',String(active));
    hostI18nToggle.setAttribute('aria-label',actionLabel);
    hostI18nToggle.title=hostUiLocalization.error?`${actionLabel} · ${t('hostUiLocalizationSaveFailed')}`:`${actionLabel} · ${hostI18nHint}`;
    hostI18nToggle.dataset.saveFailed=String(hostUiLocalization.error);
  }
  usageDashboard?.renderIfVisible?.();
  syncHandoffVisibility();
  renderAppearancePopover();
  renderSessionContextBar();
}

const PANEL_PRESET_META=[
  {id:'host',key:'panelThemeHost',bg:'#2a2c2f',accent:'#85a8ff'},
  {id:'tokyo-night',key:'panelThemeTokyoNight',bg:'#161822',accent:'#7aa2f7'},
  {id:'catppuccin',key:'panelThemeCatppuccin',bg:'#1b1b2b',accent:'#cba6f7'},
  {id:'nord',key:'panelThemeNord',bg:'#222731',accent:'#88c0d0'},
  {id:'warm-paper',key:'panelThemeWarmPaper',bg:'#f5f0e6',accent:'#b45309'},
  {id:'matcha',key:'panelThemeMatcha',bg:'#edf4ee',accent:'#2b7a4b'},
];
const PAPER_GRAIN_SVG='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><g fill="#8892a4" fill-opacity="0.16"><circle cx="12" cy="14" r="1"/><circle cx="44" cy="26" r="1"/><circle cx="76" cy="18" r="1"/><circle cx="28" cy="54" r="1"/><circle cx="62" cy="64" r="1"/><circle cx="84" cy="82" r="1"/><circle cx="16" cy="84" r="1"/><circle cx="48" cy="90" r="1"/></g><path d="M0 48h96M48 0v96" stroke="#8892a4" stroke-opacity="0.06" stroke-width="1"/></svg>');
const WALLPAPER_PRESET_CSS={
  aurora:'radial-gradient(circle at 18% 14%, rgba(56,189,248,.58), transparent 48%), radial-gradient(circle at 86% 24%, rgba(167,139,250,.55), transparent 52%), radial-gradient(circle at 46% 86%, rgba(45,212,191,.45), transparent 55%), linear-gradient(160deg, #0f172a 0%, #1e1b4b 52%, #0f2933 100%)',
  dawn:'radial-gradient(circle at 20% 18%, rgba(251,191,36,.52), transparent 52%), radial-gradient(circle at 84% 30%, rgba(244,114,182,.44), transparent 52%), radial-gradient(circle at 48% 90%, rgba(96,165,250,.42), transparent 54%), linear-gradient(155deg, #2b1d28 0%, #3d2438 48%, #1e293b 100%)',
  nebula:'radial-gradient(circle at 78% 16%, rgba(129,140,248,.55), transparent 46%), radial-gradient(circle at 15% 74%, rgba(59,130,246,.48), transparent 52%), linear-gradient(170deg, #090d1a 0%, #131b35 55%, #0c1224 100%)',
  'paper-grain':`url("${PAPER_GRAIN_SVG}")`,
};
const WALLPAPER_MOODS={vivid:{scrim:48,blur:2,cardOpacity:74},balanced:{scrim:68,blur:4,cardOpacity:82},readable:{scrim:82,blur:8,cardOpacity:90}};
let appearancePopoverOpen=false,wallpaperUploading=false,wallpaperUploadError='';

function applyPanelWallpaperVars(wp){
  const root=document.documentElement;
  const active=Boolean(wp&&wp.type!=='none');
  root.dataset.pulseWallpaper=active?'on':'off';
  const img=$('panel-wp-image');
  const toggle=$('panel-appearance-toggle');
  if(toggle)toggle.dataset.active=String(active||panelThemePref.value!=='host');
  if(!active){
    if(img){img.style.backgroundImage='';delete img.dataset.wpTile;}
    return;
  }
  root.style.setProperty('--pulse-wp-scrim',`${wp.scrim}%`);
  root.style.setProperty('--pulse-wp-blur',`${wp.blur}px`);
  root.style.setProperty('--pulse-wp-scale',wp.blur>0?'1.06':'1');
  root.style.setProperty('--pulse-wp-card-alpha',`${wp.cardOpacity}%`);
  root.style.setProperty('--pulse-wp-head-alpha',`${Math.min(96,wp.cardOpacity+6)}%`);
  if(!img)return;
  if(wp.type==='preset'&&WALLPAPER_PRESET_CSS[wp.id]){
    img.style.backgroundImage=WALLPAPER_PRESET_CSS[wp.id];
    if(wp.id==='paper-grain')img.dataset.wpTile='true';
    else delete img.dataset.wpTile;
  }else if(wp.type==='custom'){
    delete img.dataset.wpTile;
    const rev=wp.rev||0;
    img.style.backgroundImage=`url("/api/wallpaper?v=${encodeURIComponent(String(rev))}")`;
  }else{
    root.dataset.pulseWallpaper='off';
    img.style.backgroundImage='';
    delete img.dataset.wpTile;
  }
}
function applyPanelWallpaper(){applyPanelWallpaperVars(panelWallpaperPref.value);}

function fileToDataUrl(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result||''));
    reader.onerror=()=>reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
}
async function prepareWallpaperUploadData(file){
  if(!file)throw new Error('No file');
  const allowed=['image/png','image/jpeg','image/webp','image/gif'];
  if(!allowed.includes(file.type))throw new Error('Unsupported type');
  if(file.type==='image/gif'){
    if(file.size>4*1024*1024)throw new Error('GIF too large');
    return await fileToDataUrl(file);
  }
  if(typeof createImageBitmap==='function'){
    try{
      const bitmap=await createImageBitmap(file);
      const maxSide=1600;
      const scale=Math.min(1,maxSide/Math.max(bitmap.width||1,bitmap.height||1));
      const w=Math.max(1,Math.round(bitmap.width*scale));
      const h=Math.max(1,Math.round(bitmap.height*scale));
      const canvas=document.createElement('canvas');
      canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(bitmap,0,0,w,h);
      bitmap.close?.();
      const webp=canvas.toDataURL('image/webp',0.86);
      if(webp.startsWith('data:image/webp;base64,'))return webp;
      return canvas.toDataURL('image/png');
    }catch{}
  }
  if(file.size>4*1024*1024)throw new Error('File too large');
  return await fileToDataUrl(file);
}
async function uploadCustomWallpaper(file){
  if(!file||wallpaperUploading)return;
  wallpaperUploading=true;wallpaperUploadError='';
  renderAppearancePopover();
  try{
    const dataBase64=await prepareWallpaperUploadData(file);
    const res=await transportFetch('/api/wallpaper',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'upload',dataBase64})});
    const data=await res.json().catch(()=>null);
    if(!res.ok||!data?.ok)throw new Error(data?.error||'Upload failed');
    if(data.preferences)panelWallpaperPref.sync(data.preferences);
    applyPanelWallpaper();
  }catch{
    wallpaperUploadError=t('wallpaperUploadFailed');
  }finally{
    wallpaperUploading=false;
    renderAppearancePopover();
  }
}
async function deleteCustomWallpaper(){
  if(wallpaperUploading)return;
  wallpaperUploading=true;wallpaperUploadError='';
  renderAppearancePopover();
  try{
    const res=await transportFetch('/api/wallpaper',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete'})});
    const data=await res.json().catch(()=>null);
    if(res.ok&&data?.preferences)panelWallpaperPref.sync(data.preferences);
    else await panelWallpaperPref.set({type:'none',rev:0});
    applyPanelWallpaper();
  }catch{
    await panelWallpaperPref.set({type:'none',rev:0});
  }finally{
    wallpaperUploading=false;
    renderAppearancePopover();
  }
}

function setAppearancePopoverOpen(next){
  appearancePopoverOpen=Boolean(next);
  const pop=$('panel-appearance-popover');
  const btn=$('panel-appearance-toggle');
  if(pop)pop.hidden=!appearancePopoverOpen;
  if(btn)setAttr(btn,'aria-expanded',String(appearancePopoverOpen));
  if(appearancePopoverOpen)renderAppearancePopover();
}

function renderAppearancePopover(){
  const pop=$('panel-appearance-popover');
  const btn=$('panel-appearance-toggle');
  if(btn)btn.dataset.active=String(panelWallpaperPref.value.type!=='none'||panelThemePref.value!=='host');
  if(!pop||!appearancePopoverOpen)return;
  const wp=panelWallpaperPref.value;
  const activeWp=wp.type!=='none';
  const curTheme=panelThemePref.value;
  const nodes=[];

  const head=document.createElement('div');head.className='ap-head';
  const title=document.createElement('span');title.textContent=t('panelAppearance');
  const closeBtn=document.createElement('button');closeBtn.type='button';closeBtn.className='ap-btn';closeBtn.id='panel-appearance-close';closeBtn.textContent=t('settingsClose');
  closeBtn.addEventListener('click',()=>setAppearancePopoverOpen(false));
  head.append(title,closeBtn);
  nodes.push(head);

  const secTheme=document.createElement('div');secTheme.className='ap-sec';
  const lblTheme=document.createElement('span');lblTheme.className='ap-label';lblTheme.textContent=t('panelThemeLabel');
  const presetGrid=document.createElement('div');presetGrid.className='ap-presets';
  for(const item of PANEL_PRESET_META){
    const b=document.createElement('button');b.type='button';b.className='ap-chip';
    b.dataset.panelThemeChoice=item.id;
    setAttr(b,'aria-pressed',String(curTheme===item.id));
    const dot=document.createElement('i');dot.className='ap-dot';
    dot.style.background=`linear-gradient(135deg, ${item.bg} 50%, ${item.accent} 50%)`;
    const sp=document.createElement('span');sp.textContent=t(item.key);
    b.append(dot,sp);
    b.addEventListener('click',()=>void panelThemePref.choose(item.id));
    presetGrid.appendChild(b);
  }
  secTheme.append(lblTheme,presetGrid);
  nodes.push(secTheme);

  const secWp=document.createElement('div');secWp.className='ap-sec';
  const lblWp=document.createElement('span');lblWp.className='ap-label';lblWp.textContent=t('panelWallpaperLabel');
  const wpRow=document.createElement('div');wpRow.className='ap-row';
  const wpOptions=[
    {key:'wallpaperNone',active:wp.type==='none',id:'none',onClick:()=>void panelWallpaperPref.set({type:'none',rev:0})},
    {key:'wallpaperAurora',active:wp.type==='preset'&&wp.id==='aurora',id:'aurora',onClick:()=>void panelWallpaperPref.set({type:'preset',id:'aurora',rev:0})},
    {key:'wallpaperDawn',active:wp.type==='preset'&&wp.id==='dawn',id:'dawn',onClick:()=>void panelWallpaperPref.set({type:'preset',id:'dawn',rev:0})},
    {key:'wallpaperNebula',active:wp.type==='preset'&&wp.id==='nebula',id:'nebula',onClick:()=>void panelWallpaperPref.set({type:'preset',id:'nebula',rev:0})},
    {key:'wallpaperPaperGrain',active:wp.type==='preset'&&wp.id==='paper-grain',id:'paper-grain',onClick:()=>void panelWallpaperPref.set({type:'preset',id:'paper-grain',rev:0})},
  ];
  for(const opt of wpOptions){
    const b=document.createElement('button');b.type='button';b.className='ap-btn';
    b.dataset.panelWallpaperChoice=opt.id;
    setAttr(b,'aria-pressed',String(opt.active));
    b.textContent=t(opt.key);
    b.addEventListener('click',opt.onClick);
    wpRow.appendChild(b);
  }
  if(wp.type==='custom'){
    const b=document.createElement('button');b.type='button';b.className='ap-btn';b.dataset.panelWallpaperChoice='custom';setAttr(b,'aria-pressed','true');b.textContent=t('wallpaperCustom');
    wpRow.appendChild(b);
  }
  const actRow=document.createElement('div');actRow.className='ap-row';
  const upBtn=document.createElement('button');upBtn.type='button';upBtn.className='ap-btn';upBtn.id='panel-wp-upload-btn';upBtn.disabled=wallpaperUploading;upBtn.textContent=t('wallpaperUpload');
  upBtn.addEventListener('click',()=>$('panel-wp-file')?.click());
  actRow.appendChild(upBtn);
  if(wp.type==='custom'){
    const rmBtn=document.createElement('button');rmBtn.type='button';rmBtn.className='ap-btn is-danger';rmBtn.id='panel-wp-remove-btn';rmBtn.disabled=wallpaperUploading;rmBtn.textContent=t('wallpaperRemove');
    rmBtn.addEventListener('click',()=>void deleteCustomWallpaper());
    actRow.appendChild(rmBtn);
  }
  const resetBtn=document.createElement('button');resetBtn.type='button';resetBtn.className='ap-btn';resetBtn.id='panel-wp-reset-btn';resetBtn.textContent=t('wallpaperReset');
  resetBtn.addEventListener('click',()=>{wallpaperUploadError='';void panelThemePref.choose('host');void panelWallpaperPref.reset();});
  actRow.appendChild(resetBtn);
  secWp.append(lblWp,wpRow,actRow);
  nodes.push(secWp);

  if(activeWp){
    const sliders=document.createElement('div');sliders.className='ap-sliders';
    const moodRow=document.createElement('div');moodRow.className='ap-row';
    for(const [moodId,key] of [['vivid','wallpaperMoodVivid'],['balanced','wallpaperMoodBalanced'],['readable','wallpaperMoodReadable']]){
      const m=WALLPAPER_MOODS[moodId];
      const mb=document.createElement('button');mb.type='button';mb.className='ap-btn';mb.dataset.panelWallpaperMood=moodId;
      setAttr(mb,'aria-pressed',String(wp.scrim===m.scrim&&wp.blur===m.blur&&wp.cardOpacity===m.cardOpacity));
      mb.textContent=t(key);
      mb.addEventListener('click',()=>void panelWallpaperPref.set(m));
      moodRow.appendChild(mb);
    }
    sliders.appendChild(moodRow);
    const makeSlider=(field,labelKey,min,max,unit)=>{
      const wrap=document.createElement('label');wrap.className='ap-slider';
      const sh=document.createElement('span');sh.className='ap-slider-head';
      const lt=document.createElement('span');lt.textContent=t(labelKey);
      const valEl=document.createElement('strong');valEl.textContent=`${wp[field]}${unit}`;
      sh.append(lt,valEl);
      const inp=document.createElement('input');inp.type='range';inp.min=String(min);inp.max=String(max);inp.value=String(wp[field]);
      inp.dataset.panelWpSlider=field;
      inp.addEventListener('input',()=>{
        const n=Number(inp.value);
        valEl.textContent=`${n}${unit}`;
        applyPanelWallpaperVars({...panelWallpaperPref.value,[field]:n});
      });
      inp.addEventListener('change',()=>{
        void panelWallpaperPref.set({[field]:Number(inp.value)});
      });
      wrap.append(sh,inp);
      return wrap;
    };
    sliders.append(
      makeSlider('scrim','wallpaperScrim',20,92,'%'),
      makeSlider('blur','wallpaperBlur',0,18,'px'),
      makeSlider('cardOpacity','wallpaperCardOpacity',60,95,'%'),
    );
    nodes.push(sliders);
  }

  const errText=wallpaperUploadError||(panelThemePref.error?t('panelThemeSaveFailed'):panelWallpaperPref.error?t('panelWallpaperSaveFailed'):'');
  if(errText){
    const p=document.createElement('p');p.className='ap-err';p.textContent=errText;
    nodes.push(p);
  }
  pop.replaceChildren(...nodes);
}

function chooseGroup(groups, speed, composerModel) {
  return language.chooseQuotaGroup(groups,[composerModel,speed?.model],selectedGroup);
}
function groupLabel(value) {
  return language.quotaGroupLabel(value);
}

// Exact mode shows the reset moment itself; an elapsed or unknown reset keeps the countdown text.
function resetDisplay(resetAt, now) {
  const end = Date.parse(resetAt);
  return quotaResetMode === 'exact' && Number.isFinite(end) && end > now ? language.resetDate(resetAt) : language.countdown(resetAt, now);
}

function compactResetCountdown(resetAt, now) {
  if (!resetAt) return '';
  if (quotaResetMode === 'exact') { const exact = resetDisplay(resetAt, now); return exact === '—' ? '' : exact; }
  const raw = language.countdown(resetAt, now);
  if (!raw || raw === '—') return '';
  return /^\d/.test(raw) ? raw.replace(/\s+/g, '') : raw;
}

function renderQuotaStrip(now = Date.now() + serverOffset) {
  const tab = $('quota-tab');
  if (!tab) return;
  const visible = language.quotaWindows(group), isArgon = language.quotaGroupKind(group) === 'gemini-argon';
  const hasFive = visible.includes('5h'), hasWeek = visible.includes('weekly');
  const win5h = hasFive ? group?.windows?.['5h'] : null, winWk = hasWeek ? group?.windows?.['weekly'] : null;
  const rem5h = language.quotaRemaining(win5h), remWk = language.quotaRemaining(winWk);
  const disp5h = typeof rem5h === 'number' ? (quotaBarMode === 'used' ? Math.max(0, Math.min(1, 1 - rem5h)) : rem5h) : null;
  const dispWk = typeof remWk === 'number' ? (quotaBarMode === 'used' ? Math.max(0, Math.min(1, 1 - remWk)) : remWk) : null;
  const cd5h = win5h && !win5h.disabled ? compactResetCountdown(win5h.resetAt, now) : '';
  const cdWk = winWk && !winWk.disabled ? compactResetCountdown(winWk.resetAt, now) : '';
  if (hasFive) {
    text('strip-quota-unit', '5h');
    hidden('strip-quota-unit', false);
    text('strip-quota', win5h?.disabled ? '—' : percent(disp5h));
    const wkPart = hasWeek && typeof dispWk === 'number' && !winWk?.disabled ? `${t('weekShort')} ${Math.round(dispWk * 100)}%` : '';
    text('strip-quota-sub', [wkPart, cd5h].filter(Boolean).join(' · ') || '—');
  } else if (hasWeek) {
    text('strip-quota-unit', t('weekShort'));
    hidden('strip-quota-unit', false);
    text('strip-quota', winWk?.disabled ? '—' : percent(dispWk));
    text('strip-quota-sub', cdWk || (group ? groupLabel(group) : '—'));
  } else {
    const disabled = snapshot?.preferences?.quotaFetch === false;
    hidden('strip-quota-unit', true);
    text('strip-quota', '—');
    text('strip-quota-sub', disabled ? t('quotaFetchDisabled') : '—');
  }
  const tipParts = [group ? groupLabel(group) : (snapshot?.preferences?.quotaFetch === false ? t('quotaFetchDisabled') : t('unavailableQuota'))];
  if (hasFive) tipParts.push(`5h ${win5h?.disabled ? t('unavailableQuota') : percent(rem5h)}${cd5h ? ` (${cd5h})` : ''}`);
  if (hasWeek) tipParts.push(`${t(isArgon ? 'argonWeek' : 'weekShort')} ${winWk?.disabled ? t('unavailableQuota') : percent(remWk)}${cdWk ? ` (${cdWk})` : ''}`);
  setTip(tab, tipParts.join(' · '));
}

function renderQuota(window, prefix, now = Date.now() + serverOffset) {
  const bucket = group?.windows?.[window];
  const remaining = language.quotaRemaining(bucket);
  const ratio = typeof remaining === 'number' ? (quotaBarMode === 'used' ? Math.max(0, Math.min(1, 1 - remaining)) : remaining) : null;
  $(`${prefix}-balance`).textContent = bucket?.disabled?t('unavailableQuota'):percent(ratio);
  const forecastEnabled = snapshot?.preferences?.quotaForecast === true;
  const forecast = forecastEnabled ? language.quotaForecast(bucket, window, now, { dailyWorkHours: snapshot?.usage?.dailyWorkHours }) : null;
  const barBg = remaining !== null && remaining < .05 ? 'var(--pulse-danger)' : '';
  const fill = $(`${prefix}-fill`), track = $(`${prefix}-track`);
  fill.style.width = typeof ratio === 'number' ? `${ratio * 100}%` : '0%';
  fill.style.background = barBg;
  const cycleLeft = bucket?.disabled || !bucket?.available ? null : language.quotaCycleRemaining(bucket, window, now), paceEl = $(`${prefix}-pace`);
  if (paceEl) {
    paceEl.hidden = cycleLeft === null;
    if (cycleLeft !== null) { paceEl.style.left = `${(quotaBarMode === 'used' ? 1 - cycleLeft : cycleLeft) * 100}%`; track.title = t('paceMarkerTitle', { pct: percent(1 - cycleLeft) }); }
    else track.removeAttribute('title');
  }
  const forecastRow = $(`${prefix}-forecast`), forecastMain = $(`${prefix}-forecast-text`), usageHint = $(`${prefix}-usage`);
  const showForecast = Boolean(forecastEnabled && forecast && typeof forecast.timeRemaining === 'number');
  const resetTs = bucket?.available && !bucket?.disabled ? (bucket?.resetAt || bucket?.resetTime || null) : null;
  const resetAt = resetTs ? language.resetDate(resetTs) : '';
  const resetIn = resetTs ? language.countdown(resetTs, now) : '';
  const resetLine = !forecastEnabled && resetIn && resetIn !== '—' ? (resetIn === t('waiting') ? resetIn : (resetAt && resetAt !== '—' ? t('quotaResetSummary', { in: resetIn, at: resetAt }) : resetIn)) : '';
  const showLine = showForecast || Boolean(resetLine);
  const winUsage = group?.id && !bucket?.disabled && bucket?.available ? snapshot?.usage?.quotaWindows?.[`${group.id}:${window}`] : null;
  const showUsage = Boolean(winUsage && typeof winUsage.observedTokens === 'number' && winUsage.observedTokens > 0);
  if (forecastRow) {
    hidden(`${prefix}-forecast`, !showLine && !showUsage);
    if (forecastMain) {
      forecastMain.hidden = !showLine;
      if (showForecast) {
        if (forecast.willExhaust) {
          forecastMain.textContent = t('forecastDepletes', { eta: language.shortEta(forecast.exhaustInMs), early: language.shortEta(forecast.earlyByMs) });
          forecastMain.setAttribute('data-alert', 'true');
        } else {
          forecastMain.removeAttribute('data-alert');
          forecastMain.textContent = forecast.warmingUp ? t('forecastWarming', { pct: percent(forecast.used) }) : t('forecastLeft', { pct: percent(forecast.projectedRemaining) });
        }
      } else if (resetLine) {
        forecastMain.removeAttribute('data-alert');
        forecastMain.textContent = resetLine;
      } else {
        forecastMain.removeAttribute('data-alert');
        forecastMain.textContent = '';
      }
    }
    if (showForecast) forecastRow.title = forecast.dailyWorkHours < 24 ? t('forecastBasisWork', { remaining: percent(forecast.remaining), time: percent(forecast.timeRemaining), hours: forecast.dailyWorkHours }) : t('forecastBasis', { remaining: percent(forecast.remaining), time: percent(forecast.timeRemaining) });
    else if (resetAt && resetAt !== '—') forecastRow.title = `${t('resetTime')}: ${resetAt}`;
    else forecastRow.removeAttribute('title');
  }
  if (typeof remaining === 'number') { track.setAttribute('aria-valuenow', String(remaining * 100)); track.setAttribute('aria-valuemin','0'); track.setAttribute('aria-valuemax','100'); }
  else track.removeAttribute('aria-valuenow');
  const unavailableNote = !bucket?.available ? t('noQuota') : bucket.disabled ? t('disabledQuota') : remaining === null ? t('noFraction') : '';
  text(`${prefix}-note`, unavailableNote);
  hidden(`${prefix}-note`, !unavailableNote);
  if (usageHint) {
    hidden(`${prefix}-usage`, !showUsage);
    if (showUsage) {
      const refText = winUsage.estimatedFullTokens ? ` (${t('quotaWindowFullRef', { full: compact(winUsage.estimatedFullTokens) })})` : '';
      const detailText = `${compact(winUsage.observedTokens)} ${tokUnit(winUsage.observedTokens)}${refText}`;
      text(`${prefix}-usage`, compact(winUsage.observedTokens));
      const nextTip = `${t('quotaWindowUsage')}: ${detailText} · ${t('quotaWindowBasis')}`;
      if (usageHint.title !== nextTip) usageHint.title = nextTip;
    } else {
      text(`${prefix}-usage`, '');
      if (usageHint.hasAttribute('title')) usageHint.removeAttribute('title');
    }
  }
}

function renderPanelTrail(samples) {
  const svg = $('panel-speed-trail');
  if (!svg) return;
  const key = speedStyle.style + '|' + samples.join(',');
  if (svg.dataset.renderKey === key) return;
  svg.dataset.renderKey = key;
  const NS = 'http://www.w3.org/2000/svg', W = 120, H = 44, TOP = 14, snap = v => Math.round(v / 2) * 2;
  if (speedStyle.style === 'bolt') {
    const node = (tag, attrs, children = []) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); for (const c of children) if (c) n.append(c); return n; };
    const shape = language.minimalTrail(samples, { width: W, height: H, top: 7, bottom: 2, right: 8 });
    const defs = node('defs', {}, [
      node('linearGradient', { id: 'panel-bolt-line-grad', x1: 0, x2: 1, y1: 0, y2: 0 }, [
        node('stop', { offset: '0', class: 'panel-bolt-stop-start' }),
        node('stop', { offset: '0.62', class: 'panel-bolt-stop-mid' }),
        node('stop', { offset: '1', class: 'panel-bolt-stop-end' }),
      ]),
      node('linearGradient', { id: 'panel-bolt-area-grad', x1: 0, x2: 0, y1: 0, y2: 1 }, [
        node('stop', { offset: '0', class: 'panel-bolt-area-top' }),
        node('stop', { offset: '1', class: 'panel-bolt-area-bottom' }),
      ]),
    ]);
    const tip = shape ? node('g', { transform: `translate(${shape.end[0]} ${shape.end[1]})` }, [
      node('path', { class: 'panel-bolt-tip', d: 'M1.2 -4.6 -2.7 0.2h2.4L-1.2 4.6 2.7 -0.2H0.3Z' }),
    ]) : null;
    svg.replaceChildren(
      defs,
      node('line', { class: 'panel-min-base', x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5 }),
      ...(shape ? [node('path', { class: 'panel-bolt-area', d: shape.area }), node('path', { class: 'panel-bolt-line', d: shape.line }), tip] : []),
    );
    return;
  }
  const node = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };
  const shape = language.minimalTrail(samples, { width: W, height: H, top: 5, bottom: 2, right: 4 });
  svg.replaceChildren(
    node('line', { class: 'panel-min-base', x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5 }),
    ...(shape ? [node('path', { class: 'panel-min-area', d: shape.area }), node('path', { class: 'panel-min-line', d: shape.line }), node('circle', { class: 'panel-min-dot', cx: shape.end[0], cy: shape.end[1], r: 2.4 })] : []),
  );
}

const COMP_LABELS = {
  customization:'compositionCustomization',user:'compositionUser',thinking:'compositionThinking',
  reply:'compositionReply',assistant:'compositionAssistant',tool:'compositionTool',
  system:'compositionSystem',other:'compositionOther',remaining:'compositionRemaining',
  systemPrompt:'compositionSystemPrompt',mcpTools:'compositionMcpTools',subagents:'compositionSubagents',
  subagentNotifications:'compositionSubagentNotifications',skills:'compositionSkills',plugins:'compositionPlugins',
  rules:'compositionRules',systemTools:'compositionSystemTools',tools:'compositionTools',
  chatMessages:'compositionChatMessages',compactionSummary:'compositionCompactionSummary',
};
const COMP_SOURCES = {
  hybrid:'compositionSourceHybrid',transcript:'compositionSourceTranscript',
  steps:'compositionSourceSteps','host-token-groups':'compositionSourceHost',
};
const DRILLDOWN_GROUP_KEYS = {
  rules:'compositionGroupRules',skills:'compositionGroupSkills',
  subagents:'compositionGroupSubagents',mcpTools:'compositionGroupMcpTools',
};
const sanitizeDisplayPath = raw => String(raw || '').replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, '~');

function formatRelativeAge(iso, now = Date.now()) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return '—';
  const diffMin = Math.max(0, Math.floor((now - ms) / 60000));
  const unit = diffMin < 60 ? 'minute' : diffMin < 2880 ? 'hour' : 'day';
  const value = diffMin < 60 ? Math.max(1, diffMin) : Math.floor(diffMin / (unit === 'hour' ? 60 : 1440));
  const age = new Intl.NumberFormat(language.locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
  return diffMin < 1 ? `<${age}` : age;
}

function renderAccountQuotas(account, accountQuotas, now) {
  const badge = $('panel-account-badge');
  if (badge) {
    const parts = [account?.label, account?.planTag].filter(Boolean);
    const labelText = parts.join(' · ');
    hidden('panel-account-badge', !labelText);
    if (labelText) {
      if (badge.textContent !== labelText) badge.textContent = labelText;
      const tip = [account?.label, account?.tierName || account?.planName].filter(Boolean).join(' · ');
      setTip(badge, tip || labelText);
    }
  }
  const wrap = $('panel-other-accounts');
  if (!wrap) return;
  const others = (Array.isArray(accountQuotas) ? accountQuotas : []).filter(a => a && !a.active && Array.isArray(a.groups) && a.groups.length > 0);
  hidden('panel-other-accounts', !others.length);
  if (!others.length) {
    if (wrap.dataset.signature) { delete wrap.dataset.signature; $('other-accounts-body')?.replaceChildren(); }
    return;
  }
  const minuteBucket = Math.floor(now / 60000);
  const sig = JSON.stringify([language.language, minuteBucket, others]);
  if (wrap.dataset.signature === sig) return;
  wrap.dataset.signature = sig;
  text('other-accounts-label', t('otherAccountsTitle'));
  text('other-accounts-meta', t('otherAccountsCount', { n: smallCount(others.length) }));
  const nodes = [];
  const hint = document.createElement('div');
  hint.className = 'breakdown-head';
  hint.textContent = t('accountCachedHint');
  nodes.push(hint);
  for (const acct of others) {
    const card = document.createElement('div');
    card.className = 'other-acct-card';
    const head = document.createElement('div');
    head.className = 'other-acct-head';
    const idWrap = document.createElement('span');
    idWrap.className = 'other-acct-id';
    const lbl = document.createElement('span');
    lbl.className = 'other-acct-label';
    lbl.textContent = acct.label || acct.id || '—';
    idWrap.append(lbl);
    if (acct.planTag) {
      const tier = document.createElement('span');
      tier.className = 'other-acct-tier';
      tier.textContent = acct.planTag;
      idWrap.append(tier);
    }
    const age = document.createElement('span');
    age.className = 'other-acct-age';
    age.textContent = t('accountUpdatedAgo', { age: formatRelativeAge(acct.quotaUpdatedAt, now) });
    head.append(idWrap, age);
    card.append(head);
    for (const g of acct.groups) {
      const row = document.createElement('div');
      row.className = 'other-acct-row';
      const gName = document.createElement('span');
      gName.className = 'other-acct-gname';
      gName.textContent = groupLabel(g);
      const vals = document.createElement('span');
      vals.className = 'other-acct-vals';
      const wins = language.quotaWindows(g);
      let anyExpired = false;
      for (const w of wins) {
        const b = g.windows?.[w];
        const rem = language.quotaRemaining(b);
        const resetMs = typeof b?.resetAt === 'string' ? Date.parse(b.resetAt) : NaN;
        const expired = Number.isFinite(resetMs) && resetMs <= now;
        if (expired) anyExpired = true;
        const tag = w === '5h' ? '5h' : (language.quotaGroupKind(g) === 'gemini-argon' ? 'Argon' : t('weekShort'));
        const span = document.createElement('span');
        span.textContent = `${tag} ${b?.disabled ? t('unavailableQuota') : percent(rem)}`;
        vals.append(span);
      }
      if (anyExpired) {
        const exp = document.createElement('span');
        exp.className = 'other-acct-expired';
        exp.textContent = t('accountResetPassed');
        vals.append(exp);
      }
      row.append(gName, vals);
      card.append(row);
    }
    if (acct.accountCredits?.hasCredits) {
      const pVal = acct.accountCredits.availablePromptCredits;
      const fVal = acct.accountCredits.availableFlowCredits;
      if (pVal !== null || fVal !== null) {
        const cr = document.createElement('div');
        cr.className = 'other-acct-row';
        const k = document.createElement('span'); k.className = 'other-acct-gname'; k.textContent = t('creditsLabel');
        const v = document.createElement('span'); v.className = 'other-acct-vals';
        v.textContent = t('creditsBadge', { prompt: pVal !== null ? compact(pVal) : '—', flow: fVal !== null ? compact(fVal) : '—' });
        cr.append(k, v);
        card.append(cr);
      }
    }
    nodes.push(card);
  }
  $('other-accounts-body')?.replaceChildren(...nodes);
}

function renderAccountCredits(credits) {
  const badge = $('account-credits-badge');
  if (!badge) return;
  const show = Boolean(credits && (credits.availablePromptCredits !== null || credits.availableFlowCredits !== null || credits.planName));
  hidden('account-credits-badge', !show);
  if (!show) return;
  const label = credits.availablePromptCredits !== null || credits.availableFlowCredits !== null
    ? t('creditsBadge', { prompt: compact(credits.availablePromptCredits), flow: compact(credits.availableFlowCredits) })
    : credits.planName;
  if (badge.textContent !== label) badge.textContent = label;
  const parts = [];
  if (credits.planName || credits.tierName) parts.push([credits.planName, credits.tierName].filter(Boolean).join(' · '));
  if (credits.availablePromptCredits !== null) parts.push(`${t('creditsPrompt')}: ${count(credits.availablePromptCredits)}${credits.monthlyPromptCredits ? ` / ${count(credits.monthlyPromptCredits)}` : ''}`);
  if (credits.availableFlowCredits !== null) parts.push(`${t('creditsFlow')}: ${count(credits.availableFlowCredits)}${credits.monthlyFlowCredits ? ` / ${count(credits.monthlyFlowCredits)}` : ''}`);
  setAttr(badge, 'title', parts.join(' · ') || null);
}

const DRILLDOWN_CAP = 6;

function createDrilldownChevron() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'drilldown-chev');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M4.5 3 7.5 6l-3 3');
  svg.append(path);
  return svg;
}

function splitDrilldownPath(display) {
  const idx = Math.max(display.lastIndexOf('/'), display.lastIndexOf('\\'));
  if (idx < 0) return { base: display, dir: '' };
  return { base: display.slice(idx + 1) || display, dir: display.slice(0, idx) };
}

function renderDrilldownBudgetCard(label, used, max) {
  const ratio = max > 0 ? used / max : 0;
  const pct = Math.round(ratio * 100);
  const levelClass = ratio >= 0.9 ? 'is-danger' : '';
  const card = document.createElement('div');
  card.className = 'drilldown-budget-card';
  const top = document.createElement('div');
  top.className = 'drilldown-budget-top';
  const pctEl = Object.assign(document.createElement('span'), {
    className: levelClass ? `drilldown-budget-pct ${levelClass}` : 'drilldown-budget-pct',
    textContent: `${pct}%`,
  });
  top.append(Object.assign(document.createElement('span'), { className: 'drilldown-budget-lbl', textContent: label }), pctEl);
  const track = document.createElement('div');
  track.className = 'drilldown-budget-track';
  const fill = document.createElement('i');
  if (levelClass) fill.className = levelClass;
  fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  track.append(fill);
  const nums = Object.assign(document.createElement('div'), {
    className: 'drilldown-budget-nums',
    textContent: `${count(used)} / ${count(max)} ${tokUnit(max)}`,
  });
  card.append(top, track, nums);
  return card;
}

function createDrilldownItemRow(display, tokens, groupTokens, maxItemTokens, rawTitle, splitDir = false, isSub = false) {
  const share = groupTokens > 0 ? Math.round((tokens / groupTokens) * 100) : 0;
  const fillW = maxItemTokens > 0 && tokens > 0 ? Math.max(4, Math.round((tokens / maxItemTokens) * 100)) : 0;
  const row = document.createElement('div');
  row.className = isSub ? 'drilldown-item is-sub' : 'drilldown-item';
  setAttr(row, 'title', rawTitle);
  const fill = document.createElement('i');
  fill.className = 'drilldown-item-fill';
  fill.style.width = `${Math.min(100, fillW)}%`;
  const main = document.createElement('div');
  main.className = 'drilldown-item-main';
  const { base, dir } = splitDir ? splitDrilldownPath(display) : { base: display, dir: '' };
  main.append(Object.assign(document.createElement('span'), { className: 'drilldown-item-name', textContent: base }));
  if (dir) main.append(Object.assign(document.createElement('span'), { className: 'drilldown-item-sub', textContent: dir }));
  const val = document.createElement('span');
  val.className = 'drilldown-item-val';
  val.append(document.createTextNode(count(tokens)));
  if (groupTokens > 0) {
    val.append(document.createTextNode(' '), Object.assign(document.createElement('span'), {
      className: 'drilldown-item-pct',
      textContent: `${share === 0 && tokens > 0 ? '<1' : share}%`,
    }));
  }
  row.append(fill, main, val);
  return row;
}

function renderTokenBaseDrilldown(customization) {
  const wrap = $('panel-token-base-drilldown'), toggle = $('token-base-toggle'), tree = $('token-base-tree');
  if (!wrap || !toggle || !tree) return;
  const available = Boolean(customization?.available && Array.isArray(customization.drilldown) && customization.drilldown.length);
  hidden('panel-token-base-drilldown', !available);
  if (!available) return;

  text('token-base-toggle-label', t('tokenBaseDrilldown'));
  const hasDualPools = Boolean(customization.budget > 0 && customization.rulesBudget > 0);
  const rulesGrp = customization.drilldown.find(g => g.id === 'rules');
  const rulesTokens = rulesGrp?.tokens ?? (hasDualPools && customization.remainingRulesBudget !== null ? Math.max(0, customization.rulesBudget - customization.remainingRulesBudget) : 0);
  const skillsToolsTokens = hasDualPools ? Math.max(0, customization.tokens - (rulesGrp?.tokens ?? 0)) : customization.tokens;
  const customRatio = customization.budget > 0 ? skillsToolsTokens / customization.budget : null;
  const rulesRatio = customization.rulesBudget > 0 ? rulesTokens / customization.rulesBudget : null;
  const totalBudget = hasDualPools ? customization.budget + customization.rulesBudget : (customization.budget || customization.rulesBudget || null);
  const totalRatio = totalBudget ? customization.tokens / totalBudget : null;
  const truncated = customization.truncated && customization.truncated.totalItems > 0 ? customization.truncated : null;
  const isDanger = Boolean(truncated || (customRatio !== null && customRatio >= 0.9) || (rulesRatio !== null && rulesRatio >= 0.9));

  const budgetPct = totalRatio !== null ? Math.round(totalRatio * 100) : null;
  let summary = totalBudget
    ? `${compact(customization.tokens)} / ${compact(totalBudget)} · ${budgetPct}%`
    : `${compact(customization.tokens)} ${tokUnit(customization.tokens)}`;
  if (truncated) summary += ` · ${t('tokenBaseTruncatedShort', { n: smallCount(truncated.totalItems) })}`;
  text('token-base-toggle-summary', summary);
  const summaryEl = $('token-base-toggle-summary');
  if (summaryEl) setAttr(summaryEl, 'data-level', isDanger ? 'danger' : null);
  setAttr(toggle, 'aria-expanded', String(tokenBaseExpanded));
  hidden('token-base-tree', !tokenBaseExpanded);
  if (!tokenBaseExpanded) return;

  const sig = JSON.stringify([customization.tokens, customization.budget, customization.rulesBudget, customization.truncated || null, customization.drilldown, [...expandedDrilldownGroups], [...expandedDrilldownMore], [...expandedMcpServers], language.language]);
  if (tree.dataset.signature === sig) return;
  tree.dataset.signature = sig;

  const focusKey = document.activeElement?.closest?.('#token-base-tree')
    ? document.activeElement.dataset.focusKey || null
    : null;
  const nodes = [];
  if (customization.budget || customization.rulesBudget) {
    const budgets = document.createElement('div');
    budgets.className = 'drilldown-budgets';
    if (customization.budget) budgets.append(renderDrilldownBudgetCard(t(hasDualPools ? 'tokenBaseSkillsToolsBudget' : 'tokenBaseCustomBudget'), skillsToolsTokens, customization.budget));
    if (customization.rulesBudget) budgets.append(renderDrilldownBudgetCard(t('tokenBaseRulesBudget'), rulesTokens, customization.rulesBudget));
    nodes.push(budgets);
  }
  if (truncated) {
    const alertBox = document.createElement('div');
    alertBox.className = 'drilldown-truncated-alert';
    alertBox.append(Object.assign(document.createElement('div'), {
      className: 'drilldown-truncated-head',
      textContent: t('tokenBaseTruncatedTitle', { n: smallCount(truncated.totalItems) }),
    }));
    const flatItems = [];
    for (const grp of truncated.groups || []) {
      if (Array.isArray(grp.items) && grp.items.length) {
        for (const item of grp.items) flatItems.push(item);
      } else {
        flatItems.push({ name: grp.name, tokens: grp.tokens });
      }
      if (flatItems.length >= 12) break;
    }
    for (const item of flatItems.slice(0, 12)) {
      const row = document.createElement('div');
      row.className = 'drilldown-truncated-item';
      const display = sanitizeDisplayPath(item.name);
      const nameEl = Object.assign(document.createElement('span'), {
        className: 'drilldown-truncated-name',
        textContent: splitDrilldownPath(display).base,
      });
      setAttr(nameEl, 'title', display);
      row.append(nameEl);
      if (item.tokens > 0) row.append(Object.assign(document.createElement('span'), { textContent: `${count(item.tokens)} ${tokUnit(item.tokens)}` }));
      alertBox.append(row);
    }
    nodes.push(alertBox);
  }

  for (const grp of customization.drilldown) {
    const box = document.createElement('div');
    box.className = 'drilldown-group';
    const isOpen = expandedDrilldownGroups.has(grp.name);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'drilldown-group-btn';
    btn.dataset.focusKey = `grp:${grp.name}`;
    btn.setAttribute('aria-expanded', String(isOpen));
    const grpTitle = t(DRILLDOWN_GROUP_KEYS[grp.id] || grp.name);
    const children = Array.isArray(grp.children) ? grp.children : [];
    const grpShare = customization.tokens > 0 ? Math.round((grp.tokens / customization.tokens) * 100) : 0;
    const left = document.createElement('span');
    left.className = 'drilldown-group-left';
    left.append(
      createDrilldownChevron(),
      Object.assign(document.createElement('span'), { className: 'drilldown-group-name', textContent: grpTitle }),
      Object.assign(document.createElement('span'), { className: 'drilldown-count', textContent: smallCount(children.length) }),
    );
    const right = document.createElement('span');
    right.className = 'drilldown-group-meta';
    right.append(
      Object.assign(document.createElement('span'), { className: 'drilldown-group-share', textContent: `${grpShare === 0 && grp.tokens > 0 ? '<1' : grpShare}%` }),
      Object.assign(document.createElement('span'), { textContent: `${count(grp.tokens)} ${tokUnit(grp.tokens)}` }),
    );
    btn.append(left, right);
    btn.addEventListener('click', () => {
      if (expandedDrilldownGroups.has(grp.name)) expandedDrilldownGroups.delete(grp.name);
      else expandedDrilldownGroups.add(grp.name);
      renderTokenBaseDrilldown(customization);
    });
    box.append(btn);

    if (isOpen && children.length) {
      const list = document.createElement('div');
      list.className = 'drilldown-items';
      const showAll = expandedDrilldownMore.has(grp.name);
      const visible = showAll || children.length <= DRILLDOWN_CAP ? children : children.slice(0, DRILLDOWN_CAP);
      const maxItemTok = Math.max(1, ...children.map(c => c.tokens || 0));
      const splitPaths = grp.id === 'rules';
      for (const child of visible) {
        const hasSub = Array.isArray(child.children) && child.children.length > 0;
        if (hasSub) {
          const srvOpen = expandedMcpServers.has(child.name);
          const srvBtn = document.createElement('button');
          srvBtn.type = 'button';
          srvBtn.className = 'drilldown-group-btn';
          srvBtn.dataset.focusKey = `mcp:${grp.name}:${child.name}`;
          srvBtn.setAttribute('aria-expanded', String(srvOpen));
          const sLeft = document.createElement('span');
          sLeft.className = 'drilldown-group-left';
          sLeft.append(
            createDrilldownChevron(),
            Object.assign(document.createElement('span'), { className: 'drilldown-group-name', textContent: child.name }),
            Object.assign(document.createElement('span'), { className: 'drilldown-count', textContent: smallCount(child.children.length) }),
          );
          srvBtn.append(sLeft, Object.assign(document.createElement('span'), { className: 'drilldown-group-meta', textContent: count(child.tokens) }));
          srvBtn.addEventListener('click', () => {
            if (expandedMcpServers.has(child.name)) expandedMcpServers.delete(child.name);
            else expandedMcpServers.add(child.name);
            renderTokenBaseDrilldown(customization);
          });
          list.append(srvBtn);
          if (srvOpen) {
            const subMax = Math.max(1, ...child.children.map(tItem => tItem.tokens || 0));
            for (const tool of child.children) {
              list.append(createDrilldownItemRow(tool.name, tool.tokens, child.tokens, subMax, tool.name, false, true));
            }
          }
        } else {
          list.append(createDrilldownItemRow(sanitizeDisplayPath(child.name), child.tokens, grp.tokens, maxItemTok, child.name, splitPaths, false));
        }
      }
      if (children.length > DRILLDOWN_CAP) {
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'drilldown-more-btn';
        moreBtn.dataset.focusKey = `more:${grp.name}`;
        moreBtn.textContent = showAll ? t('drilldownShowLess') : t('drilldownShowMore', { n: smallCount(children.length - DRILLDOWN_CAP) });
        moreBtn.addEventListener('click', () => {
          if (expandedDrilldownMore.has(grp.name)) expandedDrilldownMore.delete(grp.name);
          else expandedDrilldownMore.add(grp.name);
          renderTokenBaseDrilldown(customization);
        });
        list.append(moreBtn);
      }
      box.append(list);
    }
    nodes.push(box);
  }
  tree.replaceChildren(...nodes);
  if (focusKey) {
    for (const button of tree.querySelectorAll('button[data-focus-key]')) {
      if (button.dataset.focusKey === focusKey) {
        button.focus({ preventScroll: true });
        break;
      }
    }
  }
}

let compCopyTimer = null;
let compPopoverHideTimer = null;
let compPopoverBound = false;
function hideCompositionPopover() {
  clearTimeout(compPopoverHideTimer);
  compPopoverHideTimer = null;
  const pop = $('panel-composition-popover');
  if (pop) {
    pop.hidden = true;
    delete pop.dataset.activeId;
  }
}
function scheduleHideCompositionPopover() {
  clearTimeout(compPopoverHideTimer);
  compPopoverHideTimer = setTimeout(hideCompositionPopover, 140);
}
function ensureCompositionPopoverEvents() {
  if (compPopoverBound) return;
  const pop = $('panel-composition-popover');
  if (!pop) return;
  compPopoverBound = true;
  pop.addEventListener('pointerenter', () => { clearTimeout(compPopoverHideTimer); });
  pop.addEventListener('pointerleave', () => scheduleHideCompositionPopover());
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) hideCompositionPopover(); });
  window.addEventListener('scroll', () => { if (!pop.hidden) hideCompositionPopover(); }, true);
}
function showCompositionPopover(anchorEl, composition, segId) {
  const pop = $('panel-composition-popover');
  if (!pop || !anchorEl) return;
  const data = compositionDrilldownItems(composition, segId);
  if (!data || !data.items.length) { hideCompositionPopover(); return; }
  ensureCompositionPopoverEvents();
  clearTimeout(compPopoverHideTimer);
  const head = document.createElement('div');
  head.className = 'comp-pop-head';
  const titleWrap = document.createElement('span');
  titleWrap.className = 'comp-pop-title';
  const dot = document.createElement('i');
  dot.className = `composition-legend-dot composition-seg-${segId}`;
  dot.setAttribute('aria-hidden', 'true');
  titleWrap.append(dot, Object.assign(document.createElement('span'), { textContent: t(COMP_LABELS[segId] || 'compositionTitle') }));
  const meta = Object.assign(document.createElement('span'), {
    className: 'comp-pop-meta',
    textContent: `${t('compositionDrilldownCount', { n: smallCount(data.items.length) })} · ${compact(data.totalTokens)}`,
  });
  head.append(titleWrap, meta);
  const list = document.createElement('div');
  list.className = 'comp-pop-list';
  for (const entry of data.items) {
    const row = document.createElement('div');
    row.className = 'comp-pop-row';
    const fill = document.createElement('i');
    fill.className = 'comp-pop-fill';
    fill.style.width = `${Math.min(100, Math.max(0, Math.round((entry.share || 0) * 100)))}%`;
    const labelText = data.kind === 'breakdown'
      ? t(COMP_LABELS[entry.id] || 'compositionTitle')
      : (entry.childCount ? `${entry.displayName} (${smallCount(entry.childCount)})` : entry.displayName);
    const nameEl = Object.assign(document.createElement('span'), { className: 'comp-pop-name', textContent: labelText });
    if (entry.name) setAttr(row, 'title', `${entry.name}: ${count(entry.tokens)} ${tokUnit(entry.tokens)}`);
    const pctVal = Math.round((entry.share || 0) * 100);
    const valEl = Object.assign(document.createElement('span'), {
      className: 'comp-pop-val',
      textContent: `${compact(entry.tokens)} · ${pctVal === 0 ? '<1' : pctVal}%`,
    });
    row.append(fill, nameEl, valEl);
    list.append(row);
  }
  pop.replaceChildren(head, list);
  pop.dataset.activeId = segId;
  pop.hidden = false;
  const rect = anchorEl.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const vw = window.innerWidth || 360, vh = window.innerHeight || 600;
  const left = Math.max(8, Math.min(rect.left, vw - popRect.width - 8));
  const preferBelow = rect.bottom + 6 + popRect.height <= vh - 8 || rect.top < popRect.height + 14;
  const top = preferBelow
    ? Math.min(vh - popRect.height - 8, rect.bottom + 6)
    : Math.max(8, rect.top - popRect.height - 6);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}
function renderPanelPieReadout(segId = null) {
  const box = $('panel-composition-pie-readout');
  if (!box) return;
  const entry = segId ? panelPieReadoutState.byId.get(segId) : null;
  if (entry) {
    const pctEl = Object.assign(document.createElement('div'), { className: 'pie-readout-pct', textContent: entry.pctText });
    const title = document.createElement('div');
    title.className = 'pie-readout-title';
    const dot = document.createElement('i');
    dot.className = `pie-readout-dot composition-seg-${entry.id}`;
    dot.setAttribute('aria-hidden', 'true');
    const name = Object.assign(document.createElement('span'), { className: 'pie-readout-name', textContent: entry.label });
    title.append(dot, name);
    const meta = Object.assign(document.createElement('div'), {
      className: 'pie-readout-meta',
      textContent: `${compact(entry.tokens)} ${tokUnit(entry.tokens)}`,
    });
    box.replaceChildren(pctEl, title, meta);
    return;
  }
  const s = panelPieReadoutState.summary;
  if (!s) { box.replaceChildren(); return; }
  const nodes = [
    Object.assign(document.createElement('div'), { className: 'pie-readout-pct', textContent: s.usedPctText }),
  ];
  const subText = s.remainingText || s.ratioText;
  if (subText) {
    const sub = document.createElement('div');
    sub.className = 'pie-readout-title';
    sub.append(Object.assign(document.createElement('span'), { className: 'pie-readout-name', textContent: subText }));
    nodes.push(sub);
  }
  box.replaceChildren(...nodes);
}
function setCompositionHover(segId) {
  const section = $('panel-context-composition');
  if (!section) return;
  const active = typeof segId === 'string' && segId.length > 0;
  section.classList.toggle('has-hover', active);
  const bucketId = active ? (panelPieReadoutState.memberToBucket.get(segId) || segId) : null;
  const groupMembers = active && panelPieReadoutState.bucketMembers.has(segId) ? new Set(panelPieReadoutState.bucketMembers.get(segId)) : null;
  for (const el of section.querySelectorAll('[data-seg-id]')) {
    const elId = el.dataset.segId;
    const isPieSlice = el.classList.contains('composition-pie-slice');
    const match = active && (isPieSlice ? elId === bucketId : (elId === segId || Boolean(groupMembers && groupMembers.has(elId))));
    el.classList.toggle('is-seg-active', match);
  }
  if (compositionView === 'pie') renderPanelPieReadout(active ? segId : null);
}

function renderContextComposition(composition) {
  const section = $('panel-context-composition'), trendSection = $('panel-context-trend');
  const usable = Boolean(composition && Number.isSafeInteger(composition.usedTokens) && Number.isSafeInteger(composition.maxTokens) && composition.maxTokens > 0 && Array.isArray(composition.segments) && composition.segments.some(s => s.id !== 'remaining'));
  hidden('panel-context-composition', !usable);
  if (usable && section) {
    const isHost = composition.source === 'host-token-groups';
    const injection = composition.customization?.available ? t('compositionCustomizationValue', { tokens: compact(composition.customization.tokens) }) : '';
    const sourceKey = COMP_SOURCES[composition.source];
    const sourceTag = sourceKey ? t(sourceKey) : '';
    text('panel-composition-source', isHost ? sourceTag : [injection || t('compositionCustomizationValue', { tokens: '—' }), sourceTag].filter(Boolean).join(' · '));
    setAttr(section, 'title', t('compositionBasis', { source: sourceTag || '—' }));

    setAttr($('comp-view-bar'), 'aria-pressed', String(compositionView === 'bar'));
    setAttr($('comp-view-pie'), 'aria-pressed', String(compositionView === 'pie'));
    setAttr($('comp-view-list'), 'aria-pressed', String(compositionView === 'list'));
    setAttr($('comp-view-map'), 'aria-pressed', String(compositionView === 'map'));

    const meter = $('panel-composition-meter'), pieStage = $('panel-composition-pie'), pieSvg = $('panel-composition-pie-svg'), matrix = $('panel-composition-matrix'), legend = $('panel-composition-legend');
    hidden('panel-composition-meter', compositionView === 'map' || compositionView === 'pie');
    hidden('panel-composition-pie', compositionView !== 'pie');
    hidden('panel-composition-matrix', compositionView !== 'map');
    const sig = JSON.stringify([composition.segments, composition.usedTokens, composition.maxTokens, composition.source, composition.chatBreakdown || null, composition.customization?.budget ?? null, composition.customization?.drilldown ?? null, compositionView, language.language]);
    if (meter && meter.dataset.signature !== sig) {
      meter.dataset.signature = sig;
      setCompositionHover(null);
      hideCompositionPopover();
      const visibleRaw = composition.segments.filter(s => s.fraction > 0 && s.tokens > 0);
      const nonRemSorted = visibleRaw.filter(s => s.id !== 'remaining').sort((a, b) => b.fraction - a.fraction);
      const remSeg = visibleRaw.find(s => s.id === 'remaining');
      const visible = remSeg ? [...nonRemSorted, remSeg] : nonRemSorted;
      const widths = adjustCompositionWidths(visible, 1.6);
      const exactSet = new Set(['customization', 'systemPrompt', 'mcpTools', 'subagents', 'subagentNotifications', 'skills', 'plugins', 'rules', 'systemTools', 'tools', 'chatMessages', 'compactionSummary']);
      const formatSlicePct = fraction => {
        const raw = fraction * 100;
        if (raw > 0 && raw < 1) return '<1%';
        return `${Number(raw.toFixed(1))}%`;
      };
      const tipFor = seg => {
        const label = t(COMP_LABELS[seg.id] || 'compositionTitle');
        const pctVal = Math.round(seg.fraction * 100);
        if (seg.id === 'remaining') return `${label}: ${count(seg.tokens)} ${tokUnit(seg.tokens)} (${pctVal === 0 ? '<1' : pctVal}%)`;
        const tag = exactSet.has(seg.id) ? t('compositionExactTag') : t('compositionEstimateTag');
        return `${label}: ${count(seg.tokens)} ${tokUnit(seg.tokens)} (${pctVal === 0 ? '<1' : pctVal}% · ${tag})`;
      };
      const bindHover = (el, id) => {
        el.dataset.segId = id;
        el.addEventListener('pointerenter', () => setCompositionHover(id));
        el.addEventListener('pointerleave', () => setCompositionHover(null));
      };
      meter.replaceChildren(...visible.map((seg, i) => {
        const bar = document.createElement('i');
        bar.className = `composition-seg-${seg.id}`;
        bar.style.width = `${widths[i].toFixed(3)}%`;
        setAttr(bar, 'title', tipFor(seg));
        bindHover(bar, seg.id);
        return bar;
      }));
      if (pieSvg) {
        if (compositionView === 'pie') {
          const NS = 'http://www.w3.org/2000/svg';
          const slices = language.compositionPieSlices(visible);
          const byId = new Map();
          const memberToBucket = new Map();
          const bucketMembers = new Map();
          for (const seg of visible) {
            const label = t(COMP_LABELS[seg.id] || 'compositionTitle');
            byId.set(seg.id, { id: seg.id, label, tokens: seg.tokens, pctText: formatSlicePct(seg.fraction) });
          }
          for (const slice of slices) {
            if (slice.grouped) {
              const grpLabel = t('compositionConfigGroup', { n: slice.count });
              byId.set(slice.id, { id: slice.id, label: grpLabel, tokens: slice.tokens, pctText: formatSlicePct(slice.fraction) });
              bucketMembers.set(slice.id, slice.memberIds);
            }
            for (const memberId of slice.memberIds) memberToBucket.set(memberId, slice.id);
          }
          const usedPctRaw = (composition.usedTokens / composition.maxTokens) * 100;
          const usedPctText = `${Number(usedPctRaw.toFixed(1))}%`;
          const remainingTokens = Math.max(0, composition.maxTokens - composition.usedTokens);
          panelPieReadoutState = {
            byId,
            memberToBucket,
            bucketMembers,
            summary: {
              usedPctText,
              ratioText: `${compact(composition.usedTokens)} / ${compact(composition.maxTokens)}`,
              remainingText: remainingTokens > 0 ? t('contextRemainingShort', { remaining: compact(remainingTokens) }) : '',
            },
          };
          const trackCircle = document.createElementNS(NS, 'circle');
          trackCircle.setAttribute('class', 'composition-pie-track');
          trackCircle.setAttribute('cx', '70');
          trackCircle.setAttribute('cy', '70');
          trackCircle.setAttribute('r', '51');
          trackCircle.setAttribute('stroke-width', '18');
          const sliceNodes = slices.map(slice => {
            const path = document.createElementNS(NS, 'path');
            path.setAttribute('class', `composition-pie-slice composition-seg-${slice.id}${slice.isFullCircle ? ' is-full' : ''}`);
            path.setAttribute('d', slice.path);
            if (slice.isFullCircle) path.setAttribute('fill-rule', 'evenodd');
            path.setAttribute('tabindex', '0');
            const tip = slice.grouped
              ? `${t('compositionConfigGroup', { n: slice.count })}: ${count(slice.tokens)} ${tokUnit(slice.tokens)} (${formatSlicePct(slice.fraction)})`
              : tipFor(slice.item);
            path.setAttribute('aria-label', tip);
            const titleNode = document.createElementNS(NS, 'title');
            titleNode.textContent = tip;
            path.append(titleNode);
            bindHover(path, slice.id);
            path.addEventListener('focus', () => setCompositionHover(slice.id));
            path.addEventListener('blur', () => setCompositionHover(null));
            return path;
          });
          pieSvg.replaceChildren(trackCircle, ...sliceNodes);
          renderPanelPieReadout(null);
        } else {
          panelPieReadoutState = { summary: null, byId: new Map(), memberToBucket: new Map(), bucketMembers: new Map() };
          pieSvg.replaceChildren();
        }
      }
      if (matrix) {
        if (compositionView === 'map') {
          const cells = apportionContextCells(visible, 100);
          const dots = [];
          for (const entry of cells) {
            const tip = tipFor(entry);
            for (let k = 0; k < entry.cells; k++) {
              const dot = document.createElement('span');
              dot.className = `composition-matrix-cell composition-seg-${entry.id}`;
              setAttr(dot, 'title', tip);
              bindHover(dot, entry.id);
              dots.push(dot);
            }
          }
          matrix.replaceChildren(...dots);
        } else {
          matrix.replaceChildren();
        }
      }
      if (legend) {
        legend.classList.toggle('is-list', compositionView === 'list');
        legend.replaceChildren(...nonRemSorted.map(seg => {
          const item = document.createElement('span');
          item.className = 'composition-legend-item';
          const left = document.createElement('span');
          left.className = 'composition-legend-left';
          const dot = document.createElement('i');
          dot.className = `composition-legend-dot composition-seg-${seg.id}`;
          dot.setAttribute('aria-hidden', 'true');
          const pctVal = Math.round(seg.fraction * 100), pctText = pctVal === 0 ? '<1%' : `${pctVal}%`;
          const drilldownData = compositionDrilldownItems(composition, seg.id);
          const nameSpan = document.createElement('span');
          nameSpan.className = drilldownData ? 'composition-legend-name has-drilldown' : 'composition-legend-name';
          nameSpan.textContent = t(COMP_LABELS[seg.id] || 'compositionTitle');
          left.append(dot, nameSpan);
          const right = document.createElement('span');
          right.className = 'composition-legend-val';
          if (compositionView === 'list') {
            const tag = exactSet.has(seg.id) ? t('compositionExactTag') : t('compositionEstimateTag');
            right.textContent = `${compact(seg.tokens)} (${pctText} · ${tag})`;
          } else {
            right.textContent = `${compact(seg.tokens)} · ${pctText}`;
          }
          item.append(left, right);
          setAttr(item, 'title', tipFor(seg));
          bindHover(item, seg.id);
          if (drilldownData) {
            item.dataset.drilldownId = seg.id;
            item.tabIndex = 0;
            item.addEventListener('pointerenter', () => showCompositionPopover(item, composition, seg.id));
            item.addEventListener('pointerleave', () => scheduleHideCompositionPopover());
            item.addEventListener('focusin', () => showCompositionPopover(item, composition, seg.id));
            item.addEventListener('focusout', () => scheduleHideCompositionPopover());
          }
          return item;
        }));
      }
    }
    const topItems = extractTopContextItems(composition, 5);
    const topWrap = $('panel-composition-top'), topList = $('panel-composition-top-list');
    hidden('panel-composition-top', !topItems.length);
    if (topWrap && topList && topItems.length) {
      text('panel-composition-top-meta', `${compact(topItems.reduce((s, it) => s + it.tokens, 0))} ${tokUnit(2)}`);
      const topSig = JSON.stringify([topItems.map(it => [it.name, it.tokens, it.groupId]), language.language]);
      if (topList.dataset.signature !== topSig) {
        topList.dataset.signature = topSig;
        topList.replaceChildren(...topItems.map(item => {
          const row = document.createElement('div');
          row.className = 'composition-top-row';
          setAttr(row, 'title', `${item.path}: ${count(item.tokens)} ${tokUnit(item.tokens)}`);
          const left = document.createElement('span');
          left.className = 'composition-top-left';
          const dot = document.createElement('i');
          dot.className = `composition-legend-dot composition-seg-${item.groupId}`;
          dot.setAttribute('aria-hidden', 'true');
          left.append(dot, Object.assign(document.createElement('span'), { className: 'composition-top-name', textContent: item.name }));
          const pctVal = Math.round(item.share * 100);
          const val = Object.assign(document.createElement('span'), {
            className: 'composition-top-val',
            textContent: `${compact(item.tokens)} (${pctVal === 0 ? '<1' : pctVal}%)`,
          });
          row.append(left, val);
          return row;
        }));
      }
    }
    renderTokenBaseDrilldown(composition.customization);
  } else {
    hidden('panel-composition-top', true);
    hidden('panel-token-base-drilldown', true);
  }

  const trend = composition?.trend;
  const trendOk = Boolean(trend && Array.isArray(trend.points) && trend.points.length >= 2);
  hidden('panel-context-trend', !trendOk);
  if (!trendSection || !trendOk) return;

  setAttr($('trend-mode-total'), 'aria-pressed', String(trendMode === 'total'));
  setAttr($('trend-mode-delta'), 'aria-pressed', String(trendMode === 'delta'));

  const points = trend.points;
  const svg = $('panel-trend-svg');
  const sig = JSON.stringify([points.map(p => [p.inputTokens, p.anchor ?? null]), trend.markers, trendMode, language.language]);
  if (svg && svg.dataset.signature !== sig) {
    svg.dataset.signature = sig;
    const NS = 'http://www.w3.org/2000/svg', W = 280, H = 42, P = 3;
    const svgEl = (tag, attrs, children = []) => {
      const el = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      el.append(...children);
      return el;
    };
    const x = idx => P + (W - 2 * P) * (idx / (points.length - 1));
    const markerEls = (Array.isArray(trend.markers) ? trend.markers : []).map(m => {
      const at = x(Math.min(Math.max(m.pointIndex || 0, 0), points.length - 1));
      const label = m.kind === 'checkpoint' ? t('trendCheckpoint') : t('trendCompaction');
      const reclaimed = Number.isFinite(m.before) && Number.isFinite(m.after) && m.before > m.after ? ` (${t('trendReclaimed', { tokens: compact(m.before - m.after) })})` : '';
      const share = Number.isFinite(m.peakFraction) ? ` · ${t('trendPeakShare', { pct: Math.round(m.peakFraction * 100) })}` : '';
      const peak = m.peak ? ` · ${t('trendPeakTrigger')}` : '';
      const tip = `${label}: ${Number.isFinite(m.before) ? count(m.before) : '—'} → ${Number.isFinite(m.after) ? count(m.after) : '—'}${reclaimed}${share}${peak}`;
      return svgEl('g', { class: 'trend-marker-group' }, [
        svgEl('title', {}, [document.createTextNode(tip)]),
        svgEl('line', { class: m.peak ? 'trend-marker trend-marker-peak' : 'trend-marker', x1: at, x2: at, y1: P, y2: H - P }),
        svgEl('line', { class: 'trend-marker-hit', x1: at, x2: at, y1: P, y2: H - P }),
      ]);
    });

    if (trendMode === 'delta') {
      hidden('panel-trend-ref-200k', true);
      const deltas = points.map((p, i) => i === 0 ? p.inputTokens : p.inputTokens - points[i - 1].inputTokens);
      const absMax = Math.max(1, ...deltas.map(d => Math.abs(d)));
      const midY = H / 2;
      const barW = Math.max(1.5, ((W - 2 * P) / points.length) * 0.72);
      const bars = deltas.map((d, i) => {
        const cx = P + ((i + 0.5) / points.length) * (W - 2 * P) - barW / 2;
        const barH = Math.max(1, (Math.abs(d) / absMax) * (midY - P));
        const y = d >= 0 ? midY - barH : midY;
        const anchor = points[i]?.anchor;
        const hasAnchor = Number.isInteger(anchor) && anchor >= 0;
        const bar = svgEl('rect', {
          class: `${d >= 0 ? 'trend-bar-pos' : 'trend-bar-neg'}${hasAnchor ? ' trend-bar-clickable' : ''}`,
          x: cx.toFixed(1), y: y.toFixed(1), width: barW.toFixed(1), height: barH.toFixed(1), rx: '0.8',
          ...(hasAnchor ? { 'data-anchor-step': String(anchor) } : {}),
        }, [svgEl('title', {}, [document.createTextNode(`#${i + 1}: ${d >= 0 ? '+' : ''}${count(d)}${hasAnchor ? ` · #${anchor}` : ''}`)])]);
        if (hasAnchor) bar.addEventListener('click', () => { void jumpToAuditStep(anchor); });
        return bar;
      });
      const zeroLine = svgEl('line', { class: 'trend-zero', x1: P, x2: W - P, y1: midY, y2: midY });
      svg.replaceChildren(zeroLine, ...bars, ...markerEls);
    } else {
      const max = Math.max(1, ...points.map(p => p.inputTokens || 0));
      const y = val => H - P - (H - 2 * P) * ((val || 0) / max);
      const showRef200k = max > 200_000;
      hidden('panel-trend-ref-200k', !showRef200k);
      if (showRef200k) {
        text('panel-trend-ref-200k', t('trendRef200k'));
        setAttr($('panel-trend-ref-200k'), 'title', t('trendRef200kTitle'));
      }
      const refEls = showRef200k ? [
        svgEl('line', { class: 'trend-ref-200k', x1: P, x2: W - P, y1: y(200_000).toFixed(1), y2: y(200_000).toFixed(1) }, [
          svgEl('title', {}, [document.createTextNode(t('trendRef200kTitle'))]),
        ]),
      ] : [];
      const path = svgEl('path', {
        class: 'trend-line',
        d: `M${x(0)} ${y(points[0].inputTokens)}` + points.slice(1).map((p, i) => `L${x(i + 1)} ${y(p.inputTokens)}`).join(''),
      });
      const pointHits = points.map((p, i) => {
        const anchor = p?.anchor;
        if (!Number.isInteger(anchor) || anchor < 0) return null;
        const circle = svgEl('circle', {
          class: 'trend-point-hit',
          cx: String(x(i)),
          cy: Number(y(p.inputTokens)).toFixed(1),
          r: '4',
          'data-anchor-step': String(anchor),
        }, [svgEl('title', {}, [document.createTextNode(`#${i + 1}: ${count(p.inputTokens)} · #${anchor}`)])]);
        circle.addEventListener('click', () => { void jumpToAuditStep(anchor); });
        return circle;
      }).filter(Boolean);
      svg.replaceChildren(...refEls, ...markerEls, path, ...pointHits);
    }
  }

  text('panel-trend-sample', t('trendSample', { n: count(trend.totalRequests ?? points.length) }));
  setAttr(trendSection, 'title', t('trendBasis'));

  const markersList = $('panel-trend-markers');
  if (markersList) {
    const markers = Array.isArray(trend.markers) ? trend.markers.slice(-4) : [];
    hidden('panel-trend-markers', !markers.length);
    if (markers.length) {
      markersList.replaceChildren(...markers.map(m => {
        const label = m.kind === 'checkpoint' ? t('trendCheckpoint') : t('trendCompaction');
        const beforeShort = Number.isFinite(m.before) ? compact(m.before) : '—';
        const afterShort = Number.isFinite(m.after) ? compact(m.after) : '—';
        const beforeFull = Number.isFinite(m.before) ? count(m.before) : '—';
        const afterFull = Number.isFinite(m.after) ? count(m.after) : '—';
        const reclaimed = Number.isFinite(m.before) && Number.isFinite(m.after) && m.before > m.after ? ` (${t('trendReclaimed', { tokens: compact(m.before - m.after) })})` : '';
        const pct = Number.isFinite(m.peakFraction) ? Math.round(m.peakFraction * 100) : null;
        const badgeShare = pct !== null ? ` · ▲${pct}%` : '';
        const tipShare = pct !== null ? ` · ${t('trendPeakShare', { pct })}` : '';
        const peak = m.peak ? ` · ${t('trendPeakTrigger')}` : '';
        return Object.assign(document.createElement('span'), {
          className: m.peak ? 'trend-marker-badge trend-marker-badge-peak' : 'trend-marker-badge',
          textContent: `${label}: ${beforeShort} → ${afterShort}${badgeShare}`,
          title: `${label}: ${beforeFull} → ${afterFull}${reclaimed}${tipShare}${peak}`,
        });
      }));
    }
  }
}

async function loadRequestLogs(force = false) {
  const epoch = ++requestsEpoch;
  requestsLoading = true;
  requestsError = null;
  renderRequestsView();
  try {
    const params = new URLSearchParams({
      scope: requestsScope,
      role: requestsRole,
      page: String(requestsPage),
      pageSize: '50',
    });
    const cid = activeConversationId() || snapshot?.speed?.conversationId || null;
    if (requestsScope === 'session' && cid) params.set('conversationId', cid);
    if (requestsModel) params.set('model', requestsModel);
    if (force) params.set('force', '1');
    const res = await transportFetch(`/api/request-logs?${params}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(t('requestsUnavailable'));
    const data = await res.json();
    if (epoch !== requestsEpoch) return;
    requestsData = data;
    requestsPage = data?.page || 1;
  } catch (err) {
    if (epoch !== requestsEpoch) return;
    requestsError = err?.message || t('requestsUnavailable');
  } finally {
    if (epoch === requestsEpoch) {
      requestsLoading = false;
      renderRequestsView();
    }
  }
}

function formatReqTime(ms) {
  if (!Number.isSafeInteger(ms)) return '—';
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatReqFullTime(ms) {
  if (!Number.isSafeInteger(ms)) return '—';
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function reqRoleLabel(role) {
  if (role === 'main' || role === 'coordinator') return t('reqRoleBadgeMain');
  if (role === 'worker') return t('reqRoleBadgeWorker');
  if (role === 'monitor') return t('reqRoleBadgeMonitor');
  if (role === 'sidecar') return t('reqRoleBadgeSidecar');
  return '';
}

function reqRateBasisText(item) {
  if (item.rateStatus === 'ok') return t('reqRateOk');
  if (item.rateStatus === 'short') return t('reqRateShort');
  if (item.rateStatus === 'buffered') return t('reqRateBuffered');
  return t('reqRateUnavailable');
}

function reqTimeBasisText(basis) {
  if (basis === 'request-start') return t('reqTimeRequestStart');
  if (basis === 'planner-created') return t('reqTimePlannerCreated');
  return t('reqTimeUnknown');
}

function renderRequestDetailDrawer() {
  const drawer = $('requests-detail-drawer'), body = $('requests-detail-body'), inspectBtn = $('requests-inspect-session');
  if (!drawer || !body) return;
  const items = Array.isArray(requestsData?.items) ? requestsData.items : [];
  const item = selectedRequestId ? items.find(r => r.id === selectedRequestId) || null : null;
  hidden('requests-detail-drawer', !item);
  if (!item) { body.replaceChildren(); return; }

  hidden('requests-inspect-session', !item.conversationId);
  if (inspectBtn) inspectBtn.dataset.conversationId = item.conversationId || '';

  const mkRow = (k, v) => {
    const row = document.createElement('div');
    row.className = 'req-detail-row';
    row.append(
      Object.assign(document.createElement('span'), { className: 'req-detail-k', textContent: k }),
      Object.assign(document.createElement('span'), { className: 'req-detail-v', textContent: v, title: v }),
    );
    return row;
  };
  const mkCard = (title, rows, note = '') => {
    const card = document.createElement('div');
    card.className = 'req-detail-card';
    card.append(Object.assign(document.createElement('div'), { className: 'req-detail-sec', textContent: title }), ...rows);
    if (note) card.append(Object.assign(document.createElement('div'), { className: 'req-detail-note', textContent: note }));
    return card;
  };

  const tokRows = [
    mkRow(t('reqColInput'), item.uncached !== null ? count(item.uncached) : '—'),
    mkRow(t('cacheRead'), item.cacheRead !== null ? count(item.cacheRead) : '—'),
    mkRow(t('cacheWrite'), item.cacheWrite !== null ? count(item.cacheWrite) : '—'),
    mkRow(t('reqColOutput'), item.output !== null ? count(item.output) : '—'),
    mkRow(t('reqDetailVisibleThinking'), (item.responseOutput !== null || item.thinkingOutput !== null)
      ? `${item.responseOutput !== null ? count(item.responseOutput) : '—'} / ${item.thinkingOutput !== null ? count(item.thinkingOutput) : '—'}`
      : '—'),
    mkRow(t('reqColCache'), item.cacheHitRate !== null ? percent(item.cacheHitRate) : '—'),
  ];

  const speedVal = item.tps !== null
    ? `${rate(item.tps)} tok/s`
    : (item.rawDecodeTps !== null ? `— (${rate(item.rawDecodeTps)} raw)` : '—');
  const timingRows = [
    mkRow(t('reqColSpeed'), speedVal),
    mkRow(t('e2eSpeed'), item.e2eTps !== null ? `${rate(item.e2eTps)} tok/s` : '—'),
    mkRow(t('reqColTtft'), item.ttft !== null ? `${item.ttft.toFixed(2)}s` : '—'),
    mkRow(t('reqDetailDuration'), item.duration !== null ? `${item.duration.toFixed(2)}s` : '—'),
    mkRow(t('reqDetailRateBasis'), reqRateBasisText(item)),
  ];

  const costRows = item.priced && item.costBreakdown ? [
    mkRow(t('reqColCost'), formatReqUsd(item.estimatedCostUsd)),
    mkRow(t('reqColInput'), formatReqUsd(item.costBreakdown.inputUsd)),
    mkRow(t('cacheRead'), formatReqUsd(item.costBreakdown.cacheReadUsd)),
    ...(item.costBreakdown.cacheWriteUsd > 0 ? [mkRow(t('cacheWrite'), formatReqUsd(item.costBreakdown.cacheWriteUsd))] : []),
    mkRow(t('reqColOutput'), formatReqUsd(item.costBreakdown.outputUsd)),
  ] : [mkRow(t('reqColCost'), t('reqDetailUnpriced'))];

  const metaRows = [
    mkRow(t('reqColModel'), item.model || '—'),
    mkRow(t('reqColTime'), formatReqFullTime(item.at)),
    mkRow(t('reqDetailTimeBasis'), reqTimeBasisText(item.timeBasis)),
    mkRow(t('sessionRoleLabel'), reqRoleLabel(item.role) || '—'),
    mkRow(t('reqDetailSession'), item.sessionTitle || (item.conversationId ? item.conversationId.slice(0, 8) : '—')),
    ...(item.stepIndex !== null ? [mkRow(t('auditTabSteps'), t('auditStepRef', { n: item.stepIndex }))] : []),
  ];

  body.replaceChildren(
    mkCard(t('reqDetailTokens'), tokRows, t('reqDetailCacheFormula')),
    mkCard(t('reqDetailTiming'), timingRows),
    mkCard(t('reqDetailCost'), costRows, t('reqDetailCostNote')),
    mkCard(t('reqDetailSession'), metaRows),
  );
}

const REQ_DD_CONFIG = {
  scope: { triggerId: 'requests-scope', labelId: 'requests-scope-label', menuId: 'requests-scope-menu' },
  model: { triggerId: 'requests-model', labelId: 'requests-model-label', menuId: 'requests-model-menu' },
  role: { triggerId: 'requests-role', labelId: 'requests-role-label', menuId: 'requests-role-menu' },
};
let openReqDropdown = null;

function reqModelBrand(model) {
  const s = String(model || '').toLowerCase();
  if (!s) return 'generic';
  if (/gemini|hydrogen|carbon|neon|argon|google|gemma|palm|imagen/.test(s)) return 'gemini';
  if (/claude|anthropic|opus|sonnet|haiku/.test(s)) return 'claude';
  if (/gpt|openai|codex|\bo1\b|\bo3\b|\bo4\b/.test(s)) return 'openai';
  return 'generic';
}

function createReqBrandIcon(model, sm = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const brand = reqModelBrand(model);
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', `req-brand-icon is-${brand}${sm ? ' is-sm' : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#brand-${brand}`);
  svg.append(use);
  return svg;
}

function createReqCheckSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'req-dd-check');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'm3.5 8.5 3 3 6-6.5');
  svg.append(p);
  return svg;
}

function getReqDropdownOptions(kind) {
  if (kind === 'scope') {
    return [
      { value: 'session', label: t('requestsScopeSession') },
      { value: 'local', label: t('requestsScopeLocal') },
      { value: 'account', label: t('requestsScopeAccount') },
    ];
  }
  if (kind === 'role') {
    return [
      { value: 'all', label: t('requestsAllRoles') },
      { value: 'main', label: t('requestsRoleMain') },
      { value: 'worker', label: t('requestsRoleWorker') },
    ];
  }
  const models = Array.isArray(requestsData?.models) ? requestsData.models : [];
  return [
    { value: '', label: t('requestsAllModels') },
    ...models.map(m => ({ value: m, label: m })),
  ];
}

function getReqDropdownValue(kind) {
  if (kind === 'scope') return requestsScope;
  if (kind === 'role') return requestsRole;
  return requestsModel;
}

function selectReqDropdownValue(kind, val) {
  closeReqDropdowns(true);
  if (kind === 'scope') {
    if (requestsScope === val) return;
    requestsScope = val || 'session';
  } else if (kind === 'role') {
    if (requestsRole === val) return;
    requestsRole = val || 'all';
  } else {
    if (requestsModel === val) return;
    requestsModel = val || '';
  }
  requestsPage = 1;
  selectedRequestId = null;
  syncReqDropdownTriggers();
  void loadRequestLogs(false);
}

function syncReqDropdownTriggers() {
  for (const kind of ['scope', 'model', 'role']) {
    const cfg = REQ_DD_CONFIG[kind];
    const trigger = $(cfg.triggerId);
    const val = getReqDropdownValue(kind);
    const opts = getReqDropdownOptions(kind);
    const match = opts.find(o => o.value === val) || opts[0];
    text(cfg.labelId, match ? match.label : '');
    if (trigger) {
      setAttr(trigger, 'title', match ? match.label : '');
      const isFiltered = (kind === 'scope' && val !== 'session') || (kind === 'model' && Boolean(val)) || (kind === 'role' && val !== 'all');
      if (isFiltered) trigger.dataset.active = 'true';
      else delete trigger.dataset.active;
    }
  }
}

function positionReqDropdown(kind) {
  const cfg = REQ_DD_CONFIG[kind];
  const trigger = $(cfg.triggerId), menu = $(cfg.menuId);
  if (!trigger || !menu || menu.hidden) return;
  const r = trigger.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  menu.style.left = '0px';
  menu.style.top = '0px';
  const mw = menu.offsetWidth || 150, mh = menu.offsetHeight || 120;
  const left = Math.max(8, Math.min(vw - mw - 8, r.right - mw));
  const below = r.bottom + 5;
  const above = r.top - mh - 5;
  const top = (below + mh <= vh - 8 || above < 8) ? Math.min(vh - mh - 8, below) : above;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(Math.max(8, top))}px`;
}

function closeReqDropdowns(restoreFocus = false) {
  if (!openReqDropdown) return;
  const kind = openReqDropdown;
  openReqDropdown = null;
  const cfg = REQ_DD_CONFIG[kind];
  const trigger = $(cfg.triggerId), menu = $(cfg.menuId);
  if (menu) menu.hidden = true;
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }
}

function openReqDropdownMenu(kind) {
  if (openReqDropdown === kind) { closeReqDropdowns(true); return; }
  closeReqDropdowns(false);
  const cfg = REQ_DD_CONFIG[kind];
  const trigger = $(cfg.triggerId), menu = $(cfg.menuId);
  if (!trigger || !menu) return;
  const curVal = getReqDropdownValue(kind);
  const opts = getReqDropdownOptions(kind);
  menu.replaceChildren(...opts.map(opt => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'req-dd-opt';
    btn.dataset.value = opt.value;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(opt.value === curVal));
    btn.tabIndex = -1;
    const lead = document.createElement('span');
    lead.className = 'req-dd-opt-lead';
    if (kind === 'model' && opt.value) lead.append(createReqBrandIcon(opt.value, true));
    lead.append(Object.assign(document.createElement('span'), { className: 'req-dd-opt-text', textContent: opt.label, title: opt.label }));
    btn.append(lead, createReqCheckSvg());
    btn.addEventListener('click', () => selectReqDropdownValue(kind, opt.value));
    return btn;
  }));
  menu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  openReqDropdown = kind;
  positionReqDropdown(kind);
  (menu.querySelector('[aria-selected=true]') || menu.firstElementChild)?.focus({ preventScroll: true });
}

function renderRequestsView() {
  if (panelView !== 'requests') return;
  const tbody = $('requests-tbody');
  syncReqDropdownTriggers();

  if (requestsLoading && !requestsData) {
    text('requests-status', t('requestsLoading'));
    hidden('requests-status', false);
    hidden('requests-table-wrap', true);
    hidden('requests-pagination', true);
    hidden('requests-detail-drawer', true);
    return;
  }
  if (requestsError) {
    text('requests-status', requestsError);
    hidden('requests-status', false);
    hidden('requests-table-wrap', true);
    hidden('requests-pagination', true);
    hidden('requests-detail-drawer', true);
    return;
  }
  const data = requestsData;
  if (!data) return;

  const models = Array.isArray(data.models) ? data.models : [];
  if (requestsModel && !models.includes(requestsModel)) requestsModel = '';
  syncReqDropdownTriggers();

  const total = data.total || 0;
  text('requests-total-badge', count(total));
  setAttr($('requests-total-badge'), 'title', t('requestsCount', { n: count(total) }));
  text('requests-models-badge', count((Array.isArray(data.models) ? data.models : []).length));
  const items = Array.isArray(data.items) ? data.items : [];
  if (requestsScope === 'account' && data.accountAvailable === false) {
    text('requests-status', t('requestsAccountUnavailable'));
    hidden('requests-status', false);
    hidden('requests-table-wrap', true);
    hidden('requests-pagination', true);
    hidden('requests-detail-drawer', true);
    return;
  }
  if (!items.length) {
    text('requests-status', t('requestsEmpty'));
    hidden('requests-status', false);
    hidden('requests-table-wrap', true);
    hidden('requests-pagination', true);
    hidden('requests-detail-drawer', true);
    return;
  }

  hidden('requests-status', true);
  hidden('requests-table-wrap', false);
  if (tbody) {
    const rows = items.map(item => {
      const tr = document.createElement('tr');
      tr.tabIndex = 0;
      tr.dataset.requestId = item.id;
      tr.setAttribute('aria-selected', String(selectedRequestId === item.id));
      const selectRow = () => {
        selectedRequestId = selectedRequestId === item.id ? null : item.id;
        for (const rowEl of tbody.querySelectorAll('tr')) {
          rowEl.setAttribute('aria-selected', String(rowEl.dataset.requestId === selectedRequestId));
        }
        renderRequestDetailDrawer();
      };
      tr.addEventListener('click', selectRow);
      tr.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); selectRow(); } });

      const td = (cls, val, tip = '') => {
        const cell = Object.assign(document.createElement('td'), { className: cls, textContent: val });
        if (tip) setAttr(cell, 'title', tip);
        return cell;
      };
      const modelTd = document.createElement('td');
      modelTd.className = 'col-model';
      const wrap = document.createElement('span');
      wrap.className = 'req-model-cell';
      wrap.append(
        createReqBrandIcon(item.model),
        Object.assign(document.createElement('span'), { className: 'req-model-name', textContent: item.model || '—', title: item.model || '' }),
      );
      const roleTag = reqRoleLabel(item.role);
      if (roleTag) {
        const badge = Object.assign(document.createElement('span'), { className: 'req-role-pill', textContent: roleTag });
        badge.dataset.role = item.role;
        wrap.append(badge);
      }
      modelTd.append(wrap);

      const speedTip = item.tps !== null ? `${rate(item.tps)} tok/s (${t('reqRateOk')})` : reqRateBasisText(item);
      const speedTd = document.createElement('td');
      speedTd.className = `col-num col-speed${item.tps === null ? ' req-dim' : ''}`;
      setAttr(speedTd, 'title', speedTip);
      if (item.tps !== null) {
        speedTd.append(
          document.createTextNode(String(Math.round(item.tps))),
          Object.assign(document.createElement('span'), { className: 'req-unit', textContent: ' tok/s' }),
        );
      } else {
        speedTd.textContent = '—';
      }
      const ttftText = item.ttft !== null ? `${item.ttft.toFixed(1)}s` : '—';
      const costText = item.priced ? formatReqUsd(item.estimatedCostUsd) : '—';
      const cacheText = item.cacheRead !== null ? compact(item.cacheRead) : '—';
      const cacheTip = item.cacheHitRate !== null ? `${count(item.cacheRead)} (${percent(item.cacheHitRate)})` : '';

      tr.append(
        td('col-time', formatReqTime(item.at), formatReqFullTime(item.at)),
        modelTd,
        td(`col-num col-cost${item.priced ? '' : ' req-dim'}`, costText, item.priced ? t('reqDetailCostNote') : t('reqDetailUnpriced')),
        td('col-num col-input', item.uncached !== null ? count(item.uncached) : '—'),
        td('col-num col-output', item.output !== null ? count(item.output) : '—'),
        td('col-num col-cache', cacheText, cacheTip),
        speedTd,
        td(`col-num col-ttft${item.ttft === null ? ' req-dim' : ''}`, ttftText),
      );
      return tr;
    });
    tbody.replaceChildren(...rows);
  }

  const page = data.page || 1, totalPages = data.totalPages || 1, pageSize = data.pageSize || 50;
  const from = (page - 1) * pageSize + 1, to = Math.min(total, from + items.length - 1);
  hidden('requests-pagination', false);
  text('requests-page-info', t('reqPageInfo', { page: smallCount(page), totalPages: smallCount(totalPages), from: count(from), to: count(to), total: count(total) }));
  const prevBtn = $('requests-prev-btn'), nextBtn = $('requests-next-btn');
  if (prevBtn) prevBtn.disabled = page <= 1 || requestsLoading;
  if (nextBtn) nextBtn.disabled = page >= totalPages || requestsLoading;
  renderRequestDetailDrawer();
}

async function loadAudit(force = false) {
  const cid = activeConversationId() || snapshot?.speed?.conversationId || null;
  if (!cid) { auditData = null; auditError = t('auditUnavailable'); renderAuditSection(); return; }
  if (!force && auditData && auditConvId === cid && !auditLoading) { renderAuditSection(); return; }
  const epoch = ++auditEpoch;
  auditLoading = true; auditError = null; renderAuditSection();
  try {
    const params = new URLSearchParams({ conversationId: cid });
    if (force) params.set('force', '1');
    const res = await transportFetch(`/api/session-audit?${params}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(t('auditUnavailable'));
    const data = await res.json();
    if (epoch !== auditEpoch) return;
    auditData = data;
    auditConvId = cid;
  } catch (err) {
    if (epoch !== auditEpoch) return;
    auditError = err?.message || t('auditUnavailable');
  } finally {
    if (epoch === auditEpoch) {
      auditLoading = false;
      renderAuditSection();
    }
  }
}

const AUDIT_OP_META = {
  read: ['auditOpRead', 'reads'],
  edit: ['auditOpEdit', 'edits'],
  write: ['auditOpWrite', 'writes'],
  search: ['auditOpSearch', 'searches'],
};

function shortAuditModel(name) {
  return typeof name === 'string'
    ? name.replace(/^(?:Google\s+)?(?:Gemini\s+\d+(?:\.\d+)?\s+|Anthropic\s+)/i, '').trim()
    : '';
}

function renderSpikeBadges(meta, spike) {
  if (!spike || typeof spike !== 'object') return;
  let causeText = '';
  if (spike.cause === 'model-switch') {
    causeText = t('auditSpikeSwitch', { from: shortAuditModel(spike.fromModel), to: shortAuditModel(spike.toModel) });
  } else if (spike.cause === 'idle-gap' && Number.isFinite(spike.idleSeconds)) {
    causeText = t('auditSpikeIdle', { dur: language.elapsed(spike.idleSeconds) });
  } else if (spike.cause === 'post-compaction') {
    causeText = t('auditSpikePostCompact');
  } else if (spike.cause === 'uncached' && Number.isFinite(spike.uncachedTokens)) {
    causeText = t('auditSpikeUncached', { tokens: compact(spike.uncachedTokens) });
  }
  if (causeText) meta.append(Object.assign(document.createElement('span'), { className: 'audit-badge is-warn', textContent: causeText }));
  if (spike.kind === 'cache-miss' && spike.cause !== 'uncached' && Number.isFinite(spike.uncachedTokens) && spike.uncachedTokens > 0) {
    meta.append(Object.assign(document.createElement('span'), { className: 'audit-badge is-warn', textContent: t('auditSpikeUncached', { tokens: compact(spike.uncachedTokens) }) }));
  }
}

async function jumpToAuditStep(stepIndex) {
  if (!Number.isInteger(stepIndex)) return;
  const wasOpen = auditOpen;
  auditOpen = true;
  highlightedStepIndex = stepIndex;
  auditTab = 'steps';
  auditStepFilter = 'all';
  if (!wasOpen || !auditData || auditConvId !== activeConversationId() || auditLoading) {
    await loadAudit(false);
  } else {
    renderAuditSection();
  }
  const target = document.querySelector(`#audit-steps-list [data-step-index="${stepIndex}"]`);
  target?.scrollIntoView({ block: 'nearest' });
}

function renderAuditSection() {
  const section = $('panel-audit-section'), toggleBtn = $('context-audit-toggle');
  if (toggleBtn) setAttr(toggleBtn, 'aria-expanded', String(auditOpen));
  if (!section) return;
  hidden('panel-audit-section', !auditOpen);
  if (!auditOpen) return;

  for (const btn of document.querySelectorAll('[data-audit-tab]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.auditTab === auditTab));
  }
  hidden('audit-pane-files', auditTab !== 'files');
  hidden('audit-pane-commands', auditTab !== 'commands');
  hidden('audit-pane-steps', auditTab !== 'steps');

  if (auditLoading) {
    text('audit-status', t('auditLoading'));
    hidden('audit-status', false);
    return;
  }
  if (auditError) {
    text('audit-status', auditError);
    hidden('audit-status', false);
    return;
  }
  hidden('audit-status', true);
  if (!auditData) return;

  const spikesBtn = $('audit-filter-spikes');
  if (spikesBtn) {
    const spikeCount = Number.isInteger(auditData.spikeCount)
      ? auditData.spikeCount
      : (Array.isArray(auditData.steps) ? auditData.steps.filter(s => s?.spike || (Array.isArray(s?.categories) && s.categories.includes('spikes'))).length : 0);
    spikesBtn.textContent = spikeCount > 0 ? t('auditFilterSpikesCount', { n: smallCount(spikeCount) }) : t('auditFilterSpikes');
  }

  if (auditTab === 'files') {
    const pane = $('audit-pane-files');
    const files = Array.isArray(auditData.files) ? auditData.files : [];
    if (!files.length) {
      pane.replaceChildren(Object.assign(document.createElement('div'), { className: 'audit-status', textContent: t('auditEmptyFiles') }));
    } else {
      pane.replaceChildren(...files.slice(0, 120).map(f => {
        const isThrashing = Boolean(f.thrashing || f.edits >= 5);
        const row = document.createElement('div'); row.className = `audit-row${isThrashing ? ' is-warn' : ''}`;
        const top = document.createElement('div'); top.className = 'audit-row-top';
        const title = Object.assign(document.createElement('span'), { className: 'audit-row-title', textContent: f.name });
        setAttr(title, 'title', sanitizeDisplayPath(f.path));
        const opBadges = document.createElement('span'); opBadges.className = 'audit-row-meta';
        if (isThrashing) opBadges.append(Object.assign(document.createElement('span'), { className: 'audit-badge is-warn', textContent: t('auditThrashingBadge') }));
        for (const op of f.ops || []) {
          const [key, countField] = AUDIT_OP_META[op] || ['auditOpSearch', 'searches'];
          const opCount = countField && Number.isInteger(f[countField]) ? f[countField] : 0;
          const label = opCount > 0 ? `${t(key)} ×${count(opCount)}` : t(key);
          opBadges.append(Object.assign(document.createElement('span'), { className: 'audit-badge', textContent: label }));
        }
        top.append(title, opBadges);
        const meta = document.createElement('div'); meta.className = 'audit-row-meta';
        if (f.additions > 0) meta.append(Object.assign(document.createElement('span'), { className: 'audit-badge is-add', textContent: `+${count(f.additions)}` }));
        if (f.deletions > 0) meta.append(Object.assign(document.createElement('span'), { className: 'audit-badge is-del', textContent: `-${count(f.deletions)}` }));
        for (const idx of (f.stepIndices || []).slice(-4)) {
          const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'audit-step-link', textContent: `S${idx}` });
          setAttr(btn, 'title', t('auditStepRef', { n: idx }));
          btn.addEventListener('click', () => jumpToAuditStep(idx));
          meta.append(btn);
        }
        row.append(top, meta);
        return row;
      }));
    }
  } else if (auditTab === 'commands') {
    const pane = $('audit-pane-commands');
    const cmds = Array.isArray(auditData.commands) ? auditData.commands : [];
    if (!cmds.length) {
      pane.replaceChildren(Object.assign(document.createElement('div'), { className: 'audit-status', textContent: t('auditEmptyCommands') }));
    } else {
      pane.replaceChildren(...cmds.slice(0, 120).map(c => {
        const heavyCmd = Number.isInteger(c.outputTokens) && c.outputTokens >= 4000;
        const row = document.createElement('div'); row.className = `audit-row${heavyCmd ? ' is-warn' : ''}`;
        const top = document.createElement('div'); top.className = 'audit-row-top';
        const cmdEl = Object.assign(document.createElement('span'), { className: 'audit-row-title', textContent: c.command });
        setAttr(cmdEl, 'title', c.command + (c.cwd ? `\ncwd: ${sanitizeDisplayPath(c.cwd)}` : ''));
        const badge = document.createElement('span');
        badge.className = `audit-badge ${c.exitCode === 0 ? 'is-ok' : c.exitCode !== null ? 'is-err' : ''}`;
        badge.textContent = c.exitCode !== null ? t('auditExitCode', { code: c.exitCode }) : (c.status === 'RUNNING' ? t('auditRunning') : '—');
        top.append(cmdEl, badge);
        const meta = document.createElement('div'); meta.className = 'audit-row-meta';
        if (Number.isInteger(c.outputTokens) && c.outputTokens >= 1000) {
          meta.append(Object.assign(document.createElement('span'), { className: `audit-badge${heavyCmd ? ' is-warn' : ''}`, textContent: t('auditCommandTokens', { tokens: compact(c.outputTokens) }) }));
        }
        if (c.durationMs !== null) meta.append(Object.assign(document.createElement('span'), { textContent: language.elapsed(c.durationMs / 1000) }));
        if (c.cwd) meta.append(Object.assign(document.createElement('span'), { textContent: sanitizeDisplayPath(c.cwd).split('/').at(-1) || '' }));
        const link = Object.assign(document.createElement('button'), { type: 'button', className: 'audit-step-link', textContent: `S${c.stepIndex}` });
        link.addEventListener('click', () => jumpToAuditStep(c.stepIndex));
        meta.append(link);
        row.append(top, meta);
        return row;
      }));
    }
  } else if (auditTab === 'steps') {
    for (const btn of document.querySelectorAll('[data-step-filter]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.stepFilter === auditStepFilter));
    }
    const list = $('audit-steps-list');
    const allSteps = Array.isArray(auditData.steps) ? auditData.steps : [];
    const filtered = auditStepFilter === 'all' ? allSteps : allSteps.filter(s => Array.isArray(s.categories) && s.categories.includes(auditStepFilter));
    if (!filtered.length) {
      list.replaceChildren(Object.assign(document.createElement('div'), { className: 'audit-status', textContent: auditStepFilter === 'spikes' ? t('auditEmptySpikes') : t('auditEmptySteps') }));
    } else {
      list.replaceChildren(...filtered.slice(-200).reverse().map(s => {
        const hasSpike = Boolean(s.spike || (Array.isArray(s.categories) && s.categories.includes('spikes')));
        const row = document.createElement('div');
        row.className = `audit-row${highlightedStepIndex === s.index ? ' is-highlighted' : ''}${hasSpike ? ' is-warn' : ''}`;
        row.dataset.stepIndex = String(s.index);
        const top = document.createElement('div'); top.className = 'audit-row-top';
        const lbl = Object.assign(document.createElement('span'), { className: 'audit-row-title', textContent: `#${s.index} · ${s.label || s.type}` });
        const deltaText = s.contextDeltaTokens !== null
          ? `${s.deltaEstimated ? '~' : ''}${s.contextDeltaTokens >= 0 ? '+' : ''}${compact(s.contextDeltaTokens)}`
          : '—';
        const deltaEl = Object.assign(document.createElement('span'), { className: `audit-badge ${s.contextDeltaTokens < 0 ? 'is-add' : ''}`, textContent: deltaText });
        top.append(lbl, deltaEl);
        const meta = document.createElement('div'); meta.className = 'audit-row-meta';
        renderSpikeBadges(meta, s.spike);
        meta.append(Object.assign(document.createElement('span'), { textContent: s.type }));
        if (s.model) meta.append(Object.assign(document.createElement('span'), { textContent: s.model }));
        if (s.thinkingTokens > 0) meta.append(Object.assign(document.createElement('span'), { textContent: `T:${compact(s.thinkingTokens)}` }));
        if (s.responseTokens > 0) meta.append(Object.assign(document.createElement('span'), { textContent: `R:${compact(s.responseTokens)}` }));
        row.append(top, meta);
        return row;
      }));
    }
  }
}

async function loadInsights(force = false) {
  if (insightsLoading) {
    queuedInsights = true;
    queuedInsightsForce = queuedInsightsForce || force;
    return;
  }
  const epoch = ++insightsEpoch;
  insightsLoading = true; insightsError = null;
  renderInsightsView();
  try {
    const params = new URLSearchParams();
    if (force) params.set('force', '1');
    const statusEl = $('insights-status-filter'), sortEl = $('insights-sort'), searchEl = $('insights-search');
    if (statusEl?.value) params.set('status', statusEl.value);
    if (sortEl?.value) params.set('sort', sortEl.value);
    if (searchEl?.value?.trim()) params.set('query', searchEl.value.trim());
    const res = await transportFetch(`/api/insights?${params}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(t('panelUnavailable'));
    const value = await res.json();
    if (epoch === insightsEpoch) {
      insightsData = value;
      insightsSessionsLimit = INSIGHTS_SESSIONS_STEP;
    }
  } catch (err) {
    if (epoch === insightsEpoch) insightsError = err?.message || t('panelUnavailable');
  } finally {
    insightsLoading = false;
    renderInsightsView();
    if (queuedInsights) {
      const nextForce = queuedInsightsForce;
      queuedInsights = false; queuedInsightsForce = false;
      void loadInsights(nextForce);
    }
  }
}

function renderDistList(id, items, { tone, metric, formatVal, mono = false }) {
  const el = $(id);
  if (!el) return;
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    el.replaceChildren(Object.assign(document.createElement('div'), { className: 'dist-row', textContent: '—' }));
    return;
  }
  const top = list.slice(0, 6);
  const maxMetric = Math.max(1, ...top.map(item => Number(metric(item)) || 0));
  el.replaceChildren(...top.map(item => {
    const wrap = document.createElement('div'); wrap.className = 'dist-item';
    const bar = document.createElement('div'); bar.className = 'dist-bar'; bar.setAttribute('aria-hidden', 'true');
    const rawVal = Math.max(0, Number(metric(item)) || 0);
    const pct = rawVal > 0 ? Math.max(4, Math.min(100, (rawVal / maxMetric) * 100)) : 0;
    const fill = document.createElement('i'); fill.className = `dist-tone-${tone}`; fill.style.width = `${pct.toFixed(1)}%`;
    bar.append(fill);
    const row = document.createElement('div'); row.className = 'dist-row';
    const nameWrap = document.createElement('span'); nameWrap.className = 'dist-name-wrap';
    const name = Object.assign(document.createElement('span'), { className: mono ? 'dist-name is-mono' : 'dist-name', textContent: item.name });
    setAttr(name, 'title', item.name);
    nameWrap.append(name);
    const formatted = formatVal(item);
    const val = document.createElement('span'); val.className = 'dist-val';
    if (typeof formatted === 'string') {
      val.append(Object.assign(document.createElement('span'), { className: 'dist-val-strong', textContent: formatted }));
      setAttr(val, 'title', formatted);
    } else {
      const parts = [];
      if (formatted.prefix) parts.push(Object.assign(document.createElement('span'), { textContent: formatted.prefix }));
      if (formatted.strong) parts.push(Object.assign(document.createElement('span'), { className: 'dist-val-strong', textContent: formatted.strong }));
      if (formatted.suffix) parts.push(Object.assign(document.createElement('span'), { textContent: formatted.suffix }));
      val.append(...parts);
      setAttr(val, 'title', [formatted.prefix, formatted.strong, formatted.suffix].filter(Boolean).join(''));
    }
    row.append(nameWrap, val);
    wrap.append(bar, row);
    return wrap;
  }));
}

function renderInsightsView() {
  if (panelView !== 'insights' && panelView !== 'sessions') return;
  const statusId = panelView === 'sessions' ? 'sessions-status' : 'insights-status';
  if (insightsLoading && !insightsData) {
    text(statusId, t('insightsScanning'));
    hidden(statusId, false);
    return;
  }
  if (insightsError) {
    text(statusId, insightsError);
    hidden(statusId, false);
  } else {
    hidden('insights-status', true);
    hidden('sessions-status', true);
  }
  if (!insightsData) return;

  if (insightsData.cacheInfo) {
    const cacheMeta = t('insightsCacheMeta', { total: insightsData.cacheInfo.totalScanned, ms: insightsData.cacheInfo.scanMs });
    text('insights-cache-meta', cacheMeta);
    text('insights-overview-meta', cacheMeta);
  }

  if (panelView === 'sessions') {
    renderSessionsList();
    return;
  }

  const credits = insightsData.accountCredits || snapshot?.accountCredits || null;
  const creditsBar = $('insights-credits-bar');
  if (creditsBar) {
    const showCredits = Boolean(credits);
    hidden('insights-credits-bar', !showCredits);
    if (showCredits) {
      const left = [credits.planName, credits.tierName].filter(Boolean).join(' · ') || t('creditsLabel');
      const rightParts = [];
      if (credits.availablePromptCredits !== null) rightParts.push(`${t('creditsPrompt')}: ${count(credits.availablePromptCredits)}${credits.monthlyPromptCredits ? ` / ${count(credits.monthlyPromptCredits)}` : ''}`);
      if (credits.availableFlowCredits !== null) rightParts.push(`${t('creditsFlow')}: ${count(credits.availableFlowCredits)}${credits.monthlyFlowCredits ? ` / ${count(credits.monthlyFlowCredits)}` : ''}`);
      creditsBar.replaceChildren(
        Object.assign(document.createElement('span'), { textContent: left }),
        Object.assign(document.createElement('span'), { textContent: rightParts.join(' · ') || '—' }),
      );
    }
  }

  const k = insightsData.kpis || {};
  const kpiWrap = $('insights-kpis');
  if (kpiWrap) {
    const cards = [
      { label: t('insightsKpiSessions'), val: count(k.totalSessions ?? 0), sub: t('insightsKpiSessionsSub', { active: count(k.activeSessions ?? 0), archived: count(k.archivedSessions ?? 0) }) },
      { label: t('insightsKpiTokens'), val: compact(k.totalTokens ?? 0), sub: t('insightsKpiRoundsSub', { n: count(k.totalRounds ?? 0) }) },
      { label: t('insightsKpiCost'), val: k.estimatedCostUsd !== null ? `${formatUsd(k.estimatedCostUsd)}` : '—', sub: `${t('estimatedBadge')} · ${t('insightsKpiPricedSub', { priced: k.pricedSessions ?? 0, total: k.totalSessionsForPricing ?? 0 })}`, title: t('estimatedCostTitle') },
      { label: t('insightsKpiCache'), val: percent(k.avgCacheHitRate), sub: `${compact(k.cacheReadTokens ?? 0)} read` },
      { label: t('insightsKpiTools'), val: count(k.totalToolCalls ?? 0), sub: t('insightsKpiCallsSub', { n: count(k.totalModelCalls ?? 0) }) },
      { label: t('insightsKpiDuration'), val: language.elapsed((k.totalActiveMs ?? 0) / 1000), sub: insightsData.cacheInfo ? t('insightsCacheMeta', { total: insightsData.cacheInfo.totalScanned, ms: insightsData.cacheInfo.scanMs }) : '' },
    ];
    kpiWrap.replaceChildren(...cards.map(c => {
      const card = document.createElement('div'); card.className = 'kpi-card';
      if (c.title) setAttr(card, 'title', c.title);
      card.append(
        Object.assign(document.createElement('div'), { className: 'kpi-label', textContent: c.label }),
        Object.assign(document.createElement('div'), { className: 'kpi-val', textContent: c.val }),
        Object.assign(document.createElement('div'), { className: 'kpi-sub', textContent: c.sub }),
      );
      return card;
    }));
  }

  // 7-day bar chart
  const svg7d = $('insights-7d-svg');
  const days7 = Array.isArray(insightsData.last7Days) ? insightsData.last7Days : [];
  if (svg7d && days7.length) {
    const NS = 'http://www.w3.org/2000/svg', P = 6;
    const W = Math.max(280, Math.round(svg7d.clientWidth || (svg7d.closest('.widget')?.clientWidth || 322) - 42));
    const H = Math.max(64, Math.round(svg7d.clientHeight || (W >= 760 ? 96 : 76)));
    svg7d.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const topPad = 6, labelH = 16, maxBarH = Math.max(20, H - labelH - topPad);
    const maxTok = Math.max(1, ...days7.map(d => d.totalTokens || 0));
    const maxCost = Math.max(0.01, ...days7.map(d => d.estimatedCostUsd || 0));
    const slotW = (W - 2 * P) / days7.length;
    const bars = [];
    for (let i = 0; i < days7.length; i++) {
      const d = days7[i];
      const bw = Math.min(28, Math.max(6, (slotW - 10) * 0.56));
      const cw = Math.min(18, Math.max(4, (slotW - 10) * 0.32));
      const gap = 3;
      const th = Math.max(1, ((d.totalTokens || 0) / maxTok) * maxBarH);
      const ch = d.estimatedCostUsd ? Math.max(1, (d.estimatedCostUsd / maxCost) * maxBarH) : 0;
      const groupW = ch > 0 ? bw + gap + cw : bw;
      const x0 = P + i * slotW + Math.max(0, (slotW - groupW) / 2);
      const g = document.createElementNS(NS, 'g');
      const tip = document.createElementNS(NS, 'title');
      tip.textContent = `${d.date}: ${compact(d.totalTokens)} tok · ${d.sessions} sess · ${d.estimatedCostUsd !== null ? formatUsd(d.estimatedCostUsd) + ' (' + t('estimatedBadge') + ')' : '—'}`;
      g.append(tip);
      const r1 = document.createElementNS(NS, 'rect');
      r1.setAttribute('class', 'bar-tok'); r1.setAttribute('x', x0.toFixed(1)); r1.setAttribute('y', (H - labelH - th).toFixed(1));
      r1.setAttribute('width', bw.toFixed(1)); r1.setAttribute('height', th.toFixed(1)); r1.setAttribute('rx', '3');
      g.append(r1);
      if (ch > 0) {
        const r2 = document.createElementNS(NS, 'rect');
        r2.setAttribute('class', 'bar-cost'); r2.setAttribute('x', (x0 + bw + gap).toFixed(1)); r2.setAttribute('y', (H - labelH - ch).toFixed(1));
        r2.setAttribute('width', cw.toFixed(1)); r2.setAttribute('height', ch.toFixed(1)); r2.setAttribute('rx', '3');
        g.append(r2);
      }
      const lbl = document.createElementNS(NS, 'text');
      lbl.setAttribute('x', (P + (i + 0.5) * slotW).toFixed(1)); lbl.setAttribute('y', String(H - 3));
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('font-size', '10'); lbl.setAttribute('fill', 'currentColor'); lbl.setAttribute('opacity', '0.68');
      lbl.textContent = d.date.slice(5);
      g.append(lbl);
      bars.push(g);
    }
    svg7d.replaceChildren(...bars);
    const total7 = days7.reduce((n, d) => n + (d.totalTokens || 0), 0);
    text('insights-7d-meta', `${compact(total7)} tok`);
    if (!svg7d._agObserved && typeof ResizeObserver === 'function') {
      svg7d._agObserved = true;
      let lastW = W;
      new ResizeObserver(() => {
        const nextW = Math.round(svg7d.clientWidth || 0);
        if (nextW > 0 && Math.abs(nextW - lastW) > 4) {
          lastW = nextW;
          renderInsightsView();
        }
      }).observe(svg7d);
    }
  }

  // Token composition across sessions
  const ic = insightsData.composition || {};
  const compParts = [
    { id: 'user', label: t('cacheMiss'), val: ic.uncached || 0 },
    { id: 'reply', label: t('cacheRead'), val: ic.cacheRead || 0 },
    { id: 'thinking', label: t('cacheWrite'), val: ic.cacheWrite || 0 },
    { id: 'customization', label: t('cacheOutput'), val: ic.output || 0 },
  ].filter(p => p.val > 0);
  const compSum = compParts.reduce((n, p) => n + p.val, 0);
  const compMeter = $('insights-comp-meter'), compLegend = $('insights-comp-legend');
  if (compMeter && compLegend) {
    text('insights-comp-meta', compSum ? `${compact(compSum)} tok` : '—');
    compMeter.replaceChildren(...compParts.map(p => {
      const i = document.createElement('i');
      i.className = `composition-seg-${p.id}`;
      i.style.width = `${(p.val / (compSum || 1)) * 100}%`;
      setAttr(i, 'title', `${p.label}: ${count(p.val)}`);
      return i;
    }));
    compLegend.replaceChildren(...compParts.map(p => {
      const item = document.createElement('span'); item.className = 'composition-legend-item';
      const left = document.createElement('span'); left.className = 'composition-legend-left';
      const dot = document.createElement('i'); dot.className = `composition-legend-dot composition-seg-${p.id}`;
      const name = Object.assign(document.createElement('span'), { className: 'composition-legend-name', textContent: p.label });
      left.append(dot, name);
      const pct = Math.round((p.val / (compSum || 1)) * 100);
      const val = Object.assign(document.createElement('span'), { className: 'composition-legend-val', textContent: `${compact(p.val)} · ${pct}%` });
      item.append(left, val);
      setAttr(item, 'title', `${p.label}: ${count(p.val)}`);
      return item;
    }));
  }

  // 4 distribution cards
  const dist = insightsData.distributions || {};
  const projects = Array.isArray(dist.projects) ? dist.projects : [];
  const skills = Array.isArray(dist.skills) ? dist.skills : [];
  const tools = Array.isArray(dist.tools) ? dist.tools : [];
  const commands = Array.isArray(dist.commands) ? dist.commands : [];
  const projTokens = projects.reduce((n, p) => n + (p.tokens || 0), 0);
  const skillRuns = skills.reduce((n, s) => n + (s.count || 0), 0);
  const toolCallsSum = tools.reduce((n, item) => n + (item.count || 0), 0);
  const toolCalls = Number.isFinite(k.totalToolCalls) && k.totalToolCalls >= toolCallsSum ? k.totalToolCalls : toolCallsSum;
  const cmdRuns = commands.reduce((n, item) => n + (item.count || 0), 0);
  text('insights-dist-projects-sub', t('insightsProjectsSubtotal', { n: count(projects.length), tokens: compact(projTokens) }));
  text('insights-dist-skills-sub', t('insightsSkillsSubtotal', { n: count(skills.length), runs: count(skillRuns) }));
  text('insights-dist-tools-sub', t('insightsToolsSubtotal', { n: count(tools.length), calls: count(toolCalls) }));
  text('insights-dist-commands-sub', t('insightsCommandsSubtotal', { n: count(commands.length), runs: count(cmdRuns) }));
  renderDistList('insights-dist-projects', projects, {
    tone: 'projects',
    metric: p => p.tokens || p.sessions || 0,
    formatVal: p => ({ prefix: `${t('insightsUnitSessions', { n: smallCount(p.sessions) })} · `, strong: `${compact(p.tokens)} toks` }),
  });
  renderDistList('insights-dist-skills', skills, {
    tone: 'skills',
    metric: s => s.count || 0,
    formatVal: s => ({ strong: t('insightsUnitRuns', { n: smallCount(s.count) }), suffix: ` · ${t('insightsUnitSessions', { n: smallCount(s.sessions) })}` }),
  });
  renderDistList('insights-dist-tools', tools, {
    tone: 'tools',
    mono: true,
    metric: item => item.count || 0,
    formatVal: item => t('insightsUnitCalls', { n: count(item.count) }),
  });
  renderDistList('insights-dist-commands', commands, {
    tone: 'commands',
    mono: true,
    metric: item => item.count || 0,
    formatVal: item => t('insightsUnitRuns', { n: count(item.count) }),
  });
}

function formatPanelLiveDuration(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return '';
  if (sec < 60) return '<1m';
  const m = Math.floor(sec / 60), h = Math.floor(m / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

function panelLiveActivityLabel(kind) {
  return t(kind === 'waiting' ? 'liveActWaiting' : kind === 'command' ? 'liveActCommand' : kind === 'thinking' ? 'liveActThinking' : kind === 'status' ? 'liveActStatus' : kind === 'tool' ? 'liveActTool' : 'liveActRunning');
}

function renderPanelLiveSessions() {
  const panel = $('panel-live-sessions');
  const listEl = $('panel-live-list');
  if (!panel || !listEl) return;
  const list = Array.isArray(snapshot?.runningSessions) ? snapshot.runningSessions : [];
  if (!list.length) {
    panel.hidden = true;
    delete listEl.dataset.signature;
    return;
  }
  panel.hidden = false;
  const blockerCount = list.filter(s => Boolean(s.waitingBlocker)).length;
  const baseCount = t('liveSessionsCount', { n: list.length });
  text('panel-live-count', blockerCount > 0 ? `${baseCount} · ${t('liveSessionsBlocked', { n: blockerCount })}` : baseCount);
  const curCid = String(activeConversationId() || snapshot?.speed?.conversationId || '').toLowerCase();
  const sig = JSON.stringify([list, curCid, language.language]);
  if (listEl.dataset.signature === sig) return;
  listEl.dataset.signature = sig;
  listEl.replaceChildren(...list.map(s => {
    const isCur = Boolean(curCid && String(s.id || '').toLowerCase() === curCid);
    const item = document.createElement('div');
    item.className = `panel-live-item${isCur ? ' is-current' : ''}${s.waitingBlocker ? ' is-blocker' : ''}`;
    item.dataset.liveSessionId = s.id;
    item.setAttribute('role', 'button');
    item.tabIndex = 0;
    if (isCur) { item.dataset.current = 'true'; item.setAttribute('aria-current', 'true'); }
    if (hostNavEnabled) item.title = t('liveSessionsJumpTip');
    const sidLower = String(s.id || '').toLowerCase();
    const top = document.createElement('div'); top.className = 'panel-live-top';
    const dot = document.createElement('span'); dot.className = s.waitingBlocker ? 'panel-live-dot is-blocker' : 'panel-live-dot'; dot.setAttribute('aria-hidden', 'true');
    const name = Object.assign(document.createElement('span'), { className: 'panel-live-name', textContent: s.title });
    top.append(dot, name);
    if (isCur) top.append(Object.assign(document.createElement('span'), { className: 'panel-here-tag', textContent: t('liveSessionsHere') }));
    if (sidLower) {
      const cidLabel = t('liveSessionsIdLabel', { id: sidLower.slice(0, 8) });
      const cidChip = Object.assign(document.createElement('button'), {
        type: 'button',
        className: 'panel-cid-chip',
        textContent: cidLabel,
        title: `Conversation ID: ${s.id} · ${t('liveSessionsCopyIdTip')}`,
      });
      cidChip.dataset.liveCid = s.id;
      cidChip.addEventListener('click', e => {
        e.stopPropagation();
        void copyTextToClipboard(s.id).then(copied => {
          if (!copied || !cidChip.isConnected) return;
          cidChip.textContent = t('liveSessionsIdCopied');
          setTimeout(() => { if (cidChip.isConnected) cidChip.textContent = cidLabel; }, 1400);
        });
      });
      top.append(cidChip);
    }
    if (hostNavEnabled) {
      const jumpHint = Object.assign(document.createElement('span'), { className: 'panel-live-jump-hint', textContent: `${t('liveSessionsJump')} ↗` });
      jumpHint.setAttribute('aria-hidden', 'true');
      top.append(jumpHint);
    }
    const durText = formatPanelLiveDuration(s.durationSec);
    if (durText) top.append(Object.assign(document.createElement('span'), { className: 'panel-live-dur', textContent: durText }));
    item.append(top);
    const actRow = document.createElement('div'); actRow.className = 'panel-live-act';
    actRow.append(Object.assign(document.createElement('span'), { className: 'panel-live-verb', textContent: panelLiveActivityLabel(s.activity?.kind) }));
    if (s.activity?.detail) actRow.append(Object.assign(document.createElement('span'), { className: 'panel-live-detail', textContent: `· ${s.activity.detail}` }));
    item.append(actRow);
    if (s.waitingBlocker) {
      const blk = document.createElement('div'); blk.className = 'panel-live-blocker';
      blk.append(Object.assign(document.createElement('span'), { className: 'panel-live-blocker-tag', textContent: t(s.waitingBlocker.kind === 'approval' ? 'liveBlockerApproval' : 'liveBlockerQuestion') }));
      if (s.waitingBlocker.detail) blk.append(Object.assign(document.createElement('span'), { className: 'panel-live-blocker-text', textContent: s.waitingBlocker.detail }));
      item.append(blk);
    }
    if (s.stepProgress && s.stepProgress.total > 0) {
      const bar = document.createElement('div'); bar.className = 'panel-live-step';
      bar.append(
        Object.assign(document.createElement('span'), { className: 'panel-live-step-tag', textContent: t('liveSessionsStep', { done: s.stepProgress.done, total: s.stepProgress.total }) }),
        Object.assign(document.createElement('span'), { className: 'panel-live-step-text', textContent: s.stepProgress.current || '' }),
      );
      item.append(bar);
    }
    const foot = document.createElement('div'); foot.className = 'panel-live-foot';
    const metrics = document.createElement('span'); metrics.className = 'panel-live-metrics';
    const parts = [];
    if (typeof s.tps === 'number') parts.push(`${s.tps} t/s`);
    if (typeof s.contextPercent === 'number') parts.push(`${s.contextPercent}%`);
    const metricText = parts.join(' · ');
    if (metricText) metrics.append(document.createTextNode(metricText));
    if (typeof s.contextPercent === 'number') {
      const mc = document.createElement('span'); mc.className = 'panel-live-ctx';
      const mf = document.createElement('i'); mf.style.width = `${Math.max(4, Math.min(100, s.contextPercent))}%`;
      mc.append(mf); metrics.append(mc);
    }
    const detBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'panel-live-detail-btn', textContent: `${t('liveSessionsDetail')} ›`, title: t('liveSessionsDetailTip') });
    const openDetail = () => { setInspectedConversation(s.id, s.title); showCard('cache'); showPanelView('session'); };
    const cardAction = hostNavEnabled
      ? () => { try { window.parent.postMessage({ type: 'ag-pulse-navigate-conversation', conversationId: s.id }, '*'); } catch {} }
      : openDetail;
    detBtn.addEventListener('click', e => { e.stopPropagation(); openDetail(); });
    foot.append(metrics, detBtn);
    item.append(foot);
    item.addEventListener('click', cardAction);
    item.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cardAction(); } });
    return item;
  }));
}

function renderSessionsList() {
  renderPanelLiveSessions();
  if (!insightsData) return;
  // Sessions list
  const sessions = Array.isArray(insightsData.sessions) ? insightsData.sessions : [];
  const totalMatching = Math.max(sessions.length, Number(insightsData.totalMatchingSessions) || 0);
  text('insights-sessions-title', t('insightsSessionsTitle', { n: count(totalMatching) }));
  if (insightsData.cacheInfo) {
    text('insights-cache-meta', t('insightsCacheMeta', { total: insightsData.cacheInfo.totalScanned, ms: insightsData.cacheInfo.scanMs }));
  }
  const sessList = $('insights-sessions-list');
  const sessFoot = $('insights-sessions-foot');
  const activeSessFootId = (document.activeElement?.id === 'insights-sessions-more' || document.activeElement?.id === 'insights-sessions-less')
    ? document.activeElement.id
    : null;
  const curCid = String(activeConversationId() || snapshot?.speed?.conversationId || '').toLowerCase();
  if (sessList) {
    if (!sessions.length) {
      sessList.replaceChildren(Object.assign(document.createElement('div'), {
        className: 'insights-status',
        textContent: t('insightsEmpty'),
      }));
      if (sessFoot) { sessFoot.hidden = true; sessFoot.replaceChildren(); }
    } else {
      const visibleLimit = Math.min(sessions.length, Math.max(INSIGHTS_SESSIONS_STEP, insightsSessionsLimit));
      sessList.replaceChildren(...sessions.slice(0, visibleLimit).map(s => {
        const isCur = Boolean(curCid && String(s.id || '').toLowerCase() === curCid);
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = isCur ? 'session-row is-current' : 'session-row';
        if (isCur) { btn.dataset.current = 'true'; btn.setAttribute('aria-current', 'true'); }
        const top = document.createElement('div'); top.className = 'session-row-top';
        const titleWrap = document.createElement('span'); titleWrap.className = 'session-row-title-wrap';
        const title = Object.assign(document.createElement('span'), { className: 'session-row-title', textContent: s.title });
        titleWrap.append(title);
        if (isCur) titleWrap.append(Object.assign(document.createElement('span'), { className: 'panel-here-tag', textContent: t('liveSessionsHere') }));
        const costTag = s.estimatedCostUsd !== null ? formatUsd(s.estimatedCostUsd) : '—';
        const badge = Object.assign(document.createElement('span'), { className: 'audit-badge', textContent: `${compact(s.totalTokens)} · ${costTag}` });
        top.append(titleWrap, badge);
        const meta = document.createElement('div'); meta.className = 'session-row-meta';
        const leftMeta = document.createElement('span');
        leftMeta.style.cssText = 'display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;';
        if (s.id) {
          leftMeta.append(Object.assign(document.createElement('span'), {
            className: 'session-row-cid',
            textContent: t('liveSessionsIdLabel', { id: String(s.id).slice(0, 8) }),
            title: `Conversation ID: ${s.id}`,
          }));
        }
        leftMeta.append(Object.assign(document.createElement('span'), {
          textContent: [s.project, s.model, s.archived ? t('insightsArchived') : s.status].filter(Boolean).join(' · '),
        }));
        meta.append(
          leftMeta,
          Object.assign(document.createElement('span'), { textContent: `${s.rounds}T · ${percent(s.cacheHitRate)}` }),
        );
        btn.append(top, meta);
        btn.addEventListener('click', () => {
          setInspectedConversation(s.id, s.title);
          showCard('context');
          showPanelView('session');
        });
        return btn;
      }));
      if (sessFoot) {
        const hasMore = visibleLimit < sessions.length;
        const canCollapse = visibleLimit > INSIGHTS_SESSIONS_STEP;
        if (!hasMore && !canCollapse) {
          sessFoot.hidden = true;
          sessFoot.replaceChildren();
        } else {
          const actions = document.createElement('div');
          actions.className = 'insights-sessions-foot-actions';
          let moreBtn = null, lessBtn = null;
          if (hasMore) {
            moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.id = 'insights-sessions-more';
            moreBtn.className = 'drilldown-more-btn';
            moreBtn.textContent = t('insightsSessionsMore');
            moreBtn.addEventListener('click', () => {
              insightsSessionsLimit = Math.min(sessions.length, visibleLimit + INSIGHTS_SESSIONS_STEP);
              renderInsightsView();
            });
            actions.append(moreBtn);
          }
          if (canCollapse) {
            lessBtn = document.createElement('button');
            lessBtn.type = 'button';
            lessBtn.id = 'insights-sessions-less';
            lessBtn.className = 'drilldown-more-btn';
            lessBtn.textContent = t('insightsSessionsLess');
            lessBtn.addEventListener('click', () => {
              insightsSessionsLimit = INSIGHTS_SESSIONS_STEP;
              renderInsightsView();
            });
            actions.append(lessBtn);
          }
          const meta = Object.assign(document.createElement('span'), {
            className: 'insights-sessions-foot-meta',
            textContent: t('insightsSessionsCount', { shown: count(visibleLimit), total: count(totalMatching) }),
          });
          sessFoot.replaceChildren(actions, meta);
          sessFoot.hidden = false;
          if (activeSessFootId) {
            const focusTarget = (activeSessFootId === 'insights-sessions-more' ? (moreBtn || lessBtn) : (lessBtn || moreBtn));
            focusTarget?.focus({ preventScroll: true });
          }
        }
      }
    }
  }
}

function renderUsageSummary(usage){
  const box=$('session-usage-overview');
  if(!box)return;
  const hasUsage=Boolean(usage);
  hidden('session-usage-overview',!(panelView==='session'&&hasUsage&&!inspectedConversationId));
  if(!hasUsage)return;
  const scopeTag=usage.scope==='local'?t('usageScopeLocal'):t('usageScopeAccount');
  text('session-usage-scope-label',`${t('usageOverviewTitle')} · ${scopeTag}`);
  const items=[
    ['today',usage.todayTokens],
    ['week',usage.weekTokens],
    ['month',usage.monthTokens],
    ['total',usage.totalTokens],
  ];
  for(const [key,val] of items){
    const valid=Number.isSafeInteger(val)&&val>=0;
    text(`panel-usage-${key}`,valid?compact(val):'—');
    text(`panel-usage-${key}-unit`,` ${tokUnit(valid?val:0)}`);
    hidden(`panel-usage-${key}-unit`,!valid);
    setAttr($(`panel-usage-${key}-cell`),'title',valid?`${count(val)} ${tokUnit(val)}`:'');
  }
}

function render() {
  if (!snapshot) return;
  const groups = language.entitledQuotaGroups(snapshot.groups), speed = snapshot.speed, composerModel = snapshot.composerModel || null;
  renderAccountCredits(snapshot.accountCredits || null);
  hidden('strip-session-reset', !inspectedConversationId);
  renderSessionContextBar();
  if (panelView === 'sessions') renderPanelLiveSessions();
  const modelSig = `${composerModel || ''}\n${speed?.model || ''}`;
  if (lastModelSig === null) lastModelSig = modelSig;
  else if (modelSig !== lastModelSig) { lastModelSig = modelSig; selectedGroup = null; }
  autoGroupId = language.chooseQuotaGroup(groups, [composerModel, speed?.model], null)?.id || null;
  group = chooseGroup(groups, speed, composerModel);
  const optionsKey = JSON.stringify([groups.map(g => [g.id,groupLabel(g)]),Boolean(group),language.language]);
  const select = $('quota-group');
  if (select.dataset.options !== optionsKey) {
    const options=groups.map(g=>new Option(groupLabel(g),g.id));
    if(!group){const empty=new Option(t('unavailableQuota'),'');empty.disabled=true;options.unshift(empty);}
    select.replaceChildren(...options);
    select.dataset.options = optionsKey;
  }
  select.value = group?.id||'';
  select.dataset.quotaFamily=language.quotaGroupKind(group)||'';
  select.title = group?groupLabel(group):t('unavailableQuota');
  for (const element of document.querySelectorAll('.group-name')) element.textContent = group ? groupLabel(group) : '—';
  const now = Date.now() + serverOffset;
  const panelSpot = $('panel-active-group');
  if (panelSpot) {
    text('panel-group-name', group ? groupLabel(group) : '—');
    hidden('panel-active-group', !group);
    const forecastEnabled = snapshot?.preferences?.quotaForecast === true;
    const pace = forecastEnabled && group ? language.groupQuotaPace(group, now, { dailyWorkHours: snapshot?.usage?.dailyWorkHours }) : null;
    const badge = $('panel-quota-pace');
    if (badge) {
      hidden('panel-quota-pace', !pace);
      if (pace) {
        text('panel-quota-pace-text', pace.label);
        badge.dataset.pace = pace.pace;
        if (pace.critical) badge.dataset.critical = 'true'; else badge.removeAttribute('data-critical');
        badge.title = pace.title;
      }
    }
  }
  const visibleQuotaWindows=language.quotaWindows(group),isArgon=language.quotaGroupKind(group)==='gemini-argon';
  for(const [key,prefix]of[['5h','five'],['weekly','week']]){
    hidden(`${prefix}-details`,!visibleQuotaWindows.includes(key));
  }
  text('week-quota-title',t(isArgon?'argonWeek':'week'));
  $('week-details').setAttribute('aria-label',t(isArgon?'argonWeek':'week'));
  renderQuota('5h','five',now); renderQuota('weekly','week',now);
  renderQuotaStrip(now);
  renderAccountQuotas(snapshot.account || null, snapshot.accountQuotas || [], now);
  const sibWrap = $('panel-quota-siblings');
  if (sibWrap) {
    const siblings = group ? groups.filter(g => g.id !== group.id) : groups;
    hidden('panel-quota-siblings', !siblings.length);
    const sibSig = JSON.stringify(siblings.map(g => [g.id, groupLabel(g), language.quotaWindows(g), language.quotaGroupKind(g) === 'gemini-argon', language.language]));
    if (sibWrap.dataset.signature !== sibSig) {
      sibWrap.replaceChildren(...siblings.map(g => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quota-sibling';
        btn.dataset.group = g.id;
        const wins = language.quotaWindows(g), sibArgon = language.quotaGroupKind(g) === 'gemini-argon';
        const lbl = document.createElement('span'); lbl.className = 'sibling-label';
        const dot = document.createElement('i'); dot.className = 'sibling-dot'; dot.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span'); name.className = 'sibling-name'; name.textContent = groupLabel(g);
        lbl.append(dot, name);
        const metrics = document.createElement('span'); metrics.className = 'sibling-metrics';
        for (const w of wins) {
          const winEl = document.createElement('span'); winEl.className = 'sibling-win'; winEl.dataset.window = w;
          const tagEl = document.createElement('span'); tagEl.className = 'sibling-tag'; tagEl.textContent = w === '5h' ? '5h' : t(sibArgon ? 'argonWeek' : 'weekShort');
          const valEl = document.createElement('span'); valEl.className = 'sibling-val'; valEl.textContent = '—';
          const bar = document.createElement('i'); bar.className = 'sibling-bar';
          const fill = document.createElement('i'); bar.append(fill);
          winEl.append(tagEl, valEl, bar);
          metrics.append(winEl);
        }
        btn.append(lbl, metrics);
        btn.addEventListener('click', () => {
          const kb = btn.matches(':focus-visible');
          selectedGroup = g.id === autoGroupId ? null : g.id;
          render();
          if (kb) sibWrap.querySelector('.quota-sibling')?.focus({ preventScroll: true });
        });
        return btn;
      }));
      sibWrap.dataset.signature = sibSig;
    }
    for (const btn of sibWrap.children) {
      const g = groups.find(item => item.id === btn.dataset.group);
      if (!g) continue;
      const wins = language.quotaWindows(g), sibArgon = language.quotaGroupKind(g) === 'gemini-argon';
      const tipParts = [groupLabel(g)];
      for (const w of wins) {
        const winEl = btn.querySelector(`.sibling-win[data-window="${w}"]`);
        if (!winEl) continue;
        const b = g?.windows?.[w], remaining = language.quotaRemaining(b);
        const ratio = typeof remaining === 'number' ? (quotaBarMode === 'used' ? Math.max(0, Math.min(1, 1 - remaining)) : remaining) : null;
        const val = b?.disabled ? t('unavailableQuota') : percent(ratio);
        const valEl = winEl.querySelector('.sibling-val'), fillEl = winEl.querySelector('.sibling-bar i');
        if (valEl && valEl.textContent !== val) valEl.textContent = val;
        if (fillEl) {
          const nextWidth = typeof ratio === 'number' ? `${ratio * 100}%` : '0%';
          const nextBg = remaining !== null && remaining < .05 ? 'var(--pulse-danger)' : '';
          if (fillEl.style.width !== nextWidth) fillEl.style.width = nextWidth;
          if (fillEl.style.background !== nextBg) fillEl.style.background = nextBg;
        }
        const tag = w === '5h' ? '5h' : t(sibArgon ? 'argonWeek' : 'weekShort');
        tipParts.push(`${tag} ${val}`);
      }
      const tip = tipParts.join(' · ');
      if (btn.title !== tip) btn.title = tip;
    }
  }
  const isFiniteRate=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
  const rateStatus=speed?.latestRateStatus;
  const legacyRate=rateStatus==='legacy',shortRate=rateStatus==='short',bufferedRate=rateStatus==='buffered',unreliableRate=rateStatus==='unreliable';
  const statusRate=legacyRate||shortRate||bufferedRate||unreliableRate;
  const latestVal=!speed||legacyRate?null:!statusRate&&isFiniteRate(speed.latestTps)?speed.latestTps:isFiniteRate(speed.tps)?speed.tps:null;
  const trailSamples=speed&&!legacyRate?(Array.isArray(speed.recentTps)&&speed.recentTps.length?speed.recentTps.filter(v=>isFiniteRate(v)&&v>0):latestVal>0?[Math.round(latestVal*10)/10]:[]):[];
  renderPanelTrail(trailSamples);
  $('strip-tps').textContent = rate(speed?.tps);
  $('speed-tab').title=speed?`${t('sessionAvg')}: ${rate(speed.tps)} tok/s · ${t('e2eShort')}: ${rate(speed.e2eTps)} tok/s`:'— tok/s';
  $('session-tps').textContent = legacyRate?t('ratePending'):rate(speed?.tps);
  hidden('panel-session-unit',Boolean(legacyRate));
  setTip($('session-speed-cell'), speed ? language.rateNote(speed) : null);
  text('e2e-tps', legacyRate?t('ratePending'):rate(speed?.e2eTps));
  hidden('panel-e2e-unit',Boolean(legacyRate));
  setTip($('e2e-speed-cell'), t('e2eBasis'));
  $('latest-tps').textContent = shortRate?t('timingShort'):bufferedRate?t('timingBuffered'):unreliableRate?t('timingUnreliable'):legacyRate?t('ratePending'):rate(latestVal);
  setAttr($('latest-tps'),'data-status',statusRate?'true':null);
  setAttr($('latest-tps'),'data-rate-state',statusRate?rateStatus:null);
  hidden('panel-latest-unit',Boolean(statusRate));
  const durVal=speed?.latestDurationSeconds;
  const durStr=isFiniteRate(durVal)?(durVal>=10?`${durVal.toFixed(1)}s`:`${durVal.toFixed(2)}s`):'';
  const tokStr=typeof speed?.latestOutputTokens==='number'&&Number.isSafeInteger(speed.latestOutputTokens)?count(speed.latestOutputTokens):'';
  const hasPrevRef=Boolean(speed?.prevQualifiedSameModel&&isFiniteRate(speed?.prevQualifiedTps));
  const subText=shortRate&&tokStr&&durStr?(hasPrevRef?t('shortSublineRef',{tokens:tokStr,dur:durStr,prev:rate(speed.prevQualifiedTps)}):t('shortSubline',{tokens:tokStr,dur:durStr})):bufferedRate&&tokStr&&durStr?(isFiniteRate(speed?.latestE2eTps)?t('bufferedSublineE2e',{tokens:tokStr,dur:durStr,e2e:rate(speed.latestE2eTps)}):t('shortSubline',{tokens:tokStr,dur:durStr})):'';
  text('latest-sub',subText);
  hidden('latest-sub',!subText);
  let heroTip=t('latestSpeedTip');
  if((shortRate||bufferedRate)&&tokStr&&durStr){
    heroTip=t(shortRate?'shortSpeedTip':'bufferedSpeedTip',{tokens:tokStr,dur:durStr});
    if(isFiniteRate(speed?.latestE2eTps))heroTip+=t('latestTipE2e',{e2e:rate(speed.latestE2eTps)});
    if(hasPrevRef)heroTip+=t('latestTipPrev',{prev:rate(speed.prevQualifiedTps)});
  }
  setTip($('speed-hero-row'), heroTip);
  const peakCandidate=legacyRate||!speed?-1:isFiniteRate(speed.peakTps)?speed.peakTps:Math.max(isFiniteRate(speed.tps)?speed.tps:-1,!statusRate&&isFiniteRate(speed.latestTps)?speed.latestTps:-1);
  text('peak-tps',peakCandidate>=0?rate(peakCandidate):'—');
  setTip($('peak-speed-cell'), t('peakBasis'));
  $('request-count').textContent = t('sampleCount',{n:speed?.measuredRequests??0});
  $('session-steps').textContent = speed ? t('rounds',{rounds:speed.rounds,steps:speed.steps}).replace(/\s*·\s*$/,'') : '';
  const collectionLimited=snapshot.collection?.state==='limited',collectionProcessing=snapshot.collection?.state==='processing'&&snapshot.collection.code==='background-collection';
  $('strip-model').textContent = collectionProcessing?t(speed?'collectionSaved':'collectionProcessing'):collectionLimited?t(speed?'collectionSaved':'collectionLimited'):speed?.model || t(snapshot.sessionError?'collectionUnavailable':'waitingRequest');
  $('strip-model').title=$('strip-model').textContent;
  $('model-time').textContent = language.elapsed(speed?.modelSeconds);
  $('tool-time').textContent = language.elapsed(speed?.toolSeconds);
  text('speed-times', speed ? `${language.elapsed(speed.modelSeconds)} / ${language.elapsed(speed.toolSeconds)}` : '—');
  if ($('speed-times')?.parentElement) $('speed-times').parentElement.title = speed ? `${t('modelTime')}: ${language.elapsed(speed.modelSeconds)} · ${t('toolTime')}: ${language.elapsed(speed.toolSeconds)}` : '';
  const ttftP50 = speed?.ttftMedianSeconds ?? speed?.ttftSeconds, ttftLast = speed?.latestTtftSeconds;
  const ttftDigits = ttftLast >= 10 ? 1 : 2;
  const ttftLastText = isFiniteRate(ttftLast) ? (ttftLast < 60 ? new Intl.NumberFormat(language.locale, { style: 'unit', unit: 'second', unitDisplay: 'narrow', minimumFractionDigits: ttftDigits, maximumFractionDigits: ttftDigits }).format(ttftLast) : language.elapsed(ttftLast)) : '';
  $('ttft').textContent = language.elapsed(ttftP50);
  text('ttft-latest', ttftLastText ? ` / ${ttftLastText}` : '');
  setTip($('ttft-cell'), t('ttftBasis', { p50: language.elapsed(ttftP50), latest: language.elapsed(ttftLast) }));
  const respOut = speed?.counts?.responseOutput, thinkOut = speed?.counts?.thinkingOutput;
  $('token-detail').textContent = speed ? `${count(respOut)} / ${count(thinkOut)} ${tokUnit((respOut || 0) + (thinkOut || 0))}` : '—';
  text('speed-basis-tag', speed ? t(speed.rateBasis === 'all-output' ? 'basisShortAll' : 'basisShortResponse') : '');
  setTip($('speed-basis-tag'), speed ? language.rateNote(speed) : null);
  const taskUsage=Number.isSafeInteger(speed?.taskUsage?.subagents)&&speed.taskUsage.subagents>0?speed.taskUsage:null;
  const usage=taskUsage||speed,cache=usage?.cache;
  const currentOnly=!collectionLimited&&!collectionProcessing&&taskUsage?.state==='partial'&&taskUsage.loadedSubagents===0;
  const cacheTab=$('cache-tab');
  const cacheAttr=(name,value)=>{if(value===null){if(cacheTab.hasAttribute(name))cacheTab.removeAttribute(name);}else if(cacheTab.getAttribute(name)!==value)cacheTab.setAttribute(name,value);};
  cacheAttr('data-task-current-only',currentOnly?'true':null);
  cacheAttr('aria-label',currentOnly?t('taskCurrentOnly'):null);
  cacheAttr('title',currentOnly?t('taskCurrentOnly'):null);
  const context=speed?.context,hasCapacity=typeof context?.usedFraction==='number';
  const rawContextPct=hasCapacity?Math.round(context.usedFraction*100):null;
  const contextPct=hasCapacity?Math.min(100,rawContextPct):null;
  const contextOverWindow=hasCapacity&&context.usedFraction>1;
  const overWindowRaw=contextOverWindow?(rawContextPct>100?String(rawContextPct):(context.usedFraction*100).toFixed(1)):'';
  const overWindowTip=contextOverWindow?t('contextOverWindow',{raw:overWindowRaw}):'';
  const transcript=speed?.transcriptStats;
  const roundCount=Number.isSafeInteger(speed?.rounds)&&speed.rounds>0?speed.rounds:null;
  const stepCount=Number.isSafeInteger(speed?.steps)&&speed.steps>=0?speed.steps:null;
  const roundSuffix=roundCount!==null?` · ${t('contextTurnsCount',{n:smallCount(roundCount)})}`:'';
  const compactions=transcript&&['ready','partial'].includes(transcript.status)&&typeof transcript.compactionMarkers==='number'?transcript.compactionMarkers:null;
  const compSuffix=compactions!==null&&compactions>0?` · ${t('contextCompactionSummary',{n:compactions})}`:'';
  $('strip-context').textContent=hasCapacity?`${contextPct}%`:'—';
  $('strip-context-size').textContent=context?`${compact(context.usedTokens)} / ${context.maxTokens===null?'—':compact(context.maxTokens)}`:'—';
  $('context-tab').title=(context?t('contextTokens',{used:count(context.usedTokens),max:context.maxTokens===null?'—':count(context.maxTokens)}):t('contextUnknown'))+(overWindowTip?` · ${overWindowTip}`:'')+roundSuffix+compSuffix;
  $('context-summary').textContent=hasCapacity?t('contextUsed',{used:contextPct,remaining:Math.round(context.remainingFraction*100)}):(speed?.archivedFallback&&Number.isSafeInteger(context?.usedTokens)?`${compact(context.usedTokens)} ${tokUnit(context.usedTokens)}`:t('contextUnknown'));
  setTip($('context-summary'),overWindowTip||null);
  $('context-tokens').textContent=context?t('contextTokens',{used:compact(context.usedTokens),max:context.maxTokens===null?'—':compact(context.maxTokens)}):'—';
  const showRem=hasCapacity&&Number.isSafeInteger(context?.remainingTokens)&&speed?.compactionState!=='compacting';
  hidden('context-remaining',!showRem);
  if(showRem)text('context-remaining',`· ${t('contextRemainingShort',{remaining:compact(context.remainingTokens)})}`);
  $('context-model').textContent=context?.model||speed?.model||'—';
  hidden('context-audit-toggle',!(activeConversationId()||speed?.conversationId));
  const roundsPill=$('context-rounds-pill'),stepsDrawer=$('context-steps-drawer');
  const sb=speed?.stepBreakdown;
  const stepBuckets=sb?[['tool','stepBucketTool'],['planner','stepBucketPlanner'],['user','stepBucketUser'],['compaction','stepBucketCompaction'],['other','stepBucketOther']].map(([key,lblKey])=>({key,label:t(lblKey),count:Number.isSafeInteger(sb[key])&&sb[key]>0?sb[key]:0})).filter(b=>b.count>0):[];
  const sbTotal=stepBuckets.reduce((sum,b)=>sum+b.count,0);
  const canExpandSteps=roundCount!==null&&sbTotal>0;
  if(!canExpandSteps)stepsDrawerOpen=false;
  if(roundsPill){
    hidden('context-rounds-pill',roundCount===null);
    if(roundCount!==null){
      const baseText=stepCount!==null?t('contextTurnsSteps',{rounds:smallCount(roundCount),steps:smallCount(stepCount)}):t('contextTurnsCount',{n:smallCount(roundCount)});
      text('context-rounds-pill-text',baseText);
      if(roundsPill.disabled!==!canExpandSteps)roundsPill.disabled=!canExpandSteps;
      setAttr(roundsPill,'aria-expanded',String(canExpandSteps&&stepsDrawerOpen));
      setTip(roundsPill,stepCount!==null?`${t('contextTurnsTitle',{rounds:smallCount(roundCount),steps:smallCount(stepCount)})}${canExpandSteps?` · ${t('stepBreakdownHint')}`:''}`:t('contextTurnsCount',{n:smallCount(roundCount)}));
    }else{
      if(!roundsPill.disabled)roundsPill.disabled=true;
      setAttr(roundsPill,'aria-expanded','false');
      setTip(roundsPill,null);
    }
  }
  const compactionPill=$('context-compaction-pill');
  if(compactionPill){
    hidden('context-compaction-pill',!(compactions!==null&&compactions>0));
    if(compactions!==null&&compactions>0){
      text('context-compaction-pill',t('contextCompactionCount',{n:compactions}));
      compactionPill.title=`${t('contextCompactionsTitle',{n:compactions})}\n${t('compactionMetricsBasis')}`;
    }
  }
  const mkEl=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;};
  const mkRow=(name,val,warn=false,critical=false)=>{
    const r=mkEl('div','breakdown-row');
    r.append(mkEl('span','breakdown-row-name',name),mkEl('span',warn?'breakdown-row-val breakdown-row-warn':'breakdown-row-val',val));
    if(critical)r.lastChild.dataset.critical='true';
    return r;
  };
  const bloatPill=$('context-bloat-pill');
  const bloatWarnings=Array.isArray(transcript?.bloatWarnings)?transcript.bloatWarnings:[];
  const hasBloat=bloatWarnings.length>0;
  if(bloatPill){
    hidden('context-bloat-pill',!hasBloat);
    if(hasBloat){
      text('context-bloat-pill',`⚠ ${t('bloatBadge',{n:bloatWarnings.length})}`);
      if(bloatWarnings.some(w=>w.severity==='critical'))bloatPill.dataset.critical='true';else bloatPill.removeAttribute('data-critical');
      bloatPill.title=bloatWarnings.map(w=>t('bloatWarningLine',{tool:w.tool,step:w.stepIndex,tokens:compact(w.tokens)})).join('\n');
    }else bloatPill.removeAttribute('data-critical');
  }
  hidden('context-submeta-row',roundCount===null&&!(compactions!==null&&compactions>0)&&!hasBloat);
  if(stepsDrawer){
    const showDrawer=canExpandSteps&&stepsDrawerOpen;
    hidden('context-steps-drawer',!showDrawer);
    if(showDrawer){
      const drawerSig=JSON.stringify([language.language,roundCount,sbTotal,stepBuckets]);
      if(stepsDrawer.dataset.signature!==drawerSig){
        stepsDrawer.dataset.signature=drawerSig;
        const head=mkEl('div','steps-drawer-head');
        head.append(mkEl('span','',t('stepBreakdownTitle',{n:smallCount(sbTotal)})),mkEl('span','steps-drawer-sub',t('contextTurnsCount',{n:smallCount(roundCount)})));
        const bar=mkEl('div','steps-bar');
        const chips=mkEl('div','steps-chips');
        for(const b of stepBuckets){
          const pct=((b.count/sbTotal)*100).toFixed(1);
          const seg=mkEl('i',`steps-seg-${b.key}`);
          seg.style.width=`${pct}%`;
          seg.title=`${b.label}: ${smallCount(b.count)} (${pct}%)`;
          bar.append(seg);
          const chip=mkEl('span','steps-chip');
          chip.title=seg.title;
          chip.append(mkEl('i',`steps-dot steps-seg-${b.key}`),mkEl('span','',b.label),mkEl('strong','',smallCount(b.count)));
          chips.append(chip);
        }
        stepsDrawer.replaceChildren(head,bar,chips);
      }
    }else if(stepsDrawer.dataset.signature){
      delete stepsDrawer.dataset.signature;stepsDrawer.replaceChildren();
    }
  }
  const ctxBreakdown=$('context-breakdown');
  if(ctxBreakdown){
    const hasSteps=Boolean(transcript&&['ready','partial'].includes(transcript.status)&&transcript.matchedSteps>0);
    const stepTools=Array.isArray(speed?.toolSummary?.tools)?speed.toolSummary.tools:[];
    const txTools=Array.isArray(transcript?.toolBreakdown)?transcript.toolBreakdown:[];
    const tools=txTools.length?txTools:stepTools;
    const showCtx=hasSteps||tools.length>0||hasBloat;
    hidden('context-breakdown',!showCtx);
    if(showCtx){
      const ctxSig=JSON.stringify([language.language,hasSteps,transcript?.userTokens,transcript?.assistantTokens,transcript?.responseTokens,transcript?.thinkingTokens,transcript?.toolTokens,transcript?.toolCallTokens,transcript?.systemTokens,transcript?.totalTokens,tools,bloatWarnings]);
      if(ctxBreakdown.dataset.signature!==ctxSig){
        ctxBreakdown.dataset.signature=ctxSig;
        text('ctx-breakdown-label',t('contextBreakdown'));
        text('ctx-breakdown-meta',hasBloat?t('bloatBadge',{n:bloatWarnings.length}):hasSteps?`${compact(transcript.totalTokens)} ${tokUnit(transcript.totalTokens)}`:`${tools.length}`);
        const nodes=[];
        if(hasSteps){
          const chips=mkEl('div','breakdown-chips');
          const think=transcript.thinkingTokens||0;
          const reply=transcript.responseTokens||Math.max(0,(transcript.assistantTokens||0)-think);
          const pairs=[['breakdownUser',transcript.userTokens||0],['breakdownReply',reply],['breakdownThinking',think],['breakdownToolCalls',transcript.toolCallTokens||0],['breakdownTools',transcript.toolTokens||0],['breakdownSystem',transcript.systemTokens||0]];
          for(const [k,v]of pairs)if(v>0){const c=mkEl('span','breakdown-chip');c.append(mkEl('span','',t(k)),mkEl('strong','',compact(v)));chips.append(c);}
          if(chips.childNodes.length)nodes.push(chips);
        }
        if(tools.length){
          const sec=mkEl('div','breakdown-section');
          sec.append(mkEl('div','breakdown-head',t('topTools')));
          for(const tl of tools.slice(0,5)){
            const res=tl.resultTokens||0,args=tl.argTokens||0,total=res+args;
            const detail=res>0?`${compact(total)} (${tl.calls}×)`:args>0?`${compact(args)} args · ${tl.calls}×`:`${tl.calls}×`;
            sec.append(mkRow(tl.name,detail,tl.maxResultTokens>=20000||args>=20000,tl.maxResultTokens>=50000||args>=50000));
          }
          nodes.push(sec);
        }
        if(hasBloat){
          const sec=mkEl('div','breakdown-section');
          sec.append(mkEl('div','breakdown-head',t('bloatHint')));
          for(const w of bloatWarnings.slice(0,4))sec.append(mkRow(`${w.tool} #${w.stepIndex}`,`${compact(w.tokens)} ${tokUnit(w.tokens)}`,true,w.severity==='critical'));
          nodes.push(sec);
        }
        $('ctx-breakdown-body').replaceChildren(...nodes);
      }
    }else if(ctxBreakdown.dataset.signature){
      delete ctxBreakdown.dataset.signature;$('ctx-breakdown-body').replaceChildren();
    }
  }
  $('context-fill').style.width=hasCapacity?`${Math.min(1,context.usedFraction)*100}%`:'0%';
  $('context-fill').style.background=hasCapacity&&context.usedFraction>=.9?'var(--pulse-danger)':hasCapacity&&context.usedFraction>=.75?'var(--pulse-warning)':'';
  if(hasCapacity){$('context-track').setAttribute('aria-valuenow',String(Math.min(100,context.usedFraction*100)));$('context-track').setAttribute('aria-valuemin','0');$('context-track').setAttribute('aria-valuemax','100');}else $('context-track').removeAttribute('aria-valuenow');
  renderContextComposition(speed?.contextComposition||null);
  text('strip-cache',percent(cache?.hitRate));text('cache-rate',percent(cache?.hitRate));
  setAttr($('strip-cache'),'data-has-rate',Number.isFinite(cache?.hitRate)?'true':null);
  const tokens=usage?.tokens || cache;
  const hasTotal=tokens?.measuredRequests&&Number.isSafeInteger(tokens.totalTokens)&&tokens.totalTokens>=0;
  text('strip-cache-total-num',hasTotal?compact(tokens.totalTokens):'—');
  text('cache-coverage',hasTotal?(tokens.totalTokens>=1e9?compactDetail(tokens.totalTokens):count(tokens.totalTokens)):'—');
  text('cache-coverage-unit',hasTotal?tokUnit(tokens.totalTokens):'toks');
  setTip($('cache-coverage')?.parentElement,hasTotal&&tokens.totalTokens>=1e9?`${count(tokens.totalTokens)} ${tokUnit(tokens.totalTokens)}`:null);
  const inputCoverage={uncachedTokens:'uncachedRequests',cachedTokens:'cachedRequests',cacheWriteTokens:'cacheWriteRequests'};
  for(const [field,id,labelKey]of[['cachedTokens','cache-read','cacheRead'],['uncachedTokens','cache-miss','cacheMiss'],['outputTokens','cache-output','cacheOutput']]) {
    const available=field==='outputTokens'?(tokens?.outputAvailable??(tokens?.outputRequests??tokens?.measuredRequests)):(tokens?.[inputCoverage[field]]??tokens?.inputRequests??tokens?.measuredRequests);
    const known=Number.isSafeInteger(tokens?.[field])&&tokens[field]>=0;
    const cell=$(`${id}-cell`);
    if(available&&known){
      const v=tokens[field];
      text(id,compactDetail(v));text(`${id}-unit`,` ${tokUnit(v)}`);hidden(`${id}-unit`,false);
      setTip(cell,`${t(labelKey)}: ${count(v)} ${tokUnit(v)}`);
    }else{
      text(id,'—');hidden(`${id}-unit`,true);
      setTip(cell,null);
    }
  }
  const cwAvail=tokens?.cacheWriteRequests??tokens?.inputRequests??tokens?.measuredRequests;
  const cwKnown=cwAvail&&Number.isSafeInteger(tokens?.cacheWriteTokens)&&tokens.cacheWriteTokens>=0;
  const cwVal=tokens?.cacheWriteTokens;
  text('cache-write',cwKnown?`${cwVal>=1e9?compactDetail(cwVal):count(cwVal)} ${tokUnit(cwVal)}`:'—');
  setTip($('cache-write-row'),cwKnown&&cwVal>=1e9?`${count(cwVal)} ${tokUnit(cwVal)}`:null);
  const readVal=Number.isSafeInteger(tokens?.cachedTokens)&&tokens.cachedTokens>0?tokens.cachedTokens:0;
  const missVal=Number.isSafeInteger(tokens?.uncachedTokens)&&tokens.uncachedTokens>0?tokens.uncachedTokens:0;
  const outVal=Number.isSafeInteger(tokens?.outputTokens)&&tokens.outputTokens>0?tokens.outputTokens:0;
  const meterSum=readVal+missVal+outVal;
  $('cache-seg-read').style.width=meterSum?`${(readVal/meterSum)*100}%`:'0%';
  $('cache-seg-miss').style.width=meterSum?`${(missVal/meterSum)*100}%`:'0%';
  $('cache-seg-out').style.width=meterSum?`${(outVal/meterSum)*100}%`:'0%';
  hidden('cache-write-row',!(tokens?.cacheWriteTokens>0));
  const taskEstCost=taskUsage?.estimatedCost?.hasPriced&&taskUsage.estimatedCost.totalUsd!==null?taskUsage.estimatedCost:null;
  const ownEstCost=speed?.estimatedCost?.hasPriced&&speed.estimatedCost.totalUsd!==null?speed.estimatedCost:null;
  const estCost=taskEstCost||ownEstCost;
  hidden('session-cost-row',!estCost);
  if(estCost){
    text('session-cost-value',`${formatUsd(estCost.totalUsd)} (${t('estimatedBadge')})`);
    const costTip=taskEstCost&&ownEstCost&&taskUsage?.subagents>0
      ?`${t('estimatedCostTitle')} · ${t('taskOwn')}: ${formatUsd(ownEstCost.totalUsd)} / ${formatUsd(taskEstCost.totalUsd)}`
      :t('estimatedCostTitle');
    setTip($('session-cost-row'),costTip);
  }
  hidden('task-own-row',!taskUsage);hidden('task-subagents-row',!taskUsage);
  text('task-subagents-label',taskUsage?(taskUsage.isSwarm?t('taskSwarm',{n:count(taskUsage.subagents)}):t('taskSubagents',{n:count(taskUsage.subagents)})):'');
  for(const [field,id,rowId]of[['ownTokens','task-own','task-own-row'],['subagentTokens','task-subagents','task-subagents-row']]){
    const value=taskUsage?.[field],known=field!=='subagentTokens'||taskUsage?.loadedSubagents>0;
    const ok=known&&Number.isSafeInteger(value)&&value>=0;
    text(id,ok?`${value>=1e9?compactDetail(value):count(value)} ${tokUnit(value)}`:'—');
    setTip($(rowId),ok&&value>=1e9?`${count(value)} ${tokUnit(value)}`:null);
  }
  const taskNote=taskUsage?.state==='loading'?t('taskLoading'):taskUsage?.state==='partial'?t(taskUsage.loadedSubagents===0?'taskCurrentOnly':'taskPartial'):'';
  text('cache-note',taskNote);hidden('cache-note',!taskNote);
  const orchPhaseEl=$('orchestrator-breakdown');
  const orch=speed?.orchestrator?.detected?speed.orchestrator:null;
  if(orchPhaseEl){
    hidden('orchestrator-breakdown',!orch);
    if(orch){
      const phaseSig=JSON.stringify([language.language,orch]);
      if(orchPhaseEl.dataset.signature!==phaseSig){
        orchPhaseEl.dataset.signature=phaseSig;
        text('orch-phase-label',t('orchCardTitle'));
        text('orch-phase-meta',orch.switched?t('orchSwitchCount',{n:count(orch.phaseSwitchCount||1)}):t('orchReadOnlyTag'));
        const phaseNodes=[];
        const sec=mkEl('div','breakdown-section');
        sec.append(mkEl('div','breakdown-head',t('orchScopeHint')));
        if(orch.planner){
          const p=orch.planner,pName=`${t('orchRolePlanner')} · ${p.model||orch.configuredPlanner||'—'}`;
          const pRow=mkRow(pName,`${compact(p.totalTokens)} · ${t('reqCountShort',{n:smallCount(p.requests)})} · ${percent(p.hitRate)}`);
          setTip(pRow,pName);sec.append(pRow);
        }
        if(orch.executor){
          const e=orch.executor,eName=`${t('orchRoleExecutor')} · ${e.model||orch.configuredExecutor||'—'}`;
          const eRow=mkRow(eName,`${compact(e.totalTokens)} · ${t('reqCountShort',{n:smallCount(e.requests)})} · ${percent(e.hitRate)}`);
          setTip(eRow,eName);sec.append(eRow);
        }
        if(!orch.switched){
          sec.append(mkRow(t('orchNoSwitchYet'),''));
          if(orch.configuredPlanner&&orch.configuredExecutor){
            const pairText=t('orchConfiguredPair',{planner:orch.configuredPlanner,executor:orch.configuredExecutor});
            const pairRow=mkRow(pairText,'');
            setTip(pairRow,pairText);sec.append(pairRow);
          }
        }
        if(orch.coldStartSwitches>0){
          const csRow=mkRow(t('orchColdStartLabel'),t('countTimes',{n:smallCount(orch.coldStartSwitches)}),false,false);
          setTip(csRow,t('orchColdStartTip'));
          sec.append(csRow);
        }
        phaseNodes.push(sec);
        $('orch-phase-body').replaceChildren(...phaseNodes);
      }
    }else if(orchPhaseEl.dataset.signature){
      delete orchPhaseEl.dataset.signature;$('orch-phase-body').replaceChildren();
    }
  }
  const routePill=$('strip-route-pill');
  if(routePill){
    const routeMeta=speed?.sessionMeta||null;
    let routeLabel='',routeTip='';
    if(orch){
      routeLabel=orch.switched?t('routeOrchSwitched',{n:smallCount(orch.phaseSwitchCount||1)}):t('routeOrchActive');
      routeTip=`${t('orchCardTitle')}${orch.switched?` · ${t('orchSwitchCount',{n:count(orch.phaseSwitchCount||1)})}`:` · ${t('orchReadOnlyTag')}`}`;
    }else if(taskUsage?.isSwarm){
      routeLabel=t('routeSwarm',{n:count(taskUsage.subagents)});
      routeTip=taskUsage.swarmTitle?`Swarm · ${taskUsage.swarmTitle}`:t('taskSwarm',{n:count(taskUsage.subagents)});
    }else if(routeMeta?.isSwarmMember){
      const roleKey=routeMeta.agentRole==='monitor'?'roleMonitor':routeMeta.agentRole==='coordinator'?'roleCoordinator':'roleWorker';
      routeLabel=routeMeta.swarmMemberName?`Swarm · ${routeMeta.swarmMemberName}`:t(roleKey);
      routeTip=[routeMeta.swarmTitle?`Swarm · ${routeMeta.swarmTitle}`:'Swarm',routeMeta.swarmMemberName||t(roleKey),routeMeta.swarmMemberPhase||''].filter(Boolean).join(' · ');
    }else if(routeMeta?.isSubagent||routeMeta?.isSidecar){
      const roleKey=routeMeta.isSidecar?'roleSidecar':routeMeta.agentRole==='monitor'?'roleMonitor':routeMeta.agentRole==='coordinator'?'roleCoordinator':'roleWorker';
      routeLabel=t(roleKey);
      routeTip=`${t('sessionRoleLabel')}: ${routeLabel}`;
    }
    hidden('strip-route-pill',!routeLabel);
    if(routeLabel){text('strip-route-pill',routeLabel);setTip(routePill,routeTip);}
    else setTip(routePill,null);
  }
  const orchEl=$('orchestration-breakdown');
  if(orchEl){
    const sessionModels=Array.isArray(speed?.modelBreakdown)?speed.modelBreakdown:[];
    const taskModels=Array.isArray(taskUsage?.modelBreakdown)?taskUsage.modelBreakdown:[];
    const models=taskUsage&&taskModels.length?taskModels:sessionModels;
    const surges=speed?.cacheMissSurges||0;
    const roleMeta=speed?.sessionMeta||null;
    const showOrch=Boolean(taskUsage||sessionModels.length>1||surges>0||roleMeta?.isSubagent||roleMeta?.isSidecar||roleMeta?.isSwarmMember);
    hidden('orchestration-breakdown',!showOrch);
    if(showOrch){
      const orchSig=JSON.stringify([language.language,models,taskUsage?.poolBreakdown||null,taskUsage?.roleBreakdown||null,taskUsage?.agents||null,taskUsage?.isSwarm||false,taskUsage?.swarmTitle||null,surges,speed?.cacheMissSurgeTokens||0,roleMeta,swarmRosterFilter]);
      if(orchEl.dataset.signature!==orchSig){
        orchEl.dataset.signature=orchSig;
        const summaryLabel=taskUsage?.isSwarm?(taskUsage.swarmTitle?`Swarm · ${taskUsage.swarmTitle}`:t('swarmDetails')):t('multiAgentDetails');
        text('orch-summary-label',summaryLabel);
        const poolMap=taskUsage?.poolBreakdown||(()=>{
          const out={gemini:{totalTokens:0,requests:0},'3p':{totalTokens:0,requests:0},local:{totalTokens:0,requests:0},other:{totalTokens:0,requests:0}};
          for(const m of models){const b=out[m.pool]||out.other;b.totalTokens+=m.totalTokens||0;b.requests+=m.requests||0;}
          return out;
        })();
        const poolNames={gemini:t('poolGemini'),'3p':t('pool3p'),local:t('poolLocal'),other:t('poolOther')};
        const activePools=Object.entries(poolMap).filter(([,v])=>v&&(v.totalTokens>0||v.requests>0));
        const poolTotal=activePools.reduce((n,[,v])=>n+(v.totalTokens||0),0);
        text('orch-summary-meta',activePools.length?activePools.map(([p,v])=>`${poolNames[p]||p} ${compact(v.totalTokens)}`).slice(0,2).join(' · '):`${models.length}`);
        const nodes=[];
        if(taskUsage?.isSwarm){
          const scopeHead=mkEl('div','breakdown-head',t('swarmScopeHint'));
          nodes.push(scopeHead);
        }
        if(activePools.length){
          const sec=mkEl('div','breakdown-section');
          sec.append(mkEl('div','breakdown-head',t('poolRollup')));
          const chips=mkEl('div','breakdown-chips');
          for(const [pk,pv]of activePools){
            const c=mkEl('span','breakdown-chip'),pct=poolTotal?` (${Math.round((pv.totalTokens||0)/poolTotal*100)}%)`:'';
            c.append(mkEl('span','',poolNames[pk]||pk),mkEl('strong','',`${compact(pv.totalTokens)}${pct}`));
            chips.append(c);
          }
          sec.append(chips);nodes.push(sec);
        }
        const rb=taskUsage?.roleBreakdown;
        if(rb&&(rb.worker.agents>0||rb.monitor.agents>0||rb.sidecar.agents>0)){
          const sec=mkEl('div','breakdown-section');
          const roleLabels={coordinator:t('roleCoordinator'),worker:t('roleWorker'),monitor:t('roleMonitor'),sidecar:t('roleSidecar')};
          for(const rk of ['coordinator','worker','monitor','sidecar']){
            const rv=rb[rk];if(!rv||(!rv.agents&&!rv.requests))continue;
            sec.append(mkRow(`${roleLabels[rk]} (${rv.agents})`,`${compact(rv.totalTokens)} ${tokUnit(rv.totalTokens)}`));
          }
          nodes.push(sec);
        }else if(roleMeta?.isSwarmMember||roleMeta?.isSubagent||roleMeta?.isSidecar){
          const roleKey=roleMeta.isSidecar?'roleSidecar':roleMeta.agentRole==='monitor'?'roleMonitor':roleMeta.agentRole==='coordinator'?'roleCoordinator':'roleWorker';
          const roleVal=roleMeta.isSwarmMember&&roleMeta.swarmMemberName?`${t(roleKey)} · ${roleMeta.swarmMemberName}`:t(roleKey);
          nodes.push(mkRow(t('sessionRoleLabel'),roleVal));
        }
        if(models.length){
          const sec=mkEl('div','breakdown-section');
          for(const m of models.slice(0,6)){
            const thinkPart=m.thinkingTokens>0?` · ${compact(m.thinkingTokens)}`:'';
            const val=`${compact(m.totalTokens)} · ${t('reqCountShort',{n:smallCount(m.requests)})}${thinkPart}`;
            const mRow=mkRow(m.model,val,false,false);
            setTip(mRow,`${m.model} · ${poolNames[m.pool]||m.pool}${m.thinkingTokens>0?` · ${t('breakdownThinking')} ${compact(m.thinkingTokens)}`:''}`);
            sec.append(mRow);
          }
          if(surges>0){
            const sRow=mkRow(t('cacheMissSurgeLabel'),`${t('reqCountShort',{n:smallCount(surges)})} · ${compact(speed?.cacheMissSurgeTokens||0)}`,false,false);
            setTip(sRow,t('cacheMissSurgeTip'));
            sec.append(sRow);
          }
          nodes.push(sec);
        }
        const agList=Array.isArray(taskUsage?.agents)?taskUsage.agents:[];
        if(agList.length>1||(taskUsage?.isSwarm&&agList.length>0)){
          const sec=mkEl('div','breakdown-section');
          const activeAgents=agList.filter(a=>!a.killed),endedAgents=agList.filter(a=>a.killed);
          const hasBoth=activeAgents.length>0&&endedAgents.length>0;
          const effFilter=hasBoth?swarmRosterFilter:(activeAgents.length>0?'active':'ended');
          const visibleAgents=effFilter==='active'?activeAgents:effFilter==='ended'?endedAgents:[...activeAgents,...endedAgents];
          if(taskUsage?.isSwarm||hasBoth){
            const head=mkEl('div','roster-head');
            head.append(taskUsage?.isSwarm?mkEl('div','breakdown-head',t('swarmRoster')):mkEl('span'));
            if(hasBoth){
              const bar=mkEl('div','segmented-options roster-filter');bar.id='orch-roster-filter';bar.setAttribute('role','group');
              for(const [k,labelKey,n] of [['active','swarmStatusActive',activeAgents.length],['ended','swarmStatusKilled',endedAgents.length],['all','swarmStatusAll',agList.length]]){
                const b=mkEl('button','segmented-button',`${t(labelKey)} ${smallCount(n)}`);
                b.type='button';b.dataset.rosterFilter=k;b.setAttribute('aria-pressed',String(effFilter===k));
                b.addEventListener('click',()=>{swarmRosterFilter=k;render();});
                bar.append(b);
              }
              head.append(bar);
            }
            sec.append(head);
          }
          const maxActive=Math.max(1,...activeAgents.map(a=>a.tokens||0));
          const list=mkEl('div','roster-list');
          const shortName=l=>String(l||'').replace(/^(?:Worker|Monitor|Sidecar)\s*\((.+)\)$/,'$1');
          for(const a of visibleAgents){
            const item=mkEl('div',a.killed?'roster-item is-ended':'roster-item');
            const wsTag=a.workspaceMode&&a.workspaceMode!=='inherit'?` [${a.workspaceMode}]`:'';
            const phaseTag=a.killed?` · ${t('swarmStatusKilled')}`:(a.phase?` · ${a.phase}`:'');
            const ctxPct=a.context&&a.context.maxTokens>0?`${Math.round(a.context.usedFraction*100)}%`:'';
            const hitPct=typeof a.cacheHitRate==='number'?`${Math.round(a.cacheHitRate*100)}%`:'';
            const mismatchTip=a.modelMismatch&&a.desiredModel?` (≠ ${a.desiredModel})`:'';
            const tokText=compact(a.tokens),reqText=t('reqCountShort',{n:smallCount(a.requests)});
            const subMetrics=[reqText,ctxPct?`ctx ${ctxPct}`:'',hitPct?`hit ${hitPct}`:''].filter(Boolean).join(' · ');
            setTip(item,`${a.label}${wsTag}${phaseTag} · ${a.model}${mismatchTip} — ${tokText} · ${subMetrics}`);
            const top=mkEl('div','roster-top'),left=mkEl('span','roster-left');
            left.append(mkEl('span','roster-dot'),mkEl('span','roster-name',shortName(a.label)));
            if(a.workspaceMode&&a.workspaceMode!=='inherit')left.append(mkEl('span','roster-ws',a.workspaceMode));
            top.append(left,mkEl('span','roster-tok',tokText));
            const sub=mkEl('div','roster-sub');
            const modelText=a.modelMismatch&&a.desiredModel?`${a.model} ≠`:a.model;
            sub.append(mkEl('span','roster-model',modelText),mkEl('span','roster-req',subMetrics));
            item.append(top,sub);
            if(!a.killed&&(a.tokens||0)>0){
              const bar=mkEl('div','roster-bar'),fill=mkEl('i');
              fill.style.width=`${Math.max(4,Math.round((a.tokens/maxActive)*100))}%`;
              bar.append(fill);item.append(bar);
            }
            list.append(item);
          }
          sec.append(list);
          nodes.push(sec);
        }
        $('orch-body').replaceChildren(...nodes);
      }
    }else if(orchEl.dataset.signature){
      delete orchEl.dataset.signature;$('orch-body').replaceChildren();
    }
  }
  $('connection-dot').className = `connection-dot ${snapshot.connection}`;
  renderUsageSummary(snapshot.usage||null);
  usageDashboard?.update(snapshot.usage||null);
  $('connection-dot').title = t(snapshot.connection === 'live'?'live':snapshot.connection === 'stale'?'stale':'offline');
  const timestamp = snapshot.quotaUpdatedAt ? new Date(snapshot.quotaUpdatedAt).toLocaleTimeString(language.locale,{hour12:false}) : null;
  $('health-note').textContent = (collectionProcessing?t('collectionProcessingReason'):collectionLimited?t(snapshot.collection?.reason?'collectionBackgroundFailed':'collectionReason'):language.errorMessage(snapshot.error||snapshot.sessionError)) || (timestamp ? t('health',{time:timestamp}) : t('firstUpdate'));
  $('health-note').classList.toggle('warning', snapshot.connection !== 'live' || !!snapshot.sessionError || collectionLimited);
  renderIntegrationNote();
  updateCountdowns();
}

function renderIntegrationNote(){
  const note=$('integration-note');if(!note)return;
  const integration=snapshot?.integration;
  if(!integration||['mounted','disabled'].includes(integration.state)){
    note.classList.remove('has-action','warning');
    delete note.dataset.mode;
    relaunchStatusKey='';autoRelaunchState.error=false;
    if(note.childNodes.length)note.replaceChildren();
    return;
  }
  const isMissingPort=integration.reason==='missing-debug-port'||integration.reason==='debug-port-disabled';
  if(!isMissingPort){
    note.classList.remove('has-action','warning');
    delete note.dataset.mode;
    relaunchStatusKey='';autoRelaunchState.error=false;
    const msg=t('panelInlineReconnecting');
    if(note.textContent!==msg)note.textContent=msg;
    return;
  }
  note.classList.add('has-action','warning');
  if(note.dataset.mode!=='missing-debug-port'){
    note.dataset.mode='missing-debug-port';
    const message=document.createElement('span');message.className='integration-message';message.id='integration-message';
    const actions=document.createElement('div');actions.className='integration-actions';
    const button=document.createElement('button');button.type='button';button.className='integration-relaunch-btn';button.id='relaunch-debug-button';
    const status=document.createElement('span');status.className='integration-status';status.id='relaunch-debug-status';status.hidden=true;
    actions.append(button,status);
    const label=document.createElement('label');label.className='integration-auto-label';
    const toggle=document.createElement('input');toggle.type='checkbox';toggle.id='auto-relaunch-toggle';
    const labelText=document.createElement('span');labelText.id='auto-relaunch-label';
    label.append(toggle,labelText);
    note.replaceChildren(message,actions,label);
    button.addEventListener('click',async()=>{
      if(relaunchBusy)return;
      relaunchBusy=true;relaunchStatusKey='relaunchingDebug';autoRelaunchState.error=false;
      renderIntegrationNote();
      try{
        const response=await transportFetch('/api/relaunch-debug',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        if(!response.ok){relaunchStatusKey='relaunchDebugFailed';}
        else{
          const result=await response.json();
          if(result?.scheduled)relaunchStatusKey='relaunchingDebug';
          else if(['cooldown','debounced','already-scheduled-for-pids'].includes(result?.reason))relaunchStatusKey='relaunchDebugCooldown';
          else if(result?.reason==='host-not-running')relaunchStatusKey='relaunchDebugNotRunning';
          else relaunchStatusKey='relaunchDebugFailed';
        }
      }catch{relaunchStatusKey='relaunchDebugFailed';}
      finally{relaunchBusy=false;renderIntegrationNote();}
    });
    toggle.addEventListener('change',async()=>{
      const next=toggle.checked;
      autoRelaunchState.busy=true;autoRelaunchState.error=false;autoRelaunchState.value=next;
      renderIntegrationNote();
      try{
        const saved=await preferenceRequest({autoRelaunchDebug:next});
        const rev=Number.isSafeInteger(saved?.revision)?saved.revision:0;
        autoRelaunchState.revision=Math.max(autoRelaunchState.revision,rev);
        autoRelaunchState.value=!saved?.error&&saved?.autoRelaunchDebug!==false;
        if(snapshot)snapshot.preferences=saved;
      }catch{
        autoRelaunchState.value=!next;
        toggle.checked=!next;
        autoRelaunchState.error=true;
      }finally{
        autoRelaunchState.busy=false;
        renderIntegrationNote();
      }
    });
  }
  const msgKey=integration.reason==='debug-port-disabled'
    ?(integration.launchConfigured?'panelDebugPortReady':'panelDebugPortManual')
    :'missingDebugPort';
  text('integration-message',t(msgKey));
  const button=$('relaunch-debug-button');
  if(button){button.disabled=relaunchBusy;button.textContent=t(relaunchBusy?'relaunchingDebug':'relaunchDebugButton');}
  text('auto-relaunch-label',t('autoRelaunchLabel'));
  const prefRev=Number.isSafeInteger(snapshot?.preferences?.revision)?snapshot.preferences.revision:0;
  if(!autoRelaunchState.busy&&!autoRelaunchState.error&&!snapshot?.preferences?.error&&prefRev>=autoRelaunchState.revision){
    autoRelaunchState.revision=prefRev;
    autoRelaunchState.value=snapshot?.preferences?.autoRelaunchDebug!==false;
  }
  const toggle=$('auto-relaunch-toggle');
  if(toggle)toggle.checked=autoRelaunchState.value;
  const statusKey=autoRelaunchState.error?'autoRelaunchSaveFailed':relaunchStatusKey;
  const statusEl=$('relaunch-debug-status');
  if(statusEl){
    statusEl.hidden=!statusKey;
    if(statusKey)statusEl.textContent=t(statusKey);else if(statusEl.textContent)statusEl.textContent='';
  }
}

function updateCountdowns() {
  const now = Date.now() + serverOffset;
  for (const [window,prefix] of [['5h','five'],['weekly','week']]) {
    const bucket = group?.windows?.[window];
    $(`${prefix}-countdown`).textContent = resetDisplay(bucket?.resetAt,now);
    if (bucket?.resetAt && Date.parse(bucket.resetAt) <= now && snapshot?.connection === 'live' && now - lastExpiredRefresh > 30000) {
      lastExpiredRefresh = now; setTimeout(() => refresh(true),0);
    }
  }
  renderQuotaStrip(now);
}

function refreshBusy(busy){
  const button=$('refresh-button');button.setAttribute('aria-busy',String(busy));button.setAttribute('aria-disabled',String(busy));
  button.dataset.i18nAria=busy?'refreshing':'refreshStats';button.title=t(button.dataset.i18nAria);button.setAttribute('aria-label',button.title);
}
function refreshManually(eventOrSync=false){
  if(panelView==='insights'||panelView==='sessions'){void loadInsights(true);return;}
  if(manualRequest)return;
  const syncUsage=eventOrSync===true||panelView==='models';
  refreshBusy(true);const started=performance.now();
  manualRequest=(async()=>{
    try{
      if(pending)await refreshRequest;
      await refresh(true,{usageSync:syncUsage});
      if(auditOpen)await loadAudit(true);
    }finally{
      const remaining=250-(performance.now()-started);
      if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
      refreshBusy(false);manualRequest=null;
    }
  })();
}
function refresh(force = false, {usageSync=false}={}) {
  if (pending) {
    if (force || inFlightRefreshEpoch !== refreshEpoch || (selectedCard === 'context' && !inFlightNeedDetail) || (usageSync && !inFlightUsageSync)) {
      queuedRefresh = true;
      queuedRefreshForce = queuedRefreshForce || force;
      queuedRefreshUsageSync = queuedRefreshUsageSync || usageSync;
    }
    return refreshRequest;
  }
  pending = true;
  const epoch = refreshEpoch;
  const reqScopeEpoch = scopeRequestEpoch;
  inFlightRefreshEpoch = epoch;
  const needContextDetail = selectedCard==='context' && (force || Date.now()-lastContextDetailAt >= 12000 || (!snapshot?.speed?.archivedFallback && !snapshot?.speed?.contextComposition?.customization?.available));
  inFlightNeedDetail = needContextDetail;
  inFlightUsageSync = usageSync;
  refreshRequest=(async()=>{
  try {
    const params = new URLSearchParams();
    const cid = activeConversationId();
    if (cid) params.set('conversationId',cid);
    if (force) params.set('force','1');
    if (needContextDetail) { params.set('contextDetail','1'); lastContextDetailAt = Date.now(); }
    if (usageSync) params.set('usageSync','1');
    if (panelView === 'sessions') params.set('includeLiveSessions','1');
    if (didSyncUsageScope || localGet('ag-pulse-usage-scope')) params.set('usageScope', usageScope.scope);
    const response = await transportFetch(`/api/metrics?${params}`,{cache:'no-store'});
    if (!response.ok) throw new Error(t('panelUnavailable'));
    const value = await response.json();
    if (!['live','stale','offline'].includes(value.connection)) throw new Error(t('invalidData'));
    if (epoch !== refreshEpoch) { queuedRefresh = true; return; }
    const preservedUsage = reqScopeEpoch !== scopeRequestEpoch && snapshot?.usage ? snapshot.usage : value.usage;
    snapshot = preservedUsage === value.usage ? value : {...value, usage: preservedUsage};
    if(Object.hasOwn(value,'theme'))themeController.setHostTheme(value.theme);
    if(value.preferences&&!hostBridgeWriteInFlight&&!pendingHostPreferences){applyFullPreferencesSnapshot(value.preferences);}
    serverOffset = Date.parse(value.serverTime) - Date.now();
    if (!Number.isFinite(serverOffset)) serverOffset = 0;
    render();
  } catch (error) {
    if (epoch !== refreshEpoch) { queuedRefresh = true; return; }
    if (snapshot) { snapshot.connection = 'stale'; snapshot.error = error.message; render(); }
    else { $('health-note').textContent = language.errorMessage(error.message); $('health-note').classList.add('warning'); }
  } finally {
    pending = false; refreshRequest=null; inFlightUsageSync=false;
    clearTimeout(timer);
    if (pageHidden) {
      timer = null;
    } else if (queuedRefresh) {
      const nextForce = queuedRefreshForce, nextUsageSync = queuedRefreshUsageSync;
      queuedRefresh = false; queuedRefreshForce = false; queuedRefreshUsageSync = false;
      void refresh(nextForce, {usageSync: nextUsageSync});
    } else {
      timer = setTimeout(()=>void refresh(), document.hidden ? 10000 : 2200);
    }
  }
  })();
  return refreshRequest;
}

function setPanelCompositionView(next){
  const normalized=PANEL_COMPOSITION_VIEWS.includes(next)?next:'pie';
  if(compositionView===normalized)return;
  compositionView=normalized;
  localSet('ag-pulse-panel-composition-view',normalized);
  renderContextComposition(snapshot?.speed?.contextComposition||null);
}
$('comp-view-bar')?.addEventListener('click',()=>setPanelCompositionView('bar'));
$('comp-view-pie')?.addEventListener('click',()=>setPanelCompositionView('pie'));
$('comp-view-list')?.addEventListener('click',()=>setPanelCompositionView('list'));
$('comp-view-map')?.addEventListener('click',()=>setPanelCompositionView('map'));
$('comp-copy-report')?.addEventListener('click',async()=>{
  const comp=snapshot?.speed?.contextComposition||null;
  const labels=Object.fromEntries(Object.entries(COMP_LABELS).map(([k,v])=>[k,t(v)]));
  const report=buildContextReport({composition:comp,model:snapshot?.speed?.context?.model||snapshot?.speed?.model||'',labels});
  const btn=$('comp-copy-report');
  if(!report||!btn)return;
  let copied=false;
  try{
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(report);copied=true;}
  }catch{}
  if(!copied){
    try{
      const ta=document.createElement('textarea');ta.value=report;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.left='-9999px';
      document.body.append(ta);ta.select();copied=document.execCommand('copy');ta.remove();
    }catch{}
  }
  btn.textContent=t(copied?'compositionCopied':'compositionCopyFailed');
  clearTimeout(compCopyTimer);
  compCopyTimer=setTimeout(()=>{if($('comp-copy-report'))$('comp-copy-report').textContent=t('compositionCopyReport');},1600);
});
let handoffSkillTimer=null;
function currentHandoffSkillPrompt(){
  const cid=activeConversationId()||snapshot?.speed?.conversationId||null;
  const model=snapshot?.speed?.context?.model||snapshot?.speed?.model||'';
  return buildHandoffSkillPrompt({conversationId:cid||'',goal:t('handoffDefaultGoal'),model,locale:language.language});
}
function syncHandoffVisibility(){
  const enabled=handoffPref?.enabled===true;
  hidden('comp-handoff-btn',!enabled);
  const btn=$('comp-handoff-btn');
  if(btn)setAttr(btn,'title',t('handoffTitle'));
}
$('comp-handoff-btn')?.addEventListener('click',async()=>{
  const btn=$('comp-handoff-btn');
  const labelEl=$('comp-handoff-btn-text')||btn;
  if(!btn)return;
  const cid=activeConversationId()||snapshot?.speed?.conversationId||null;
  const model=snapshot?.speed?.context?.model||snapshot?.speed?.model||'';
  let launched=false;
  try{
    const res=await fetch('/api/handoff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({conversationId:cid,goal:t('handoffDefaultGoal'),model,locale:language.language})});
    if(res.ok){
      const data=await res.json().catch(()=>null);
      if(data?.ok&&data.conversationId){
        launched=true;
        labelEl.textContent=`${t('handoffSkillSent')} · ${String(data.conversationId).slice(0,8)}`;
      }
    }
  }catch{}
  if(!launched){
    const prompt=currentHandoffSkillPrompt();
    if(!prompt)return;
    let copied=false;
    try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(prompt);copied=true;}}catch{}
    if(!copied){
      try{const ta=document.createElement('textarea');ta.value=prompt;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.left='-9999px';document.body.append(ta);ta.select();copied=document.execCommand('copy');ta.remove();}catch{}
    }
    labelEl.textContent=t(copied?'handoffSkillCopied':'compositionCopyFailed');
  }
  clearTimeout(handoffSkillTimer);
  handoffSkillTimer=setTimeout(()=>{handoffSkillTimer=null;const el=$('comp-handoff-btn-text')||$('comp-handoff-btn');if(el)el.textContent=t('handoffButton');},2600);
});
$('trend-mode-total')?.addEventListener('click',()=>{trendMode='total';renderContextComposition(snapshot?.speed?.contextComposition||null);});
$('trend-mode-delta')?.addEventListener('click',()=>{trendMode='delta';renderContextComposition(snapshot?.speed?.contextComposition||null);});
$('token-base-toggle')?.addEventListener('click',()=>{tokenBaseExpanded=!tokenBaseExpanded;renderTokenBaseDrilldown(snapshot?.speed?.contextComposition?.customization);});
$('context-rounds-pill')?.addEventListener('click',()=>{if(snapshot?.speed?.stepBreakdown){stepsDrawerOpen=!stepsDrawerOpen;render();}});
$('context-audit-toggle')?.addEventListener('click',()=>{auditOpen=!auditOpen;if(auditOpen)void loadAudit(false);else renderAuditSection();});
$('audit-refresh-btn')?.addEventListener('click',()=>{void loadAudit(true);});
for(const btn of document.querySelectorAll('[data-audit-tab]')){
  btn.addEventListener('click',()=>{auditTab=btn.dataset.auditTab;renderAuditSection();});
}
for(const btn of document.querySelectorAll('[data-step-filter]')){
  btn.addEventListener('click',()=>{auditStepFilter=btn.dataset.stepFilter;renderAuditSection();});
}
$('strip-route-pill')?.addEventListener('click',event=>{
  showPanelView('session');
  showCard('cache',event.detail>0);
  const orchPhase=$('orchestrator-breakdown'),orch=$('orchestration-breakdown');
  if(orchPhase&&!orchPhase.hidden)orchPhase.open=true;
  if(orch&&!orch.hidden)orch.open=true;
});
$('strip-session-reset')?.addEventListener('click',()=>{
  setInspectedConversation(null);
  void refresh(false);
  if(auditOpen)void loadAudit(false);
});
$('session-context-reset')?.addEventListener('click',()=>{
  setInspectedConversation(null);
  void refresh(false);
  if(auditOpen)void loadAudit(false);
});
$('session-context-jump')?.addEventListener('click',()=>{
  const cid=activeConversationId()||snapshot?.speed?.conversationId||null;
  if(!cid||!hostNavEnabled)return;
  try{window.parent.postMessage({type:'ag-pulse-navigate-conversation',conversationId:cid},'*');}catch{}
});
$('session-context-cid')?.addEventListener('click',()=>{
  const btn=$('session-context-cid');
  const cid=btn?.dataset?.cid||'';
  if(!cid||!btn)return;
  const cidLabel=t('liveSessionsIdLabel',{id:cid.slice(0,8)});
  void copyTextToClipboard(cid).then(copied=>{
    if(!copied||!btn.isConnected)return;
    btn.dataset.copied='true';
    btn.textContent=t('liveSessionsIdCopied');
    setTimeout(()=>{if(btn.isConnected){delete btn.dataset.copied;btn.textContent=cidLabel;}},1400);
  });
});
for (const kind of ['scope', 'model', 'role']) {
  const cfg = REQ_DD_CONFIG[kind];
  const trigger = $(cfg.triggerId), menu = $(cfg.menuId);
  trigger?.addEventListener('click', () => openReqDropdownMenu(kind));
  trigger?.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      openReqDropdownMenu(kind);
    }
  });
  menu?.addEventListener('keydown', event => {
    const opts = [...menu.querySelectorAll('.req-dd-opt')];
    const cur = opts.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); closeReqDropdowns(true); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); opts[(cur + 1 + opts.length) % opts.length]?.focus(); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); opts[(cur - 1 + opts.length) % opts.length]?.focus(); return; }
    if (event.key === 'Home') { event.preventDefault(); opts[0]?.focus(); return; }
    if (event.key === 'End') { event.preventDefault(); opts.at(-1)?.focus(); return; }
    if (event.key === 'Tab') { closeReqDropdowns(false); }
  });
}
document.addEventListener('pointerdown', event => {
  if (!openReqDropdown) return;
  const cfg = REQ_DD_CONFIG[openReqDropdown];
  const tEl = $(cfg.triggerId), mEl = $(cfg.menuId);
  if (!tEl?.contains(event.target) && !mEl?.contains(event.target)) closeReqDropdowns(false);
});
window.addEventListener('resize', () => { if (openReqDropdown) positionReqDropdown(openReqDropdown); });
window.addEventListener('scroll', () => { if (openReqDropdown) positionReqDropdown(openReqDropdown); }, true);
$('requests-refresh-btn')?.addEventListener('click', () => { closeReqDropdowns(false); void loadRequestLogs(true); });
$('requests-prev-btn')?.addEventListener('click', () => { if (requestsPage > 1) { requestsPage--; selectedRequestId = null; void loadRequestLogs(false); } });
$('requests-next-btn')?.addEventListener('click', () => { if (requestsPage < (requestsData?.totalPages || 1)) { requestsPage++; selectedRequestId = null; void loadRequestLogs(false); } });
$('requests-detail-close')?.addEventListener('click', () => { selectedRequestId = null; renderRequestsView(); });
$('requests-inspect-session')?.addEventListener('click', event => {
  const cid = event.currentTarget?.dataset?.conversationId || '';
  if (!cid) return;
  setInspectedConversation(cid);
  showPanelView('session');
  void refresh(false);
});
$('insights-refresh-btn')?.addEventListener('click',()=>{void loadInsights(true);});
$('sessions-refresh-btn')?.addEventListener('click',()=>{void loadInsights(true);});
$('insights-status-filter')?.addEventListener('change',()=>{void loadInsights(false);});
$('insights-sort')?.addEventListener('change',()=>{void loadInsights(false);});
$('insights-search')?.addEventListener('input',()=>{
  clearTimeout(insightsSearchTimer);
  insightsSearchTimer=setTimeout(()=>void loadInsights(false),200);
});
const onVisibilityChange=()=>{if(!document.hidden)refresh();};
const stickyHead=$('panel-sticky-head');
let stickyObserver=null;
const syncStickyHeadHeight=()=>{
  if(!stickyHead)return;
  const h=Math.ceil(stickyHead.getBoundingClientRect().height);
  const style=document.documentElement.style;
  if(h>0&&style.getPropertyValue('--panel-sticky-height')!==`${h}px`){
    style.setProperty('--panel-sticky-height',`${h}px`);
  }
};
const startPanelLoops=()=>{
  pageHidden=false;
  if(!countdownTimer)countdownTimer=setInterval(updateCountdowns,1000);
  window.removeEventListener('resize',syncStickyHeadHeight);
  window.addEventListener('resize',syncStickyHeadHeight);
  document.removeEventListener('visibilitychange',onVisibilityChange);
  document.addEventListener('visibilitychange',onVisibilityChange);
  syncStickyHeadHeight();
  if(typeof ResizeObserver==='function'&&stickyHead&&!stickyObserver){
    stickyObserver=new ResizeObserver(syncStickyHeadHeight);
    stickyObserver.observe(stickyHead);
  }
};

$('quota-group').addEventListener('change', event => { selectedGroup = event.target.value === autoGroupId ? null : event.target.value; render(); });
$('refresh-button').addEventListener('click', refreshManually);
$('open-panel-models')?.addEventListener('click',()=>showPanelView('models'));
languagePicker=language.mountLanguagePicker({button:$('language-toggle'),parent:document.body,choose:value=>preferences.choose(value)});
window.addEventListener('message', event => {
  const payload = event?.data;
  if (!payload || typeof payload !== 'object') return;
  if (payload.type === 'ag-pulse-open-appearance') {
    setAppearancePopoverOpen(true);
    return;
  }
  if (payload.type === 'ag-pulse-host-preferences') {
    if (window.parent && window.parent !== window && event?.source === window.parent) {
      syncHostPreferencesIntoPanel(payload.preferences);
    }
    return;
  }
  if (payload.type !== 'ag-pulse-inspect-conversation') return;
  const hostCid = _parseGuid(payload.hostConversationId);
  if (hostCid) hostConversationId = hostCid;
  if (payload.conversationId === null) {
    setInspectedConversation(null);
    void refresh(false);
    return;
  }
  const cid = _parseGuid(payload.conversationId);
  if (!cid) return;
  setInspectedConversation(cid, typeof payload.title === 'string' ? payload.title : '');
  showCard(payload.focusCard === 'context' ? 'context' : 'cache');
  showPanelView('session');
  void refresh(false);
});
$('panel-appearance-toggle')?.addEventListener('click',event=>{
  event.stopPropagation();
  setAppearancePopoverOpen(!appearancePopoverOpen);
});
$('panel-wp-file')?.addEventListener('change',event=>{
  const file=event.target?.files?.[0];
  if(event.target)event.target.value='';
  if(file)void uploadCustomWallpaper(file);
});
document.addEventListener('pointerdown',event=>{
  if(!appearancePopoverOpen)return;
  const pop=$('panel-appearance-popover'),btn=$('panel-appearance-toggle');
  if(pop?.contains(event.target)||btn?.contains(event.target))return;
  setAppearancePopoverOpen(false);
});
document.addEventListener('keydown',event=>{
  if(appearancePopoverOpen&&event.key==='Escape'){
    setAppearancePopoverOpen(false);
    $('panel-appearance-toggle')?.focus();
  }
});
for(const button of document.querySelectorAll('[data-speed-style-choice]'))button.addEventListener('click',()=>void speedStyle.choose(button.dataset.speedStyleChoice));
for(const button of document.querySelectorAll('[data-quota-bar-mode]')){
  setAttr(button,'aria-pressed',String(button.dataset.quotaBarMode===quotaBarMode));
  button.addEventListener('click',()=>{
    quotaBarMode=button.dataset.quotaBarMode==='used'?'used':'remaining';
    localSet('ag-pulse-quota-bar-mode',quotaBarMode);
    for(const b of document.querySelectorAll('[data-quota-bar-mode]'))setAttr(b,'aria-pressed',String(b.dataset.quotaBarMode===quotaBarMode));
    if(snapshot)render();
  });
}
for(const button of document.querySelectorAll('[data-quota-reset-mode]')){
  setAttr(button,'aria-pressed',String(button.dataset.quotaResetMode===quotaResetMode));
  button.addEventListener('click',()=>{
    quotaResetMode=button.dataset.quotaResetMode==='exact'?'exact':'countdown';
    localSet('ag-pulse-quota-reset-mode',quotaResetMode);
    for(const b of document.querySelectorAll('[data-quota-reset-mode]'))setAttr(b,'aria-pressed',String(b.dataset.quotaResetMode===quotaResetMode));
    if(snapshot){render();updateCountdowns();}
  });
}
$('host-i18n-toggle')?.addEventListener('click',()=>void hostUiLocalization.choose(!hostUiLocalization.enabled));
window.addEventListener('pagehide',()=>{
  pageHidden=true;
  clearTimeout(timer);timer=null;
  clearTimeout(insightsSearchTimer);insightsSearchTimer=null;
  clearInterval(countdownTimer);countdownTimer=null;
  window.removeEventListener('resize',syncStickyHeadHeight);
  document.removeEventListener('visibilitychange',onVisibilityChange);
  stickyObserver?.disconnect();stickyObserver=null;
  preferences.dispose();speedStyle.dispose();hostUiLocalization.dispose();usageScope.dispose();panelThemePref.dispose();panelWallpaperPref.dispose();handoffPref?.dispose?.();handoffSkillPref?.dispose?.();usageDashboard?.dispose();languagePicker.close(false);
});
window.addEventListener('pageshow',event=>{
  if(!event.persisted)return;
  preferences=connectPreferences();
  startPanelLoops();
  void refresh();
});
startPanelLoops();
applyPanelWallpaper();
applySpeedStyle();
localize();
showCard(_initialInspectParam ? 'cache' : 'speed');
renderSessionContextBar();
try{if(new URLSearchParams(location.search).get('openAppearance')==='1')setAppearancePopoverOpen(true);}catch{}
if(window.parent&&window.parent!==window){
  try{window.parent.postMessage({type:'ag-pulse-panel-ready'},'*');}catch{}
}
refresh();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initPanel,{once:true});
else initPanel();
