import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const createHostSettings = require('../../../compat/host-settings.cjs');
const createDashboardI18n = require('../../../compat/i18n.cjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function createMinimalDom() {
  const observers = new Set();
  const emitMutation = record => {
    for (const obs of observers) {
      if (!obs.target) continue;
      if (obs.options.subtree ? obs.target.contains(record.target) : obs.target === record.target) {
        obs.callback([record], obs);
      }
    }
  };

  function matchAttr(el, sel) {
    const m = sel.match(/^([a-zA-Z]+)?\[([^\]=]+)(?:="([^"]*)")?\]$/);
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const val = el.getAttribute(m[2]);
    return m[3] === undefined ? val !== null : val === m[3];
  }

  class El {
    constructor(tagName) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.parentElement = null;
      this.parentNode = null;
      this.childNodes = [];
      this.attributes = new Map();
      this.dataset = {};
      this.listeners = new Map();
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.classList = {
        add: c => {
          const set = new Set((this.className || '').split(/\s+/).filter(Boolean));
          set.add(c);
          this.className = [...set].join(' ');
        },
        remove: c => {
          const set = new Set((this.className || '').split(/\s+/).filter(Boolean));
          set.delete(c);
          this.className = [...set].join(' ');
        },
      };
    }
    get ownerDocument() { return doc; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }; }
    matches(selector) { return selector === ':popover-open' ? Boolean(this.popoverOpen) : matchAttr(this, selector); }
    showPopover() { this.popoverOpen = true; }
    hidePopover() { this.popoverOpen = false; }
    focus() { doc.activeElement = this; }
    scrollIntoView() {}
    append(...nodes) { for (const node of nodes) this.appendChild(node); }
    get isConnected() {
      for (let cur = this; cur; cur = cur.parentNode) if (cur === doc.documentElement) return true;
      return false;
    }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get id() { return this.getAttribute('id') || ''; }
    set id(v) { this.setAttribute('id', v); }
    get className() { return this.getAttribute('class') || ''; }
    set className(v) { this.setAttribute('class', v); }
    contains(other) {
      for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
      return false;
    }
    hasAttribute(name) { return this.attributes.has(name); }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = String(val);
      }
    }
    removeAttribute(name) { this.attributes.delete(name); }
    appendChild(node) {
      if (node.parentNode) node.remove();
      node.parentNode = this;
      node.parentElement = this;
      this.childNodes.push(node);
      emitMutation({ type: 'childList', target: this, addedNodes: [node] });
      return node;
    }
    insertBefore(node, ref) {
      if (!ref) return this.appendChild(node);
      if (node.parentNode) node.remove();
      const idx = this.childNodes.indexOf(ref);
      node.parentNode = this;
      node.parentElement = this;
      this.childNodes.splice(idx < 0 ? this.childNodes.length : idx, 0, node);
      emitMutation({ type: 'childList', target: this, addedNodes: [node] });
      return node;
    }
    removeChild(node) {
      const idx = this.childNodes.indexOf(node);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        node.parentNode = null;
        node.parentElement = null;
      }
      return node;
    }
    remove() { this.parentNode?.removeChild(this); }
    replaceChildren(...nodes) {
      for (const child of [...this.childNodes]) this.removeChild(child);
      for (const n of nodes) this.appendChild(n);
    }
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!this.listeners.has(key)) this.listeners.set(key, []);
      this.listeners.get(key).push(fn);
    }
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      const list = this.listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      const ev = typeof event === 'string' ? { type: event, target: this } : { target: this, ...event };
      for (const fn of [...(this.listeners.get(`${ev.type}:false`) || [])]) fn(ev);
    }
    click() {
      const path = [];
      for (let cur = this; cur; cur = cur.parentElement) path.unshift(cur);
      let stopped = false;
      const event = { target: this, stopPropagation() { stopped = true; } };
      for (const el of path) {
        for (const fn of [...(el.listeners.get('click:true') || [])]) fn(event);
        if (stopped) return;
      }
      for (const el of [...path].reverse()) {
        for (const fn of [...(el.listeners.get('click:false') || [])]) fn(event);
        if (stopped) return;
      }
    }
    querySelector(sel) {
      for (const child of this.children) {
        if (matchAttr(child, sel) || (sel.startsWith('.') && (child.className || '').split(/\s+/).includes(sel.slice(1)))) return child;
        const found = child.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      for (const child of this.children) {
        if (matchAttr(child, sel) || (sel.startsWith('.') && (child.className || '').split(/\s+/).includes(sel.slice(1)))) out.push(child);
        out.push(...child.querySelectorAll(sel));
      }
      return out;
    }
  }

  class MO {
    constructor(callback) { this.callback = callback; this.target = null; this.options = {}; }
    observe(target, options = {}) { this.target = target; this.options = options; observers.add(this); }
    disconnect() { observers.delete(this); this.target = null; }
  }

  const root = new El('html');
  const head = new El('head');
  const body = new El('body');
  root.appendChild(head);
  root.appendChild(body);

  const doc = {
    documentElement: root,
    head,
    body,
    createElement: tag => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: id => root.querySelector(`[id="${id}"]`),
    querySelector: sel => root.querySelector(sel),
    addEventListener: (...args) => root.addEventListener(...args),
    removeEventListener: (...args) => root.removeEventListener(...args),
  };
  const windowEvents = new El('window');
  const win = {
    top: null, innerWidth: 1024, innerHeight: 768,
    addEventListener: (...args) => windowEvents.addEventListener(...args),
    removeEventListener: (...args) => windowEvents.removeEventListener(...args),
  };
  doc.defaultView = win;

  return { doc, win, MO, El };
}

function mountSettingsFixture(t, options = {}) {
  const dom = createMinimalDom();
  const { doc, win, MO, El } = dom;
  win.top = win;
  const shell = new El('div'), nav = new El('nav'), content = new El('div');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('data-testid', 'sidebar-navigation-items');
  const nativeLink = new El('a');
  nativeLink.setAttribute('href', '/customizations');
  nav.append(nativeLink);
  shell.append(nav, content);
  doc.body.append(shell);
  const ctrls = makeControllers();
  const hs = createHostSettings({ ...ctrls, ...options, document: doc, window: win, MutationObserver: MO });
  t.after(() => { hs.dispose(); ctrls.dispose(); });
  nav.querySelector('[data-ag-pulse-settings-nav="true"]').click();
  const panel = content.querySelector('[data-ag-pulse-settings-panel="true"]');
  return { ...dom, ctrls, hs, panel, nativeLink };
}

