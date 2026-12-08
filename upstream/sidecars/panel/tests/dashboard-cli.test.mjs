import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactHomePath, runDashboardCli } from '../../../compat/dashboard-cli.mjs';

const execFileAsync = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL('../../../compat/dashboard-cli.mjs', import.meta.url));

async function createRuntimeSandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'pulse-dashboard-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const pluginRoot = join(home, '.gemini', 'config', 'plugins', 'antigravity-pulse');
  const xdgData = join(home, '.local', 'share');
  const xdgConfig = join(home, '.config');
  const dataDir = join(home, '.gemini', 'antigravity', 'sidecar_data', 'antigravity-pulse', 'panel', 'data');
  await mkdir(join(pluginRoot, 'skills', 'agy-handoff'), { recursive: true });
  await mkdir(join(pluginRoot, 'skills', 'agy-dashboard-help'), { recursive: true });
  await mkdir(join(xdgData, 'AntigravityPulse'), { recursive: true });
  await mkdir(join(xdgConfig, 'Antigravity'), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'antigravity-pulse', version: '1.0.21' }));
  await writeFile(join(pluginRoot, 'skills', 'agy-handoff', 'SKILL.md.disabled'), '---\nname: agy-handoff\n---\n');
  await writeFile(join(pluginRoot, 'skills', 'agy-dashboard-help', 'SKILL.md'), '---\nname: agy-dashboard-help\n---\n');
  const env = { XDG_DATA_HOME: xdgData, XDG_CONFIG_HOME: xdgConfig, ANTIGRAVITY_EXECUTABLE_DATA_DIR: dataDir };
  return { root, home, pluginRoot, xdgData, xdgConfig, dataDir, env };
}

test('dashboard-cli prefs get/set validates updates, merges barColors, bumps revision, and syncs handoffSkill', async t => {
  const { home, pluginRoot, env } = await createRuntimeSandbox(t);
  const opts = { platform: 'linux', home, env, pluginRoot, allowSourceDir: true };

  const initial = await runDashboardCli(['prefs', 'get'], opts);
  assert.equal(initial.language, null);
  assert.equal(initial.revision, 0);

  const first = await runDashboardCli([
    'prefs',
    'set',
    JSON.stringify({
      language: 'zh-CN',
      barPlacement: 'topbar',
      barOrder: ['context', 'quota', 'speed', 'cache'],
      barHidden: ['speed'],
      barColors: { speed: '#7C3AED', quota: '#16A34A' },
      handoffSkill: true,
    }),
  ], opts);
  assert.equal(first.language, 'zh-CN');
  assert.equal(first.barPlacement, 'topbar');
  assert.deepEqual(first.barOrder, ['context', 'quota', 'speed', 'cache']);
  assert.deepEqual(first.barHidden, ['speed']);
  assert.deepEqual(first.barColors, { speed: '#7c3aed', quota: '#16a34a' });
  assert.equal(first.handoffSkill, true);
  assert.ok(first.revision > 0);

  // Synced bundled agy-handoff skill file
  assert.match(await readFile(join(pluginRoot, 'skills', 'agy-handoff', 'SKILL.md'), 'utf8'), /agy-handoff/);

  // Partial barColors update preserves untouched slots and clears null slots
  const merged = await runDashboardCli([
    'prefs',
    'set',
    '-',
  ], {
    ...opts,
    readInput: async () => JSON.stringify({ barColors: { cacheHit: '#00D4FF', quota: null } }),
  });
  assert.equal(merged.language, 'zh-CN');
  assert.deepEqual(merged.barColors, { speed: '#7c3aed', cacheHit: '#00d4ff' });
  assert.ok(merged.revision > first.revision);

  // Empty barColors object clears all custom colors
  const cleared = await runDashboardCli(['prefs', 'set', '{"barColors":{}}'], opts);
  assert.deepEqual(cleared.barColors, {});
  assert.equal(cleared.barPlacement, 'topbar');

  // Invalid payloads fail without corrupting existing preferences
  await assert.rejects(() => runDashboardCli(['prefs', 'set', '{"language":"fr"}'], opts), /Invalid language/i);
  await assert.rejects(() => runDashboardCli(['prefs', 'set', '{"unknownKey":1}'], opts), /Invalid preferences request/i);
  await assert.rejects(() => runDashboardCli(['prefs', 'set', '{"barHidden":["speed","cache","quota","context"]}'], opts), /Invalid bar hidden/i);
  await assert.rejects(() => runDashboardCli(['prefs', 'set', 'not-json'], opts), /Invalid JSON/i);

  const afterError = await runDashboardCli(['prefs', 'get'], opts);
  assert.equal(afterError.language, 'zh-CN');
  assert.equal(afterError.barPlacement, 'topbar');
});

