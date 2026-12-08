import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  PANEL_THEMES,
  PANEL_WALLPAPER_PRESETS,
  PreferencesStore,
  validatePanelTheme,
  validatePanelWallpaper,
} from '../../../compat/preferences.mjs';
import {
  MAX_WALLPAPER_BYTES,
  WallpaperStore,
  detectImageType,
  decodeWallpaperBase64,
} from '../wallpaper-store.mjs';

const require = createRequire(import.meta.url);
const createDashboardI18n = require('../../../compat/i18n.cjs');
const createAgPulseTheme = require('../../../compat/theme.cjs');

// Minimal valid binary headers for PNG, JPEG, WebP, and GIF.
const SAMPLE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const SAMPLE_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from('VP8 ')]);
const SAMPLE_GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary');

test('PreferencesStore validates, persists, and recovers panelTheme and panelWallpaper safely', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-pulse-panel-appearance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'preferences.json');
  const store = new PreferencesStore({ file });

  const initial = await store.get();
  assert.equal(initial.panelTheme, undefined);
  assert.equal(initial.panelWallpaper, undefined);
  assert.deepEqual(PANEL_THEMES, ['host', 'tokyo-night', 'catppuccin', 'nord', 'warm-paper', 'matcha']);
  assert.deepEqual(PANEL_WALLPAPER_PRESETS, ['aurora', 'dawn', 'nebula', 'paper-grain']);

  for (const preset of PANEL_THEMES) {
    await store.set({ panelTheme: preset });
    const reloaded = await new PreferencesStore({ file }).get();
    assert.equal(reloaded.panelTheme, preset);
  }

  await store.set({ panelWallpaper: { type: 'preset', id: 'paper-grain', scrim: 72, blur: 6, cardOpacity: 85 } });
  const reloadedPreset = await new PreferencesStore({ file }).get();
  assert.deepEqual(reloadedPreset.panelWallpaper, {
    type: 'preset', id: 'paper-grain', scrim: 72, blur: 6, cardOpacity: 85, rev: 0,
  });

  await store.set({ panelWallpaper: { type: 'custom', scrim: 64, blur: 4, cardOpacity: 80, rev: 123456 } });
  const reloadedCustom = await new PreferencesStore({ file }).get();
  assert.deepEqual(reloadedCustom.panelWallpaper, {
    type: 'custom', scrim: 64, blur: 4, cardOpacity: 80, rev: 123456,
  });

  for (const badTheme of ['neon', '', null, 42, []]) {
    assert.throws(() => validatePanelTheme(badTheme), /Invalid panel theme preference/);
    await assert.rejects(() => store.set({ panelTheme: badTheme }), /Invalid panel theme preference/);
  }
  for (const badWp of [
    null,
    'aurora',
    { type: 'svg' },
    { type: 'preset', id: 'unknown' },
    { type: 'none', scrim: 5 },
    { type: 'none', blur: 99 },
    { type: 'none', cardOpacity: 20 },
    { type: 'custom', dataUrl: 'data:image/png;base64,AAAA' },
  ]) {
    assert.throws(() => validatePanelWallpaper(badWp), /Invalid panel wallpaper preference/);
    await assert.rejects(() => store.set({ panelWallpaper: badWp }), /Invalid panel wallpaper preference/);
  }

  await writeFile(file, JSON.stringify({
    schema: 1,
    language: 'zh-CN',
    panelTheme: 'bogus',
    panelWallpaper: { type: 'preset', id: 'aurora', scrim: 999, blur: -5, cardOpacity: 10 },
    revision: 9,
  }));
  const recovered = await store.get();
  assert.equal(recovered.panelTheme, undefined);
  assert.deepEqual(recovered.panelWallpaper, {
    type: 'preset', id: 'aurora', scrim: 92, blur: 0, cardOpacity: 60, rev: 0,
  });
});

test('runtime bridges whitelist panelTheme and panelWallpaper', async () => {
  for (const rel of ['../../../compat/ipc-host.cjs', '../../../compat/runtime-ui.mjs']) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.ok(src.includes("'panelTheme'"), `${rel} must whitelist panelTheme`);
    assert.ok(src.includes("'panelWallpaper'"), `${rel} must whitelist panelWallpaper`);
  }
});