function makeControllers() {
  const language = createDashboardI18n('zh-CN');
  const write = async input => ({ ...input, revision: 1 });
  const preferences = language.connectPreferences({ read: async () => ({ language: 'zh-CN' }), write, cache: () => {} });
  const barPrefs = language.connectBarPreferences({ write });
  const barColorsPref = language.connectBarColors({ write });
  const themeModePref = language.connectThemeMode({ write });
  const cacheHitTone = language.connectCacheHitTone({ write });
  const cacheHitTiers = language.connectCacheHitTiers({ write });
  const inlineCacheHit = language.connectInlineCacheHit({ write });
  const cacheChipMode = language.connectCacheChipMode({ write });
  const quotaDisplay = language.connectQuotaDisplay({ write });
  const speedStyle = language.connectSpeedStyle({ write });
  const hostUiLocalization = language.connectHostUiLocalization({ write });
  const stripMode = language.connectStripMode({ write });
  const barPlacement = language.connectBarPlacement({ write });
  const barVisualStyle = language.connectBarVisualStyle({ write });
  const turnFooter = language.connectTurnFooter({ write });
  const sidebarDashboard = language.connectSidebarDashboard({ write });
  const quotaFetch = language.connectQuotaFetch({ write });
  return {
    language,
    preferences,
    barPrefs,
    barColorsPref,
    themeModePref,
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
    turnFooter,
    sidebarDashboard,
    quotaFetch,
    dispose() {
      preferences.dispose();
      barPrefs.dispose();
      barColorsPref.dispose();
      themeModePref.dispose();
      cacheHitTone.dispose();
      cacheHitTiers.dispose();
      inlineCacheHit.dispose();
      cacheChipMode.dispose();
      quotaDisplay.dispose();
      speedStyle.dispose();
      hostUiLocalization.dispose();
      stripMode.dispose();
      barPlacement.dispose();
      barVisualStyle.dispose();
      turnFooter.dispose();
      sidebarDashboard.dispose();
      quotaFetch.dispose();
    },
  };
}

test('host-settings injects into main sidebar directly after Customizations, switches cleanly without disturbing React nodes, and disposes', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const shell = new El('div');
  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navNewChat = new El('button');
  navNewChat.textContent = 'New Conversation';
  const navAutomations = new El('a');
  navAutomations.setAttribute('href', '/automations');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navNewChat);
  navItems.appendChild(navAutomations);
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);

  const convRow = new El('button');
  convRow.setAttribute('data-testid', 'conversation-row-sidebar');
  sidebar.appendChild(convRow);

  const contentPane = new El('div');
  const nativeBody = new El('div');
  nativeBody.setAttribute('data-testid', 'native-workspace-body');
  contentPane.appendChild(nativeBody);

  shell.appendChild(sidebar);
  shell.appendChild(contentPane);
  doc.body.appendChild(shell);

  const hs = createHostSettings({
    ...ctrls,
    version: '1.0.3',
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  assert.ok(doc.getElementById('ag-pulse-host-settings-style'));
  const navBtn = navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  assert.ok(navBtn, 'nav item should be injected into sidebar-navigation-items');
  assert.equal(navBtn.getAttribute('data-ag-i18n-ignore'), 'true');
  assert.equal(navBtn.getAttribute('data-ag-pulse-settings-nav'), 'true');

  const navOrder = navItems.children.map(el => el.getAttribute('href') || el.getAttribute('data-testid') || el.textContent);
  assert.deepEqual(navOrder, [
    'New Conversation',
    '/automations',
    '/customizations',
    'sidebar-nav-item-antigravity-pulse',
  ]);

  // Activate our settings page
  navBtn.click();
  assert.equal(navBtn.getAttribute('data-active'), 'true');
  assert.equal(sidebar.getAttribute('data-ag-pulse-nav-active'), 'true');
  assert.equal(contentPane.getAttribute('data-ag-pulse-settings-active'), 'true');
  const panelHost = contentPane.querySelector('[data-ag-pulse-settings-panel="true"]');
  assert.ok(panelHost);
  assert.equal(panelHost.hidden, false);
  const boltBtn = panelHost.querySelector('[data-speed-style-choice="bolt"]');
  assert.ok(boltBtn, 'host-settings should expose bolt speed style choice');
  boltBtn.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(ctrls.speedStyle.style, 'bolt');
  assert.equal(nativeBody.parentElement, contentPane, 'native React child must remain mounted');

  // Switch back via Customizations link
  navCustomizations.click();
  assert.equal(navBtn.getAttribute('data-active'), null);
  assert.equal(sidebar.getAttribute('data-ag-pulse-nav-active'), null);
  assert.equal(contentPane.getAttribute('data-ag-pulse-settings-active'), null);
  assert.equal(panelHost.hidden, true);
  assert.equal(nativeBody.parentElement, contentPane);

  // Re-open and switch back via conversation row
  navBtn.click();
  assert.equal(panelHost.hidden, false);
  convRow.click();
  assert.equal(panelHost.hidden, true);
  assert.equal(navBtn.getAttribute('data-active'), null);

  // Fallback when only sidebar-navigation-items exists without Customizations link yet
  shell.remove();
  const shell2 = new El('div');
  const navItems2 = new El('div');
  navItems2.setAttribute('data-testid', 'sidebar-navigation-items');
  const content2 = new El('div');
  content2.appendChild(new El('div'));
  shell2.appendChild(navItems2);
  shell2.appendChild(content2);
  doc.body.appendChild(shell2);

  assert.ok(navItems2.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]'));

  hs.dispose();
  assert.equal(navItems2.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]'), null);
  assert.equal(content2.querySelector('[data-ag-pulse-settings-panel="true"]'), null);
  assert.equal(doc.getElementById('ag-pulse-host-settings-style'), null);
});

test('host-settings handles nested Antigravity sidebar-split + 1px resizer and mounts below Customizations', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  // Mirror Antigravity sidebar-split: firstPane(role=navigation) + resizer(with inner handle) + mainPane(agy-sheet)
  const splitRoot = new El('div');
  splitRoot.setAttribute('data-testid', 'sidebar-split');
  const firstPane = new El('div');
  const resizer = new El('div');
  resizer.className = 'flex-shrink-0 relative z-30 bg-transparent w-[1px] h-full';
  resizer.appendChild(new El('div'));
  const mainPane = new El('div');
  const nativeSheet = new El('div');
  nativeSheet.setAttribute('data-testid', 'native-sheet');
  mainPane.appendChild(nativeSheet);

  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const pxWrap = new El('div');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navAutomations = new El('a');
  navAutomations.setAttribute('href', '/automations');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navAutomations);
  navItems.appendChild(navCustomizations);
  pxWrap.appendChild(navItems);

  const convRow = new El('button');
  convRow.setAttribute('data-testid', 'conversation-row-sidebar');

  sidebar.appendChild(pxWrap);
  sidebar.appendChild(convRow);
  firstPane.appendChild(sidebar);
  splitRoot.appendChild(firstPane);
  splitRoot.appendChild(resizer);
  splitRoot.appendChild(mainPane);
  doc.body.appendChild(splitRoot);

  const hs = createHostSettings({
    ...ctrls,
    version: '1.0.3',
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  const navBtn = navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  assert.ok(navBtn);
  assert.equal(navBtn.parentElement, navItems, 'navBtn must sit inside sidebar-navigation-items right below Customizations');
  assert.deepEqual(
    navItems.children.map(el => el.getAttribute('href') || el.getAttribute('data-testid')),
    ['/automations', '/customizations', 'sidebar-nav-item-antigravity-pulse']
  );

  navBtn.click();
  assert.equal(sidebar.getAttribute('data-ag-pulse-nav-active'), 'true');
  assert.equal(mainPane.getAttribute('data-ag-pulse-settings-active'), 'true');
  assert.equal(resizer.getAttribute('data-ag-pulse-settings-active'), null);
  assert.ok(mainPane.querySelector('[data-ag-pulse-settings-panel="true"]'));

  convRow.click();
  assert.equal(sidebar.getAttribute('data-ag-pulse-nav-active'), null);
  assert.equal(mainPane.getAttribute('data-ag-pulse-settings-active'), null);
});

