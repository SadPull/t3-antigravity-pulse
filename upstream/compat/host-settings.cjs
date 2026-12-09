// Injects an Antigravity Dashboard entry into Antigravity's main left sidebar
// below Customizations and renders the full preferences panel inside Shadow DOM.
module.exports = function createHostSettings({
  language,
  theme,
  preferences,
  barPrefs,
  barColorsPref,
  themeModePref,
  panelThemePref,
  panelWallpaperPref,
  cacheHitTone,
  cacheHitTiers,
  inlineCacheHit,
  cacheChipMode,
  quotaDisplay,
  speedStyle,
  hostUiLocalization,
  stripMode,
  barPlacement,
  barVisualStyle,
  barGithub,
  turnFooter,
  sidebarDashboard,
  quotaFetch,
  liveSessions,
  quotaForecast,
  handoff,
  handoffSkill,
  accountSwitcher = null,
  accounts = null,
  onNavigateConversation = null,
  getHostPreferences = null,
  onPanelPreferences = null,
  panelUrl = '',
  version = '',
  allowNested = false,
  document: doc = document,
  window: win = window,
  MutationObserver: MO = MutationObserver,
} = {}) {
  if (win && win !== win.top && !allowNested) {
    return { sync() {}, dispose() {} };
  }

  const STYLE_ID = 'ag-pulse-host-settings-style';
  const NAV_TEST_ID = 'sidebar-nav-item-antigravity-pulse';
  const PANEL_PLUGIN_URL_PREFIX = 'plugin://antigravity-pulse--panel-';
  const PRESET_SWATCHES = ['#315fc4', '#0284c7', '#7c3aed', '#16a34a', '#d97706', '#d97757'];
  const CHIP_NAMES = { speed: 'barChipSpeed', cache: 'barChipCache', quota: 'barChipQuota', context: 'barChipContext' };
  const VALID_PANEL_THEMES = ['host', 'tokyo-night', 'catppuccin', 'nord', 'warm-paper', 'matcha'];
  const VALID_WALLPAPER_PRESETS = ['aurora', 'dawn', 'nebula', 'paper-grain'];
  const BAR_COLOR_KEYS = ['speed', 'token', 'quota', 'context', 'cacheHit', 'cacheHitHigh', 'cacheHitMid', 'cacheHitLow', 'cacheHitCold'];
  const t = (key, vars) => (typeof language?.t === 'function' ? language.t(key, vars) : key);

  let disposed = false;
  let active = false;
  let activeLocationPath = '';
  let activeTab = 'dashboard';
  let mountedSidebar = null;
  let mountedNavContainer = null;
  let mountedCustomizations = null;
  let mountedContentPane = null;
  let navBtn = null;
  let navLabelEl = null;
  let panelHost = null;
  let panelShadow = null;
  let panelStyleEl = null;
  let workspaceBarEl = null;
  let dashWrapEl = null;
  let dashFrameEl = null;
  let dashFrameSrc = '';
  let dashFrameBaseKey = '';
  let dashFrameLoaded = false;
  let pendingInspectCid = '';
  let pendingInspectMsg = null;
  let settingsScrollEl = null;
  let panelRootEl = null;
  let panelThemeController = null;
  let languagePicker = null;
  let sidebarClickHandler = null;
  let windowPopstateHandler = null;
  let windowKeydownHandler = null;
  let activePreferenceSender = null;
  const pushedPrefsByWindow = typeof WeakMap === 'function' ? new WeakMap() : null;
  let observer = null;
  let scanFrame = null;
  let lastSig = '';
  let lastPanelBaseKey = '';
  let draggingChipId = null;
  let accountPollTimer = null;
  let accountEpoch = 0;
  const accountState = {
    loaded: false,
    loading: false,
    busy: false,
    switchingId: '',
    data: null,
    error: '',
    info: '',
    confirmRemoveId: '',
    showFallbackGuide: false,
    showImportPanel: false,
    importScanning: false,
    importPathDraft: '',
    importActivePath: null,
    importScan: null,
    pickingFile: false,
    lastHandledPickId: '',
    lastHandledLoginFlowId: '',
    pasteDraft: '',
    copiedLink: false,
    relaunchState: '',
  };

  const navLabelText = () => `agy ${t('workspaceTabDashboard')}`;
  const readLocationPath = () => (typeof win?.location?.pathname === 'string' ? win.location.pathname : '');

  function ensureGlobalStyle() {
    if (!doc?.head || doc.getElementById?.(STYLE_ID)) return;
    const styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = [
      '.ag-pulse-sidebar-nav-item{display:flex;align-items:center;gap:6px;width:100%;height:32px;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--secondary-foreground,inherit);font:inherit;font-size:14px;font-weight:400;line-height:20px;text-align:left;cursor:pointer;transition:background-color .12s ease,color .12s ease;}',
      '.ag-pulse-sidebar-nav-item:hover{background:var(--sidebar-muted,rgba(128,128,128,.12));color:var(--foreground,inherit);}',
      '.ag-pulse-sidebar-nav-item[data-active="true"]{background:var(--sidebar-muted,rgba(128,128,128,.18));color:var(--foreground,inherit);font-weight:500;}',
      '.ag-pulse-sidebar-nav-item:focus-visible{outline:2px solid currentColor;outline-offset:-2px;}',
      '.ag-pulse-sidebar-nav-icon{width:16px;height:16px;flex:none;opacity:.85;}',
      '.ag-pulse-sidebar-nav-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.ag-pulse-sidebar-nav-ver{margin-left:auto;font-size:11px;opacity:.55;font-variant-numeric:tabular-nums;flex:none;}',
      '[data-ag-pulse-nav-active="true"] [data-testid="sidebar-navigation-items"] > :not([data-testid="sidebar-nav-item-antigravity-pulse"]){background:transparent !important;}',
      '[data-ag-pulse-nav-active="true"] [data-testid="sidebar-navigation-items"] > :not([data-testid="sidebar-nav-item-antigravity-pulse"]) > a[href]{background:transparent !important;}',
      '[data-ag-pulse-settings-active="true"] > :not([data-ag-pulse-settings-panel="true"]){display:none !important;}',
      '[data-ag-pulse-settings-panel="true"]{display:flex;flex-direction:column;flex:1 1 0%;min-height:0;width:100%;height:100%;overflow:hidden;background:var(--background,var(--pulse-background,transparent));}',
      '[data-ag-pulse-settings-panel="true"][hidden]{display:none !important;}',
    ].join('');
    doc.head.appendChild(styleEl);
  }

  function findDirectChild(container, node) {
    if (!container || !node) return null;
    let cur = node;
    for (let depth = 0; depth < 8 && cur; depth++) {
      if (cur.parentElement === container) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function isHorizontalWrapper(el) {
    if (!el || el === doc?.body || el === doc?.documentElement) return false;
    if (el.getAttribute?.('data-testid') === 'sidebar-navigation-items') return false;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (/\bflex-col\b|\bgrid-cols-1\b/.test(cls)) return false;
    if (/\bflex-row\b/.test(cls)) return true;
    if (/\b(?:inline-)?flex\b/.test(cls)) return true;
    if (typeof win?.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'flex' || cs.display === 'inline-flex') && cs.flexDirection !== 'column' && cs.flexDirection !== 'column-reverse') {
          return true;
        }
      } catch {}
    }
    return false;
  }

  function findNavContainer() {
    const customizations =
      doc.querySelector?.('a[href="/customizations"]') ||
      doc.querySelector?.('[href="/customizations"]') ||
      null;
    const explicitList = doc.querySelector?.('[data-testid="sidebar-navigation-items"]') || null;
    let navContainer = null;
    if (explicitList && (!customizations || findDirectChild(explicitList, customizations))) {
      navContainer = explicitList;
    } else if (customizations?.parentElement) {
      let cur = customizations.parentElement;
      for (let depth = 0; depth < 5 && cur && isHorizontalWrapper(cur); depth++) {
        const parent = cur.parentElement;
        if (!parent || parent === doc?.body || parent === doc?.documentElement) break;
        cur = parent;
      }
      navContainer = cur;
    } else {
      navContainer = explicitList;
    }
    const anchor = findDirectChild(navContainer, customizations);
    return { customizations, anchor, navContainer };
  }

  function findSidebarRoot(navContainer) {
    let cur = navContainer;
    for (let depth = 0; depth < 8 && cur; depth++) {
      if (cur.getAttribute?.('role') === 'navigation') return cur;
      cur = cur.parentElement;
    }
    return navContainer;
  }

  function isResizerEl(el) {
    const cls = typeof el?.className === 'string' ? el.className : '';
    if (/\b(?:split-)?resizer\b|\bw-\[1px\]|\bw-0\b/.test(cls)) return true;
    if (typeof el?.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (rect && typeof rect.width === 'number' && rect.width <= 24) return true;
    }
    return false;
  }

  function pickContentSibling(siblings) {
    const candidates = siblings.filter(el => !isResizerEl(el));
    const pool = candidates.length > 0 ? candidates : siblings;
    if (pool.some(el => typeof el?.getBoundingClientRect === 'function')) {
      let best = null;
      let bestWidth = -1;
      for (const el of pool) {
        const w = typeof el?.getBoundingClientRect === 'function' ? (el.getBoundingClientRect()?.width ?? -1) : -1;
        if (w > bestWidth) {
          bestWidth = w;
          best = el;
        }
      }
      if (best && bestWidth > 24) return best;
    }
    return pool.find(el => (el.children || []).length > 0) || pool[0];
  }

  function findContentPane(sidebar) {
    let cur = sidebar;
    for (let depth = 0; depth < 10 && cur; depth++) {
      const parent = cur.parentElement;
      if (!parent || parent === doc?.documentElement) break;
      if (parent.getAttribute?.('data-testid') === 'sidebar-split') {
        const siblings = Array.from(parent.children || parent.childNodes || []).filter(
          el => el && el.nodeType === 1 && el !== cur && String(el.tagName || '').toUpperCase() !== 'STYLE'
        );
        if (siblings.length > 0) return pickContentSibling(siblings);
      }
      if (parent === doc?.body) break;
      cur = parent;
    }
    cur = sidebar;
    for (let depth = 0; depth < 6 && cur; depth++) {
      const parent = cur.parentElement;
      if (!parent || parent === doc?.documentElement) break;
      const siblings = Array.from(parent.children || parent.childNodes || []).filter(
        el => el && el.nodeType === 1 && el !== cur && String(el.tagName || '').toUpperCase() !== 'STYLE'
      );
      if (siblings.length > 0) return pickContentSibling(siblings);
      if (parent === doc?.body) break;
      cur = parent;
    }
    return null;
  }

  function findNavClickKind(target, sidebar) {
    for (let cur = target; cur && cur !== sidebar; cur = cur.parentElement) {
      if (cur === navBtn) return 'own';
      if (cur.nodeType !== 1) continue;
      const testId = cur.getAttribute?.('data-testid') || '';
      const tag = String(cur.tagName || '').toUpperCase();
      const role = cur.getAttribute?.('role') || '';
      if (
        tag === 'A' ||
        tag === 'BUTTON' ||
        role === 'button' ||
        role === 'tab' ||
        role === 'link' ||
        role === 'listitem' ||
        role === 'menuitem' ||
        testId === 'conversation-row-sidebar' ||
        testId === 'settings-button' ||
        testId.startsWith('settings-nav-item-')
      ) {
        return 'native';
      }
    }
    return null;
  }

  function buildPulseIcon() {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ag-pulse-sidebar-nav-icon');
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M1.5 8.5h2.7l1.8-4.5 2.5 8 1.9-4.8 1.3 1.3h2.8');
    svg.appendChild(path);
    return svg;
  }

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function panelCss() {
    return [
      theme?.shadowCss?.() || '',
      ':host{display:flex;flex-direction:column;height:100%;overflow:hidden;color-scheme:var(--pulse-scheme,dark);font-family:var(--pulse-font,-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif);color:var(--pulse-foreground,#e1e3e7);font-size:13px;line-height:1.45;}',
      '*{box-sizing:border-box;}button,input{font:inherit;}button{cursor:pointer;}',
      '.hs-workspace-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:8px 56px 8px 20px;border-bottom:1px solid var(--pulse-separator,rgba(255,255,255,.1));background:var(--pulse-background,transparent);flex:none;}',
      '.hs-workspace-bar[hidden]{display:none !important;}',
      '.hs-workspace-tabs{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:9px;background:var(--pulse-control,#383b3f);border:1px solid var(--pulse-separator,rgba(255,255,255,.08));}',
      '.hs-workspace-tab{border:0;border-radius:7px;padding:5px 12px;background:transparent;color:var(--pulse-control-text,#c2c7d1);font-size:12px;font-weight:500;line-height:1.25;}',
      '.hs-workspace-tab:hover{color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-workspace-tab[aria-selected="true"]{background:var(--pulse-selected,#444950);color:var(--pulse-foreground,#e1e3e7);font-weight:600;}',
      '.hs-dash-wrap{flex:1;min-height:0;display:flex;flex-direction:column;}',
      '.hs-dash-wrap[hidden]{display:none !important;}',
      '.hs-dash-frame{width:100%;height:100%;border:0;flex:1;min-height:0;background:transparent;}',
      '.hs-settings-scroll{flex:1;min-height:0;overflow-y:auto;}',
      '.hs-settings-scroll[hidden]{display:none !important;}',
      '.hs-root{max-width:720px;margin:0 auto;padding:28px 28px 36px;display:flex;flex-direction:column;gap:16px;}',
      '.hs-settings-scroll[data-solo="true"] .hs-root{padding-top:48px;}',
      '.hs-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding-bottom:12px;border-bottom:1px solid var(--pulse-separator,rgba(255,255,255,.1));}',
      '.hs-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.hs-title{margin:0;font-size:17px;font-weight:600;color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-ver{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--pulse-control,#383b3f);color:var(--pulse-muted,#adb2ba);font-variant-numeric:tabular-nums;}',
      '.hs-sub{margin:4px 0 0;font-size:12px;color:var(--pulse-muted,#adb2ba);}',
      '.hs-reset{padding:5px 11px;border-radius:7px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-card,#2a2c2f);color:var(--pulse-foreground,#e1e3e7);font-size:12px;white-space:nowrap;}',
      '.hs-reset:hover{background:var(--pulse-hover,#292b2e);}',
      '.hs-section{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:11px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-card,#2a2c2f);}',
      '.hs-sec-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px;font-weight:600;color:var(--pulse-label,#b8bdc5);}',
      '.hs-sec-title-wrap{display:inline-flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0;}',
      '.hs-exp-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:600;line-height:1.4;letter-spacing:.02em;color:#f59e0b;background:rgba(217,119,6,.14);border:1px solid rgba(217,119,6,.32);flex:none;}',
      '.hs-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:30px;}',
      '.hs-row-label{display:flex;flex-direction:column;gap:2px;min-width:0;}',
      '.hs-row-title{font-size:13px;color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-row-hint{font-size:11px;color:var(--pulse-muted,#adb2ba);}',
      '.hs-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:8px;background:var(--pulse-control,#383b3f);border:1px solid var(--pulse-separator,rgba(255,255,255,.08));flex:none;}',
      '.hs-seg-btn{border:0;border-radius:6px;padding:4px 9px;background:transparent;color:var(--pulse-control-text,#c2c7d1);font-size:12px;line-height:1.25;}',
      '.hs-seg-btn:hover{color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-seg-btn[aria-pressed="true"]{background:var(--pulse-selected,#444950);color:var(--pulse-foreground,#e1e3e7);font-weight:600;}',
      '.hs-seg-btn[data-save-failed="true"]{outline:1px solid var(--pulse-danger,#e99b9b);}',
      '[data-language-picker][data-save-failed="true"]{color:var(--pulse-warning)!important;text-decoration:underline dotted;}',
      '.hs-colors{display:flex;flex-direction:column;gap:8px;padding-top:4px;}',
      '.hs-color-row{display:flex;align-items:center;justify-content:space-between;gap:10px;}',
      '.hs-color-label{font-size:12px;color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-color-ctrls{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.hs-color-def{border:1px solid var(--pulse-border,#41454d);border-radius:6px;padding:2px 8px;background:transparent;color:var(--pulse-control-text,#c2c7d1);font-size:11px;}',
      '.hs-color-def[aria-pressed="true"]{background:var(--pulse-selected,#444950);color:var(--pulse-foreground,#e1e3e7);font-weight:600;}',
      '.hs-swatch{width:16px;height:16px;border-radius:999px;border:1px solid rgba(128,128,128,.35);padding:0;background:transparent;}',
      '.hs-swatch[aria-pressed="true"]{outline:2px solid var(--pulse-accent,#85a8ff);outline-offset:1px;}',
      '.hs-picker{width:24px;height:20px;padding:0;border:1px solid var(--pulse-border,#41454d);border-radius:5px;background:transparent;cursor:pointer;}',
      '.hs-chips{display:flex;flex-direction:column;gap:6px;}',
      '.hs-chip-row{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:var(--pulse-background,#1c1d1f);border:1px solid var(--pulse-separator,rgba(255,255,255,.08));}',
      '.hs-chip-row.is-hidden{opacity:.62;}',
      '.hs-chip-row.is-drag-over{border-color:var(--pulse-accent,#85a8ff);}',
      '.hs-drag{opacity:.55;cursor:grab;user-select:none;font-size:12px;}',
      '.hs-chip-name{flex:1;font-size:12px;}',
      '.hs-moves{display:inline-flex;gap:4px;}',
      '.hs-move-btn{width:22px;height:22px;border-radius:5px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-control,#383b3f);color:var(--pulse-foreground,#e1e3e7);font-size:11px;line-height:1;padding:0;}',
      '.hs-move-btn:disabled{opacity:.38;cursor:default;}',
      '.hs-switch{position:relative;width:34px;height:19px;border-radius:999px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-control,#383b3f);padding:0;transition:background-color .15s ease;}',
      '.hs-switch::after{content:"";position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:999px;background:#fff;transition:transform .15s ease;}',
      '.hs-switch[aria-checked="true"]{background:var(--pulse-accent,#85a8ff);border-color:var(--pulse-accent,#85a8ff);}',
      '.hs-switch[aria-checked="true"]::after{transform:translateX(15px);}',
      '.hs-switch:disabled{opacity:.5;cursor:not-allowed;}',
      '.hs-subblock{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:8px;background:var(--pulse-background,#1c1d1f);border:1px solid var(--pulse-separator,rgba(255,255,255,.08));}',
      '.hs-pill-wrap{display:flex;flex-wrap:wrap;gap:6px;}',
      '.hs-pill-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:7px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-control,#383b3f);color:var(--pulse-control-text,#c2c7d1);font-size:11.5px;line-height:1.25;}',
      '.hs-pill-btn:hover{color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-pill-btn[aria-pressed="true"]{border-color:var(--pulse-accent,#85a8ff);background:var(--pulse-selected,#444950);color:var(--pulse-foreground,#e1e3e7);font-weight:600;}',
      '.hs-pill-dot{width:8px;height:8px;border-radius:50%;border:1px solid rgba(128,128,128,.35);flex:none;}',
      '.hs-slider-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;padding-top:4px;}',
      '.hs-slider-item{display:flex;flex-direction:column;gap:4px;}',
      '.hs-slider-head{display:flex;justify-content:space-between;font-size:11px;color:var(--pulse-muted,#adb2ba);font-variant-numeric:tabular-nums;}',
      '.hs-slider-head strong{color:var(--pulse-foreground,#e1e3e7);}',
      '.hs-slider-item input[type="range"]{width:100%;margin:0;accent-color:var(--pulse-accent,#85a8ff);cursor:pointer;}',
      '.hs-acc-actions{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.hs-btn{padding:4px 10px;border-radius:7px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-control,#383b3f);color:var(--pulse-foreground,#e1e3e7);font-size:12px;line-height:1.25;white-space:nowrap;text-decoration:none;display:inline-flex;align-items:center;gap:4px;}',
      '.hs-btn:hover:not(:disabled){background:var(--pulse-selected,#444950);}',
      '.hs-btn:disabled{opacity:.5;cursor:not-allowed;}',
      '.hs-btn-primary{background:var(--pulse-accent,#315fc4);border-color:var(--pulse-accent,#315fc4);color:#fff;}',
      '.hs-btn-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--pulse-accent,#315fc4);}',
      '.hs-btn-danger{border-color:var(--pulse-danger,#e99b9b);color:var(--pulse-danger,#e99b9b);background:transparent;}',
      '.hs-btn-danger:hover:not(:disabled){background:rgba(233,155,155,.12);}',
      '.hs-acc-note{margin:0;font-size:11px;line-height:1.45;color:var(--pulse-muted,#adb2ba);}',
      '.hs-acc-policy-row{display:flex;align-items:center;justify-content:space-between;gap:8px 14px;flex-wrap:wrap;}',
      '.hs-acc-policy-links{display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap;}',
      '.hs-acc-policy-link{font-size:11px;font-weight:500;color:var(--pulse-accent,#85a8ff);text-decoration:none;white-space:nowrap;}',
      '.hs-acc-policy-link:hover{text-decoration:underline;}',
      '.hs-acc-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 11px;border-radius:8px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-background,#1c1d1f);flex-wrap:wrap;}',
      '.hs-acc-banner.is-warn{border-color:rgba(217,119,6,.55);background:rgba(217,119,6,.10);}',
      '.hs-acc-banner.is-info{border-color:rgba(49,95,196,.45);background:rgba(49,95,196,.10);}',
      '.hs-acc-banner-text{font-size:12px;color:var(--pulse-foreground,#e1e3e7);flex:1;min-width:180px;}',
      '.hs-acc-list{display:flex;flex-direction:column;gap:8px;}',
      '.hs-acc-card{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 12px;border-radius:9px;border:1px solid var(--pulse-separator,rgba(255,255,255,.08));background:var(--pulse-background,#1c1d1f);flex-wrap:wrap;}',
      '.hs-acc-card.is-active{border-color:var(--pulse-accent,#85a8ff);}',
      '.hs-acc-id{display:flex;align-items:center;gap:10px;min-width:175px;flex:1 1 185px;}',
      '.hs-acc-avatar{width:28px;height:28px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;flex:none;background:var(--pulse-control,#383b3f);color:var(--pulse-muted,#adb2ba);text-transform:uppercase;}',
      '.hs-acc-avatar.is-active{background:rgba(49,95,196,.20);color:var(--pulse-accent,#85a8ff);}',
      '.hs-acc-meta{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;}',
      '.hs-acc-head-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.hs-acc-label{font-size:13px;font-weight:600;color:var(--pulse-foreground,#e1e3e7);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.hs-acc-badge{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--pulse-control,#383b3f);color:var(--pulse-muted,#adb2ba);font-weight:600;line-height:1.4;}',
      '.hs-acc-badge.is-active{background:rgba(49,95,196,.22);color:var(--pulse-accent,#85a8ff);}',
      '.hs-acc-badge.is-ultra{background:rgba(124,58,237,.18);color:#a78bfa;}',
      '.hs-acc-badge.is-pro{background:rgba(2,132,199,.18);color:#38bdf8;}',
      '.hs-acc-badge.is-warn{background:rgba(217,119,6,.18);color:#f59e0b;}',
      '.hs-acc-badge.is-danger{background:rgba(220,38,38,.18);color:#f87171;}',
      '.hs-acc-badge.is-free{background:var(--pulse-control,#383b3f);color:var(--pulse-muted,#adb2ba);}',
      '.hs-acc-sub{font-size:11px;color:var(--pulse-muted,#adb2ba);font-variant-numeric:tabular-nums;}',
      '.hs-acc-quota{display:flex;flex-direction:column;gap:5px;min-width:240px;flex:1.4 1 260px;}',
      '.hs-acc-qrow{display:grid;grid-template-columns:76px minmax(56px,1fr) 56px minmax(46px,auto);align-items:center;gap:8px;font-size:11px;color:var(--pulse-muted,#adb2ba);font-variant-numeric:tabular-nums;}',
      '.hs-acc-qname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.hs-acc-track{width:100%;height:5px;border-radius:999px;background:var(--pulse-control,#383b3f);overflow:hidden;}',
      '.hs-acc-fill{height:100%;border-radius:999px;background:var(--pulse-bar-quota,var(--pulse-accent,#0284c7));transition:width .2s ease;}',
      '.hs-acc-fill.is-warn{background:#d97706;}',
      '.hs-acc-fill.is-low{background:#dc2626;}',
      '.hs-acc-qval{color:var(--pulse-foreground,#e1e3e7);font-weight:500;white-space:nowrap;text-align:right;}',
      '.hs-acc-qcd{opacity:.78;white-space:nowrap;text-align:right;}',
      '.hs-acc-qempty{font-size:11px;color:var(--pulse-muted,#adb2ba);opacity:.82;}',
      '.hs-acc-qmeta{font-size:10px;color:var(--pulse-muted,#adb2ba);opacity:.78;}',
      '.hs-acc-login{display:flex;flex-direction:column;gap:8px;padding:11px 12px;border-radius:9px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-background,#1c1d1f);}',
      '.hs-acc-url{font-family:var(--pulse-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;padding:6px 8px;border-radius:6px;background:var(--pulse-card,#2a2c2f);border:1px solid var(--pulse-separator,rgba(255,255,255,.08));color:var(--pulse-muted,#adb2ba);word-break:break-all;max-height:54px;overflow:auto;user-select:all;}',
      '.hs-acc-input-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.hs-acc-input{flex:1;min-width:200px;padding:5px 9px;border-radius:7px;border:1px solid var(--pulse-border,#41454d);background:var(--pulse-card,#2a2c2f);color:var(--pulse-foreground,#e1e3e7);font-size:12px;}',
      '.hs-acc-msg{margin:0;font-size:11px;color:var(--pulse-muted,#adb2ba);}',
      '.hs-acc-msg.is-error{color:var(--pulse-danger,#e99b9b);}',
      '.hs-acc-import-list{display:flex;flex-direction:column;gap:6px;margin-top:2px;}',
      '.hs-acc-import-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-radius:7px;border:1px solid var(--pulse-separator,rgba(255,255,255,.08));background:var(--pulse-card,#2a2c2f);flex-wrap:wrap;}',
      '.hs-footnote{margin:0;min-height:16px;font-size:12px;color:var(--pulse-danger,#e99b9b);}',
    ].join('');
  }

  function errorMessage() {
    if (preferences?.error) return t('languageSaveFailed');
    if (hostUiLocalization?.error) return t('hostUiLocalizationSaveFailed');
    if (themeModePref?.error) return t('themeModeSaveFailed');
    if (panelThemePref?.error) return t('panelThemeSaveFailed');
    if (panelWallpaperPref?.error) return t('panelWallpaperSaveFailed');
    if (barColorsPref?.error) return t('barColorsSaveFailed');
    if (cacheHitTone?.error) return t('cacheHitToneSaveFailed');
    if (cacheHitTiers?.error) return t('cacheHitTiersSaveFailed');
    if (cacheChipMode?.error) return t('cacheChipModeSaveFailed');
    if (inlineCacheHit?.error) return t('inlineCacheHitSaveFailed');
    if (barPrefs?.error) return t('barSaveFailed');
    if (stripMode?.error) return t('stripModeSaveFailed');
    if (barPlacement?.error) return t('barPlacementSaveFailed');
    if (barVisualStyle?.error) return t('barVisualStyleSaveFailed');
    if (barGithub?.error) return t('barGithubSaveFailed');
    if (turnFooter?.error) return t('turnFooterSaveFailed');
    if (sidebarDashboard?.error) return t('sidebarDashboardSaveFailed');
    if (quotaFetch?.error) return t('quotaFetchSaveFailed');
    if (liveSessions?.error) return t('liveSessionsSaveFailed');
    if (quotaForecast?.error) return t('quotaForecastSaveFailed');
    if (handoff?.error) return t('handoffSaveFailed');
    if (handoffSkill?.error) return t('handoffSkillSaveFailed');
    if (accountSwitcher?.error) return t('accountSwitcherSaveFailed');
    if (quotaDisplay?.error) return t('quotaDisplaySaveFailed');
    if (speedStyle?.error) return t('styleSaveFailed');
    return '';
  }

  function moveChip(id, delta) {
    const next = [...(barPrefs?.order || [])];
    const idx = next.indexOf(id);
    const to = idx + delta;
    if (idx < 0 || to < 0 || to >= next.length) return;
    [next[idx], next[to]] = [next[to], next[idx]];
    void barPrefs?.update?.({ barOrder: next });
  }

  function reorderChips(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    const next = [...(barPrefs?.order || [])];
    const a = next.indexOf(fromId);
    const b = next.indexOf(toId);
    if (a < 0 || b < 0) return;
    next.splice(a, 1);
    next.splice(b, 0, fromId);
    void barPrefs?.update?.({ barOrder: next });
  }

  function toggleChipVisible(id) {
    const order = barPrefs?.order || [];
    const set = new Set(barPrefs?.hidden || []);
    if (set.has(id)) {
      set.delete(id);
    } else {
      if (order.length - set.size <= 1) return;
      set.add(id);
    }
    void barPrefs?.update?.({ barHidden: order.filter(k => set.has(k)) });
  }

  function resetAll() {
    void barPrefs?.reset?.();
    void themeModePref?.choose?.('auto');
    void panelThemePref?.choose?.('host');
    void panelWallpaperPref?.reset?.();
    void barColorsPref?.reset?.();
    void cacheHitTone?.choose?.('accent');
    void cacheHitTiers?.choose?.(false);
    if (cacheChipMode?.choose) void cacheChipMode.choose('both');
    else void inlineCacheHit?.choose?.(true);
    void quotaDisplay?.choose?.('both');
    void speedStyle?.choose?.('minimal');
    void barPlacement?.choose?.('inline');
    void barVisualStyle?.choose?.('pill');
    void barGithub?.choose?.(true);
    void turnFooter?.choose?.(true);
    void sidebarDashboard?.choose?.(true);
    void quotaFetch?.choose?.(true);
    void liveSessions?.choose?.(true);
    void quotaForecast?.choose?.(false);
    void handoff?.choose?.(false);
    void handoffSkill?.choose?.(false);
    if (accountSwitcher?.choose) {
      resetAccountSwitcherUiState();
      void accountSwitcher.choose(false);
    }
  }

  function isAccountSwitcherEnabled() {
    return Boolean(accountSwitcher && accountSwitcher.enabled === true);
  }

  function hasAccountSwitcherUiState() {
    return Boolean(
      accountPollTimer !== null
      || accountState.loaded
      || accountState.loading
      || accountState.busy
      || accountState.data
      || accountState.error
      || accountState.info
      || accountState.confirmRemoveId
      || accountState.showFallbackGuide
      || accountState.showImportPanel
      || accountState.importScanning
      || accountState.importPathDraft
      || accountState.importActivePath
      || accountState.importScan
      || accountState.pickingFile
      || accountState.pasteDraft,
    );
  }

  function resetAccountSwitcherUiState() {
    clearAccountPoll();
    accountEpoch++;
    accountState.loaded = false;
    accountState.loading = false;
    accountState.busy = false;
    accountState.switchingId = '';
    accountState.data = null;
    accountState.error = '';
    accountState.info = '';
    accountState.confirmRemoveId = '';
    accountState.showFallbackGuide = false;
    accountState.showImportPanel = false;
    accountState.importScanning = false;
    accountState.importPathDraft = '';
    accountState.importActivePath = null;
    accountState.importScan = null;
    accountState.pickingFile = false;
    accountState.pasteDraft = '';
    accountState.copiedLink = false;
    accountState.relaunchState = '';
  }

  function normalizePanelBaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
    const trimmed = rawUrl.trim();
    try {
      const parsed = new URL(trimmed, win?.location?.origin || 'https://127.0.0.1');
      parsed.searchParams.delete('conversationId');
      parsed.searchParams.delete('inspect');
      parsed.searchParams.delete('hostNav');
      return parsed.toString();
    } catch {
      return trimmed;
    }
  }

  function isOwnDashboardFrame(frame) {
    if (!frame || frame === dashFrameEl) return true;
    return frame.getAttribute?.('data-ag-pulse-dashboard-frame') === 'true';
  }

  function extractBridgeablePreferences(raw, { includeDefaultHostI18n = false } = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    if (language.isLanguage(raw.language)) out.language = raw.language;
    if (['minimal', 'bolt'].includes(raw.speedStyle)) out.speedStyle = raw.speedStyle;
    if (['both', 'auto', 'compact', 'weekly'].includes(raw.quotaDisplay)) out.quotaDisplay = raw.quotaDisplay;
    if (typeof raw.hostUiLocalization === 'boolean') out.hostUiLocalization = raw.hostUiLocalization;
    else if (includeDefaultHostI18n) out.hostUiLocalization = false;
    if (['auto', 'light', 'dark'].includes(raw.themeMode)) out.themeMode = raw.themeMode;
    if (VALID_PANEL_THEMES.includes(raw.panelTheme)) out.panelTheme = raw.panelTheme;
    if (raw.panelWallpaper && typeof raw.panelWallpaper === 'object' && !Array.isArray(raw.panelWallpaper)) {
      const wp = raw.panelWallpaper;
      if (wp.type === 'none' || (wp.type === 'preset' && VALID_WALLPAPER_PRESETS.includes(wp.id))) {
        out.panelWallpaper = {
          type: wp.type,
          ...(wp.type === 'preset' ? { id: wp.id } : {}),
          ...(typeof wp.scrim === 'number' && Number.isFinite(wp.scrim) ? { scrim: wp.scrim } : {}),
          ...(typeof wp.blur === 'number' && Number.isFinite(wp.blur) ? { blur: wp.blur } : {}),
          ...(typeof wp.cardOpacity === 'number' && Number.isFinite(wp.cardOpacity) ? { cardOpacity: wp.cardOpacity } : {}),
          rev: Number.isSafeInteger(wp.rev) && wp.rev >= 0 ? wp.rev : 0,
        };
      }
    }
    if (raw.barColors && typeof raw.barColors === 'object' && !Array.isArray(raw.barColors)) {
      const colors = {};
      for (const k of BAR_COLOR_KEYS) {
        const val = raw.barColors[k];
        if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
          colors[k] = val.trim().toLowerCase();
        }
      }
      out.barColors = colors;
    }
    if (['local', 'account'].includes(raw.usageScope)) out.usageScope = raw.usageScope;
    if (typeof raw.handoff === 'boolean') out.handoff = raw.handoff;
    if (typeof raw.handoffSkill === 'boolean') out.handoffSkill = raw.handoffSkill;
    if (raw.languageGuideDismissed === true) out.languageGuideDismissed = true;
    if (raw.usageGuideDismissed === true) out.usageGuideDismissed = true;
    return out;
  }

  function listPanelFrameWindows() {
    const out = [];
    if (dashFrameEl?.contentWindow) out.push(dashFrameEl.contentWindow);
    const frames = doc?.querySelectorAll?.('iframe[src]')
      || doc?.documentElement?.querySelectorAll?.('iframe[src]')
      || [];
    for (const frame of frames) {
      if (isOwnDashboardFrame(frame) || frame.isConnected === false) continue;
      const src = frame.getAttribute?.('src') || '';
      if (!src.startsWith(PANEL_PLUGIN_URL_PREFIX)) continue;
      if (frame.contentWindow && !out.includes(frame.contentWindow)) out.push(frame.contentWindow);
    }
    return out;
  }

  function isTrustedPanelWindow(sourceWin) {
    return Boolean(sourceWin) && listPanelFrameWindows().includes(sourceWin);
  }

  function pushHostPreferencesToPanels({ targetWin = null, excludeWin = null, force = false } = {}) {
    if (disposed || typeof getHostPreferences !== 'function') return;
    const raw = getHostPreferences();
    if (!raw || typeof raw !== 'object' || raw.error) return;
    const prefs = extractBridgeablePreferences(raw, { includeDefaultHostI18n: true });
    if (!Object.keys(prefs).length) return;
    const serialized = JSON.stringify(prefs);
    const skipped = excludeWin || activePreferenceSender;
    const targets = targetWin ? (isTrustedPanelWindow(targetWin) ? [targetWin] : []) : listPanelFrameWindows();
    for (const frameWin of targets) {
      if (!frameWin) continue;
      if (frameWin === skipped) {
        pushedPrefsByWindow?.set(frameWin, serialized);
        continue;
      }
      if (!force && pushedPrefsByWindow?.get(frameWin) === serialized) continue;
      try {
        frameWin.postMessage?.({ type: 'ag-pulse-host-preferences', preferences: prefs }, '*');
        pushedPrefsByWindow?.set(frameWin, serialized);
      } catch {}
    }
  }

  // Remote SSH windows only register their remote sidecar's plugin:// port, not the local CDP-injected panelUrl.
  function resolvePanelBaseUrl() {
    const frames = doc?.querySelectorAll?.('iframe[src]')
      || doc?.documentElement?.querySelectorAll?.('iframe[src]')
      || [];
    let fallbackMountedSrc = '';
    for (const frame of frames) {
      if (isOwnDashboardFrame(frame) || frame.isConnected === false) continue;
      const src = frame.getAttribute?.('src') || '';
      if (!src.startsWith(PANEL_PLUGIN_URL_PREFIX)) continue;
      if (frame.getAttribute?.('data-testid') === 'sidecar-iframe') {
        return normalizePanelBaseUrl(src);
      }
      if (!fallbackMountedSrc) fallbackMountedSrc = src;
    }
    if (fallbackMountedSrc) return normalizePanelBaseUrl(fallbackMountedSrc);
    if (typeof panelUrl === 'string' && panelUrl) return normalizePanelBaseUrl(panelUrl);
    return '';
  }

  function panelBaseKey(urlStr) {
    if (!urlStr) return '';
    try {
      const u = new URL(urlStr, win?.location?.origin || 'https://127.0.0.1');
      return `${u.protocol}//${u.host}${u.pathname}?token=${u.searchParams.get('token') || ''}&hostNav=${u.searchParams.get('hostNav') || ''}`;
    } catch {
      return urlStr.split('&')[0] || urlStr;
    }
  }

  function currentHostConversationId() {
    const match = String(win?.location?.pathname || '').match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    return match ? match[1].toLowerCase() : null;
  }

  function flushPendingInspectMessage() {
    if (!dashFrameLoaded || !dashFrameEl || !pendingInspectMsg) return false;
    const msg = pendingInspectMsg;
    pendingInspectMsg = null;
    try {
      dashFrameEl.contentWindow?.postMessage?.({
        type: 'ag-pulse-inspect-conversation',
        conversationId: msg.conversationId,
        hostConversationId: msg.hostConversationId || null,
        title: msg.title || '',
        focusCard: msg.focusCard || null,
      }, '*');
      return true;
    } catch {
      return false;
    }
  }

  function resolvePanelIframeUrl() {
    const base = resolvePanelBaseUrl();
    if (!base) return '';
    const match = String(win?.location?.pathname || '').match(/\/c\/([0-9a-f-]{8,})/i);
    const cid = pendingInspectCid || (match ? match[1] : '');
    const withHostNav = typeof onNavigateConversation === 'function';
    try {
      const parsed = new URL(base, win?.location?.origin || 'https://127.0.0.1');
      if (cid) parsed.searchParams.set('conversationId', cid);
      else parsed.searchParams.delete('conversationId');
      if (pendingInspectCid) parsed.searchParams.set('inspect', pendingInspectCid);
      else parsed.searchParams.delete('inspect');
      if (withHostNav) parsed.searchParams.set('hostNav', '1');
      else parsed.searchParams.delete('hostNav');
      return parsed.toString();
    } catch {
      const params = [];
      if (cid) params.push(`conversationId=${encodeURIComponent(cid)}`);
      if (pendingInspectCid) params.push(`inspect=${encodeURIComponent(pendingInspectCid)}`);
      if (withHostNav) params.push('hostNav=1');
      if (!params.length) return base;
      const sep = base.includes('?') ? '&' : '?';
      return `${base}${sep}${params.join('&')}`;
    }
  }

  function canShowDashboard() {
    return sidebarDashboard?.enabled !== false && Boolean(resolvePanelBaseUrl());
  }

  function ensurePanelHost() {
    if (!mountedContentPane || !mountedContentPane.isConnected) return false;
    if (panelHost && panelHost.parentElement === mountedContentPane) return true;
    languagePicker?.dispose();
    languagePicker = null;
    panelHost?.remove?.();
    if (panelThemeController) {
      panelThemeController.dispose?.();
      panelThemeController = null;
    }
    panelHost = doc.createElement('div');
    panelHost.setAttribute('data-ag-pulse-settings-panel', 'true');
    panelHost.setAttribute('data-pulse-widget', 'true');
    panelHost.setAttribute('data-ag-i18n-ignore', 'true');
    panelHost.setAttribute('translate', 'no');
    panelHost.hidden = !active;
    mountedContentPane.appendChild(panelHost);

    workspaceBarEl = doc.createElement('div');
    workspaceBarEl.className = 'hs-workspace-bar';
    workspaceBarEl.hidden = true;

    dashWrapEl = doc.createElement('div');
    dashWrapEl.className = 'hs-dash-wrap';
    dashWrapEl.hidden = true;

    dashFrameEl = doc.createElement('iframe');
    dashFrameEl.className = 'hs-dash-frame';
    dashFrameEl.setAttribute('data-ag-pulse-dashboard-frame', 'true');
    dashFrameEl.setAttribute('sandbox', 'allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-storage-access-by-user-activation');
    dashFrameLoaded = false;
    dashFrameEl.addEventListener('load', () => {
      dashFrameLoaded = true;
      flushPendingInspectMessage();
      pushHostPreferencesToPanels({ targetWin: dashFrameEl?.contentWindow, force: true });
    });
    dashWrapEl.appendChild(dashFrameEl);
    dashFrameSrc = '';
    dashFrameBaseKey = '';

    settingsScrollEl = doc.createElement('div');
    settingsScrollEl.className = 'hs-settings-scroll';
    panelRootEl = doc.createElement('div');
    panelRootEl.className = 'hs-root';
    settingsScrollEl.appendChild(panelRootEl);

    if (typeof panelHost.attachShadow === 'function') {
      panelShadow = panelHost.attachShadow({ mode: 'open' });
      panelStyleEl = doc.createElement('style');
      panelStyleEl.textContent = panelCss();
      panelShadow.appendChild(panelStyleEl);
      panelShadow.appendChild(workspaceBarEl);
      panelShadow.appendChild(dashWrapEl);
      panelShadow.appendChild(settingsScrollEl);
    } else {
      panelShadow = null;
      panelHost.appendChild(workspaceBarEl);
      panelHost.appendChild(dashWrapEl);
      panelHost.appendChild(settingsScrollEl);
    }

    if (typeof theme?.attach === 'function') {
      try {
        panelThemeController = theme.attach(panelHost, {
          embedded: true,
          onChange: () => {
            if (!disposed && active) renderPanel();
          },
        });
        panelThemeController?.setThemeMode?.(themeModePref?.value || 'auto');
        panelThemeController?.setBarColors?.(barColorsPref?.colors || {});
      } catch {
        panelThemeController = null;
      }
    }
    lastSig = '';
    lastPanelBaseKey = '';
    return true;
  }

  function segGroup(ariaLabel, items) {
    const g = el('div', 'hs-seg');
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', ariaLabel);
    for (const item of items) {
      const b = el('button', 'hs-seg-btn', item.label);
      b.type = 'button';
      if (item.attrs) {
        for (const [k, v] of Object.entries(item.attrs)) b.setAttribute(k, String(v));
      }
      b.setAttribute('aria-pressed', String(Boolean(item.active)));
      if (item.failed) b.setAttribute('data-save-failed', 'true');
      if (item.title) b.title = item.title;
      b.addEventListener('click', item.onClick);
      g.appendChild(b);
    }
    return g;
  }

  function addRow(parent, title, ctrl, hint = '', settingKey = '') {
    const row = el('div', 'hs-row');
    if (settingKey) row.setAttribute('data-setting-key', settingKey);
    const lbl = el('div', 'hs-row-label');
    lbl.appendChild(el('span', 'hs-row-title', title));
    if (hint) lbl.appendChild(el('span', 'hs-row-hint', hint));
    row.appendChild(lbl);
    row.appendChild(ctrl);
    parent.appendChild(row);
  }

  function renderWorkspaceShell(effectiveTab, showTabs) {
    if (workspaceBarEl) {
      workspaceBarEl.hidden = !showTabs;
      if (showTabs) {
        const tabs = el('div', 'hs-workspace-tabs');
        tabs.setAttribute('role', 'tablist');
        const makeTab = (id, label) => {
          const btn = el('button', 'hs-workspace-tab', label);
          btn.type = 'button';
          btn.setAttribute('role', 'tab');
          btn.setAttribute('data-workspace-tab', id);
          btn.setAttribute('aria-selected', String(effectiveTab === id));
          btn.addEventListener('click', () => {
            if (activeTab === id) return;
            activeTab = id;
            renderPanel(true);
          });
          return btn;
        };
        tabs.appendChild(makeTab('dashboard', t('workspaceTabDashboard')));
        tabs.appendChild(makeTab('settings', t('workspaceTabSettings')));
        const nodes = [tabs];
        if (version) nodes.push(el('span', 'hs-ver', `v${version}`));
        if (typeof workspaceBarEl.replaceChildren === 'function') {
          workspaceBarEl.replaceChildren(...nodes);
        } else {
          while (workspaceBarEl.firstChild) workspaceBarEl.removeChild(workspaceBarEl.firstChild);
          for (const child of nodes) workspaceBarEl.appendChild(child);
        }
      }
    }
    if (dashWrapEl) {
      const showDash = showTabs && effectiveTab === 'dashboard';
      dashWrapEl.hidden = !showDash;
      if (showDash && dashFrameEl) {
        const nextSrc = resolvePanelIframeUrl();
        const nextBaseKey = panelBaseKey(nextSrc);
        if (nextSrc && (!dashFrameSrc || nextBaseKey !== dashFrameBaseKey)) {
          dashFrameSrc = nextSrc;
          dashFrameBaseKey = nextBaseKey;
          dashFrameLoaded = false;
          dashFrameEl.setAttribute('src', nextSrc);
        } else if (dashFrameLoaded && pendingInspectMsg) {
          flushPendingInspectMessage();
        }
      }
    }
    if (settingsScrollEl) {
      settingsScrollEl.hidden = showTabs && effectiveTab === 'dashboard';
      settingsScrollEl.setAttribute('data-solo', String(!showTabs));
    }
  }

  function clearAccountPoll() {
    if (accountPollTimer !== null) {
      clearTimeout(accountPollTimer);
      accountPollTimer = null;
    }
  }

  function scheduleAccountPoll() {
    clearAccountPoll();
    if (disposed || !active || !isAccountSwitcherEnabled() || typeof accounts !== 'function') return;
    const needsPoll = accountState.data?.activeLogin?.status === 'completing'
      || accountState.pickingFile
      || Boolean(accountState.data?.activePick);
    if (!needsPoll) return;
    accountPollTimer = setTimeout(() => {
      accountPollTimer = null;
      if (!disposed && active && isAccountSwitcherEnabled()) void loadAccounts({ silent: true });
    }, 1200);
  }

  function applyPickOutcome(outcome) {
    if (!outcome || typeof outcome !== 'object' || !outcome.pickId) return;
    if (outcome.pickId === accountState.lastHandledPickId) return;
    accountState.lastHandledPickId = outcome.pickId;
    accountState.pickingFile = false;
    if (outcome.status === 'picked' && outcome.path) {
      accountState.importPathDraft = outcome.path;
      accountState.importActivePath = outcome.path;
      if (outcome.scan && outcome.scan.ok) {
        accountState.importScan = outcome.scan;
        accountState.error = '';
      } else if (outcome.scan?.error) {
        accountState.importScan = null;
        accountState.error = outcome.scan.error;
      }
    } else if (outcome.status === 'error' && outcome.error) {
      accountState.error = outcome.error;
    }
  }

  function applyAccountStatusPayload(res) {
    if (!res || typeof res !== 'object') return false;
    const status = (res.statusData && typeof res.statusData === 'object')
      ? res.statusData
      : (res.status && typeof res.status === 'object' ? res.status : (typeof res.supported === 'boolean' ? res : null));
    if (!status) return false;
    accountState.data = status;
    accountState.loaded = true;
    if (
      status.lastLoginOutcome?.flowId &&
      status.lastLoginOutcome.flowId !== accountState.lastHandledLoginFlowId
    ) {
      accountState.lastHandledLoginFlowId = status.lastLoginOutcome.flowId;
      if (status.lastLoginOutcome.status === 'error' && status.lastLoginOutcome.error) {
        accountState.error = status.lastLoginOutcome.error;
      }
    }
    if (!status.activeLogin && accountState.pasteDraft) {
      accountState.pasteDraft = '';
    }
    if (!status.activePick && status.lastPickOutcome) {
      applyPickOutcome(status.lastPickOutcome);
    }
    scheduleAccountPoll();
    return true;
  }

  async function scanLocalCredentials(rawPath = null) {
    if (disposed || !isAccountSwitcherEnabled() || typeof accounts !== 'function') return;
    const targetPath = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : null;
    accountState.importScanning = true;
    accountState.importActivePath = targetPath;
    accountState.error = '';
    accountState.info = '';
    if (active) renderPanel();
    try {
      const res = await accounts({ action: 'scan-local', ...(targetPath ? { path: targetPath } : {}) });
      if (disposed) return;
      accountState.importScanning = false;
      if (res?.ok) {
        accountState.importScan = res;
      } else {
        accountState.importScan = null;
        accountState.error = res?.error || t('accountsActionFailed');
      }
    } catch {
      if (disposed) return;
      accountState.importScanning = false;
      accountState.importScan = null;
      accountState.error = t('accountsActionFailed');
    }
    if (active) renderPanel();
  }

  async function browseLocalImportFile() {
    if (disposed || !isAccountSwitcherEnabled() || typeof accounts !== 'function' || accountState.busy || accountState.pickingFile) return;
    accountState.pickingFile = true;
    accountState.error = '';
    accountState.info = '';
    if (active) renderPanel();
    try {
      const res = await accounts({ action: 'pick-file' });
      if (disposed) return;
      applyAccountStatusPayload(res);
      if (res?.pending) {
        scheduleAccountPoll();
      } else if (res?.pickId) {
        applyPickOutcome(res);
      } else {
        accountState.pickingFile = false;
        if (res?.ok === false && res?.error) accountState.error = res.error;
      }
    } catch {
      if (disposed) return;
      accountState.pickingFile = false;
      accountState.error = t('accountsActionFailed');
    }
    if (active) renderPanel();
  }

  async function runLocalImport({ path = null, accountIds = null } = {}) {
    if (!isAccountSwitcherEnabled()) return;
    await runAccountAction(
      {
        action: 'import-local',
        ...(path ? { path } : {}),
        ...(Array.isArray(accountIds) && accountIds.length ? { accountIds } : {}),
      },
      {
        onDone: res => {
          if (!res?.ok) return;
          if (res.importedCount > 0) {
            accountState.info = res.skippedCount > 0
              ? t('accountsImportDoneSkipped', { imported: res.importedCount, skipped: res.skippedCount })
              : t('accountsImportDone', { imported: res.importedCount });
          } else {
            accountState.info = t('accountsImportNothingNew');
          }
          if (accountState.importScan?.candidates) {
            const savedIds = new Set((accountState.data?.accounts || []).map(a => a.id));
            const nextCandidates = accountState.importScan.candidates.map(c => ({
              ...c,
              alreadySaved: c.alreadySaved || savedIds.has(c.id),
            }));
            accountState.importScan = {
              ...accountState.importScan,
              candidates: nextCandidates,
              newCount: nextCandidates.filter(c => !c.alreadySaved && !c.requiresReauth).length,
            };
          }
        },
      },
    );
  }

  async function loadAccounts({ silent = false, skipInitialRender = false } = {}) {
    if (disposed || !isAccountSwitcherEnabled() || typeof accounts !== 'function') return;
    const epoch = ++accountEpoch;
    if (!silent) {
      accountState.loading = true;
      accountState.error = '';
      if (active && !skipInitialRender) renderPanel();
    }
    try {
      const res = await accounts({ action: 'status' });
      if (disposed || epoch !== accountEpoch) return;
      accountState.loading = false;
      if (!applyAccountStatusPayload(res)) {
        accountState.loaded = true;
        accountState.error = res?.error || t('accountsActionFailed');
      }
    } catch {
      if (disposed || epoch !== accountEpoch) return;
      accountState.loading = false;
      accountState.loaded = true;
      accountState.error = t('accountsActionFailed');
    }
    if (active) renderPanel();
  }

  async function runAccountAction(payload, { switchingId = '', onDone = null } = {}) {
    if (disposed || !isAccountSwitcherEnabled() || typeof accounts !== 'function' || accountState.busy) return;
    accountState.busy = true;
    accountState.switchingId = switchingId;
    accountState.error = '';
    accountState.info = '';
    accountState.copiedLink = false;
    if (active) renderPanel();
    try {
      const res = await accounts(payload);
      if (disposed) return;
      applyAccountStatusPayload(res);
      if (res?.code === 'CLI_NOT_FOUND' || res?.code === 'CLI_LOGIN_UNSUPPORTED') {
        accountState.showFallbackGuide = true;
      } else if (res?.ok === false) {
        if (res.code === 'INVALID_PASTE' || res.code === 'EMPTY_PASTE') {
          accountState.error = t('accountsLoginInvalidPaste');
        } else if (res.code === 'REAUTH_REQUIRED') {
          accountState.error = t('accountsReauthRequiredError');
        } else {
          accountState.error = res.error || t('accountsActionFailed');
        }
      }
      if (typeof onDone === 'function') onDone(res);
    } catch {
      if (disposed) return;
      accountState.error = t('accountsActionFailed');
    } finally {
      if (!disposed) {
        accountState.busy = false;
        accountState.switchingId = '';
        if (active) renderPanel();
      }
    }
  }

  function formatAddedDate(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '';
    return t('accountsAddedDate', { date: new Intl.DateTimeFormat(language.locale, { month: 'short', day: 'numeric' }).format(ms) });
  }

  function formatRelativeAge(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return t('accountsQuotaJustNow');
    const mins = Math.floor(diffSec / 60), hrs = Math.floor(mins / 60);
    const [value, unit] = mins < 60 ? [mins, 'minute'] : hrs < 24 ? [hrs, 'hour'] : [Math.floor(hrs / 24), 'day'];
    return new Intl.RelativeTimeFormat(language.locale, { style: 'short' }).format(-value, unit);
  }

  function tierBadgeClass(planTag) {
    const lower = String(planTag || '').toLowerCase();
    if (lower === 'ultra') return 'hs-acc-badge is-ultra';
    if (lower === 'pro' || lower === 'team' || lower === 'enterprise') return 'hs-acc-badge is-pro';
    return 'hs-acc-badge is-free';
  }

  function shortQuotaGroupName(name) {
    const cleaned = String(name || 'Gemini').trim().replace(/\s+models?$/i, '').trim();
    return cleaned || 'Gemini';
  }

  function buildQuotaBarRow(label, win) {
    const row = el('div', 'hs-acc-qrow');
    const nameEl = el('span', 'hs-acc-qname', label);
    nameEl.title = label;
    row.appendChild(nameEl);
    const rem = win?.available && typeof win.remaining === 'number' && Number.isFinite(win.remaining)
      ? Math.max(0, Math.min(1, win.remaining))
      : null;
    const pctNum = rem !== null ? Math.round(rem * 100) : null;
    const track = el('div', 'hs-acc-track');
    const fill = el('div', pctNum !== null && pctNum < 20 ? 'hs-acc-fill is-low' : pctNum !== null && pctNum < 50 ? 'hs-acc-fill is-warn' : 'hs-acc-fill');
    fill.style.width = `${pctNum ?? 0}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', 'hs-acc-qval', pctNum !== null ? t('accountsQuotaRemaining', { pct: `${pctNum}%` }) : '—'));
    const cdText = win?.resetAt && typeof language?.countdown === 'function' ? language.countdown(win.resetAt) : '';
    row.appendChild(el('span', 'hs-acc-qcd', cdText && cdText !== '—' ? cdText : ''));
    return row;
  }

  function buildAccountQuotaColumn(item) {
    const col = el('div', 'hs-acc-quota');
    const groups = Array.isArray(item?.groups) ? item.groups : [];
    const primary = groups.find(g => g?.windows?.['5h']?.available || g?.windows?.weekly?.available) || groups[0];
    if (!primary) {
      const empty = el('span', 'hs-acc-qempty', t('accountsSwitchToCheckQuota'));
      empty.setAttribute('data-account-quota-empty', 'true');
      col.appendChild(empty);
      return col;
    }
    const groupName = shortQuotaGroupName(primary.name);
    if (primary.windows?.['5h']?.available) {
      col.appendChild(buildQuotaBarRow(t('accountsQuota5hLabel', { group: groupName }), primary.windows['5h']));
    }
    if (primary.windows?.weekly?.available) {
      col.appendChild(buildQuotaBarRow(t('accountsQuotaWeekLabel', { group: groupName }), primary.windows.weekly));
    }
    const age = formatRelativeAge(item.quotaUpdatedAt);
    if (age) {
      col.appendChild(el('span', 'hs-acc-qmeta', item.quotaLive
        ? t('accountsQuotaLiveAge', { age })
        : t('accountsQuotaCachedAge', { age })));
    }
    return col;
  }

  function buildAccountsSection() {
    const sec = el('section', 'hs-section');
    sec.setAttribute('data-accounts-section', 'true');

    const switcherEnabled = isAccountSwitcherEnabled();
    const secHead = el('div', 'hs-sec-head');
    const secTitleWrap = el('div', 'hs-sec-title-wrap');
    secTitleWrap.appendChild(el('span', '', t('settingsSectionAccounts')));
    const expBadge = el('span', 'hs-exp-badge', t('accountsExperimentalBadge'));
    expBadge.title = t('accountsExperimentalTip');
    expBadge.setAttribute('data-accounts-experimental', 'true');
    secTitleWrap.appendChild(expBadge);
    secHead.appendChild(secTitleWrap);
    const headerActions = el('div', 'hs-acc-actions');

    if (accountSwitcher) {
      headerActions.appendChild(
        segGroup(t('settingsSectionAccounts'), [
          {
            label: t('accountSwitcherOff'),
            attrs: { 'data-account-switcher-choice': 'false' },
            active: !switcherEnabled,
            failed: Boolean(accountSwitcher.error && !switcherEnabled),
            onClick: () => {
              if (!switcherEnabled) return;
              const activeFlowId = accountState.data?.activeLogin?.flowId || '';
              resetAccountSwitcherUiState();
              if (activeFlowId && typeof accounts === 'function') {
                void accounts({ action: 'login-cancel', flowId: activeFlowId }).catch(() => {});
              }
              void accountSwitcher.choose(false);
            },
          },
          {
            label: t('accountSwitcherOn'),
            attrs: { 'data-account-switcher-choice': 'true' },
            active: switcherEnabled,
            failed: Boolean(accountSwitcher.error && switcherEnabled),
            onClick: () => {
              if (switcherEnabled) return;
              accountState.loaded = false;
              accountState.loading = true;
              accountState.error = '';
              accountState.info = '';
              void Promise.resolve(accountSwitcher.choose(true)).then(() => {
                accountState.loading = false;
                if (!disposed && isAccountSwitcherEnabled()) {
                  void loadAccounts();
                }
              });
            },
          },
        ]),
      );
    }

    if (switcherEnabled) {
      const refreshBtn = el('button', 'hs-btn', t('accountsRefresh'));
      refreshBtn.type = 'button';
      refreshBtn.setAttribute('data-account-action', 'refresh');
      refreshBtn.disabled = accountState.loading || accountState.busy;
      refreshBtn.addEventListener('click', () => {
        accountState.showFallbackGuide = false;
        void loadAccounts();
      });
      headerActions.appendChild(refreshBtn);
    }

    const data = accountState.data;
    if (switcherEnabled && data?.supported !== false) {
      const importBtn = el('button', 'hs-btn', t('accountsImportBtn'));
      importBtn.type = 'button';
      importBtn.setAttribute('data-account-action', 'import-local-toggle');
      importBtn.disabled = accountState.busy || accountState.loading;
      importBtn.addEventListener('click', () => {
        accountState.showImportPanel = !accountState.showImportPanel;
        accountState.showFallbackGuide = false;
        accountState.error = '';
        accountState.info = '';
        // Strict manual-only opt-in: never auto-scan or auto-import on drawer open.
        renderPanel();
      });
      headerActions.appendChild(importBtn);

      const hasActiveInList = Boolean(data?.currentAccountId);
      if (!hasActiveInList) {
        const collectQuickBtn = el('button', 'hs-btn', t('accountsCollectCurrent'));
        collectQuickBtn.type = 'button';
        collectQuickBtn.setAttribute('data-account-action', 'collect');
        collectQuickBtn.disabled = accountState.busy || accountState.loading;
        collectQuickBtn.addEventListener('click', () => {
          accountState.showFallbackGuide = false;
          void runAccountAction({ action: 'import-current' });
        });
        headerActions.appendChild(collectQuickBtn);
      }

      const addBtn = el('button', 'hs-btn hs-btn-primary', t('accountsAdd'));
      addBtn.type = 'button';
      addBtn.setAttribute('data-account-action', 'add');
      addBtn.disabled = accountState.busy || accountState.loading || Boolean(data?.activeLogin);
      addBtn.addEventListener('click', () => {
        if (data && data.cliAvailable === false) {
          accountState.showFallbackGuide = true;
          accountState.error = '';
          renderPanel();
          return;
        }
        accountState.showFallbackGuide = false;
        void runAccountAction({ action: 'login-start' });
      });
      headerActions.appendChild(addBtn);
    }

    secHead.appendChild(headerActions);
    sec.appendChild(secHead);

    const policyRow = el('div', 'hs-acc-policy-row');
    policyRow.appendChild(el('p', 'hs-acc-note', t('accountsComplianceNote')));
    const policyLinks = el('div', 'hs-acc-policy-links');
    const googleTermsLink = el('a', 'hs-acc-policy-link', t('accountsPolicyGoogleLabel'));
    googleTermsLink.href = t('accountsPolicyGoogleUrl');
    googleTermsLink.target = '_blank';
    googleTermsLink.rel = 'noopener noreferrer';
    googleTermsLink.setAttribute('data-accounts-policy-google', 'true');
    const agyTermsLink = el('a', 'hs-acc-policy-link', t('accountsPolicyAgyLabel'));
    agyTermsLink.href = t('accountsPolicyAgyUrl');
    agyTermsLink.target = '_blank';
    agyTermsLink.rel = 'noopener noreferrer';
    agyTermsLink.setAttribute('data-accounts-policy-agy', 'true');
    policyLinks.appendChild(googleTermsLink);
    policyLinks.appendChild(agyTermsLink);
    policyRow.appendChild(policyLinks);
    sec.appendChild(policyRow);

    if (!switcherEnabled) {
      const offBanner = el('div', 'hs-acc-banner');
      offBanner.setAttribute('data-accounts-disabled-note', 'true');
      offBanner.appendChild(el('span', 'hs-acc-banner-text', t('accountsDisabledNote')));
      sec.appendChild(offBanner);
      return sec;
    }

    if (accountState.loading && !accountState.loaded) {
      sec.appendChild(el('p', 'hs-acc-msg', t('accountsLoading')));
      return sec;
    }

    if (data && data.supported === false) {
      sec.appendChild(el('p', 'hs-acc-msg is-error', t('accountsUnsupported')));
      return sec;
    }

    if (data?.restartRequired || data?.switchIncomplete) {
      const banner = el('div', 'hs-acc-banner is-warn');
      banner.setAttribute('data-account-restart-banner', 'true');
      const msgText = data.switchIncomplete ? t('accountsSwitchIncomplete') : t('accountsRestartTitle');
      banner.appendChild(el('span', 'hs-acc-banner-text', msgText));
      const relaunchBtn = el(
        'button',
        'hs-btn hs-btn-primary',
        accountState.relaunchState === 'busy' ? t('accountsRelaunching') : t('accountsRelaunchBtn'),
      );
      relaunchBtn.type = 'button';
      relaunchBtn.setAttribute('data-account-action', 'relaunch');
      relaunchBtn.disabled = accountState.busy || accountState.relaunchState === 'busy';
      relaunchBtn.addEventListener('click', () => {
        accountState.relaunchState = 'busy';
        void runAccountAction({ action: 'relaunch' }, {
          onDone: res => {
            if (res?.scheduled) {
              accountState.relaunchState = 'sent';
              accountState.info = t('accountsRelaunchSent');
            } else {
              accountState.relaunchState = '';
              accountState.error = t('accountsRelaunchFailed');
            }
          },
        });
      });
      banner.appendChild(relaunchBtn);
      sec.appendChild(banner);
    }

    if (data?.gatewayInUse) {
      const gwBanner = el('div', 'hs-acc-banner is-info');
      gwBanner.setAttribute('data-account-gateway-banner', 'true');
      gwBanner.appendChild(el('span', 'hs-acc-banner-text', t('accountsGatewayHint')));
      sec.appendChild(gwBanner);
    }

    if (data?.uncollectedLogin) {
      const banner = el('div', 'hs-acc-banner is-info');
      banner.setAttribute('data-account-uncollected-banner', 'true');
      banner.appendChild(el('span', 'hs-acc-banner-text', t('accountsUncollectedHint', { label: data.uncollectedLogin.maskedLabel })));
      const btn = el('button', 'hs-btn hs-btn-primary', t('accountsCollectCurrent'));
      btn.type = 'button';
      btn.setAttribute('data-account-action', 'collect-banner');
      btn.disabled = accountState.busy;
      btn.addEventListener('click', () => void runAccountAction({ action: 'import-current' }));
      banner.appendChild(btn);
      sec.appendChild(banner);
    }

    if (data?.stashedLogin) {
      const banner = el('div', 'hs-acc-banner is-info');
      banner.setAttribute('data-account-stashed-banner', 'true');
      const stashText = data.stashedLogin.count > 1
        ? t('accountsStashedMultiHint', { label: data.stashedLogin.maskedLabel, extra: data.stashedLogin.count - 1 })
        : t('accountsStashedHint', { label: data.stashedLogin.maskedLabel });
      banner.appendChild(el('span', 'hs-acc-banner-text', stashText));
      const btn = el('button', 'hs-btn', t('accountsRestoreStashed'));
      btn.type = 'button';
      btn.setAttribute('data-account-action', 'restore-stashed');
      btn.disabled = accountState.busy;
      btn.addEventListener('click', () => void runAccountAction({ action: 'restore-stashed', stashId: data.stashedLogin.id }));
      banner.appendChild(btn);
      sec.appendChild(banner);
    }

    if (data?.activeLogin?.authUrl) {
      const loginBox = el('div', 'hs-acc-login');
      loginBox.setAttribute('data-account-login-box', 'true');
      loginBox.appendChild(el('div', 'hs-row-title', t('accountsLoginTitle')));
      loginBox.appendChild(el('div', 'hs-row-hint', t('accountsLoginHint')));

      const urlBox = el('div', 'hs-acc-url', data.activeLogin.authUrl);
      urlBox.setAttribute('data-account-login-url', 'true');
      loginBox.appendChild(urlBox);

      const linkRow = el('div', 'hs-acc-actions');
      const openLink = el('a', 'hs-btn hs-btn-primary', t('accountsLoginOpen'));
      openLink.href = data.activeLogin.authUrl;
      openLink.target = '_blank';
      openLink.rel = 'noopener noreferrer';
      linkRow.appendChild(openLink);

      const copyBtn = el('button', 'hs-btn', accountState.copiedLink ? t('accountsLoginCopied') : t('accountsLoginCopy'));
      copyBtn.type = 'button';
      copyBtn.setAttribute('data-account-action', 'copy-login-url');
      copyBtn.addEventListener('click', () => {
        try {
          void win?.navigator?.clipboard?.writeText?.(data.activeLogin.authUrl);
        } catch {}
        accountState.copiedLink = true;
        renderPanel();
      });
      linkRow.appendChild(copyBtn);

      const cancelBtn = el('button', 'hs-btn', t('accountsLoginCancelRestore'));
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('data-account-login-cancel', 'true');
      cancelBtn.disabled = accountState.busy;
      cancelBtn.addEventListener('click', () => {
        accountState.pasteDraft = '';
        void runAccountAction({ action: 'login-cancel', flowId: data.activeLogin.flowId });
      });
      linkRow.appendChild(cancelBtn);
      loginBox.appendChild(linkRow);

      const inputRow = el('div', 'hs-acc-input-row');
      const pasteInput = el('input', 'hs-acc-input');
      pasteInput.type = 'text';
      pasteInput.placeholder = t('accountsLoginPlaceholder');
      pasteInput.value = accountState.pasteDraft;
      pasteInput.setAttribute('data-account-login-input', 'true');
      pasteInput.disabled = accountState.busy || data.activeLogin.status === 'completing';
      const submitBtn = el(
        'button',
        'hs-btn hs-btn-primary',
        data.activeLogin.status === 'completing' ? t('accountsLoginSubmitting') : t('accountsLoginSubmit'),
      );
      submitBtn.type = 'button';
      submitBtn.setAttribute('data-account-login-submit', 'true');
      submitBtn.disabled = accountState.busy || data.activeLogin.status === 'completing';
      const submitLoginPaste = () => {
        const value = pasteInput.value || accountState.pasteDraft;
        void runAccountAction({
          action: 'login-paste',
          flowId: data.activeLogin.flowId,
          input: value,
        }, {
          onDone: res => {
            if (res?.ok && res.completed) accountState.pasteDraft = '';
          },
        });
      };
      pasteInput.addEventListener('input', () => {
        accountState.pasteDraft = pasteInput.value;
      });
      pasteInput.addEventListener('keydown', e => {
        if (e?.key === 'Enter' && !submitBtn.disabled) {
          e.preventDefault?.();
          submitLoginPaste();
        }
      });
      submitBtn.addEventListener('click', submitLoginPaste);
      inputRow.appendChild(pasteInput);
      inputRow.appendChild(submitBtn);
      loginBox.appendChild(inputRow);
      sec.appendChild(loginBox);
    } else if (accountState.showFallbackGuide) {
      const guide = el('div', 'hs-acc-login');
      guide.setAttribute('data-account-cli-fallback', 'true');
      guide.appendChild(el('div', 'hs-row-title', t('accountsCliFallbackTitle')));
      guide.appendChild(el('div', 'hs-row-hint', t('accountsCliFallbackHint')));
      const row = el('div', 'hs-acc-actions');
      const collectBtn = el('button', 'hs-btn hs-btn-primary', t('accountsCollectCurrent'));
      collectBtn.type = 'button';
      collectBtn.disabled = accountState.busy;
      collectBtn.addEventListener('click', () => {
        accountState.showFallbackGuide = false;
        void runAccountAction({ action: 'import-current' });
      });
      const closeBtn = el('button', 'hs-btn', t('accountsCancel'));
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        accountState.showFallbackGuide = false;
        renderPanel();
      });
      row.appendChild(collectBtn);
      row.appendChild(closeBtn);
      guide.appendChild(row);
      sec.appendChild(guide);
    }

    if (accountState.showImportPanel && data?.supported !== false) {
      const importBox = el('div', 'hs-acc-login');
      importBox.setAttribute('data-account-import-box', 'true');

      const boxHead = el('div', 'hs-sec-head');
      boxHead.appendChild(el('span', '', t('accountsImportTitle')));
      const closeImpBtn = el('button', 'hs-btn', t('accountsImportClose'));
      closeImpBtn.type = 'button';
      closeImpBtn.setAttribute('data-account-import-close', 'true');
      closeImpBtn.addEventListener('click', () => {
        accountState.showImportPanel = false;
        renderPanel();
      });
      boxHead.appendChild(closeImpBtn);
      importBox.appendChild(boxHead);
      importBox.appendChild(el('div', 'hs-row-hint', t('accountsImportHint')));

      const pathRow = el('div', 'hs-acc-input-row');
      const pathInput = el('input', 'hs-acc-input');
      pathInput.type = 'text';
      pathInput.placeholder = t('accountsImportPathPlaceholder');
      pathInput.value = accountState.importPathDraft;
      pathInput.setAttribute('data-account-import-path', 'true');
      pathInput.disabled = accountState.importScanning || accountState.busy;
      pathInput.addEventListener('input', () => {
        accountState.importPathDraft = pathInput.value;
      });
      pathInput.addEventListener('keydown', e => {
        if (e?.key === 'Enter') {
          e.preventDefault?.();
          void scanLocalCredentials(pathInput.value || accountState.importPathDraft);
        }
      });

      const scanBtn = el('button', 'hs-btn hs-btn-primary', t('accountsImportScanBtn'));
      scanBtn.type = 'button';
      scanBtn.setAttribute('data-account-import-scan', 'true');
      scanBtn.disabled = accountState.importScanning || accountState.busy;
      scanBtn.addEventListener('click', () => {
        void scanLocalCredentials(pathInput.value || accountState.importPathDraft);
      });

      const browseBtn = el('button', 'hs-btn', accountState.pickingFile ? t('accountsImportBrowsing') : t('accountsImportBrowseBtn'));
      browseBtn.type = 'button';
      browseBtn.setAttribute('data-account-import-browse', 'true');
      browseBtn.disabled = accountState.pickingFile || accountState.importScanning || accountState.busy;
      browseBtn.addEventListener('click', () => {
        void browseLocalImportFile();
      });

      const nativeBtn = el('button', 'hs-btn', t('accountsImportNativeBtn'));
      nativeBtn.type = 'button';
      nativeBtn.setAttribute('data-account-import-native', 'true');
      nativeBtn.disabled = accountState.importScanning || accountState.busy;
      nativeBtn.addEventListener('click', () => {
        accountState.importPathDraft = '';
        void scanLocalCredentials(null);
      });

      pathRow.appendChild(pathInput);
      pathRow.appendChild(scanBtn);
      pathRow.appendChild(browseBtn);
      pathRow.appendChild(nativeBtn);
      importBox.appendChild(pathRow);

      if (accountState.importScanning) {
        importBox.appendChild(el('p', 'hs-acc-msg', t('accountsImportScanning')));
      } else if (!accountState.importScan) {
        importBox.appendChild(el('p', 'hs-acc-msg', t('accountsImportIdleHint')));
      } else {
        const scan = accountState.importScan;
        const cands = Array.isArray(scan.candidates) ? scan.candidates : [];
        if (cands.length === 0) {
          importBox.appendChild(el('p', 'hs-acc-msg', t('accountsImportNoneFound', { path: scan.displayPath || '~/.gemini' })));
        } else {
          const sumRow = el('div', 'hs-sec-head');
          sumRow.appendChild(el('span', 'hs-row-hint', t('accountsImportFoundSummary', {
            total: scan.totalFound,
            path: scan.displayPath || '~/.gemini',
            fresh: scan.newCount,
          })));
          if (scan.newCount > 0) {
            const importAllBtn = el('button', 'hs-btn hs-btn-primary', t('accountsImportAllNew', { n: scan.newCount }));
            importAllBtn.type = 'button';
            importAllBtn.setAttribute('data-account-import-all', 'true');
            importAllBtn.disabled = accountState.busy;
            importAllBtn.addEventListener('click', () => {
              void runLocalImport({ path: accountState.importActivePath });
            });
            sumRow.appendChild(importAllBtn);
          }
          importBox.appendChild(sumRow);

          const candList = el('div', 'hs-acc-import-list');
          for (const item of cands) {
            const row = el('div', 'hs-acc-import-row');
            row.setAttribute('data-account-import-row', item.id);
            const infoCol = el('div', 'hs-acc-meta');
            const titleLine = el('div', 'hs-acc-head-row');
            titleLine.appendChild(el('span', 'hs-acc-label', item.maskedLabel));
            if (item.planTag) titleLine.appendChild(el('span', 'hs-acc-badge', item.planTag));
            if (item.alreadySaved) titleLine.appendChild(el('span', 'hs-acc-badge is-active', t('accountsImportAlreadySaved')));
            else if (item.requiresReauth) titleLine.appendChild(el('span', 'hs-acc-badge is-danger', t('accountsImportNeedsReauth')));
            else if (item.staleWarning) {
              const staleTag = el('span', 'hs-acc-badge is-warn', t('accountsStaleBadge'));
              staleTag.title = t('accountsStaleTitle');
              titleLine.appendChild(staleTag);
            }
            infoCol.appendChild(titleLine);
            if (item.sourceName) infoCol.appendChild(el('span', 'hs-acc-sub', item.sourceName));
            row.appendChild(infoCol);

            if (!item.alreadySaved) {
              const oneBtn = el('button', 'hs-btn', t('accountsImportOne'));
              oneBtn.type = 'button';
              oneBtn.setAttribute('data-account-import-one', item.id);
              oneBtn.disabled = accountState.busy;
              oneBtn.addEventListener('click', () => {
                void runLocalImport({ path: accountState.importActivePath, accountIds: [item.id] });
              });
              row.appendChild(oneBtn);
            }
            candList.appendChild(row);
          }
          importBox.appendChild(candList);
        }
      }

      sec.appendChild(importBox);
    }

    const list = Array.isArray(data?.accounts) ? data.accounts : [];
    if (list.length === 0) {
      sec.appendChild(el('p', 'hs-acc-msg', t('accountsEmpty')));
    } else {
      const listWrap = el('div', 'hs-acc-list');
      for (const item of list) {
        const card = el('div', item.active ? 'hs-acc-card is-active' : 'hs-acc-card');
        card.setAttribute('data-account-row', item.id);
        if (item.active) card.setAttribute('data-account-active', 'true');

        const idCol = el('div', 'hs-acc-id');
        const initial = [...String(item.maskedLabel || '?').trim()][0] || '?';
        idCol.appendChild(el('span', item.active ? 'hs-acc-avatar is-active' : 'hs-acc-avatar', initial));
        const meta = el('div', 'hs-acc-meta');
        const headRow = el('div', 'hs-acc-head-row');
        headRow.appendChild(el('span', 'hs-acc-label', item.maskedLabel));
        if (item.planTag) {
          const tierPill = el('span', tierBadgeClass(item.planTag), item.planTag);
          tierPill.setAttribute('data-account-plan', item.planTag);
          headRow.appendChild(tierPill);
        }
        if (item.active) headRow.appendChild(el('span', 'hs-acc-badge is-active', t('accountsActiveBadge')));
        if (item.requiresReauth) {
          const expTag = el('span', 'hs-acc-badge is-danger', t('accountsExpiredBadge'));
          expTag.setAttribute('data-account-expired', 'true');
          headRow.appendChild(expTag);
        } else if (item.staleWarning) {
          const staleTag = el('span', 'hs-acc-badge is-warn', t('accountsStaleBadge'));
          staleTag.title = t('accountsStaleTitle');
          staleTag.setAttribute('data-account-stale', 'true');
          headRow.appendChild(staleTag);
        }
        meta.appendChild(headRow);
        const addedLabel = formatAddedDate(item.addedAt);
        if (addedLabel) meta.appendChild(el('span', 'hs-acc-sub', addedLabel));
        idCol.appendChild(meta);
        card.appendChild(idCol);

        card.appendChild(buildAccountQuotaColumn(item));

        const actions = el('div', 'hs-acc-actions');
        if (item.active) {
          const refreshQuotaBtn = el('button', 'hs-btn', '↻');
          refreshQuotaBtn.type = 'button';
          refreshQuotaBtn.title = t('accountsRefreshQuotaTip');
          refreshQuotaBtn.setAttribute('aria-label', t('accountsRefreshQuotaTip'));
          refreshQuotaBtn.setAttribute('data-account-refresh-quota', item.id);
          refreshQuotaBtn.disabled = accountState.busy || Boolean(data?.activeLogin);
          refreshQuotaBtn.addEventListener('click', () => {
            void runAccountAction({ action: 'refresh-quota' });
          });
          actions.appendChild(refreshQuotaBtn);
        } else if (item.requiresReauth) {
          const reauthBtn = el('button', 'hs-btn hs-btn-primary', t('accountsReauthBtn'));
          reauthBtn.type = 'button';
          reauthBtn.setAttribute('data-account-reauth', item.id);
          reauthBtn.disabled = accountState.busy || Boolean(data?.activeLogin);
          reauthBtn.addEventListener('click', () => {
            if (data && data.cliAvailable === false) {
              accountState.showFallbackGuide = true;
              renderPanel();
              return;
            }
            void runAccountAction({ action: 'login-start' });
          });
          actions.appendChild(reauthBtn);
        } else {
          if (item.staleWarning) {
            const reauthBtn = el('button', 'hs-btn', t('accountsReauthBtn'));
            reauthBtn.type = 'button';
            reauthBtn.setAttribute('data-account-reauth', item.id);
            reauthBtn.disabled = accountState.busy || Boolean(data?.activeLogin);
            reauthBtn.addEventListener('click', () => {
              if (data && data.cliAvailable === false) {
                accountState.showFallbackGuide = true;
                renderPanel();
                return;
              }
              void runAccountAction({ action: 'login-start' });
            });
            actions.appendChild(reauthBtn);
          }
          const isThisSwitching = accountState.busy && accountState.switchingId === item.id;
          const switchBtn = el('button', 'hs-btn hs-btn-primary', isThisSwitching ? t('accountsSwitching') : t('accountsSwitch'));
          switchBtn.type = 'button';
          switchBtn.setAttribute('data-account-switch', item.id);
          switchBtn.disabled = accountState.busy || Boolean(data?.activeLogin);
          switchBtn.addEventListener('click', () => {
            accountState.confirmRemoveId = '';
            void runAccountAction({ action: 'switch', accountId: item.id }, { switchingId: item.id });
          });
          actions.appendChild(switchBtn);
        }

        if (accountState.confirmRemoveId === item.id) {
          const confirmBtn = el('button', 'hs-btn hs-btn-danger', t('accountsRemoveConfirm'));
          confirmBtn.type = 'button';
          confirmBtn.setAttribute('data-account-remove-confirm', item.id);
          confirmBtn.disabled = accountState.busy;
          confirmBtn.addEventListener('click', () => {
            accountState.confirmRemoveId = '';
            void runAccountAction({ action: 'remove', accountId: item.id });
          });
          const cancelBtn = el('button', 'hs-btn', t('accountsCancel'));
          cancelBtn.type = 'button';
          cancelBtn.disabled = accountState.busy;
          cancelBtn.addEventListener('click', () => {
            accountState.confirmRemoveId = '';
            renderPanel();
          });
          actions.appendChild(confirmBtn);
          actions.appendChild(cancelBtn);
        } else {
          const removeBtn = el('button', 'hs-btn', t('accountsRemove'));
          removeBtn.type = 'button';
          removeBtn.title = t('accountsRemoveTitle');
          removeBtn.setAttribute('data-account-remove', item.id);
          removeBtn.disabled = accountState.busy;
          removeBtn.addEventListener('click', () => {
            accountState.confirmRemoveId = item.id;
            renderPanel();
          });
          actions.appendChild(removeBtn);
        }

        card.appendChild(actions);
        listWrap.appendChild(card);
      }
      sec.appendChild(listWrap);
    }

    if (accountState.info) sec.appendChild(el('p', 'hs-acc-msg', accountState.info));
    if (accountState.error) sec.appendChild(el('p', 'hs-acc-msg is-error', accountState.error));
    return sec;
  }

  function renderPanel(force = false) {
    if (disposed || !panelRootEl) return;
    const panelBaseUrl = resolvePanelBaseUrl();
    const currentPanelBaseKey = panelBaseKey(panelBaseUrl);
    const showTabs = sidebarDashboard?.enabled !== false && Boolean(panelBaseUrl);
    const effectiveTab = showTabs ? (activeTab === 'settings' ? 'settings' : 'dashboard') : 'settings';
    if (effectiveTab === 'settings' && isAccountSwitcherEnabled() && typeof accounts === 'function' && !accountState.loaded && !accountState.loading) {
      void loadAccounts({ skipInitialRender: true });
    }
    const order = barPrefs?.order || ['speed', 'cache', 'quota', 'context'];
    const hiddenArr = barPrefs?.hidden || [];
    const hiddenSet = new Set(hiddenArr);
    const ctxMode = barPrefs?.contextChipMode || 'rounds';
    const colors = barColorsPref?.colors || {};
    const activeScheme = panelHost?.dataset?.pulseTheme || 'dark';
    const err = errorMessage();
    const accountSig = typeof accounts === 'function' ? [
      accountState.loaded,
      accountState.loading,
      accountState.busy,
      accountState.switchingId,
      accountState.error,
      accountState.info,
      accountState.confirmRemoveId,
      accountState.showFallbackGuide,
      accountState.showImportPanel,
      accountState.importScanning,
      accountState.importActivePath,
      accountState.importScan,
      accountState.pickingFile,
      accountState.copiedLink,
      accountState.relaunchState,
      accountState.data,
    ] : null;
    const sig = JSON.stringify([
      language?.language,
      version,
      currentPanelBaseKey,
      showTabs,
      effectiveTab,
      order,
      hiddenArr,
      ctxMode,
      themeModePref?.value,
      panelThemePref?.value,
      panelThemePref?.error,
      panelWallpaperPref?.value,
      panelWallpaperPref?.error,
      activeScheme,
      colors,
      cacheHitTiers?.enabled,
      inlineCacheHit?.enabled,
      cacheChipMode?.value,
      quotaDisplay?.value,
      speedStyle?.style,
      hostUiLocalization?.enabled,
      stripMode?.mode,
      barPlacement?.placement,
      barVisualStyle?.style,
      barGithub?.enabled,
      turnFooter?.enabled,
      sidebarDashboard?.enabled,
      quotaFetch?.enabled,
      liveSessions?.enabled,
      quotaForecast?.enabled,
      handoff?.enabled,
      handoffSkill?.enabled,
      accountSwitcher?.enabled,
      accountSwitcher?.error,
      accountSig,
      err,
    ]);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    lastPanelBaseKey = currentPanelBaseKey;
    const wasSettingsVisible = Boolean(settingsScrollEl && !settingsScrollEl.hidden);
    const preserveScroll = wasSettingsVisible && effectiveTab === 'settings';
    const prevScrollTop = preserveScroll ? Number(settingsScrollEl.scrollTop) || 0 : 0;
    const prevPaneScrollTop = preserveScroll && mountedContentPane ? Number(mountedContentPane.scrollTop) || 0 : 0;
    panelHost?.setAttribute?.('lang', language?.language || 'en');
    renderWorkspaceShell(effectiveTab, showTabs);

    // Header
    const head = el('header', 'hs-head');
    const headInfo = el('div', '');
    const titleRow = el('div', 'hs-title-row');
    titleRow.appendChild(el('h2', 'hs-title', t('pulseSettingsTitle')));
    if (version) titleRow.appendChild(el('span', 'hs-ver', `v${version}`));
    headInfo.appendChild(titleRow);
    headInfo.appendChild(el('p', 'hs-sub', t('pulseSettingsSubtitle')));
    const resetBtn = el('button', 'hs-reset', t('barReset'));
    resetBtn.type = 'button';
    resetBtn.id = 'host-settings-reset';
    resetBtn.addEventListener('click', resetAll);
    head.appendChild(headInfo);
    head.appendChild(resetBtn);

    // Section 1: Core Modules & Language
    const secCore = el('section', 'hs-section');
    secCore.appendChild(el('div', 'hs-sec-head', t('settingsSectionGeneral')));
    addRow(
      secCore,
      t('hostUiLocalization'),
      segGroup(t('hostUiLocalization'), [
        {
          label: t('hostUiLocalizationOff'),
          attrs: { 'data-host-i18n-choice': 'false' },
          active: !hostUiLocalization?.enabled,
          failed: Boolean(hostUiLocalization?.error && !hostUiLocalization?.enabled),
          onClick: () => void hostUiLocalization?.choose?.(false),
        },
        {
          label: t('hostUiLocalizationOn'),
          attrs: { 'data-host-i18n-choice': 'true' },
          active: Boolean(hostUiLocalization?.enabled),
          failed: Boolean(hostUiLocalization?.error && hostUiLocalization?.enabled),
          onClick: () => void hostUiLocalization?.choose?.(true),
        },
      ]),
      t('hostUiLocalizationHint')
    );
    const curCacheChipMode = cacheChipMode?.value || (inlineCacheHit?.enabled === false ? 'tokens' : 'both');
    const chooseCacheMode = mode => (cacheChipMode?.choose ? cacheChipMode.choose(mode) : inlineCacheHit?.choose?.(mode !== 'tokens'));
    addRow(
      secCore,
      t('cacheChipMode'),
      segGroup(t('cacheChipMode'), [
        {
          label: t('cacheChipModeTokens'),
          attrs: { 'data-cache-chip-mode': 'tokens', 'data-inline-cache-hit-choice': 'false' },
          active: curCacheChipMode === 'tokens',
          failed: Boolean((cacheChipMode?.error || inlineCacheHit?.error) && curCacheChipMode === 'tokens'),
          onClick: () => void chooseCacheMode('tokens'),
        },
        {
          label: t('cacheChipModeBoth'),
          attrs: { 'data-cache-chip-mode': 'both', 'data-inline-cache-hit-choice': 'true' },
          active: curCacheChipMode === 'both',
          failed: Boolean((cacheChipMode?.error || inlineCacheHit?.error) && curCacheChipMode === 'both'),
          onClick: () => void chooseCacheMode('both'),
        },
        {
          label: t('cacheChipModeHit'),
          attrs: { 'data-cache-chip-mode': 'hit' },
          active: curCacheChipMode === 'hit',
          failed: Boolean(cacheChipMode?.error && curCacheChipMode === 'hit'),
          onClick: () => void chooseCacheMode('hit'),
        },
      ])
    );
    const languageButton = el('button');
    languageButton.type = 'button';
    languageButton.id = 'host-settings-language-picker';
    languageButton.setAttribute('data-language-picker', 'true');
    addRow(secCore, t('dashboardLanguage'), languageButton);
    if (resolvePanelBaseUrl()) {
      addRow(
        secCore,
        t('sidebarDashboard'),
        segGroup(t('sidebarDashboard'), [
          {
            label: t('sidebarDashboardOn'),
            attrs: { 'data-sidebar-dashboard-choice': 'true' },
            active: sidebarDashboard?.enabled !== false,
            failed: Boolean(sidebarDashboard?.error && sidebarDashboard?.enabled !== false),
            onClick: () => void sidebarDashboard?.choose?.(true),
          },
          {
            label: t('sidebarDashboardOff'),
            attrs: { 'data-sidebar-dashboard-choice': 'false' },
            active: sidebarDashboard?.enabled === false,
            failed: Boolean(sidebarDashboard?.error && sidebarDashboard?.enabled === false),
            onClick: () => void sidebarDashboard?.choose?.(false),
          },
        ]),
        t('sidebarDashboardHint')
      );
    }

    // Section 2: Appearance & Bar Colors
    const secTheme = el('section', 'hs-section');
    const themeHead = el('div', 'hs-sec-head');
    themeHead.appendChild(el('span', '', t('settingsSectionTheme')));
    themeHead.appendChild(
      segGroup(t('settingsMode'), [
        {
          label: t('modeAuto'),
          attrs: { 'data-theme-mode-choice': 'auto' },
          active: (themeModePref?.value || 'auto') === 'auto',
          failed: Boolean(themeModePref?.error && themeModePref?.value === 'auto'),
          onClick: () => void themeModePref?.choose?.('auto'),
        },
        {
          label: t('modeLight'),
          attrs: { 'data-theme-mode-choice': 'light' },
          active: themeModePref?.value === 'light',
          failed: Boolean(themeModePref?.error && themeModePref?.value === 'light'),
          onClick: () => void themeModePref?.choose?.('light'),
        },
        {
          label: t('modeDark'),
          attrs: { 'data-theme-mode-choice': 'dark' },
          active: themeModePref?.value === 'dark',
          failed: Boolean(themeModePref?.error && themeModePref?.value === 'dark'),
          onClick: () => void themeModePref?.choose?.('dark'),
        },
      ])
    );
    secTheme.appendChild(themeHead);

    if (panelThemePref || panelWallpaperPref) {
      const wpBlock = el('div', 'hs-subblock');
      wpBlock.dataset.panelAppearanceSection = 'true';
      const wpHead = el('div', 'hs-row-label');
      wpHead.appendChild(el('span', 'hs-row-title', t('panelAppearance')));
      wpHead.appendChild(el('span', 'hs-row-hint', t('panelWallpaperHint')));
      wpBlock.appendChild(wpHead);

      if (panelThemePref) {
        const presetWrap = el('div', 'hs-pill-wrap');
        const presets = [
          ['host', 'panelThemeHost', '#2a2c2f', '#85a8ff'],
          ['tokyo-night', 'panelThemeTokyoNight', '#161822', '#7aa2f7'],
          ['catppuccin', 'panelThemeCatppuccin', '#1b1b2b', '#cba6f7'],
          ['nord', 'panelThemeNord', '#222731', '#88c0d0'],
          ['warm-paper', 'panelThemeWarmPaper', '#f5f0e6', '#b45309'],
          ['matcha', 'panelThemeMatcha', '#edf4ee', '#2b7a4b'],
        ];
        const curPanelTheme = panelThemePref.value || 'host';
        for (const [id, key, bg, ac] of presets) {
          const btn = el('button', 'hs-pill-btn');
          btn.type = 'button';
          btn.dataset.panelThemeChoice = id;
          btn.setAttribute('aria-pressed', String(curPanelTheme === id));
          const dot = el('i', 'hs-pill-dot');
          dot.style.background = `linear-gradient(135deg, ${bg} 50%, ${ac} 50%)`;
          btn.appendChild(dot);
          btn.appendChild(el('span', '', t(key)));
          btn.addEventListener('click', () => void panelThemePref.choose?.(id));
          presetWrap.appendChild(btn);
        }
        wpBlock.appendChild(presetWrap);
      }

      if (panelWallpaperPref) {
        const wp = panelWallpaperPref.value || { type: 'none', scrim: 68, blur: 4, cardOpacity: 82, rev: 0 };
        const wpWrap = el('div', 'hs-pill-wrap');
        const wpItems = [
          ['none', 'wallpaperNone', wp.type === 'none', () => void panelWallpaperPref.set?.({ type: 'none', rev: 0 })],
          ['aurora', 'wallpaperAurora', wp.type === 'preset' && wp.id === 'aurora', () => void panelWallpaperPref.set?.({ type: 'preset', id: 'aurora', rev: 0 })],
          ['dawn', 'wallpaperDawn', wp.type === 'preset' && wp.id === 'dawn', () => void panelWallpaperPref.set?.({ type: 'preset', id: 'dawn', rev: 0 })],
          ['nebula', 'wallpaperNebula', wp.type === 'preset' && wp.id === 'nebula', () => void panelWallpaperPref.set?.({ type: 'preset', id: 'nebula', rev: 0 })],
          ['paper-grain', 'wallpaperPaperGrain', wp.type === 'preset' && wp.id === 'paper-grain', () => void panelWallpaperPref.set?.({ type: 'preset', id: 'paper-grain', rev: 0 })],
        ];
        for (const [id, key, isAct, onClick] of wpItems) {
          const btn = el('button', 'hs-pill-btn', t(key));
          btn.type = 'button';
          btn.dataset.panelWallpaperChoice = id;
          btn.setAttribute('aria-pressed', String(isAct));
          btn.addEventListener('click', onClick);
          wpWrap.appendChild(btn);
        }
        if (wp.type === 'custom') {
          const curBtn = el('button', 'hs-pill-btn', t('wallpaperCustom'));
          curBtn.type = 'button';
          curBtn.dataset.panelWallpaperChoice = 'custom';
          curBtn.setAttribute('aria-pressed', 'true');
          wpWrap.appendChild(curBtn);
        }
        if (canShowDashboard()) {
          const openBtn = el('button', 'hs-btn', t('wallpaperUploadInPanel'));
          openBtn.type = 'button';
          openBtn.dataset.openPanelAppearance = 'true';
          openBtn.addEventListener('click', () => {
            activeTab = 'dashboard';
            renderPanel(true);
            try { dashFrameEl?.contentWindow?.postMessage?.({ type: 'ag-pulse-open-appearance' }, '*'); } catch {}
          });
          wpWrap.appendChild(openBtn);
        }
        wpBlock.appendChild(wpWrap);

        if (wp.type !== 'none') {
          const sliderGrid = el('div', 'hs-slider-grid');
          const addSlider = (field, labelKey, min, max, unit) => {
            const box = el('label', 'hs-slider-item');
            const sh = el('span', 'hs-slider-head');
            sh.appendChild(el('span', '', t(labelKey)));
            const valEl = el('strong', '', `${wp[field]}${unit}`);
            sh.appendChild(valEl);
            const inp = doc.createElement('input');
            inp.type = 'range';
            inp.min = String(min);
            inp.max = String(max);
            inp.value = String(wp[field]);
            inp.dataset.hostPanelWpSlider = field;
            inp.addEventListener('input', () => { valEl.textContent = `${inp.value}${unit}`; });
            inp.addEventListener('change', () => void panelWallpaperPref.set?.({ [field]: Number(inp.value) }));
            box.appendChild(sh);
            box.appendChild(inp);
            sliderGrid.appendChild(box);
          };
          addSlider('scrim', 'wallpaperScrim', 20, 92, '%');
          addSlider('blur', 'wallpaperBlur', 0, 18, 'px');
          addSlider('cardOpacity', 'wallpaperCardOpacity', 60, 95, '%');
          wpBlock.appendChild(sliderGrid);
        }
      }
      secTheme.appendChild(wpBlock);
    }

    const buildColorList = slots => {
      const list = el('div', 'hs-colors');
      for (const [slot, labelKey, fallbackHex] of slots) {
        const current = colors[slot] || null;
        const row = el('div', 'hs-color-row');
        row.dataset.barColorRow = slot;
        const ctrls = el('div', 'hs-color-ctrls');
        const defBtn = el('button', 'hs-color-def', t('barColorDefault'));
        defBtn.type = 'button';
        defBtn.dataset.barColorDefault = slot;
        defBtn.setAttribute('aria-pressed', String(!current));
        defBtn.addEventListener('click', () => void barColorsPref?.setColor?.(slot, null));
        ctrls.appendChild(defBtn);
        for (const hex of PRESET_SWATCHES) {
          const dot = el('button', 'hs-swatch');
          dot.type = 'button';
          dot.dataset.barColorSlot = slot;
          dot.dataset.barColorPreset = hex;
          dot.style.background = hex;
          dot.setAttribute('aria-label', `${t(labelKey)} ${hex}`);
          dot.setAttribute('aria-pressed', String(current === hex));
          dot.addEventListener('click', () => void barColorsPref?.setColor?.(slot, hex));
          ctrls.appendChild(dot);
        }
        const picker = el('input', 'hs-picker');
        picker.type = 'color';
        picker.dataset.barColorPicker = slot;
        picker.value = current || fallbackHex;
        picker.setAttribute('aria-label', `${t('barColorPick')} ${t(labelKey)}`);
        picker.title = t('barColorPick');
        picker.addEventListener('input', () => {
          panelThemeController?.setBarColors?.({ ...(barColorsPref?.colors || {}), [slot]: picker.value });
        });
        picker.addEventListener('change', () => void barColorsPref?.setColor?.(slot, picker.value));
        ctrls.appendChild(picker);
        row.appendChild(el('span', 'hs-color-label', t(labelKey)));
        row.appendChild(ctrls);
        list.appendChild(row);
      }
      return list;
    };

    const colorSlots = [
      ['speed', 'barColorSpeed', '#315fc4'],
      ['token', 'barColorToken', '#7c3aed'],
      ['quota', 'barColorQuota', '#0284c7'],
      ['context', 'barColorContext', '#315fc4'],
      ...(cacheHitTiers?.enabled ? [] : [['cacheHit', 'barColorCacheHit', '#315fc4']]),
    ];
    secTheme.appendChild(buildColorList(colorSlots));
    addRow(
      secTheme,
      t('cacheHitTiersLabel'),
      segGroup(t('cacheHitTiersLabel'), [
        {
          label: t('cacheHitTiersFixed'),
          attrs: { 'data-cache-hit-tiers-choice': 'false' },
          active: !cacheHitTiers?.enabled,
          failed: Boolean(cacheHitTiers?.error && !cacheHitTiers?.enabled),
          onClick: () => void cacheHitTiers?.choose?.(false),
        },
        {
          label: t('cacheHitTiersAuto'),
          attrs: { 'data-cache-hit-tiers-choice': 'true' },
          active: Boolean(cacheHitTiers?.enabled),
          failed: Boolean(cacheHitTiers?.error && cacheHitTiers?.enabled),
          onClick: () => void cacheHitTiers?.choose?.(true),
        },
      ]),
      cacheHitTiers?.enabled ? t('cacheHitTiersHint') : ''
    );
    if (cacheHitTiers?.enabled) {
      secTheme.appendChild(
        buildColorList([
          ['cacheHitHigh', 'barColorCacheHitHigh', '#16a34a'],
          ['cacheHitMid', 'barColorCacheHitMid', '#315fc4'],
          ['cacheHitLow', 'barColorCacheHitLow', '#d97706'],
          ['cacheHitCold', 'barColorCacheHitCold', '#64748b'],
        ])
      );
    }

    // Section 3: Status Bar Modules & Display
    const secBar = el('section', 'hs-section');
    secBar.appendChild(el('div', 'hs-sec-head', t('settingsSectionBar')));
    addRow(
      secBar,
      t('stripMode'),
      segGroup(t('stripMode'), [
        {
          label: t('stripFull'),
          attrs: { 'data-strip-mode-choice': 'full' },
          active: (stripMode?.mode || 'full') === 'full',
          failed: Boolean(stripMode?.error && stripMode?.mode === 'full'),
          onClick: () => void stripMode?.choose?.('full'),
        },
        {
          label: t('stripMinimal'),
          attrs: { 'data-strip-mode-choice': 'minimal' },
          active: stripMode?.mode === 'minimal',
          failed: Boolean(stripMode?.error && stripMode?.mode === 'minimal'),
          onClick: () => void stripMode?.choose?.('minimal'),
        },
      ])
    );
    addRow(
      secBar,
      t('barPlacement'),
      segGroup(t('barPlacement'), [
        {
          label: t('barPlacementInline'),
          attrs: { 'data-bar-placement-choice': 'inline' },
          active: (barPlacement?.placement || 'inline') === 'inline',
          failed: Boolean(barPlacement?.error && barPlacement?.placement === 'inline'),
          onClick: () => void barPlacement?.choose?.('inline'),
        },
        {
          label: t('barPlacementTopbar'),
          attrs: { 'data-bar-placement-choice': 'topbar' },
          active: barPlacement?.placement === 'topbar',
          failed: Boolean(barPlacement?.error && barPlacement?.placement === 'topbar'),
          onClick: () => void barPlacement?.choose?.('topbar'),
        },
        {
          label: t('barPlacementFooter'),
          attrs: { 'data-bar-placement-choice': 'footer' },
          active: barPlacement?.placement === 'footer',
          failed: Boolean(barPlacement?.error && barPlacement?.placement === 'footer'),
          onClick: () => void barPlacement?.choose?.('footer'),
        },
      ])
    );
    addRow(
      secBar,
      t('barVisualStyle'),
      segGroup(t('barVisualStyle'), [
        {
          label: t('barVisualStylePill'),
          attrs: { 'data-bar-visual-style-choice': 'pill' },
          active: (barVisualStyle?.style || 'pill') === 'pill',
          failed: Boolean(barVisualStyle?.error && barVisualStyle?.style === 'pill'),
          onClick: () => void barVisualStyle?.choose?.('pill'),
        },
        {
          label: t('barVisualStyleClassic'),
          attrs: { 'data-bar-visual-style-choice': 'classic' },
          active: barVisualStyle?.style === 'classic',
          failed: Boolean(barVisualStyle?.error && barVisualStyle?.style === 'classic'),
          onClick: () => void barVisualStyle?.choose?.('classic'),
        },
      ])
    );
    addRow(
      secBar,
      t('barGithub'),
      segGroup(t('barGithub'), [
        {
          label: t('barGithubOff'),
          attrs: { 'data-bar-github-choice': 'false' },
          active: barGithub?.enabled === false,
          failed: Boolean(barGithub?.error && barGithub?.enabled === false),
          onClick: () => void barGithub?.choose?.(false),
        },
        {
          label: t('barGithubOn'),
          attrs: { 'data-bar-github-choice': 'true' },
          active: barGithub?.enabled !== false,
          failed: Boolean(barGithub?.error && barGithub?.enabled !== false),
          onClick: () => void barGithub?.choose?.(true),
        },
      ])
    );
    addRow(
      secBar,
      t('turnFooter'),
      segGroup(t('turnFooter'), [
        {
          label: t('turnFooterOff'),
          attrs: { 'data-turn-footer-choice': 'false' },
          active: turnFooter?.enabled === false,
          failed: Boolean(turnFooter?.error && turnFooter?.enabled === false),
          onClick: () => void turnFooter?.choose?.(false),
        },
        {
          label: t('turnFooterOn'),
          attrs: { 'data-turn-footer-choice': 'true' },
          active: turnFooter?.enabled !== false,
          failed: Boolean(turnFooter?.error && turnFooter?.enabled !== false),
          onClick: () => void turnFooter?.choose?.(true),
        },
      ])
    );

    const chipsWrap = el('div', 'hs-chips');
    const visibleCount = order.filter(id => !hiddenSet.has(id)).length;
    order.forEach((id, idx) => {
      const isVis = !hiddenSet.has(id);
      const lastOne = isVis && visibleCount <= 1;
      const row = el('div', isVis ? 'hs-chip-row' : 'hs-chip-row is-hidden');
      row.dataset.barRow = id;
      row.draggable = true;
      const handle = el('span', 'hs-drag', '⋮⋮');
      handle.setAttribute('aria-hidden', 'true');
      const nameEl = el('span', 'hs-chip-name', t(CHIP_NAMES[id] || id));
      const moves = el('span', 'hs-moves');
      const up = el('button', 'hs-move-btn', '↑');
      up.type = 'button';
      up.dataset.barMove = '-1';
      up.dataset.barId = id;
      up.disabled = idx === 0;
      up.setAttribute('aria-label', t('barMoveUp'));
      up.addEventListener('click', () => moveChip(id, -1));
      const down = el('button', 'hs-move-btn', '↓');
      down.type = 'button';
      down.dataset.barMove = '1';
      down.dataset.barId = id;
      down.disabled = idx === order.length - 1;
      down.setAttribute('aria-label', t('barMoveDown'));
      down.addEventListener('click', () => moveChip(id, 1));
      moves.appendChild(up);
      moves.appendChild(down);
      const sw = el('button', 'hs-switch');
      sw.type = 'button';
      sw.dataset.barSwitch = id;
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(isVis));
      sw.setAttribute('aria-label', t(CHIP_NAMES[id] || id));
      if (lastOne) {
        sw.disabled = true;
        sw.title = t('barKeepOneHint');
      }
      sw.addEventListener('click', () => toggleChipVisible(id));
      row.appendChild(handle);
      row.appendChild(nameEl);
      row.appendChild(moves);
      row.appendChild(sw);
      row.addEventListener('dragstart', e => {
        draggingChipId = id;
        row.classList?.add?.('is-dragging');
        try { e.dataTransfer?.setData('text/plain', id); } catch {}
      });
      row.addEventListener('dragend', () => {
        draggingChipId = null;
        for (const r of panelRootEl?.querySelectorAll?.('.hs-chip-row') || []) {
          r.classList?.remove?.('is-dragging', 'is-drag-over');
        }
      });
      row.addEventListener('dragover', e => {
        if (!draggingChipId || draggingChipId === id) return;
        e.preventDefault();
        row.classList?.add?.('is-drag-over');
      });
      row.addEventListener('dragleave', () => row.classList?.remove?.('is-drag-over'));
      row.addEventListener('drop', e => {
        e.preventDefault();
        row.classList?.remove?.('is-drag-over');
        if (draggingChipId) reorderChips(draggingChipId, id);
      });
      chipsWrap.appendChild(row);
    });
    secBar.appendChild(chipsWrap);

    addRow(
      secBar,
      t('barContextChipMode'),
      segGroup(t('barContextChipMode'), [
        {
          label: t('barContextModeRounds'),
          attrs: { 'data-ctx-chip-mode': 'rounds' },
          active: ctxMode === 'rounds',
          onClick: () => void barPrefs?.update?.({ contextChipMode: 'rounds' }),
        },
        {
          label: t('barContextModeLabel'),
          attrs: { 'data-ctx-chip-mode': 'label' },
          active: ctxMode === 'label',
          onClick: () => void barPrefs?.update?.({ contextChipMode: 'label' }),
        },
        {
          label: t('barContextModeCompact'),
          attrs: { 'data-ctx-chip-mode': 'compact' },
          active: ctxMode === 'compact',
          onClick: () => void barPrefs?.update?.({ contextChipMode: 'compact' }),
        },
      ])
    );
    addRow(
      secBar,
      t('quotaDisplay'),
      segGroup(t('quotaDisplay'), [
        {
          label: t('quotaDisplayBoth'),
          attrs: { 'data-quota-display-choice': 'both' },
          active: (quotaDisplay?.value || 'both') === 'both',
          failed: Boolean(quotaDisplay?.error && quotaDisplay?.value === 'both'),
          onClick: () => void quotaDisplay?.choose?.('both'),
        },
        {
          label: t('quotaDisplayAuto'),
          attrs: { 'data-quota-display-choice': 'auto' },
          active: quotaDisplay?.value === 'auto',
          failed: Boolean(quotaDisplay?.error && quotaDisplay?.value === 'auto'),
          onClick: () => void quotaDisplay?.choose?.('auto'),
        },
        {
          label: t('quotaDisplayCompact'),
          attrs: { 'data-quota-display-choice': 'compact' },
          active: quotaDisplay?.value === 'compact',
          failed: Boolean(quotaDisplay?.error && quotaDisplay?.value === 'compact'),
          onClick: () => void quotaDisplay?.choose?.('compact'),
        },
        {
          label: t('quotaDisplayWeekly'),
          attrs: { 'data-quota-display-choice': 'weekly' },
          active: quotaDisplay?.value === 'weekly',
          failed: Boolean(quotaDisplay?.error && quotaDisplay?.value === 'weekly'),
          onClick: () => void quotaDisplay?.choose?.('weekly'),
        },
      ])
    );
    addRow(
      secBar,
      t('quotaFetch'),
      segGroup(t('quotaFetch'), [
        {
          label: t('quotaFetchOff'),
          attrs: { 'data-quota-fetch-choice': 'false' },
          active: quotaFetch?.enabled === false,
          failed: Boolean(quotaFetch?.error && quotaFetch?.enabled === false),
          onClick: () => void quotaFetch?.choose?.(false),
        },
        {
          label: t('quotaFetchOn'),
          attrs: { 'data-quota-fetch-choice': 'true' },
          active: quotaFetch?.enabled !== false,
          failed: Boolean(quotaFetch?.error && quotaFetch?.enabled !== false),
          onClick: () => void quotaFetch?.choose?.(true),
        },
      ]),
      t('quotaFetchHint')
    );
    addRow(
      secBar,
      t('liveSessionsToggle'),
      segGroup(t('liveSessionsToggle'), [
        {
          label: t('liveSessionsOff'),
          attrs: { 'data-live-sessions-choice': 'false' },
          active: liveSessions?.enabled === false,
          failed: Boolean(liveSessions?.error && liveSessions?.enabled === false),
          onClick: () => void liveSessions?.choose?.(false),
        },
        {
          label: t('liveSessionsOn'),
          attrs: { 'data-live-sessions-choice': 'true' },
          active: liveSessions?.enabled !== false,
          failed: Boolean(liveSessions?.error && liveSessions?.enabled !== false),
          onClick: () => void liveSessions?.choose?.(true),
        },
      ])
    );
    addRow(
      secBar,
      t('quotaForecastToggle'),
      segGroup(t('quotaForecastToggle'), [
        {
          label: t('quotaForecastOff'),
          attrs: { 'data-quota-forecast-choice': 'false' },
          active: quotaForecast?.enabled !== true,
          failed: Boolean(quotaForecast?.error && quotaForecast?.enabled !== true),
          onClick: () => void quotaForecast?.choose?.(false),
        },
        {
          label: t('quotaForecastOn'),
          attrs: { 'data-quota-forecast-choice': 'true' },
          active: quotaForecast?.enabled === true,
          failed: Boolean(quotaForecast?.error && quotaForecast?.enabled === true),
          onClick: () => void quotaForecast?.choose?.(true),
        },
      ])
    );
    addRow(
      secBar,
      t('handoffToggle'),
      segGroup(t('handoffToggle'), [
        {
          label: t('handoffOff'),
          attrs: { 'data-handoff-choice': 'false' },
          active: handoff?.enabled !== true,
          failed: Boolean(handoff?.error && handoff?.enabled !== true),
          onClick: () => void handoff?.choose?.(false),
        },
        {
          label: t('handoffOn'),
          attrs: { 'data-handoff-choice': 'true' },
          active: handoff?.enabled === true,
          failed: Boolean(handoff?.error && handoff?.enabled === true),
          onClick: () => void handoff?.choose?.(true),
        },
      ]),
      t('handoffHint'),
      'handoff'
    );
    addRow(
      secBar,
      t('handoffSkillToggle'),
      segGroup(t('handoffSkillToggle'), [
        {
          label: t('handoffSkillOff'),
          attrs: { 'data-handoff-skill-choice': 'false' },
          active: handoffSkill?.enabled !== true,
          failed: Boolean(handoffSkill?.error && handoffSkill?.enabled !== true),
          onClick: () => void handoffSkill?.choose?.(false),
        },
        {
          label: t('handoffSkillOn'),
          attrs: { 'data-handoff-skill-choice': 'true' },
          active: handoffSkill?.enabled === true,
          failed: Boolean(handoffSkill?.error && handoffSkill?.enabled === true),
          onClick: () => void handoffSkill?.choose?.(true),
        },
      ]),
      t('handoffSkillHint'),
      'handoffSkill'
    );
    addRow(
      secBar,
      t('speedStyle'),
      segGroup(t('speedStyle'), [
        {
          label: t('styleMinimal'),
          attrs: { 'data-speed-style-choice': 'minimal' },
          active: (speedStyle?.style || 'minimal') === 'minimal',
          failed: Boolean(speedStyle?.error && speedStyle?.style === 'minimal'),
          onClick: () => void speedStyle?.choose?.('minimal'),
        },
        {
          label: t('styleBolt'),
          attrs: { 'data-speed-style-choice': 'bolt' },
          active: speedStyle?.style === 'bolt',
          failed: Boolean(speedStyle?.error && speedStyle?.style === 'bolt'),
          onClick: () => void speedStyle?.choose?.('bolt'),
        },
      ])
    );

    const footnote = el('p', 'hs-footnote', err);
    footnote.id = 'host-settings-save-note';
    const sections = [
      head,
      ...(typeof accounts === 'function' ? [buildAccountsSection()] : []),
      secCore,
      secTheme,
      secBar,
      footnote,
    ];
    const activeInputEl = panelShadow?.activeElement || doc?.activeElement || null;
    const focusedAccountInputAttr = activeInputEl?.getAttribute?.('data-account-login-input') === 'true'
      ? 'data-account-login-input'
      : (activeInputEl?.getAttribute?.('data-account-import-path') === 'true' ? 'data-account-import-path' : '');
    const selStart = focusedAccountInputAttr && typeof activeInputEl?.selectionStart === 'number' ? activeInputEl.selectionStart : null;
    const selEnd = focusedAccountInputAttr && typeof activeInputEl?.selectionEnd === 'number' ? activeInputEl.selectionEnd : null;
    const restoreLanguageFocus = activeInputEl?.id === 'host-settings-language-picker' || languagePicker?.isOpen();
    languagePicker?.dispose();
    if (typeof panelRootEl.replaceChildren === 'function') {
      panelRootEl.replaceChildren(...sections);
    } else {
      while (panelRootEl.firstChild) panelRootEl.removeChild(panelRootEl.firstChild);
      for (const child of sections) panelRootEl.appendChild(child);
    }
    languagePicker = language.mountLanguagePicker({ button: languageButton, parent: panelShadow || panelHost, choose: next => preferences.choose(next), getBounds: () => panelHost.getBoundingClientRect() });
    languageButton.setAttribute('aria-label', t('dashboardLanguage'));
    languageButton.title = preferences?.error ? t('languageSaveFailed') : t('dashboardLanguage');
    if (preferences?.error) languageButton.setAttribute('data-save-failed', 'true');
    if (restoreLanguageFocus && active && effectiveTab === 'settings') languageButton.focus({ preventScroll: true });
    if (focusedAccountInputAttr) {
      const nextInput = panelRootEl.querySelector?.(`[${focusedAccountInputAttr}="true"]`);
      if (nextInput && !nextInput.disabled) {
        try {
          nextInput.focus?.();
          if (selStart !== null && selEnd !== null) nextInput.setSelectionRange?.(selStart, selEnd);
        } catch {}
      }
    }
    if (preserveScroll) {
      if (settingsScrollEl && prevScrollTop > 0) settingsScrollEl.scrollTop = prevScrollTop;
      if (mountedContentPane && prevPaneScrollTop > 0) mountedContentPane.scrollTop = prevPaneScrollTop;
    }
  }

  function deactivate() {
    languagePicker?.close(false);
    clearAccountPoll();
    active = false;
    activeLocationPath = '';
    pendingInspectCid = '';
    pendingInspectMsg = null;
    if (mountedSidebar) {
      if (mountedSidebar.dataset) delete mountedSidebar.dataset.agPulseNavActive;
      mountedSidebar.removeAttribute('data-ag-pulse-nav-active');
    }
    if (navBtn) {
      if (navBtn.dataset) delete navBtn.dataset.active;
      navBtn.removeAttribute('data-active');
      navBtn.removeAttribute('aria-current');
    }
    if (mountedContentPane) {
      if (mountedContentPane.dataset) delete mountedContentPane.dataset.agPulseSettingsActive;
      mountedContentPane.removeAttribute('data-ag-pulse-settings-active');
    }
    if (panelHost) panelHost.hidden = true;
  }

  function activate() {
    if (disposed || !mountedSidebar || !mountedSidebar.isConnected) return;
    mountedContentPane = findContentPane(mountedSidebar);
    if (!mountedContentPane || !ensurePanelHost()) return;
    if (!active) activeTab = canShowDashboard() ? 'dashboard' : 'settings';
    active = true;
    activeLocationPath = readLocationPath();
    if (mountedSidebar.dataset) mountedSidebar.dataset.agPulseNavActive = 'true';
    mountedSidebar.setAttribute('data-ag-pulse-nav-active', 'true');
    if (navBtn) {
      if (navBtn.dataset) navBtn.dataset.active = 'true';
      navBtn.setAttribute('data-active', 'true');
      navBtn.setAttribute('aria-current', 'page');
    }
    if (mountedContentPane.dataset) mountedContentPane.dataset.agPulseSettingsActive = 'true';
    mountedContentPane.setAttribute('data-ag-pulse-settings-active', 'true');
    if (panelHost) panelHost.hidden = false;
    if (isAccountSwitcherEnabled() && typeof accounts === 'function' && accountState.loaded && !accountState.busy && !accountState.data?.activeLogin) {
      void loadAccounts({ silent: true });
    }
    renderPanel(true);
  }

  function teardownSidebar() {
    if (mountedSidebar && sidebarClickHandler) {
      mountedSidebar.removeEventListener('click', sidebarClickHandler, true);
    }
    if (typeof win?.removeEventListener === 'function') {
      if (windowPopstateHandler) win.removeEventListener('popstate', windowPopstateHandler);
      if (windowKeydownHandler) win.removeEventListener('keydown', windowKeydownHandler);
    }
    sidebarClickHandler = null;
    windowPopstateHandler = null;
    windowKeydownHandler = null;
    deactivate();
    languagePicker?.dispose();
    languagePicker = null;
    if (panelThemeController) {
      panelThemeController.dispose?.();
      panelThemeController = null;
    }
    navBtn?.remove?.();
    panelHost?.remove?.();
    navBtn = null;
    navLabelEl = null;
    panelHost = null;
    panelShadow = null;
    panelStyleEl = null;
    workspaceBarEl = null;
    dashWrapEl = null;
    dashFrameEl = null;
    dashFrameSrc = '';
    dashFrameBaseKey = '';
    dashFrameLoaded = false;
    pendingInspectCid = '';
    pendingInspectMsg = null;
    settingsScrollEl = null;
    panelRootEl = null;
    mountedSidebar = null;
    mountedNavContainer = null;
    mountedCustomizations = null;
    mountedContentPane = null;
    lastSig = '';
    lastPanelBaseKey = '';
  }

  function isExternalNavEntry(node) {
    if (!node || node === navBtn || node.nodeType !== 1) return false;
    return Boolean(
      node.hasAttribute?.('data-agy-powertools-root') ||
      node.hasAttribute?.('data-agy-ext-root')
    );
  }

  function insertNavBtn(navContainer, anchor) {
    if (!navContainer || !navBtn) return;
    const target = findDirectChild(navContainer, anchor);
    if (target && target.parentElement === navContainer) {
      if (navBtn.parentElement === navContainer) {
        // Already mounted after anchor: never displace sibling plugin entries (e.g. agy-powertools).
        for (let cur = target.nextSibling; cur; cur = cur.nextSibling) {
          if (cur === navBtn) return;
        }
      }
      let cursor = target.nextSibling;
      while (cursor && isExternalNavEntry(cursor)) {
        cursor = cursor.nextSibling;
      }
      navContainer.insertBefore(navBtn, cursor || null);
      return;
    }
    if (navBtn.parentElement !== navContainer) {
      navContainer.appendChild(navBtn);
    }
  }

  function syncActiveContentPane(sidebar) {
    if (!active) return;
    const pane = findContentPane(sidebar);
    if (pane && pane !== mountedContentPane) {
      const preserveScroll = Boolean(settingsScrollEl && !settingsScrollEl.hidden);
      const prevScrollTop = preserveScroll ? Number(settingsScrollEl.scrollTop) || 0 : 0;
      mountedContentPane = pane;
      ensurePanelHost();
      pane.setAttribute('data-ag-pulse-settings-active', 'true');
      renderPanel(true);
      if (preserveScroll && settingsScrollEl && !settingsScrollEl.hidden && prevScrollTop > 0) {
        settingsScrollEl.scrollTop = prevScrollTop;
      }
      return;
    }
    if (panelBaseKey(resolvePanelBaseUrl()) !== lastPanelBaseKey) {
      renderPanel();
    }
  }

  function scan() {
    if (disposed || !doc) return;
    ensureGlobalStyle();
    if (active && activeLocationPath) {
      const nextPath = readLocationPath();
      if (nextPath && nextPath !== activeLocationPath) deactivate();
    }
    if (mountedSidebar && !mountedSidebar.isConnected) {
      teardownSidebar();
    }
    if (
      mountedSidebar &&
      mountedSidebar.isConnected &&
      mountedNavContainer &&
      mountedNavContainer.isConnected &&
      !isHorizontalWrapper(mountedNavContainer) &&
      navBtn &&
      navBtn.parentElement === mountedNavContainer
    ) {
      const nextCustomizations = mountedCustomizations?.isConnected && findDirectChild(mountedNavContainer, mountedCustomizations)
        ? mountedCustomizations
        : (mountedNavContainer.querySelector?.('a[href="/customizations"]') || mountedNavContainer.querySelector?.('[href="/customizations"]') || null);
      mountedCustomizations = nextCustomizations;
      insertNavBtn(mountedNavContainer, nextCustomizations);
      syncActiveContentPane(mountedSidebar);
      pushHostPreferencesToPanels();
      return;
    }
    const { customizations, anchor, navContainer } = findNavContainer();
    const sidebar = navContainer ? findSidebarRoot(navContainer) : null;
    if (!sidebar || !navContainer) {
      if (mountedSidebar) teardownSidebar();
      return;
    }
    if (
      mountedSidebar === sidebar &&
      mountedNavContainer === navContainer &&
      navContainer.querySelector?.(`[data-testid="${NAV_TEST_ID}"]`)
    ) {
      mountedCustomizations = customizations || null;
      insertNavBtn(navContainer, anchor || customizations);
      syncActiveContentPane(sidebar);
      pushHostPreferencesToPanels();
      return;
    }
    if (mountedSidebar && (mountedSidebar !== sidebar || mountedNavContainer !== navContainer)) {
      teardownSidebar();
    }
    if (navContainer.querySelector?.(`[data-testid="${NAV_TEST_ID}"]`)) return;

    mountedSidebar = sidebar;
    mountedNavContainer = navContainer;
    mountedCustomizations = customizations || null;
    mountedContentPane = findContentPane(sidebar);

    navBtn = doc.createElement('button');
    navBtn.type = 'button';
    navBtn.className = 'ag-pulse-sidebar-nav-item';
    navBtn.setAttribute('data-testid', NAV_TEST_ID);
    navBtn.setAttribute('data-ag-pulse-settings-nav', 'true');
    navBtn.setAttribute('data-ag-i18n-ignore', 'true');
    navBtn.setAttribute('translate', 'no');
    navBtn.appendChild(buildPulseIcon());
    navLabelEl = el('span', 'ag-pulse-sidebar-nav-label', navLabelText());
    navBtn.appendChild(navLabelEl);
    if (version) {
      navBtn.appendChild(el('span', 'ag-pulse-sidebar-nav-ver', `v${version}`));
    }
    navBtn.addEventListener('click', event => {
      event?.stopPropagation?.();
      pendingInspectCid = '';
      const hostCid = currentHostConversationId();
      if (dashFrameSrc) {
        pendingInspectMsg = { conversationId: null, hostConversationId: hostCid, title: '', focusCard: null };
      }
      activate();
      flushPendingInspectMessage();
    });

    insertNavBtn(navContainer, anchor || customizations);

    sidebarClickHandler = event => {
      if (!active) return;
      const kind = findNavClickKind(event?.target, sidebar);
      if (kind === 'native') deactivate();
    };
    sidebar.addEventListener('click', sidebarClickHandler, true);

    if (typeof win?.addEventListener === 'function') {
      windowPopstateHandler = () => {
        if (active) deactivate();
      };
      windowKeydownHandler = event => {
        if (!active || event?.key !== 'Escape') return;
        const shadowActive = panelShadow?.activeElement || null;
        const activeTag = String(shadowActive?.tagName || '').toUpperCase();
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
          shadowActive.blur?.();
          return;
        }
        if (accountState.confirmRemoveId) {
          accountState.confirmRemoveId = '';
          renderPanel();
          return;
        }
        if (accountState.showImportPanel) {
          accountState.showImportPanel = false;
          renderPanel();
          return;
        }
        if (accountState.showFallbackGuide) {
          accountState.showFallbackGuide = false;
          renderPanel();
          return;
        }
        if (accountState.data?.activeLogin) return;
        deactivate();
      };
      win.addEventListener('popstate', windowPopstateHandler);
      win.addEventListener('keydown', windowKeydownHandler);
    }
    pushHostPreferencesToPanels();
  }

  const panelBridgeMessageHandler = event => {
    if (disposed || !isTrustedPanelWindow(event?.source)) return;
    const payload = event?.data;
    if (!payload || typeof payload !== 'object') return;
    if (payload.type === 'ag-pulse-navigate-conversation') {
      if (!dashFrameEl || event.source !== dashFrameEl.contentWindow) return;
      const rawCid = typeof payload.conversationId === 'string' ? payload.conversationId.trim().toLowerCase() : '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawCid)) return;
      if (typeof onNavigateConversation === 'function') {
        onNavigateConversation(rawCid);
      }
      return;
    }
    if (payload.type === 'ag-pulse-panel-ready') {
      pushHostPreferencesToPanels({ targetWin: event.source, force: true });
      return;
    }
    if (payload.type === 'ag-pulse-preferences-updated') {
      const patch = extractBridgeablePreferences(payload.patch);
      if (!Object.keys(patch).length) return;
      activePreferenceSender = event.source;
      try {
        if (typeof onPanelPreferences === 'function') {
          onPanelPreferences(patch);
        }
      } finally {
        activePreferenceSender = null;
      }
      pushHostPreferencesToPanels({ excludeWin: event.source });
    }
  };

  if (typeof win?.addEventListener === 'function') {
    win.addEventListener('message', panelBridgeMessageHandler);
  }

  const scheduleScan = () => {
    if (disposed) return;
    if (typeof win?.requestAnimationFrame !== 'function') {
      scan();
      return;
    }
    if (scanFrame !== null) return;
    scanFrame = win.requestAnimationFrame(() => {
      scanFrame = null;
      scan();
    });
  };

  const rootTarget = doc?.documentElement || doc?.body;
  if (typeof MO === 'function' && rootTarget) {
    observer = new MO(() => scheduleScan());
    observer.observe(rootTarget, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  }
  scan();

  return {
    isActive() {
      return active;
    },
    deactivate() {
      deactivate();
    },
    openDashboardForConversation(cid, options = {}) {
      if (disposed || !cid || !canShowDashboard()) return false;
      const normalized = String(cid).trim().toLowerCase();
      pendingInspectCid = normalized;
      pendingInspectMsg = {
        conversationId: normalized,
        hostConversationId: currentHostConversationId(),
        title: typeof options?.title === 'string' ? options.title : '',
        focusCard: options?.focusCard === 'context' ? 'context' : 'cache',
      };
      activeTab = 'dashboard';
      activate();
      flushPendingInspectMessage();
      return active;
    },
    sync() {
      if (disposed) return;
      if (!isAccountSwitcherEnabled() && hasAccountSwitcherUiState()) {
        resetAccountSwitcherUiState();
      }
      const nextNavLabel = navLabelText();
      if (navLabelEl && navLabelEl.textContent !== nextNavLabel) navLabelEl.textContent = nextNavLabel;
      panelThemeController?.setThemeMode?.(themeModePref?.value || 'auto');
      panelThemeController?.setBarColors?.(barColorsPref?.colors || {});
      if (active) renderPanel();
      pushHostPreferencesToPanels();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof win?.removeEventListener === 'function') {
        win.removeEventListener('message', panelBridgeMessageHandler);
      }
      clearAccountPoll();
      if (scanFrame !== null) {
        win?.cancelAnimationFrame?.(scanFrame);
        scanFrame = null;
      }
      observer?.disconnect?.();
      observer = null;
      teardownSidebar();
      doc?.getElementById?.(STYLE_ID)?.remove?.();
    },
  };
};
