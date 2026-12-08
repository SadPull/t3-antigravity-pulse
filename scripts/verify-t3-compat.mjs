#!/usr/bin/env node
// Automated compatibility gate verifying that the T3 Code adapter layer works
// cleanly with the synced upstream `antigravity-pulse` runtime before releasing.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UPSTREAM = join(ROOT, 'upstream');
const T3_DIR = join(ROOT, 't3');

function assert(cond, msg) {
  if (!cond) throw new Error(`Compat verification failed: ${msg}`);
}

async function main() {
  // 1. Check upstream manifest
  const manifestPath = join(UPSTREAM, 'plugin.json');
  assert(existsSync(manifestPath), 'upstream/plugin.json missing');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  assert(manifest.name === 'antigravity-pulse', `unexpected plugin name: ${manifest.name}`);
  assert(/^\d+\.\d+\.\d+$/.test(String(manifest.version || '')), `invalid upstream version: ${manifest.version}`);
  console.log(`[1/5] Upstream manifest verified: antigravity-pulse v${manifest.version}`);

  // 2. Verify every required ESM module and named export that t3-pulse-runtime.mjs imports
  const requiredExports = [
    ['compat/runtime-ui.mjs', ['RuntimeUi', 'makeRendererSource', 'validTarget']],
    ['compat/preferences.mjs', ['PreferencesStore']],
    ['sidecars/panel/metrics.mjs', ['trajectoryMetrics', 'quotaMetrics']],
    ['sidecars/panel/composition.mjs', ['compositionMetrics']],
    ['sidecars/panel/transcript.mjs', ['TranscriptReader']],
    ['sidecars/panel/usage.mjs', ['DesktopUsage', 'UsageLedger', 'LOCAL_SCOPE', 'usageRecords', 'createUsageModelNormalizer']],
    ['sidecars/panel/pricing.mjs', ['estimateModelsCost']],
    ['sidecars/panel/quota-snapshots.mjs', ['QuotaSnapshotStore', 'maskAccountEmail', 'extractAccountPlanTag']],
    ['sidecars/panel/live-sessions.mjs', ['extractLiveActivity']],
    ['sidecars/panel/audit.mjs', ['buildSessionAudit', 'readTranscriptStepEstimates', 'buildAuditFromTranscript']],
    ['sidecars/panel/request-logs.mjs', ['buildConvLookup', 'convHashFor', 'enrichRequestRow', 'queryRowsInMemory', 'mergeSparseRequestRow']],
    ['sidecars/panel/handoff.mjs', ['buildIncomingHandoffPrompt']],
    ['sidecars/panel/panel-source.mjs', ['panelAppSource', 'panelPageSource']],
    ['sidecars/panel/insights.mjs', ['InsightsScanner']],
  ];

  for (const [relPath, names] of requiredExports) {
    const full = join(UPSTREAM, relPath);
    assert(existsSync(full), `missing upstream module ${relPath}`);
    const mod = await import(pathToFileURL(full).href);
    for (const sym of names) {
      assert(mod[sym] !== undefined, `missing export ${sym} in ${relPath}`);
    }
  }
  console.log(`[2/5] Verified ${requiredExports.length} required upstream ESM modules and all named exports`);

  // 3. Verify CJS renderer modules and compile renderer bundle syntax
  const cjsFiles = [
    'compat/i18n.cjs',
    'compat/inline-widget.cjs',
    'compat/theme.cjs',
    'compat/host-settings.cjs',
    'compat/usage-ui.cjs',
    'compat/update-ui.cjs',
  ];
  for (const rel of cjsFiles) {
    const full = join(UPSTREAM, rel);
    assert(existsSync(full), `missing ${rel}`);
    const content = readFileSync(full, 'utf8');
    assert(content.includes('module.exports = '), `${rel} missing 'module.exports = '`);
  }
  const { makeRendererSource } = await import(pathToFileURL(join(UPSTREAM, 'compat/runtime-ui.mjs')).href);
  const testBundle = makeRendererSource(
    readFileSync(join(UPSTREAM, 'compat/i18n.cjs'), 'utf8'),
    readFileSync(join(UPSTREAM, 'compat/inline-widget.cjs'), 'utf8'),
    readFileSync(join(UPSTREAM, 'compat/theme.cjs'), 'utf8'),
    't3pulse',
    5,
    ''
  );
  new vm.Script(testBundle, { filename: 't3-pulse-bundle.js' });
  console.log(`[3/5] Verified CJS widget modules & compiled renderer bundle (${testBundle.length} bytes)`);

  // 4. Execute t3-pulse-runtime.mjs --check-only
  const runtimePath = join(T3_DIR, 't3-pulse-runtime.mjs');
  const nodeCheck = spawnSync(process.execPath, ['--check', runtimePath], { encoding: 'utf8' });
  assert(nodeCheck.status === 0, `node --check failed: ${nodeCheck.stderr}`);

  const selfTest = spawnSync(process.execPath, [runtimePath, '--check-only'], {
    encoding: 'utf8',
    env: { ...process.env, T3_PULSE_ROOT: UPSTREAM },
  });
  assert(selfTest.status === 0, `runtime --check-only failed: ${selfTest.stderr || selfTest.stdout}`);
  const parsed = JSON.parse(selfTest.stdout.trim());
  assert(parsed.ok === true, 'runtime --check-only returned ok != true');
  assert(parsed.pluginVersion === manifest.version, `version mismatch: ${parsed.pluginVersion} vs ${manifest.version}`);
  assert(parsed.bundleBytes > 100_000, `suspiciously small bundle: ${parsed.bundleBytes}`);
  console.log(`[4/5] t3-pulse-runtime.mjs --check-only passed (v${parsed.pluginVersion}, repo=${parsed.updateRepo})`);

  // 5. Verify Python syntax of bridge, launcher, and updater
  const pyBin = process.platform === 'win32' ? 'python' : 'python3';
  const pyFiles = [
    join(T3_DIR, 'antigravity-quota-bridge.pyw'),
    join(T3_DIR, 't3-pulse-launcher.pyw'),
    join(T3_DIR, 't3-update-worker.py'),
    join(ROOT, 'scripts', 'sync-upstream.py'),
    join(ROOT, 'scripts', 'build-release.py'),
  ];
  const pyCheck = spawnSync(pyBin, ['-B', '-m', 'py_compile', ...pyFiles], { encoding: 'utf8' });
  assert(pyCheck.status === 0, `py_compile failed: ${pyCheck.stderr}`);
  console.log(`[5/5] Verified Python compilation for all ${pyFiles.length} scripts`);
  console.log('ALL T3 COMPATIBILITY CHECKS PASSED!');
}

main().catch(err => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