test('sidecars/panel/main.mjs bundles compat/host-settings.cjs into renderer and inline sources', async () => {
  const mainSrc = await readFile(join(ROOT, 'sidecars', 'panel', 'main.mjs'), 'utf8');
  assert.ok(mainSrc.includes("'host-settings.cjs'"));
  assert.ok(mainSrc.includes('hostSettingsSource()'));
  assert.ok(mainSrc.includes('__agPulseHostSettingsFactory'));
});

test('dashboardLanguage exposes trilingual label for settings panels', () => {
  assert.equal(createDashboardI18n('en').t('dashboardLanguage'), 'Dashboard language');
  assert.equal(createDashboardI18n('zh-CN').t('dashboardLanguage'), '仪表盘语言');
  assert.equal(createDashboardI18n('zh-TW').t('dashboardLanguage'), '儀表板語言');
  assert.equal(createDashboardI18n('en').t('pulseSettingsTitle'), 'Antigravity Dashboard Settings');
  assert.equal(createDashboardI18n('zh-CN').t('pulseSettingsTitle'), 'Antigravity Dashboard 设置');
  assert.equal(createDashboardI18n('zh-TW').t('pulseSettingsTitle'), 'Antigravity Dashboard 設定');
  assert.equal(createDashboardI18n('en').t('barPlacementFooter'), 'Bottom row');
  assert.equal(createDashboardI18n('zh-CN').t('barPlacementFooter'), '底部独立一行');
  assert.equal(createDashboardI18n('en').t('turnFooter'), 'Per-turn reply footer');
  assert.equal(createDashboardI18n('zh-CN').t('turnFooter'), '回复末尾统计条');
  assert.equal(createDashboardI18n('zh-CN').t('turnFooterIn'), '输入');
  assert.equal(createDashboardI18n('zh-CN').t('turnFooterOut'), '输出');
  assert.equal(createDashboardI18n('zh-CN').t('turnFooterCache'), '缓存');
  assert.equal(createDashboardI18n('zh-CN').t('turnFooterSpeed'), '均速');
  assert.equal(createDashboardI18n('en').t('turnFooterSpeed'), 'Avg');
  assert.equal(createDashboardI18n('zh-CN').t('turnFooterDuration'), '耗时');
  assert.equal(createDashboardI18n('zh-TW').t('turnFooterDuration'), '耗時');
  assert.equal(createDashboardI18n('en').t('turnFooterDuration'), 'Took');
  assert.equal(createDashboardI18n('zh-CN').t('turnPopTitle', { n: 2 }), '第 2 轮');
  assert.equal(createDashboardI18n('en').t('turnPopTitle', { n: 2 }), 'Turn 2');
});

test('host-settings toggles barPlacement to footer and resets back to inline', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  const hs = createHostSettings({ ...ctrls, version: '1.0.3', document: doc, window: win, MutationObserver: MO });
  t.after(() => hs.dispose());

  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  const panelHost = contentPane.querySelector('[data-ag-pulse-settings-panel="true"]');
  const footerBtn = panelHost.querySelector('[data-bar-placement-choice="footer"]');
  assert.ok(footerBtn, 'barPlacement footer button rendered in System Settings');
  footerBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.barPlacement.placement, 'footer');

  const topbarBtn = panelHost.querySelector('[data-bar-placement-choice="topbar"]');
  assert.ok(topbarBtn, 'barPlacement topbar button rendered in System Settings');
  topbarBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.barPlacement.placement, 'topbar');

  const classicBtn = panelHost.querySelector('[data-bar-visual-style-choice="classic"]');
  assert.ok(classicBtn, 'barVisualStyle classic button rendered in System Settings');
  classicBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.barVisualStyle.style, 'classic');

  const turnOffBtn = panelHost.querySelector('[data-turn-footer-choice="false"]');
  assert.ok(turnOffBtn, 'turnFooter off button rendered in System Settings');
  turnOffBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.turnFooter.enabled, false);

  const weeklyBtn = panelHost.querySelector('[data-quota-display-choice="weekly"]');
  assert.ok(weeklyBtn, 'quotaDisplay weekly button rendered in System Settings');
  weeklyBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.quotaDisplay.value, 'weekly');

  const hitOnlyBtn = panelHost.querySelector('[data-cache-chip-mode="hit"]');
  assert.ok(hitOnlyBtn, 'cacheChipMode hit button rendered in System Settings');
  hitOnlyBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.cacheChipMode.value, 'hit');

  const quotaFetchOffBtn = panelHost.querySelector('[data-quota-fetch-choice="false"]');
  assert.ok(quotaFetchOffBtn, 'quotaFetch off button rendered in System Settings');
  quotaFetchOffBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.quotaFetch.enabled, false);

  const resetBtn = panelHost.querySelector('.hs-reset');
  assert.ok(resetBtn);
  resetBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(ctrls.barPlacement.placement, 'inline');
  assert.equal(ctrls.barVisualStyle.style, 'pill');
  assert.equal(ctrls.turnFooter.enabled, true);
  assert.equal(ctrls.quotaDisplay.value, 'both');
  assert.equal(ctrls.cacheChipMode.value, 'both');
  assert.equal(ctrls.quotaFetch.enabled, true);
});