test('WallpaperStore validates magic bytes, rejects SVG/oversize, replaces atomically, and deletes cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-pulse-wallpaper-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new WallpaperStore({ dir });

  assert.equal(await store.read(), null);
  assert.deepEqual(detectImageType(SAMPLE_PNG), { ext: '.png', mime: 'image/png' });
  assert.deepEqual(detectImageType(SAMPLE_JPEG), { ext: '.jpg', mime: 'image/jpeg' });
  assert.deepEqual(detectImageType(SAMPLE_WEBP), { ext: '.webp', mime: 'image/webp' });
  assert.deepEqual(detectImageType(SAMPLE_GIF), { ext: '.gif', mime: 'image/gif' });
  assert.equal(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);

  for (const bad of [
    '',
    'not-valid-base64!!!',
    `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64'),
    Buffer.from('<!doctype html><html></html>').toString('base64'),
  ]) {
    assert.throws(() => decodeWallpaperBase64(bad));
    await assert.rejects(() => store.saveFromBase64(bad));
  }

  const oversize = Buffer.alloc(MAX_WALLPAPER_BYTES + 64, 0);
  SAMPLE_PNG.copy(oversize, 0);
  assert.throws(() => decodeWallpaperBase64(oversize.toString('base64')), /4 MiB/);

  const savedPng = await store.saveFromBase64(`data:image/png;base64,${SAMPLE_PNG.toString('base64')}`);
  assert.equal(savedPng.ok, true);
  assert.equal(savedPng.mime, 'image/png');
  assert.equal(savedPng.bytes, SAMPLE_PNG.length);
  const readPng = await store.read();
  assert.equal(readPng.mime, 'image/png');
  assert.deepEqual(readPng.buffer, SAMPLE_PNG);

  // Replacing PNG with WebP must delete stale PNG file so only one wallpaper exists on disk.
  const savedWebp = await store.saveFromBase64(`data:image/webp;base64,${SAMPLE_WEBP.toString('base64')}`);
  assert.equal(savedWebp.mime, 'image/webp');
  const files = await readdir(dir);
  assert.deepEqual(files, ['panel-wallpaper.webp']);
  const readWebp = await store.read();
  assert.equal(readWebp.mime, 'image/webp');
  assert.deepEqual(readWebp.buffer, SAMPLE_WEBP);

  await store.remove();
  assert.equal(await store.read(), null);
  assert.deepEqual(await readdir(dir), []);
});

test('theme exposes panelTheme presets without polluting inline bar skins and i18n connects controllers', () => {
  const theme = createAgPulseTheme();
  assert.equal(theme.SKIN_PRESETS, undefined);
  assert.deepEqual(theme.PANEL_THEME_IDS, ['host', 'tokyo-night', 'catppuccin', 'nord', 'warm-paper', 'matcha']);
  assert.equal(theme.normalizePanelTheme('nord'), 'nord');
  assert.equal(theme.normalizePanelTheme('invalid'), 'host');
  for (const id of theme.PANEL_THEME_IDS.filter(k => k !== 'host')) {
    const spec = theme.PANEL_THEMES[id];
    assert.ok(spec && ['dark', 'light'].includes(spec.mode));
    for (const key of ['background', 'card', 'foreground', 'accent']) {
      assert.match(spec[key], /^#[0-9a-f]{6}$/i);
    }
  }

  const keys = [
    'panelAppearance', 'panelThemeButton', 'panelThemeLabel', 'panelThemeHost', 'panelThemeTokyoNight',
    'panelThemeCatppuccin', 'panelThemeNord', 'panelThemeWarmPaper', 'panelThemeMatcha',
    'panelWallpaperLabel', 'panelWallpaperHint', 'wallpaperNone', 'wallpaperAurora',
    'wallpaperDawn', 'wallpaperNebula', 'wallpaperPaperGrain', 'wallpaperCustom',
    'wallpaperUpload', 'wallpaperUploadInPanel', 'wallpaperRemove', 'wallpaperMoodVivid',
    'wallpaperMoodBalanced', 'wallpaperMoodReadable', 'wallpaperScrim', 'wallpaperBlur',
    'wallpaperCardOpacity', 'wallpaperReset', 'wallpaperUploadFailed',
    'panelThemeSaveFailed', 'panelWallpaperSaveFailed',
  ];
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    const i18n = createDashboardI18n(locale);
    for (const k of keys) {
      assert.notEqual(i18n.t(k), k, `missing ${k} in ${locale}`);
      assert.ok(i18n.t(k).length > 0);
    }
  }
});

test('i18n connectPanelTheme and connectPanelWallpaper sync revisions and reset cleanly', async () => {
  const i18n = createDashboardI18n('zh-CN');
  let cachedTheme = null;
  const themeCtrl = i18n.connectPanelTheme({
    initial: null,
    cache: v => { cachedTheme = v; },
    write: async input => ({ panelTheme: input.panelTheme, revision: 2 }),
  });
  assert.equal(themeCtrl.value, 'host');
  await themeCtrl.choose('tokyo-night');
  assert.equal(themeCtrl.value, 'tokyo-night');
  assert.equal(cachedTheme, 'tokyo-night');
  themeCtrl.sync({ panelTheme: 'warm-paper', revision: 3 });
  assert.equal(themeCtrl.value, 'warm-paper');
  themeCtrl.dispose();

  let cachedWp = null;
  const wpCtrl = i18n.connectPanelWallpaper({
    initial: null,
    cache: v => { cachedWp = v; },
    write: async input => ({ panelWallpaper: input.panelWallpaper, revision: 4 }),
  });
  assert.equal(wpCtrl.value.type, 'none');
  await wpCtrl.set({ type: 'preset', id: 'aurora', scrim: 58, blur: 6, cardOpacity: 78 });
  assert.deepEqual(wpCtrl.value, { type: 'preset', id: 'aurora', scrim: 58, blur: 6, cardOpacity: 78, rev: 0 });
  assert.equal(cachedWp.id, 'aurora');
  await wpCtrl.reset();
  assert.equal(wpCtrl.value.type, 'none');
  wpCtrl.dispose();
});