test('dashboard-cli status reports redacted runtime state and detects plugin conflicts without manage.py', async t => {
  const { home, pluginRoot, xdgData, xdgConfig, dataDir, env } = await createRuntimeSandbox(t);
  await writeFile(join(xdgData, 'AntigravityPulse', 'settings.json'), JSON.stringify({ mode: 'runtime', inline: true }));
  await writeFile(
    join(dataDir, 'integration-state.json'),
    JSON.stringify({
      state: 'attached',
      mode: 'runtime',
      hostVersion: '2.38.0',
      message: `Attached at ${home}/workspace`,
      windows: 1,
    })
  );
  await writeFile(join(xdgConfig, 'Antigravity', 'DevToolsActivePort'), '9222\n/devtools/browser/test\n');
  const conflictDir = join(home, '.gemini', 'config', 'plugins', 'agy-context-dashboard-dup');
  await mkdir(conflictDir, { recursive: true });
  await writeFile(join(conflictDir, 'plugin.json'), JSON.stringify({ name: 'antigravity-pulse', version: '1.0.20' }));

  const status = await runDashboardCli(['status'], { platform: 'linux', home, env, pluginRoot, allowSourceDir: true });
  assert.equal(status.pluginVersion, '1.0.21');
  assert.equal(status.installed, true);
  assert.equal(status.enabled, true);
  assert.equal(status.debugPortAvailable, true);
  assert.equal(status.hostVersion, '2.38.0');
  assert.equal(status.helpSkillActive, true);
  assert.equal(status.handoffSkillActive, false);
  assert.deepEqual(status.conflictingPluginDirectories, ['agy-context-dashboard-dup']);
  assert.equal(status.preferencesFile.replaceAll('\\', '/'), '~/.local/share/AntigravityPulse/preferences.json');
  assert.equal(status.inlineIntegration.message, 'Attached at ~/workspace');
  assert.equal(JSON.stringify(status).includes(home), false);

  await writeFile(join(xdgData, 'AntigravityPulse', 'preferences.json'), '{broken json');
  const degraded = await runDashboardCli(['status'], { platform: 'linux', home, env, pluginRoot, allowSourceDir: true });
  assert.match(degraded.preferencesError, /could not be read/i);
  assert.equal(Object.hasOwn(degraded, 'preferences'), false);
});

test('help skill preferences reference covers all user-facing keys in compat/preferences.mjs', async () => {
  const prefsSrc = await readFile(new URL('../../../compat/preferences.mjs', import.meta.url), 'utf8');
  const match = prefsSrc.match(/!\[([^\]]+)\]\.includes\(key\)/);
  assert.ok(match, 'expected preferences allowlist array in compat/preferences.mjs');
  const keys = Array.from(match[1].matchAll(/'([^']+)'/g), m => m[1])
    .filter(k => k !== 'languageGuideDismissed' && k !== 'usageGuideDismissed');
  const doc = await readFile(new URL('../../../skills/agy-dashboard-help/references/preferences.md', import.meta.url), 'utf8');
  const missing = keys.filter(k => !doc.includes(`\`${k}\``));
  assert.deepEqual(missing, []);
});

test('dashboard-cli handles Windows home path redaction and subprocess invocation', async t => {
  assert.equal(
    redactHomePath('C:\\Users\\Alice\\AppData\\Local\\AntigravityPulse\\preferences.json', 'C:\\Users\\Alice'),
    '~\\AppData\\Local\\AntigravityPulse\\preferences.json'
  );
  const { home, xdgData, xdgConfig, dataDir } = await createRuntimeSandbox(t);
  const childEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: xdgData,
    APPDATA: xdgConfig,
    XDG_DATA_HOME: xdgData,
    XDG_CONFIG_HOME: xdgConfig,
    ANTIGRAVITY_EXECUTABLE_DATA_DIR: dataDir,
  };
  const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, 'prefs', 'get'], { env: childEnv });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.revision, 0);
  if (process.platform !== 'win32') {
    const linkPath = join(home, 'dashboard-cli-link.mjs');
    await symlink(CLI_PATH, linkPath);
    const { stdout: linkOut } = await execFileAsync(process.execPath, [linkPath, 'prefs', 'get'], { env: childEnv });
    assert.equal(JSON.parse(linkOut).revision, 0);
  }
  await assert.rejects(
    () => execFileAsync(process.execPath, [CLI_PATH, 'prefs', 'set', '{"language":"bad"}'], { env: childEnv }),
    err => err.code === 1 && /Invalid language/i.test(err.stderr)
  );
});