test('host-settings opens unified Dashboard + Settings workspace when panelUrl is available and toggles sidebarDashboard', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  win.location = {
    pathname: '/c/11111111-2222-3333-4444-555555555555',
    origin: 'https://127.0.0.1:50872',
  };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  const hs = createHostSettings({
    ...ctrls,
    panelUrl: 'plugin://antigravity-pulse--panel-51975/?token=abc123',
    version: '1.0.10',
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  const panelHost = contentPane.querySelector('[data-ag-pulse-settings-panel="true"]');
  const dashTab = panelHost.querySelector('[data-workspace-tab="dashboard"]');
  const settingsTab = panelHost.querySelector('[data-workspace-tab="settings"]');
  const frame = panelHost.querySelector('[data-ag-pulse-dashboard-frame="true"]');
  const dashWrap = panelHost.querySelector('.hs-dash-wrap');
  const settingsScroll = panelHost.querySelector('.hs-settings-scroll');
  const workspaceBar = panelHost.querySelector('.hs-workspace-bar');

  assert.ok(dashTab && settingsTab && frame);
  assert.equal(workspaceBar.hidden, false);
  assert.equal(dashTab.getAttribute('aria-selected'), 'true');
  assert.equal(settingsTab.getAttribute('aria-selected'), 'false');
  assert.equal(dashWrap.hidden, false);
  assert.equal(settingsScroll.hidden, true);
  assert.equal(
    frame.getAttribute('src'),
    'plugin://antigravity-pulse--panel-51975/?token=abc123&conversationId=11111111-2222-3333-4444-555555555555'
  );

  // Switch to Settings tab
  settingsTab.click();
  assert.equal(panelHost.querySelector('[data-workspace-tab="dashboard"]').getAttribute('aria-selected'), 'false');
  assert.equal(panelHost.querySelector('[data-workspace-tab="settings"]').getAttribute('aria-selected'), 'true');
  assert.equal(dashWrap.hidden, true);
  assert.equal(settingsScroll.hidden, false);

  // Toggle sidebarDashboard -> false (settings-only mode hides workspace tab bar)
  const offBtn = panelHost.querySelector('[data-sidebar-dashboard-choice="false"]');
  assert.ok(offBtn);
  offBtn.click();
  await new Promise(r => setTimeout(r, 10));
  hs.sync();
  assert.equal(ctrls.sidebarDashboard.enabled, false);
  assert.equal(workspaceBar.hidden, true);
  assert.equal(dashWrap.hidden, true);
  assert.equal(settingsScroll.hidden, false);

  // Toggle sidebarDashboard -> true (unified tab bar returns, keeping current settings tab)
  const onBtn = panelHost.querySelector('[data-sidebar-dashboard-choice="true"]');
  onBtn.click();
  await new Promise(r => setTimeout(r, 10));
  hs.sync();
  assert.equal(ctrls.sidebarDashboard.enabled, true);
  assert.equal(workspaceBar.hidden, false);
  assert.equal(panelHost.querySelector('[data-workspace-tab="settings"]').getAttribute('aria-selected'), 'true');
});

test('host-settings mounts on vertical sidebar-navigation-items below nested horizontal Plugins row on 2.38.0 (#192)', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const splitRoot = new El('div');
  splitRoot.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  navItems.className = 'flex flex-col gap-1';

  const navAutomations = new El('a');
  navAutomations.setAttribute('href', '/automations');
  const pluginsRow = new El('div');
  pluginsRow.className = 'flex items-center gap-1';
  pluginsRow.setAttribute('data-testid', 'plugins-row-wrapper');
  const navPlugins = new El('a');
  navPlugins.setAttribute('href', '/customizations');
  navPlugins.textContent = 'Plugins';
  const pluginsAuxBtn = new El('button');
  pluginsAuxBtn.textContent = '+';
  pluginsRow.appendChild(navPlugins);
  pluginsRow.appendChild(pluginsAuxBtn);
  const navTail = new El('a');
  navTail.setAttribute('href', '/settings');

  navItems.appendChild(navAutomations);
  navItems.appendChild(pluginsRow);
  navItems.appendChild(navTail);
  sidebar.appendChild(navItems);

  const mainPane = new El('div');
  mainPane.appendChild(new El('div'));
  splitRoot.appendChild(sidebar);
  splitRoot.appendChild(mainPane);
  doc.body.appendChild(splitRoot);

  const hs = createHostSettings({ ...ctrls, version: '1.0.15', document: doc, window: win, MutationObserver: MO });
  t.after(() => hs.dispose());

  const navBtn = navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  assert.ok(navBtn, 'navBtn must be injected');
  assert.equal(navBtn.parentElement, navItems, 'navBtn must mount directly in sidebar-navigation-items, not inside horizontal Plugins wrapper');
  assert.equal(pluginsRow.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]'), null);
  assert.deepEqual(
    navItems.children.map(el => el.getAttribute('href') || el.getAttribute('data-testid')),
    ['/automations', 'plugins-row-wrapper', 'sidebar-nav-item-antigravity-pulse', '/settings'],
  );

  // Clicking wrapped Plugins link still deactivates our panel cleanly
  navBtn.click();
  assert.equal(navBtn.getAttribute('data-active'), 'true');
  navPlugins.click();
  assert.equal(navBtn.getAttribute('data-active'), null);

  // React re-render replacing the horizontal wrapper keeps navBtn right below the new row
  pluginsRow.remove();
  const pluginsRow2 = new El('div');
  pluginsRow2.className = 'flex items-center gap-1';
  pluginsRow2.setAttribute('data-testid', 'plugins-row-wrapper-2');
  const navPlugins2 = new El('a');
  navPlugins2.setAttribute('href', '/customizations');
  pluginsRow2.appendChild(navPlugins2);
  navItems.insertBefore(pluginsRow2, navTail);
  assert.equal(navBtn.parentElement, navItems);
  assert.deepEqual(
    navItems.children.map(el => el.getAttribute('href') || el.getAttribute('data-testid')),
    ['/automations', 'plugins-row-wrapper-2', 'sidebar-nav-item-antigravity-pulse', '/settings'],
  );

  // Fallback without data-testid="sidebar-navigation-items": climb out of horizontal flex row to flex-col list
  splitRoot.remove();
  const split2 = new El('div');
  const sidebar2 = new El('div');
  sidebar2.setAttribute('role', 'navigation');
  const verticalList = new El('div');
  verticalList.className = 'flex flex-col gap-1';
  const rowWrap = new El('div');
  rowWrap.className = 'flex items-center';
  const pluginsFallback = new El('a');
  pluginsFallback.setAttribute('href', '/customizations');
  rowWrap.appendChild(pluginsFallback);
  verticalList.appendChild(rowWrap);
  sidebar2.appendChild(verticalList);
  const pane2 = new El('div');
  pane2.appendChild(new El('div'));
  split2.appendChild(sidebar2);
  split2.appendChild(pane2);
  doc.body.appendChild(split2);

  const navBtn2 = verticalList.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  assert.ok(navBtn2);
  assert.equal(navBtn2.parentElement, verticalList, 'fallback must climb out of horizontal flex wrapper into flex-col container');
  assert.deepEqual(verticalList.children, [rowWrap, navBtn2]);
});

