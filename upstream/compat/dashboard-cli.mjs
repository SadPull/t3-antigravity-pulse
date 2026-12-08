import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { platformPaths } from './platform.mjs';
import { PreferencesStore } from './preferences.mjs';

const DEFAULT_PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readJsonFile(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function redactHomePath(value, home = homedir()) {
  if (typeof value !== 'string' || !home) return value;
  const trimmed = home.replace(/[\\/]+$/, '');
  if (!trimmed) return value;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const slashVariant = trimmed.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = value.replace(new RegExp(escaped, 'gi'), '~');
  if (slashVariant !== escaped) out = out.replace(new RegExp(slashVariant, 'gi'), '~');
  return out;
}

function redactStrings(value, home) {
  if (typeof value === 'string') return redactHomePath(value, home);
  if (Array.isArray(value)) return value.map(item => redactStrings(item, home));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = redactStrings(item, home);
  return out;
}

function findConflictingPluginDirs(pluginRoot) {
  const parent = dirname(pluginRoot);
  const selfName = basename(pluginRoot);
  if (basename(parent) !== 'plugins' || !existsSync(parent)) return [];
  const conflicts = [];
  try {
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === selfName) continue;
      const manifest = readJsonFile(join(parent, entry.name, 'plugin.json'));
      if (manifest?.name === 'antigravity-pulse') conflicts.push(entry.name);
    }
  } catch {
    return [];
  }
  return conflicts.sort();
}

async function readStdin() {
  let chunks = '';
  for await (const chunk of process.stdin) chunks += chunk;
  return chunks;
}

export async function runDashboardCli(
  argv,
  {
    platform = process.platform,
    home = homedir(),
    env = process.env,
    pluginRoot = DEFAULT_PLUGIN_ROOT,
    allowSourceDir = false,
    readInput = readStdin,
  } = {}
) {
  const paths = platformPaths({ platform, home, env });
  const preferencesFile = join(dirname(paths.settings), 'preferences.json');
  const store = new PreferencesStore({ file: preferencesFile, pluginRoot, allowSourceDir });
  const [group, action, ...rest] = argv;

  if (group === 'status' && !action) {
    const manifest = readJsonFile(join(pluginRoot, 'plugin.json'), {});
    const installed = existsSync(join(pluginRoot, 'plugin.json'));
    const pluginConfig = readJsonFile(paths.pluginConfig, {});
    const enabled = installed && pluginConfig?.plugins?.['antigravity-pulse']?.enabled !== false;
    const savedSettings = readJsonFile(paths.settings, {});
    const inlineIntegration = redactStrings(
      readJsonFile(join(paths.data, 'integration-state.json'), null),
      home
    );
    let preferences = null;
    let preferencesError = null;
    try {
      preferences = await store.get();
    } catch (error) {
      preferencesError = error?.message || 'Preferences could not be read';
    }
    return {
      pluginVersion: typeof manifest?.version === 'string' ? manifest.version : null,
      platform,
      arch: process.arch,
      installed,
      enabled,
      integrationMode: typeof savedSettings?.mode === 'string' ? savedSettings.mode : 'runtime',
      inlineEnabled: savedSettings?.inline !== false,
      debugPortAvailable: existsSync(join(paths.profile, 'DevToolsActivePort')),
      hostVersion: typeof inlineIntegration?.hostVersion === 'string' ? inlineIntegration.hostVersion : null,
      inlineIntegration,
      conflictingPluginDirectories: findConflictingPluginDirs(pluginRoot),
      handoffSkillActive: existsSync(join(pluginRoot, 'skills', 'agy-handoff', 'SKILL.md')),
      helpSkillActive: existsSync(join(pluginRoot, 'skills', 'agy-dashboard-help', 'SKILL.md')),
      preferencesFile: redactHomePath(preferencesFile, home),
      preferencesExists: existsSync(preferencesFile),
      ...(preferencesError ? { preferencesError } : { preferences }),
    };
  }

  if (group === 'prefs' && action === 'get' && rest.length === 0) {
    return await store.get();
  }

  if (group === 'prefs' && action === 'set') {
    const raw = rest.length === 1 && rest[0] === '-'
      ? await readInput()
      : rest.length === 1
        ? rest[0]
        : null;
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new Error('Usage: dashboard-cli.mjs prefs set <json|->');
    }
    let patch;
    try {
      patch = JSON.parse(raw);
    } catch {
      throw new Error('Invalid JSON payload');
    }
    if (!isPlainObject(patch) || Object.keys(patch).length === 0) {
      throw new Error('Preference payload must be a non-empty JSON object');
    }
    // Preserve untouched barColors slots on partial updates; `{}` still clears all custom colors.
    if (isPlainObject(patch.barColors) && Object.keys(patch.barColors).length > 0) {
      let currentColors = {};
      try {
        const current = await store.get();
        if (isPlainObject(current.barColors)) currentColors = current.barColors;
      } catch {
        currentColors = {};
      }
      patch = { ...patch, barColors: { ...currentColors, ...patch.barColors } };
    }
    return await store.set(patch);
  }

  throw new Error('Usage: dashboard-cli.mjs <status | prefs get | prefs set <json|->>');
}

function isMainEntry(argPath, moduleUrl) {
  if (!argPath) return false;
  const modulePath = fileURLToPath(moduleUrl);
  try {
    return realpathSync(argPath) === realpathSync(modulePath);
  } catch {
    return resolve(argPath) === resolve(modulePath);
  }
}

if (isMainEntry(process.argv[1], import.meta.url)) {
  runDashboardCli(process.argv.slice(2))
    .then(result => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    })
    .catch(error => {
      process.stderr.write(`${error?.message || String(error)}\n`);
      process.exitCode = 1;
    });
}
