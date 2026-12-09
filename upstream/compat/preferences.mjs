// App-independent preferences: no renderer origin, account or conversation data.
import { existsSync } from 'node:fs';
import { readFile, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { platformPaths } from './platform.mjs';
import createI18n from './i18n.cjs';

const { isLanguage } = createI18n();

const DEFAULT_PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export async function syncBundledHandoffSkill(enabled, { pluginRoot = DEFAULT_PLUGIN_ROOT, allowSourceDir = false } = {}) {
  if (!pluginRoot) return { changed: false, skipped: 'no-root' };
  if (!allowSourceDir && existsSync(join(pluginRoot, '.git'))) {
    return { changed: false, skipped: 'source-repo' };
  }
  const dir = join(pluginRoot, 'skills', 'agy-handoff');
  const active = join(dir, 'SKILL.md');
  const disabled = join(dir, 'SKILL.md.disabled');
  const hasActive = existsSync(active);
  const hasDisabled = existsSync(disabled);
  if (enabled === false) {
    if (hasActive) {
      if (hasDisabled) await rm(disabled, { force: true });
      await rename(active, disabled);
      return { changed: true, enabled: false };
    }
    return { changed: false, enabled: false, ...(hasDisabled ? {} : { skipped: 'missing' }) };
  }
  if (hasActive) {
    if (hasDisabled) {
      await rm(disabled, { force: true });
      return { changed: true, enabled: true };
    }
    return { changed: false, enabled: true };
  }
  if (hasDisabled) {
    await rename(disabled, active);
    return { changed: true, enabled: true };
  }
  return { changed: false, enabled: true, skipped: 'missing' };
}

export function validateUsageScope(value) {
  if(!['local','account'].includes(value))throw new Error('Invalid usage scope preference');
  return value;
}
function storedUsageScope(value) {
  return ['local','account'].includes(value)?value:undefined;
}
export function validateAutoRelaunchDebug(value) {
  if(typeof value!=='boolean')throw new Error('Invalid auto relaunch preference');
  return value;
}
function storedAutoRelaunchDebug(value) {
  return typeof value==='boolean'?value:undefined;
}
export const BAR_CARDS=['speed','cache','quota','context'];
export const CONTEXT_CHIP_MODES=['rounds','label','compact'];
export const CACHE_CHIP_MODES=['both','tokens','hit'];
export const STRIP_MODES=['full','minimal'];
export const BAR_PLACEMENTS=['inline','footer','topbar'];
export const BAR_VISUAL_STYLES=['pill','classic'];
export function validateBarPlacement(value) {
  if(!BAR_PLACEMENTS.includes(value))throw new Error('Invalid bar placement preference');
  return value;
}
function storedBarPlacement(value) {
  return BAR_PLACEMENTS.includes(value)?value:undefined;
}
export function validateBarVisualStyle(value) {
  if(!BAR_VISUAL_STYLES.includes(value))throw new Error('Invalid bar visual style preference');
  return value;
}
function storedBarVisualStyle(value) {
  return BAR_VISUAL_STYLES.includes(value)?value:undefined;
}
export function validateStripMode(value) {
  if(!STRIP_MODES.includes(value))throw new Error('Invalid strip mode preference');
  return value;
}
function storedStripMode(value) {
  return STRIP_MODES.includes(value)?value:undefined;
}
export function validateBarOrder(value) {
  if(!Array.isArray(value)||value.length!==BAR_CARDS.length||new Set(value).size!==BAR_CARDS.length||value.some(k=>!BAR_CARDS.includes(k)))throw new Error('Invalid bar order preference');
  return [...value];
}
function storedBarOrder(value) {
  try{return validateBarOrder(value);}catch{return undefined;}
}
export function validateBarHidden(value) {
  if(!Array.isArray(value)||value.length>=BAR_CARDS.length||new Set(value).size!==value.length||value.some(k=>!BAR_CARDS.includes(k)))throw new Error('Invalid bar hidden preference');
  return [...value];
}
function storedBarHidden(value) {
  try{return validateBarHidden(value);}catch{return undefined;}
}
export function validateContextChipMode(value) {
  if(!CONTEXT_CHIP_MODES.includes(value))throw new Error('Invalid context chip mode preference');
  return value;
}
function storedContextChipMode(value) {
  return CONTEXT_CHIP_MODES.includes(value)?value:undefined;
}
export function validateCacheChipMode(value) {
  if(!CACHE_CHIP_MODES.includes(value))throw new Error('Invalid cache chip mode preference');
  return value;
}
function storedCacheChipMode(value) {
  return CACHE_CHIP_MODES.includes(value)?value:undefined;
}
export const BAR_COLOR_KEYS=['speed','token','quota','context','cacheHit','cacheHitHigh','cacheHitMid','cacheHitLow','cacheHitCold'];
export const THEME_MODES=['auto','light','dark'];
export const PANEL_THEMES=['host','tokyo-night','catppuccin','nord','warm-paper','matcha'];
export const PANEL_WALLPAPER_TYPES=['none','preset','custom'];
export const PANEL_WALLPAPER_PRESETS=['aurora','dawn','nebula','paper-grain'];
export const DEFAULT_PANEL_WALLPAPER=Object.freeze({type:'none',scrim:68,blur:4,cardOpacity:82,rev:0});
export const CACHE_HIT_TONES=['accent','semantic'];
function normalizeHexColor(value) {
  if(typeof value!=='string')return null;
  const m=/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if(!m)return null;
  const h=m[1].length===3?Array.from(m[1],c=>c+c).join(''):m[1];
  return `#${h.toLowerCase()}`;
}
export function validateBarColors(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid bar colors preference');
  const out={};
  for(const [k,v] of Object.entries(value)){
    if(!BAR_COLOR_KEYS.includes(k))throw new Error('Invalid bar colors preference');
    if(v===null||v===undefined||v==='')continue;
    const clean=normalizeHexColor(v);
    if(!clean)throw new Error('Invalid bar colors preference');
    out[k]=clean;
  }
  return out;
}
function storedBarColors(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const out={};
  for(const [k,v] of Object.entries(value)){
    if(!BAR_COLOR_KEYS.includes(k))continue;
    const clean=normalizeHexColor(v);
    if(clean)out[k]=clean;
  }
  return out;
}
export function validateThemeMode(value) {
  if(!THEME_MODES.includes(value))throw new Error('Invalid theme mode preference');
  return value;
}
function storedThemeMode(value) {
  return THEME_MODES.includes(value)?value:undefined;
}
export function validatePanelTheme(value) {
  if(!PANEL_THEMES.includes(value))throw new Error('Invalid panel theme preference');
  return value;
}
function storedPanelTheme(value) {
  return PANEL_THEMES.includes(value)?value:undefined;
}
function parseBoundedInt(value, min, max, fallback, strict) {
  if (value === undefined) return fallback;
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN;
  if (!Number.isFinite(n) || (strict && (n < min || n > max))) {
    if (strict) throw new Error('Invalid panel wallpaper preference');
    return fallback;
  }
  return Math.min(max, Math.max(min, n));
}
export function validatePanelWallpaper(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid panel wallpaper preference');
  const allowedKeys=['type','id','scrim','blur','cardOpacity','rev'];
  if(Object.keys(value).some(k=>!allowedKeys.includes(k)))throw new Error('Invalid panel wallpaper preference');
  const type=value.type;
  if(!PANEL_WALLPAPER_TYPES.includes(type))throw new Error('Invalid panel wallpaper preference');
  const scrim=parseBoundedInt(value.scrim,20,92,DEFAULT_PANEL_WALLPAPER.scrim,true);
  const blur=parseBoundedInt(value.blur,0,18,DEFAULT_PANEL_WALLPAPER.blur,true);
  const cardOpacity=parseBoundedInt(value.cardOpacity,60,95,DEFAULT_PANEL_WALLPAPER.cardOpacity,true);
  const rev=value.rev===undefined?0:(Number.isSafeInteger(value.rev)&&value.rev>=0?value.rev:(()=>{throw new Error('Invalid panel wallpaper preference');})());
  if(type==='preset'){
    if(!PANEL_WALLPAPER_PRESETS.includes(value.id))throw new Error('Invalid panel wallpaper preference');
    return {type:'preset',id:value.id,scrim,blur,cardOpacity,rev:0};
  }
  if(type==='custom'){
    return {type:'custom',scrim,blur,cardOpacity,rev};
  }
  return {type:'none',scrim,blur,cardOpacity,rev:0};
}
function storedPanelWallpaper(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const type=PANEL_WALLPAPER_TYPES.includes(value.type)?value.type:null;
  if(!type)return undefined;
  const scrim=parseBoundedInt(value.scrim,20,92,DEFAULT_PANEL_WALLPAPER.scrim,false);
  const blur=parseBoundedInt(value.blur,0,18,DEFAULT_PANEL_WALLPAPER.blur,false);
  const cardOpacity=parseBoundedInt(value.cardOpacity,60,95,DEFAULT_PANEL_WALLPAPER.cardOpacity,false);
  if(type==='preset'){
    if(!PANEL_WALLPAPER_PRESETS.includes(value.id))return undefined;
    return {type:'preset',id:value.id,scrim,blur,cardOpacity,rev:0};
  }
  if(type==='custom'){
    const rev=Number.isSafeInteger(value.rev)&&value.rev>=0?value.rev:0;
    return {type:'custom',scrim,blur,cardOpacity,rev};
  }
  return {type:'none',scrim,blur,cardOpacity,rev:0};
}
export function validateCacheHitTone(value) {
  if(!CACHE_HIT_TONES.includes(value))throw new Error('Invalid cache hit tone preference');
  return value;
}
function storedCacheHitTone(value) {
  return CACHE_HIT_TONES.includes(value)?value:undefined;
}
export function validateHostUiLocalization(value) {
  if(typeof value!=='boolean')throw new Error('Invalid host UI localization preference');
  return value;
}
function storedHostUiLocalization(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateInlineCacheHit(value) {
  if(typeof value!=='boolean')throw new Error('Invalid inline cache hit preference');
  return value;
}
function storedInlineCacheHit(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateCacheHitTiers(value) {
  if(typeof value!=='boolean')throw new Error('Invalid cache hit tiers preference');
  return value;
}
function storedCacheHitTiers(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateTurnFooter(value) {
  if(typeof value!=='boolean')throw new Error('Invalid turn footer preference');
  return value;
}
function storedTurnFooter(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateBarGithub(value) {
  if(typeof value!=='boolean')throw new Error('Invalid bar GitHub preference');
  return value;
}
function storedBarGithub(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateSidebarDashboard(value) {
  if(typeof value!=='boolean')throw new Error('Invalid sidebar dashboard preference');
  return value;
}
function storedSidebarDashboard(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateQuotaFetch(value) {
  if(typeof value!=='boolean')throw new Error('Invalid quota fetch preference');
  return value;
}
function storedQuotaFetch(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateLiveSessions(value) {
  if(typeof value!=='boolean')throw new Error('Invalid live sessions preference');
  return value;
}
function storedLiveSessions(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateQuotaForecast(value) {
  if(typeof value!=='boolean')throw new Error('Invalid quota forecast preference');
  return value;
}
function storedQuotaForecast(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateHandoff(value) {
  if(typeof value!=='boolean')throw new Error('Invalid handoff preference');
  return value;
}
function storedHandoff(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateHandoffSkill(value) {
  if(typeof value!=='boolean')throw new Error('Invalid handoff skill preference');
  return value;
}
function storedHandoffSkill(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateAccountSwitcher(value) {
  if(typeof value!=='boolean')throw new Error('Invalid account switcher preference');
  return value;
}
function storedAccountSwitcher(value) {
  return typeof value==='boolean'?value:undefined;
}
export function validateLanguage(value) {
  if (!isLanguage(value)) throw new Error('Invalid language preference');
  return value;
}

export const SPEED_STYLES=['minimal','bolt'];
export function validateSpeedStyle(value) {
  if (!SPEED_STYLES.includes(value)) throw new Error('Invalid speed style preference');
  return value;
}
const storedSpeedStyle=value=>SPEED_STYLES.includes(value)?value:null;
export function validateQuotaDisplay(value) {
  if (value!=='both'&&value!=='auto'&&value!=='compact'&&value!=='weekly') throw new Error('Invalid quota display preference');
  return value;
}
const storedQuotaDisplay=value=>value==='both'||value==='auto'||value==='compact'||value==='weekly'?value:null;

function clonePrefs(v) {
  const out = { ...v };
  if (v.barColors) out.barColors = { ...v.barColors };
  if (v.barOrder) out.barOrder = [...v.barOrder];
  if (v.barHidden) out.barHidden = [...v.barHidden];
  if (v.panelWallpaper) out.panelWallpaper = { ...v.panelWallpaper };
  return out;
}

export class PreferencesStore {
  constructor({file=join(dirname(platformPaths().settings),'preferences.json'),pluginRoot=DEFAULT_PLUGIN_ROOT,allowSourceDir=false}={}) {
    this.file=file;this.pluginRoot=pluginRoot;this.allowSourceDir=allowSourceDir;this.queue=Promise.resolve();this._cache=null;
  }
  async get() {
    await this.queue;
    try {
      const info=await stat(this.file,{bigint:true});
      const stamp=`${info.mtimeNs??info.mtimeMs}:${info.ctimeNs??info.ctimeMs}:${info.size}:${info.ino}`;
      if(this._cache&&this._cache.stamp===stamp)return clonePrefs(this._cache.value);
      const value=JSON.parse((await readFile(this.file,'utf8')).replace(/^\uFEFF/,''));
      if(value.schema!==1)throw new Error('Invalid preferences schema');
      const usageScope=storedUsageScope(value.usageScope);
      const autoRelaunchDebug=storedAutoRelaunchDebug(value.autoRelaunchDebug);
      const hostUiLocalization=storedHostUiLocalization(value.hostUiLocalization);
      const inlineCacheHit=storedInlineCacheHit(value.inlineCacheHit);
      const barColors=storedBarColors(value.barColors);
      const themeMode=storedThemeMode(value.themeMode);
      const panelTheme=storedPanelTheme(value.panelTheme);
      const panelWallpaper=storedPanelWallpaper(value.panelWallpaper);
      const cacheHitTone=storedCacheHitTone(value.cacheHitTone);
      const cacheHitTiers=storedCacheHitTiers(value.cacheHitTiers);
      const barOrder=storedBarOrder(value.barOrder);
      const barHidden=storedBarHidden(value.barHidden);
      const contextChipMode=storedContextChipMode(value.contextChipMode);
      const cacheChipMode=storedCacheChipMode(value.cacheChipMode);
      const stripMode=storedStripMode(value.stripMode);
      const barPlacement=storedBarPlacement(value.barPlacement);
      const barVisualStyle=storedBarVisualStyle(value.barVisualStyle);
      const barGithub=storedBarGithub(value.barGithub);
      const turnFooter=storedTurnFooter(value.turnFooter);
      const sidebarDashboard=storedSidebarDashboard(value.sidebarDashboard);
      const quotaFetch=storedQuotaFetch(value.quotaFetch);
      const liveSessions=storedLiveSessions(value.liveSessions);
      const quotaForecast=storedQuotaForecast(value.quotaForecast);
      const handoff=storedHandoff(value.handoff);
      const handoffSkill=storedHandoffSkill(value.handoffSkill);
      const accountSwitcher=storedAccountSwitcher(value.accountSwitcher);
      const parsed={language:value.language===null?null:validateLanguage(value.language),languageGuideDismissed:value.languageGuideDismissed===true,usageGuideDismissed:value.usageGuideDismissed===true,speedStyle:storedSpeedStyle(value.speedStyle),quotaDisplay:storedQuotaDisplay(value.quotaDisplay),...(usageScope?{usageScope}:{}),...(typeof autoRelaunchDebug==='boolean'?{autoRelaunchDebug}:{}),...(typeof hostUiLocalization==='boolean'?{hostUiLocalization}:{}),...(typeof inlineCacheHit==='boolean'?{inlineCacheHit}:{}),...(cacheChipMode?{cacheChipMode}:{}),...(barColors?{barColors}:{}),...(themeMode?{themeMode}:{}),...(panelTheme?{panelTheme}:{}),...(panelWallpaper?{panelWallpaper}:{}),...(cacheHitTone?{cacheHitTone}:{}),...(typeof cacheHitTiers==='boolean'?{cacheHitTiers}:{}),...(barOrder?{barOrder}:{}),...(barHidden?{barHidden}:{}),...(contextChipMode?{contextChipMode}:{}),...(stripMode?{stripMode}:{}),...(barPlacement?{barPlacement}:{}),...(barVisualStyle?{barVisualStyle}:{}),...(typeof barGithub==='boolean'?{barGithub}:{}),...(typeof turnFooter==='boolean'?{turnFooter}:{}),...(typeof sidebarDashboard==='boolean'?{sidebarDashboard}:{}),...(typeof quotaFetch==='boolean'?{quotaFetch}:{}),...(typeof liveSessions==='boolean'?{liveSessions}:{}),...(typeof quotaForecast==='boolean'?{quotaForecast}:{}),...(typeof handoff==='boolean'?{handoff}:{}),...(typeof handoffSkill==='boolean'?{handoffSkill}:{}),...(typeof accountSwitcher==='boolean'?{accountSwitcher}:{}),revision:Number.isSafeInteger(value.revision)&&value.revision>=0?value.revision:0};
      this._cache={stamp,value:parsed};
      return clonePrefs(parsed);
    } catch(error) {
      this._cache=null;
      if(error.code==='ENOENT')return {language:null,languageGuideDismissed:false,usageGuideDismissed:false,speedStyle:null,quotaDisplay:null,revision:0};
      throw new Error('Language preference could not be read');
    }
  }
  async set(input) {
    if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).length||Object.keys(input).some(key=>!['language','languageGuideDismissed','usageGuideDismissed','speedStyle','quotaDisplay','usageScope','autoRelaunchDebug','hostUiLocalization','inlineCacheHit','cacheChipMode','barColors','themeMode','panelTheme','panelWallpaper','cacheHitTone','cacheHitTiers','barOrder','barHidden','contextChipMode','stripMode','barPlacement','barVisualStyle','barGithub','turnFooter','sidebarDashboard','quotaFetch','liveSessions','quotaForecast','handoff','handoffSkill','accountSwitcher'].includes(key)))throw new Error('Invalid preferences request');
    if(Object.hasOwn(input,'language'))validateLanguage(input.language);
    if(Object.hasOwn(input,'speedStyle'))validateSpeedStyle(input.speedStyle);
    if(Object.hasOwn(input,'quotaDisplay'))validateQuotaDisplay(input.quotaDisplay);
    if(Object.hasOwn(input,'usageScope'))validateUsageScope(input.usageScope);
    if(Object.hasOwn(input,'autoRelaunchDebug'))validateAutoRelaunchDebug(input.autoRelaunchDebug);
    if(Object.hasOwn(input,'hostUiLocalization'))validateHostUiLocalization(input.hostUiLocalization);
    if(Object.hasOwn(input,'inlineCacheHit'))validateInlineCacheHit(input.inlineCacheHit);
    if(Object.hasOwn(input,'cacheChipMode'))validateCacheChipMode(input.cacheChipMode);
    if(Object.hasOwn(input,'barColors'))input={...input,barColors:validateBarColors(input.barColors)};
    if(Object.hasOwn(input,'themeMode'))validateThemeMode(input.themeMode);
    if(Object.hasOwn(input,'panelTheme'))validatePanelTheme(input.panelTheme);
    if(Object.hasOwn(input,'panelWallpaper'))input={...input,panelWallpaper:validatePanelWallpaper(input.panelWallpaper)};
    if(Object.hasOwn(input,'cacheHitTone'))validateCacheHitTone(input.cacheHitTone);
    if(Object.hasOwn(input,'cacheHitTiers'))validateCacheHitTiers(input.cacheHitTiers);
    if(Object.hasOwn(input,'barOrder'))validateBarOrder(input.barOrder);
    if(Object.hasOwn(input,'barHidden'))validateBarHidden(input.barHidden);
    if(Object.hasOwn(input,'contextChipMode'))validateContextChipMode(input.contextChipMode);
    if(Object.hasOwn(input,'stripMode'))validateStripMode(input.stripMode);
    if(Object.hasOwn(input,'barPlacement'))validateBarPlacement(input.barPlacement);
    if(Object.hasOwn(input,'barVisualStyle'))validateBarVisualStyle(input.barVisualStyle);
    if(Object.hasOwn(input,'barGithub'))validateBarGithub(input.barGithub);
    if(Object.hasOwn(input,'turnFooter'))validateTurnFooter(input.turnFooter);
    if(Object.hasOwn(input,'sidebarDashboard'))validateSidebarDashboard(input.sidebarDashboard);
    if(Object.hasOwn(input,'quotaFetch'))validateQuotaFetch(input.quotaFetch);
    if(Object.hasOwn(input,'liveSessions'))validateLiveSessions(input.liveSessions);
    if(Object.hasOwn(input,'quotaForecast'))validateQuotaForecast(input.quotaForecast);
    if(Object.hasOwn(input,'handoff'))validateHandoff(input.handoff);
    if(Object.hasOwn(input,'handoffSkill'))validateHandoffSkill(input.handoffSkill);
    if(Object.hasOwn(input,'accountSwitcher'))validateAccountSwitcher(input.accountSwitcher);
    if(Object.hasOwn(input,'languageGuideDismissed')&&input.languageGuideDismissed!==true)throw new Error('Invalid guide preference');
    if(Object.hasOwn(input,'usageGuideDismissed')&&input.usageGuideDismissed!==true)throw new Error('Invalid usage guide preference');
    const operation=this.queue.then(async()=>{
      await mkdir(dirname(this.file),{recursive:true});
      let prior=0,previous={language:null,languageGuideDismissed:false,usageGuideDismissed:false,speedStyle:null,quotaDisplay:null,usageScope:undefined,autoRelaunchDebug:undefined,hostUiLocalization:undefined,inlineCacheHit:undefined,cacheChipMode:undefined,barColors:undefined,themeMode:undefined,panelTheme:undefined,panelWallpaper:undefined,cacheHitTone:undefined,cacheHitTiers:undefined,barOrder:undefined,barHidden:undefined,contextChipMode:undefined,stripMode:undefined,barPlacement:undefined,barVisualStyle:undefined,barGithub:undefined,turnFooter:undefined,sidebarDashboard:undefined,quotaFetch:undefined,liveSessions:undefined,quotaForecast:undefined,handoff:undefined,handoffSkill:undefined,accountSwitcher:undefined};
      try {const value=JSON.parse((await readFile(this.file,'utf8')).replace(/^\uFEFF/,''));if(Number.isSafeInteger(value.revision))prior=value.revision;previous={language:isLanguage(value.language)?value.language:null,languageGuideDismissed:value.languageGuideDismissed===true,usageGuideDismissed:value.usageGuideDismissed===true,speedStyle:storedSpeedStyle(value.speedStyle),quotaDisplay:storedQuotaDisplay(value.quotaDisplay),usageScope:storedUsageScope(value.usageScope),autoRelaunchDebug:storedAutoRelaunchDebug(value.autoRelaunchDebug),hostUiLocalization:storedHostUiLocalization(value.hostUiLocalization),inlineCacheHit:storedInlineCacheHit(value.inlineCacheHit),cacheChipMode:storedCacheChipMode(value.cacheChipMode),barColors:storedBarColors(value.barColors),themeMode:storedThemeMode(value.themeMode),panelTheme:storedPanelTheme(value.panelTheme),panelWallpaper:storedPanelWallpaper(value.panelWallpaper),cacheHitTone:storedCacheHitTone(value.cacheHitTone),cacheHitTiers:storedCacheHitTiers(value.cacheHitTiers),barOrder:storedBarOrder(value.barOrder),barHidden:storedBarHidden(value.barHidden),contextChipMode:storedContextChipMode(value.contextChipMode),stripMode:storedStripMode(value.stripMode),barPlacement:storedBarPlacement(value.barPlacement),barVisualStyle:storedBarVisualStyle(value.barVisualStyle),barGithub:storedBarGithub(value.barGithub),turnFooter:storedTurnFooter(value.turnFooter),sidebarDashboard:storedSidebarDashboard(value.sidebarDashboard),quotaFetch:storedQuotaFetch(value.quotaFetch),liveSessions:storedLiveSessions(value.liveSessions),quotaForecast:storedQuotaForecast(value.quotaForecast),handoff:storedHandoff(value.handoff),handoffSkill:storedHandoffSkill(value.handoffSkill),accountSwitcher:storedAccountSwitcher(value.accountSwitcher)};}catch{}
      const language=Object.hasOwn(input,'language')?input.language:previous.language;
      const languageGuideDismissed=previous.languageGuideDismissed||Object.hasOwn(input,'language')||input.languageGuideDismissed===true;
      const usageGuideDismissed=previous.usageGuideDismissed||input.usageGuideDismissed===true;
      const speedStyle=Object.hasOwn(input,'speedStyle')?input.speedStyle:previous.speedStyle;
      const quotaDisplay=Object.hasOwn(input,'quotaDisplay')?input.quotaDisplay:previous.quotaDisplay;
      const usageScope=Object.hasOwn(input,'usageScope')?input.usageScope:previous.usageScope;
      const autoRelaunchDebug=Object.hasOwn(input,'autoRelaunchDebug')?input.autoRelaunchDebug:previous.autoRelaunchDebug;
      const hostUiLocalization=Object.hasOwn(input,'hostUiLocalization')?input.hostUiLocalization:previous.hostUiLocalization;
      const inlineCacheHit=Object.hasOwn(input,'inlineCacheHit')?input.inlineCacheHit:previous.inlineCacheHit;
      const cacheChipMode=Object.hasOwn(input,'cacheChipMode')?input.cacheChipMode:(Object.hasOwn(input,'inlineCacheHit')&&previous.cacheChipMode!==undefined?(input.inlineCacheHit?'both':'tokens'):previous.cacheChipMode);
      const barColors=Object.hasOwn(input,'barColors')?input.barColors:previous.barColors;
      const themeMode=Object.hasOwn(input,'themeMode')?input.themeMode:previous.themeMode;
      const panelTheme=Object.hasOwn(input,'panelTheme')?input.panelTheme:previous.panelTheme;
      const panelWallpaper=Object.hasOwn(input,'panelWallpaper')?input.panelWallpaper:previous.panelWallpaper;
      const cacheHitTone=Object.hasOwn(input,'cacheHitTone')?input.cacheHitTone:previous.cacheHitTone;
      const cacheHitTiers=Object.hasOwn(input,'cacheHitTiers')?input.cacheHitTiers:previous.cacheHitTiers;
      const barOrder=Object.hasOwn(input,'barOrder')?validateBarOrder(input.barOrder):previous.barOrder;
      const barHidden=Object.hasOwn(input,'barHidden')?validateBarHidden(input.barHidden):previous.barHidden;
      const contextChipMode=Object.hasOwn(input,'contextChipMode')?validateContextChipMode(input.contextChipMode):previous.contextChipMode;
      const stripMode=Object.hasOwn(input,'stripMode')?input.stripMode:previous.stripMode;
      const barPlacement=Object.hasOwn(input,'barPlacement')?input.barPlacement:previous.barPlacement;
      const barVisualStyle=Object.hasOwn(input,'barVisualStyle')?input.barVisualStyle:previous.barVisualStyle;
      const barGithub=Object.hasOwn(input,'barGithub')?input.barGithub:previous.barGithub;
      const turnFooter=Object.hasOwn(input,'turnFooter')?input.turnFooter:previous.turnFooter;
      const sidebarDashboard=Object.hasOwn(input,'sidebarDashboard')?input.sidebarDashboard:previous.sidebarDashboard;
      const quotaFetch=Object.hasOwn(input,'quotaFetch')?input.quotaFetch:previous.quotaFetch;
      const liveSessions=Object.hasOwn(input,'liveSessions')?input.liveSessions:previous.liveSessions;
      const quotaForecast=Object.hasOwn(input,'quotaForecast')?input.quotaForecast:previous.quotaForecast;
      const handoff=Object.hasOwn(input,'handoff')?input.handoff:previous.handoff;
      const handoffSkill=Object.hasOwn(input,'handoffSkill')?input.handoffSkill:previous.handoffSkill;
      const accountSwitcher=Object.hasOwn(input,'accountSwitcher')?input.accountSwitcher:previous.accountSwitcher;
      const revision=Math.max(Date.now(),prior+1);
      const extra={...(usageScope?{usageScope}:{}),...(typeof autoRelaunchDebug==='boolean'?{autoRelaunchDebug}:{}),...(typeof hostUiLocalization==='boolean'?{hostUiLocalization}:{}),...(typeof inlineCacheHit==='boolean'?{inlineCacheHit}:{}),...(cacheChipMode?{cacheChipMode}:{}),...(barColors?{barColors}:{}),...(themeMode?{themeMode}:{}),...(panelTheme?{panelTheme}:{}),...(panelWallpaper?{panelWallpaper}:{}),...(cacheHitTone?{cacheHitTone}:{}),...(typeof cacheHitTiers==='boolean'?{cacheHitTiers}:{}),...(barOrder?{barOrder}:{}),...(barHidden?{barHidden}:{}),...(contextChipMode?{contextChipMode}:{}),...(stripMode?{stripMode}:{}),...(barPlacement?{barPlacement}:{}),...(barVisualStyle?{barVisualStyle}:{}),...(typeof barGithub==='boolean'?{barGithub}:{}),...(typeof turnFooter==='boolean'?{turnFooter}:{}),...(typeof sidebarDashboard==='boolean'?{sidebarDashboard}:{}),...(typeof quotaFetch==='boolean'?{quotaFetch}:{}),...(typeof liveSessions==='boolean'?{liveSessions}:{}),...(typeof quotaForecast==='boolean'?{quotaForecast}:{}),...(typeof handoff==='boolean'?{handoff}:{}),...(typeof handoffSkill==='boolean'?{handoffSkill}:{}),...(typeof accountSwitcher==='boolean'?{accountSwitcher}:{})};
      const temporary=this.file+'.'+process.pid+'.'+randomUUID()+'.tmp';
      try {
        const handle=await open(temporary,'wx',0o600);
        try {await handle.writeFile(JSON.stringify({schema:1,language,languageGuideDismissed,usageGuideDismissed,speedStyle,quotaDisplay,...extra,revision})+'\n','utf8');await handle.sync();}
        finally {await handle.close();}
        await rename(temporary,this.file);
        this._cache=null;
      } finally {await rm(temporary,{force:true});}
      if(Object.hasOwn(input,'handoffSkill')){
        try {await syncBundledHandoffSkill(handoffSkill===true,{pluginRoot:this.pluginRoot,allowSourceDir:this.allowSourceDir});}catch{}
      }
      return {language,languageGuideDismissed,usageGuideDismissed,speedStyle,quotaDisplay,...extra,revision};
    });
    this.queue=operation.catch(()=>{});
    return operation;
  }
  async snapshot() {
    try {return await this.get();}catch{return {error:'Language preference could not be read'};}
  }
  async syncBundledHandoffSkill() {
    const current=await this.get();
    return syncBundledHandoffSkill(current.handoffSkill===true,{pluginRoot:this.pluginRoot,allowSourceDir:this.allowSourceDir});
  }
}