test('host-settings coexists with agy-powertools management and running-group sidebar mounts without thrashing (#216)', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  win.location = { pathname: '/c/chat-1' };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const splitRoot = new El('div');
  splitRoot.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  navItems.className = 'flex flex-col gap-1';

  const pluginsRow = new El('div');
  pluginsRow.className = 'group/plugin-row relative flex w-full items-center';
  pluginsRow.setAttribute('data-testid', 'plugins-row');
  const navPlugins = new El('a');
  navPlugins.setAttribute('href', '/customizations');
  pluginsRow.appendChild(navPlugins);
  const navTail = new El('a');
  navTail.setAttribute('href', '/settings');
  navItems.appendChild(pluginsRow);
  navItems.appendChild(navTail);
  sidebar.appendChild(navItems);

  const mainPane = new El('div');
  mainPane.appendChild(new El('div'));
  splitRoot.appendChild(sidebar);
  splitRoot.appendChild(mainPane);
  doc.body.appendChild(splitRoot);

  // Simulate agy-powertools renderRoot enforcing management at pluginsRow.nextSibling
  // and optional sidebar-running-group at management.nextSibling.
  let powertoolsMoves = 0;
  let runningGroupEnabled = false;
  const ptMgmt = new El('span');
  ptMgmt.setAttribute('data-agy-powertools-root', 'management');
  const ptLink = new El('a');
  ptLink.setAttribute('href', '/powertools');
  ptLink.setAttribute('data-testid', 'agy-management-trigger');
  ptMgmt.appendChild(ptLink);
  const ptRunning = new El('span');
  ptRunning.setAttribute('data-agy-powertools-root', 'sidebar-running-group');

  const enforcePowertools = () => {
    const before = pluginsRow.nextSibling || null;
    if (ptMgmt.parentElement !== navItems || (before ? (before !== ptMgmt && ptMgmt.nextSibling !== before) : ptMgmt.nextSibling !== null)) {
      powertoolsMoves++;
      assert.ok(powertoolsMoves < 10, 'Powertools/Pulse sidebar oscillation detected');
      navItems.insertBefore(ptMgmt, before);
    }
    if (runningGroupEnabled) {
      const rBefore = ptMgmt.nextSibling || null;
      if (ptRunning.parentElement !== navItems || (rBefore ? (rBefore !== ptRunning && ptRunning.nextSibling !== rBefore) : ptRunning.nextSibling !== null)) {
        powertoolsMoves++;
        assert.ok(powertoolsMoves < 10, 'Powertools running-group/Pulse sidebar oscillation detected');
        navItems.insertBefore(ptRunning, rBefore);
      }
    } else if (ptRunning.parentElement) {
      ptRunning.remove();
    }
  };

  // Order 1: agy-powertools mounts BEFORE antigravity-pulse
  enforcePowertools();
  const ptObserver = new MO(() => enforcePowertools());
  ptObserver.observe(navItems, { childList: true });
  t.after(() => ptObserver.disconnect());

  let pulseInserts = 0;
  const origInsertBefore = navItems.insertBefore.bind(navItems);
  navItems.insertBefore = (node, ref) => {
    if (node.getAttribute?.('data-testid') === 'sidebar-nav-item-antigravity-pulse') pulseInserts++;
    return origInsertBefore(node, ref);
  };

  const hs = createHostSettings({ ...ctrls, version: '1.0.20', document: doc, window: win, MutationObserver: MO });
  t.after(() => hs.dispose());

  const navBtn = navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  assert.ok(navBtn);
  assert.equal(navBtn.getAttribute('translate'), 'no');
  assert.equal(pulseInserts, 1);
  assert.equal(powertoolsMoves, 1);
  assert.deepEqual(
    navItems.children.map(el => el.getAttribute('data-agy-powertools-root') || el.getAttribute('data-testid') || el.getAttribute('href')),
    ['plugins-row', 'management', 'sidebar-nav-item-antigravity-pulse', '/settings'],
  );

  // Dynamically enable agy-powertools sidebar-running-group between management and pulse
  runningGroupEnabled = true;
  enforcePowertools();
  assert.equal(pulseInserts, 1, 'Pulse must not fight sidebar-running-group insertion');
  assert.equal(powertoolsMoves, 2);
  assert.deepEqual(
    navItems.children.map(el => el.getAttribute('data-agy-powertools-root') || el.getAttribute('data-testid') || el.getAttribute('href')),
    ['plugins-row', 'management', 'sidebar-running-group', 'sidebar-nav-item-antigravity-pulse', '/settings'],
  );

  // Unknown third-party plugin inserting after Plugins also causes zero fighting
  const thirdParty = new El('button');
  thirdParty.setAttribute('data-testid', 'third-party-plugin-nav');
  origInsertBefore(thirdParty, ptRunning.nextSibling);
  assert.equal(pulseInserts, 1, 'Pulse must not displace unknown sibling plugin entries after anchor');

  // Programmatic navigation (e.g. Powertools Quick Popover -> /powertools) deactivates Pulse panel
  navBtn.click();
  assert.equal(navBtn.getAttribute('data-active'), 'true');
  const panelHost = mainPane.querySelector('[data-ag-pulse-settings-panel="true"]');
  assert.equal(panelHost.getAttribute('translate'), 'no');
  assert.equal(panelHost.hidden, false);
  win.location.pathname = '/powertools';
  const ptPage = new El('div');
  ptPage.setAttribute('data-agy-management-page', 'true');
  mainPane.appendChild(ptPage);
  assert.equal(navBtn.getAttribute('data-active'), null, 'Route change must deactivate Pulse overlay');
  assert.equal(panelHost.hidden, true);

  // Order 2: antigravity-pulse mounts FIRST, then agy-powertools mounts management & running-group
  hs.dispose();
  ptObserver.disconnect();
  navItems.replaceChildren(pluginsRow, navTail);
  pulseInserts = 0;
  powertoolsMoves = 0;
  runningGroupEnabled = false;

  const hs2 = createHostSettings({ ...ctrls, version: '1.0.20', document: doc, window: win, MutationObserver: MO });
  t.after(() => hs2.dispose());
  assert.equal(pulseInserts, 1);

  ptObserver.observe(navItems, { childList: true });
  enforcePowertools();
  runningGroupEnabled = true;
  enforcePowertools();
  assert.equal(pulseInserts, 1, 'Pulse mounted first must yield stably once Powertools inserts ahead of it');
  assert.equal(powertoolsMoves, 2);
  assert.deepEqual(
    navItems.children.map(el => el.getAttribute('data-agy-powertools-root') || el.getAttribute('data-testid') || el.getAttribute('href')),
    ['plugins-row', 'management', 'sidebar-running-group', 'sidebar-nav-item-antigravity-pulse', '/settings'],
  );
});

test('host-settings preserves scrollTop across settings re-renders without carrying over on tab switches', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  win.top = win;
  win.location = { pathname: '/c/chat-scroll' };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const splitRoot = new El('div');
  splitRoot.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('div');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const custLink = new El('a');
  custLink.setAttribute('href', '/customizations');
  navItems.appendChild(custLink);
  sidebar.appendChild(navItems);
  const mainPane = new El('div');
  mainPane.className = 'workspace-content';
  splitRoot.appendChild(sidebar);
  splitRoot.appendChild(mainPane);
  doc.body.appendChild(splitRoot);

  const hs = createHostSettings({
    ...ctrls,
    panelUrl: 'http://127.0.0.1:43123',
    version: '1.0.22',
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  const navBtn = navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  navBtn.click();
  const panelHost = mainPane.querySelector('[data-ag-pulse-settings-panel="true"]');
  const settingsTab = panelHost.querySelector('[data-workspace-tab="settings"]');
  settingsTab.click();

  const settingsScroll = panelHost.children.find(el => el.className === 'hs-settings-scroll');
  const panelRoot = settingsScroll.children.find(el => el.className === 'hs-root');
  assert.ok(settingsScroll && panelRoot);

  // Simulate browser resetting scrollTop to 0 when replaceChildren rebuilds the DOM subtree.
  const origReplace = panelRoot.replaceChildren.bind(panelRoot);
  panelRoot.replaceChildren = (...nodes) => {
    settingsScroll.scrollTop = 0;
    mainPane.scrollTop = 0;
    return origReplace(...nodes);
  };

  settingsScroll.scrollTop = 340;
  mainPane.scrollTop = 90;
  panelHost.querySelector('[data-theme-mode-choice="dark"]').click();
  hs.sync();
  assert.equal(settingsScroll.scrollTop, 340, 'settingsScrollEl.scrollTop must be preserved after changing a setting');
  assert.equal(mainPane.scrollTop, 90, 'mountedContentPane.scrollTop must be preserved after changing a setting');

  // Switching away to Dashboard and back to Settings must not carry over stale scrollTop.
  panelHost.querySelector('[data-workspace-tab="dashboard"]').click();
  settingsScroll.scrollTop = 260;
  panelHost.querySelector('[data-workspace-tab="settings"]').click();
  assert.equal(settingsScroll.scrollTop, 0, 'tab switch into Settings should not restore hidden scrollTop');

  // If the host swaps the content pane while Settings is open, recreated settingsScrollEl must preserve scrollTop.
  settingsScroll.scrollTop = 310;
  const nextPane = new El('div');
  nextPane.className = 'workspace-content';
  splitRoot.removeChild(mainPane);
  splitRoot.appendChild(nextPane);
  await new Promise(r => setTimeout(r, 10));
  const remountedHost = nextPane.querySelector('[data-ag-pulse-settings-panel="true"]');
  const remountedScroll = remountedHost?.children.find(el => el.className === 'hs-settings-scroll');
  assert.ok(remountedScroll, 'panel should remount into replaced content pane');
  assert.equal(remountedScroll.scrollTop, 310, 'remounted settingsScrollEl must preserve scrollTop across pane swap');
});

test('host-settings enables hostNav bridge on embedded dashboard iframe and validates postMessage source & UUID', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  const winListeners = new Map();
  win.top = win;
  win.location = {
    pathname: '/c/11111111-2222-3333-4444-555555555555',
    origin: 'https://127.0.0.1:50872',
  };
  win.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, new Set());
    winListeners.get(type).add(fn);
  };
  win.removeEventListener = (type, fn) => {
    winListeners.get(type)?.delete(fn);
  };
  win.dispatchEvent = ev => {
    for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
  };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('nav');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navCustomizations.textContent = 'Customizations';
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  const navigated = [];
  const hs = createHostSettings({
    ...ctrls,
    panelUrl: 'plugin://antigravity-pulse--panel-51975/?token=abc123',
    version: '1.0.24',
    onNavigateConversation: cid => navigated.push(cid),
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  assert.equal(hs.isActive(), false);
  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  assert.equal(hs.isActive(), true);
  const frame = contentPane.querySelector('[data-ag-pulse-dashboard-frame="true"]');
  assert.ok(frame.getAttribute('src').includes('hostNav=1'), 'iframe URL must opt into hostNav when callback is provided');

  const frameWin = { postMessage() {} };
  frame.contentWindow = frameWin;
  const targetCid = '22222222-2222-4222-8222-222222222222';

  // Spoofed source and malformed UUID must be ignored
  win.dispatchEvent({ type: 'message', source: {}, data: { type: 'ag-pulse-navigate-conversation', conversationId: targetCid } });
  win.dispatchEvent({ type: 'message', source: frameWin, data: { type: 'ag-pulse-navigate-conversation', conversationId: 'not-a-uuid' } });
  assert.deepEqual(navigated, []);

  // Legitimate message from embedded dashboard iframe routes to onNavigateConversation
  win.dispatchEvent({ type: 'message', source: frameWin, data: { type: 'ag-pulse-navigate-conversation', conversationId: targetCid.toUpperCase() } });
  assert.deepEqual(navigated, [targetCid]);

  hs.deactivate();
  assert.equal(hs.isActive(), false);
  hs.dispose();
  assert.equal(winListeners.get('message')?.size || 0, 0, 'dispose must remove window message listener');
});

test('host-settings reuses loaded dashboard iframe via postMessage without reloading src and flushes queued inspect on load (#244)', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  const hostCid = '11111111-2222-3333-4444-555555555555';
  const cidB = '22222222-2222-4222-8222-222222222222';
  const cidC = '33333333-3333-4333-8333-333333333333';
  win.top = win;
  win.location = { pathname: `/c/${hostCid}`, origin: 'https://127.0.0.1:50872' };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('nav');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  const hs = createHostSettings({
    ...ctrls,
    panelUrl: 'plugin://antigravity-pulse--panel-51975/?token=abc123',
    version: '1.0.24',
    onNavigateConversation: () => {},
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  assert.equal(hs.openDashboardForConversation(cidB, { title: 'Worker B', focusCard: 'cache' }), true);
  const frame = contentPane.querySelector('[data-ag-pulse-dashboard-frame="true"]');
  assert.ok(frame);
  const initialSrc = frame.getAttribute('src') || '';
  assert.ok(initialSrc.includes(`inspect=${cidB}`) && initialSrc.includes('hostNav=1'));
  let srcSetCount = 0;
  const origSetAttribute = frame.setAttribute.bind(frame);
  frame.setAttribute = (name, val) => {
    if (name === 'src') srcSetCount++;
    return origSetAttribute(name, val);
  };
  const posted = [];
  frame.contentWindow = { postMessage: msg => posted.push(msg) };

  // Before iframe load completes, message stays queued rather than dropped
  assert.equal(posted.length, 0);
  frame.dispatchEvent('load');
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0], {
    type: 'ag-pulse-inspect-conversation',
    conversationId: cidB,
    hostConversationId: hostCid,
    title: 'Worker B',
    focusCard: 'cache',
  });

  // Switching to another session reuses the live iframe without mutating src
  assert.equal(hs.openDashboardForConversation(cidC, { title: 'Worker C', focusCard: 'cache' }), true);
  assert.equal(srcSetCount, 0, 'switching inspected session must not reload iframe src');
  assert.equal(frame.getAttribute('src'), initialSrc);
  assert.equal(posted.length, 2);
  assert.deepEqual(posted[1], {
    type: 'ag-pulse-inspect-conversation',
    conversationId: cidC,
    hostConversationId: hostCid,
    title: 'Worker C',
    focusCard: 'cache',
  });

  // Clicking sidebar Dashboard resets inspected session via postMessage without reload
  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  assert.equal(srcSetCount, 0, 'direct sidebar click must reuse loaded iframe');
  assert.equal(posted.length, 3);
  assert.deepEqual(posted[2], {
    type: 'ag-pulse-inspect-conversation',
    conversationId: null,
    hostConversationId: hostCid,
    title: '',
    focusCard: null,
  });
});

test('panel app health-note distinguishes background failure reason from foreground 8MiB limit', async () => {
  const { readFile } = await import('node:fs/promises');
  const appSrc = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(
    appSrc,
    /collectionLimited\s*\?\s*t\(\s*snapshot\.collection\?\.reason\s*\?\s*'collectionBackgroundFailed'\s*:\s*'collectionReason'\s*\)/
  );
});

test('host-settings prioritizes mounted Remote SSH sidecar iframe over CDP-injected local panelUrl (#253)', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  const hostCid = '11111111-2222-3333-4444-555555555555';
  const staleCid = '99999999-9999-4999-8999-999999999999';
  win.top = win;
  win.location = { pathname: `/c/${hostCid}`, origin: 'https://127.0.0.1:50872' };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('nav');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  // Unrelated plugin sidecar iframe must be ignored
  const otherSidecar = new El('iframe');
  otherSidecar.setAttribute('data-testid', 'sidecar-iframe');
  otherSidecar.setAttribute('src', 'plugin://other-plugin--panel-12345/?token=other_tok');
  doc.body.appendChild(otherSidecar);

  // Host-mounted Remote SSH sidecar iframe with stale query parameters
  const remoteSidecar = new El('iframe');
  remoteSidecar.setAttribute('data-testid', 'sidecar-iframe');
  remoteSidecar.setAttribute(
    'src',
    `plugin://antigravity-pulse--panel-46649/?token=remote_tok&conversationId=${staleCid}&inspect=${staleCid}`
  );
  doc.body.appendChild(remoteSidecar);

  const hs = createHostSettings({
    ...ctrls,
    panelUrl: 'plugin://antigravity-pulse--panel-29925/?token=local_tok',
    version: '1.0.24',
    onNavigateConversation: () => {},
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  const frame = contentPane.querySelector('[data-ag-pulse-dashboard-frame="true"]');
  assert.ok(frame);
  assert.equal(
    frame.getAttribute('src'),
    `plugin://antigravity-pulse--panel-46649/?token=remote_tok&conversationId=${hostCid}&hostNav=1`
  );

  // Host rotating conversationId on the right sidecar must not reload dashFrameEl
  let srcMutations = 0;
  const origSetAttribute = frame.setAttribute.bind(frame);
  frame.setAttribute = (name, val) => {
    if (name === 'src') srcMutations++;
    return origSetAttribute(name, val);
  };
  remoteSidecar.setAttribute(
    'src',
    'plugin://antigravity-pulse--panel-46649/?token=remote_tok&conversationId=22222222-2222-4222-8222-222222222222'
  );
  hs.sync();
  assert.equal(srcMutations, 0, 'conversationId rotation on host sidecar iframe must not reload dashboard frame');
});

test('host-settings refreshes dashboard iframe src when Remote SSH sidecar iframe mounts after cold-start activation (#253)', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  const hostCid = '11111111-2222-3333-4444-555555555555';
  win.top = win;
  win.location = { pathname: `/c/${hostCid}`, origin: 'https://127.0.0.1:50872' };
  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('nav');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  const hs = createHostSettings({
    ...ctrls,
    panelUrl: 'plugin://antigravity-pulse--panel-29925/?token=local_tok',
    version: '1.0.24',
    onNavigateConversation: () => {},
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  // Open left-nav dashboard before right sidecar has mounted: falls back to local panelUrl
  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  const frame = contentPane.querySelector('[data-ag-pulse-dashboard-frame="true"]');
  assert.ok(frame);
  assert.equal(
    frame.getAttribute('src'),
    `plugin://antigravity-pulse--panel-29925/?token=local_tok&conversationId=${hostCid}&hostNav=1`
  );

  // Right sidecar mounts later: MutationObserver triggers scan -> syncActiveContentPane -> auto-refreshes src
  const remoteSidecar = new El('iframe');
  remoteSidecar.setAttribute('data-testid', 'sidecar-iframe');
  remoteSidecar.setAttribute(
    'src',
    'plugin://antigravity-pulse--panel-46649/?token=remote_tok&conversationId=99999999-9999-4999-8999-999999999999'
  );
  doc.body.appendChild(remoteSidecar);

  assert.equal(
    frame.getAttribute('src'),
    `plugin://antigravity-pulse--panel-46649/?token=remote_tok&conversationId=${hostCid}&hostNav=1`
  );
});

test('host-settings bridges shared preferences bidirectionally with trusted Remote SSH panel iframes without echo loops', async t => {
  const { doc, win, MO, El } = createMinimalDom();
  const winListeners = new Map();
  win.top = win;
  win.location = { pathname: '/c/11111111-2222-3333-4444-555555555555', origin: 'https://127.0.0.1:34871' };
  win.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, new Set());
    winListeners.get(type).add(fn);
  };
  win.removeEventListener = (type, fn) => {
    winListeners.get(type)?.delete(fn);
  };
  win.dispatchEvent = ev => {
    for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
  };

  const ctrls = makeControllers();
  t.after(() => ctrls.dispose());

  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const sidebar = new El('nav');
  sidebar.setAttribute('role', 'navigation');
  const navItems = new El('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const navCustomizations = new El('a');
  navCustomizations.setAttribute('href', '/customizations');
  navItems.appendChild(navCustomizations);
  sidebar.appendChild(navItems);
  const contentPane = new El('div');
  contentPane.appendChild(new El('div'));
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  doc.body.appendChild(split);

  const otherMessages = [];
  const otherFrameWin = { postMessage: msg => otherMessages.push(msg) };
  const otherSidecar = new El('iframe');
  otherSidecar.setAttribute('data-testid', 'sidecar-iframe');
  otherSidecar.setAttribute('src', 'plugin://other-plugin--panel-12345/?token=other_tok');
  otherSidecar.contentWindow = otherFrameWin;
  doc.body.appendChild(otherSidecar);

  const remoteSidecarMessages = [];
  const remoteSidecarWin = { postMessage: msg => remoteSidecarMessages.push(msg) };
  const remoteSidecar = new El('iframe');
  remoteSidecar.setAttribute('data-testid', 'sidecar-iframe');
  remoteSidecar.setAttribute('src', 'plugin://antigravity-pulse--panel-46649/?token=remote_tok');
  remoteSidecar.contentWindow = remoteSidecarWin;
  doc.body.appendChild(remoteSidecar);

  let hostPrefs = null;
  const receivedPatches = [];
  let hs = null;
  hs = createHostSettings({
    ...ctrls,
    panelUrl: 'plugin://antigravity-pulse--panel-29925/?token=local_tok',
    version: '1.0.24',
    getHostPreferences: () => hostPrefs,
    onPanelPreferences: patch => {
      receivedPatches.push(patch);
      hostPrefs = { ...(hostPrefs || {}), ...patch, revision: (hostPrefs?.revision || 0) + 1 };
      hs.sync();
    },
    document: doc,
    window: win,
    MutationObserver: MO,
  });
  t.after(() => hs.dispose());

  // Before local host preferences finish hydrating, zero uninitialized defaults are pushed
  assert.equal(remoteSidecarMessages.length, 0);

  // Hydrate local preferences (including custom wallpaper that must NOT cross bridge)
  hostPrefs = {
    language: 'zh-CN',
    speedStyle: 'minimal',
    panelTheme: 'tokyo-night',
    panelWallpaper: { type: 'custom', scrim: 68, blur: 4, cardOpacity: 82, rev: 3 },
    revision: 10,
  };
  hs.sync();
  assert.equal(remoteSidecarMessages.length, 1);
  assert.deepEqual(remoteSidecarMessages[0], {
    type: 'ag-pulse-host-preferences',
    preferences: {
      language: 'zh-CN',
      speedStyle: 'minimal',
      hostUiLocalization: false,
      panelTheme: 'tokyo-night',
    },
  });
  assert.equal(otherMessages.length, 0, 'unrelated plugin iframes must never receive host preferences');

  // Repeated sync() without state change sends zero duplicate postMessages
  hs.sync();
  assert.equal(remoteSidecarMessages.length, 1);

  // Open left-nav dashboard iframe so two trusted panel iframes exist simultaneously
  navItems.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]').click();
  const dashFrame = contentPane.querySelector('[data-ag-pulse-dashboard-frame="true"]');
  const dashMessages = [];
  const dashFrameWin = { postMessage: msg => dashMessages.push(msg) };
  dashFrame.contentWindow = dashFrameWin;
  dashFrame.dispatchEvent('load');
  assert.equal(dashMessages.length, 1);
  assert.equal(dashMessages[0].type, 'ag-pulse-host-preferences');

  // Spoofed or unrelated iframe preference updates must be rejected
  win.dispatchEvent({
    type: 'message',
    source: {},
    data: { type: 'ag-pulse-preferences-updated', patch: { hostUiLocalization: true } },
  });
  win.dispatchEvent({
    type: 'message',
    source: otherFrameWin,
    data: { type: 'ag-pulse-preferences-updated', patch: { hostUiLocalization: true } },
  });
  assert.deepEqual(receivedPatches, []);

  // Clicking 汉 inside dashFrame updates host preferences, syncs sibling sidecar-iframe, and does NOT echo back to dashFrame
  win.dispatchEvent({
    type: 'message',
    source: dashFrameWin,
    data: {
      type: 'ag-pulse-preferences-updated',
      patch: {
        hostUiLocalization: true,
        panelWallpaper: { type: 'custom', rev: 9 },
        evilKey: 'ignored',
      },
    },
  });
  assert.deepEqual(receivedPatches, [{ hostUiLocalization: true }]);
  assert.equal(dashMessages.length, 1, 'sender iframe must not receive echo message');
  assert.equal(remoteSidecarMessages.length, 2, 'sibling sidecar-iframe must receive updated hostUiLocalization');
  assert.equal(remoteSidecarMessages[1].preferences.hostUiLocalization, true);

  // ag-pulse-panel-ready handshake re-pushes current host preferences
  win.dispatchEvent({ type: 'message', source: dashFrameWin, data: { type: 'ag-pulse-panel-ready' } });
  assert.equal(dashMessages.length, 2);
  assert.equal(dashMessages[1].preferences.hostUiLocalization, true);

  for (const { code } of ctrls.language.languages) {
    win.dispatchEvent({ type: 'message', source: dashFrameWin, data: { type: 'ag-pulse-preferences-updated', patch: { language: code } } });
    assert.equal(receivedPatches.at(-1).language, code);
    assert.equal(remoteSidecarMessages.at(-1).preferences.language, code);
  }
  const acceptedCount = receivedPatches.length;
  for (const language of ['xx', 'fr-FR', '', null]) {
    win.dispatchEvent({ type: 'message', source: dashFrameWin, data: { type: 'ag-pulse-preferences-updated', patch: { language } } });
  }
  assert.equal(receivedPatches.length, acceptedCount, 'unregistered language codes must be discarded at the bridge');
});

test('host language picker supports all twelve native names, keyboard focus, rerenders, warnings and disposal', async t => {
  const { doc, panel, hs, ctrls, nativeLink } = mountSettingsFixture(t);
  const trigger = () => panel.querySelector('[data-language-picker]');
  const menu = () => panel.querySelector('[role="menu"]');
  const key = (target, value) => {
    const event = { key: value, composedPath: () => [target, menu(), panel], preventDefault() {}, stopImmediatePropagation() {} };
    for (const listener of doc.documentElement.listeners.get('keydown:true') || []) listener(event);
  };
  assert.equal(ctrls.language.languages.length, 12);
  assert.equal(trigger().parentElement.querySelector('.hs-row-title').textContent, ctrls.language.t('dashboardLanguage'));
  assert.equal(panel.querySelectorAll('[data-language-picker]').length, 1);
  assert.equal(menu().dataset.languageMenu, '');
  const listenerCount = (doc.documentElement.listeners.get('keydown:true') || []).length;
  const oldButton = trigger();
  oldButton.click();
  assert.equal(menu().matches(':popover-open'), true);
  key(doc.activeElement, 'End');
  assert.equal(doc.activeElement.dataset.language, 'tr');
  key(doc.activeElement, 'Home');
  assert.equal(doc.activeElement.dataset.language, ctrls.language.languages[0].code);
  key(doc.activeElement, 'Escape');
  assert.equal(menu().matches(':popover-open'), false);
  assert.equal(doc.activeElement, oldButton);
  hs.sync();
  assert.equal(trigger(), oldButton, 'unchanged sync must not rebuild the picker');

  for (const { code, name } of ctrls.language.languages) {
    const oldMenu = menu();
    trigger().click();
    assert.equal(menu().children.length, 12);
    menu().children.find(item => item.dataset.language === code).click();
    await new Promise(resolve => setImmediate(resolve));
    hs.sync();
    assert.equal(ctrls.language.language, code);
    assert.equal(trigger().children[0].textContent, name);
    assert.equal(menu().children.filter(item => item.getAttribute('aria-checked') === 'true').length, 1);
    assert.equal(menu().children.find(item => item.dataset.language === code).getAttribute('aria-checked'), 'true');
    assert.equal(panel.querySelectorAll('[role="menu"]').length, 1);
    assert.equal(doc.activeElement, trigger(), 'replaced settings trigger must retain keyboard focus');
    assert.equal((doc.documentElement.listeners.get('keydown:true') || []).length, listenerCount);
    if (oldMenu !== menu()) assert.equal(oldMenu.isConnected, false);
  }

  trigger().click();
  nativeLink.click();
  assert.equal(menu().matches(':popover-open'), false, 'leaving host settings closes its portaled menu');
  hs.dispose();
  assert.equal((doc.documentElement.listeners.get('keydown:true') || []).length, 0);
  assert.equal((doc.documentElement.listeners.get('pointerdown:true') || []).length, 0);
  assert.equal((doc.documentElement.listeners.get('scroll:true') || []).length, 0);
});

test('host language save failures retain warning text and localized settings label', t => {
  const language = createDashboardI18n('fr');
  const preferences = { error: true, choose() {} };
  const { panel } = mountSettingsFixture(t, { language, preferences });
  const button = panel.querySelector('[id="host-settings-language-picker"]');
  assert.equal(button.getAttribute('data-save-failed'), 'true');
  assert.equal(button.title, language.t('languageSaveFailed'));
  assert.equal(button.getAttribute('aria-label'), language.t('dashboardLanguage'));
  assert.equal(panel.querySelector('[id="host-settings-save-note"]').textContent, language.t('languageSaveFailed'));
});

test('host account dates and relative ages use each registered locale, including invalid and recent timestamps', async t => {
  const now = Date.parse('2026-06-10T12:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const addedAt = '2026-02-15T12:00:00Z';
  const ages = [[5, 'minute'], [2, 'hour'], [2, 'day']];
  const units = { minute: 60000, hour: 3600000, day: 86400000 };
  const accounts = ages.map(([value, unit], i) => ({ id: String(i), maskedLabel: 'Account', addedAt, quotaUpdatedAt: new Date(now - value * units[unit]).toISOString(), groups: [{ name: 'Gemini' }] }));
  accounts.push({ id: 'recent', maskedLabel: 'Recent', addedAt: 'invalid', quotaUpdatedAt: new Date(now + 60000).toISOString(), groups: [{ name: 'Gemini' }] });
  accounts.push({ id: 'invalid', maskedLabel: 'Invalid', addedAt: 'invalid', quotaUpdatedAt: 'invalid', groups: [{ name: 'Gemini' }] });
  const { panel, ctrls, hs } = mountSettingsFixture(t, { accountSwitcher: { enabled: true }, accounts: async () => ({ supported: true, accounts }) });
  await new Promise(resolve => setImmediate(resolve));
  for (const { code, locale } of ctrls.language.languages) {
    ctrls.language.setLanguage(code);
    hs.sync();
    assert.equal(docNavLabel(panel.ownerDocument), `agy ${ctrls.language.t('workspaceTabDashboard')}`);
    for (const [i, [value, unit]] of ages.entries()) {
      const row = panel.querySelector(`[data-account-row="${i}"]`);
      const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(new Date(addedAt));
      const age = new Intl.RelativeTimeFormat(locale, { style: 'short' }).format(-value, unit);
      assert.equal(row.querySelector('.hs-acc-sub').textContent, ctrls.language.t('accountsAddedDate', { date }), code);
      assert.equal(row.querySelector('.hs-acc-qmeta').textContent, ctrls.language.t('accountsQuotaCachedAge', { age }), code);
    }
    const recent = panel.querySelector('[data-account-row="recent"]');
    assert.equal(recent.querySelector('.hs-acc-sub'), null);
    assert.equal(recent.querySelector('.hs-acc-qmeta').textContent, ctrls.language.t('accountsQuotaCachedAge', { age: ctrls.language.t('accountsQuotaJustNow') }));
    assert.equal(panel.querySelector('[data-account-row="invalid"]').querySelector('.hs-acc-qmeta'), null);
  }
});

function docNavLabel(doc) { return doc.querySelector('.ag-pulse-sidebar-nav-label').textContent; }
