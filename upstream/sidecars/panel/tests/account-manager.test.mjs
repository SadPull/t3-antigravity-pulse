import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import {
  GO_KEYRING_B64_PREFIX,
  KEYRING_ACCOUNT,
  KEYRING_SERVICE,
  VAULT_KEY_ACCOUNT,
  VAULT_KEY_SERVICE,
  WIN_CRED_MAX_BYTES,
  clearDesktopUserScope,
  createOsKeychainAdapter,
  decodeDarwinKeyringSecret,
  encodeDarwinKeyringSecret,
  encodeWindowsCredential,
  standaloneFallbackTokenPath,
  syncStandaloneFallbackFile,
  validateWindowsCredentialSize,
} from '../account-keychain.mjs';
import {
  AccountManager,
  decryptVaultPayload,
  detectGatewayInUse,
  discoverNativeGeminiCredentialFiles,
  encryptVaultPayload,
  expandHomePath,
  extractCredentialsFromJson,
  extractOAuthUrl,
  inspectCredentialHealth,
  isLoggedOutMetadataJson,
  parseAuthorizationUrl,
  parseCredentialIdentity,
  resolveAgyCli,
  validateAcpLoginPaste,
} from '../account-manager.mjs';
import { QuotaSnapshotStore } from '../quota-snapshots.mjs';

const require = createRequire(import.meta.url);
const createHostSettings = require('../../../compat/host-settings.cjs');
const createDashboardI18n = require('../../../compat/i18n.cjs');

const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');

function makeJwt(claims) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${head}.${body}.signature_placeholder`;
}

function makeLegacyCredential({ sub, email, name = 'Test User', accessToken = 'ya29.access', refreshToken = '1//refresh', extra = {} }) {
  return JSON.stringify({
    token: {
      access_token: accessToken,
      token_type: 'Bearer',
      refresh_token: refreshToken,
      expiry: '2026-12-08T10:00:00Z',
      expires_in: 3599,
    },
    auth_method: 'oauth',
    id_token: makeJwt({ sub, email, name }),
    ...extra,
  });
}

function makeModernCredential({ email, accessToken = 'ya29.modern', refreshToken = '1//modern-rt', extra = {} }) {
  return JSON.stringify({
    token: {
      access_token: accessToken,
      token_type: 'Bearer',
      refresh_token: refreshToken,
      expiry: '2026-12-08T12:00:00Z',
    },
    id_token_email: email,
    ...extra,
  });
}

function createMemoryKeychain({ initialCredential = null, platform = 'darwin', home = '/tmp/home', profileDir = '/tmp/profile', failNextWrite = false, corruptReadBack = false } = {}) {
  const secrets = new Map();
  if (initialCredential !== null) {
    secrets.set(`${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`, initialCredential);
  }
  const vaultKey = randomBytes(32);
  let writeCount = 0;
  let deleteCount = 0;
  let shouldFailWrite = failNextWrite;
  let shouldCorruptRead = corruptReadBack;

  return {
    platform,
    supported: true,
    profileDir,
    secrets,
    get writeCount() { return writeCount; },
    get deleteCount() { return deleteCount; },
    setFailNextWrite(v) { shouldFailWrite = v; },
    setCorruptReadBack(v) { shouldCorruptRead = v; },
    async readSecret(s, a) { return secrets.has(`${s}:${a}`) ? secrets.get(`${s}:${a}`) : null; },
    async writeSecret(s, a, v) { secrets.set(`${s}:${a}`, v); },
    async deleteSecret(s, a) { deleteCount++; secrets.delete(`${s}:${a}`); },
    async readAntigravityCredential() {
      const val = secrets.has(`${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`)
        ? secrets.get(`${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`)
        : null;
      if (shouldCorruptRead && val) return '{"corrupted":true}';
      return val;
    },
    async writeAntigravityCredential(rawJson) {
      writeCount++;
      if (shouldFailWrite) {
        shouldFailWrite = false;
        throw new Error('simulated keychain write failure');
      }
      secrets.set(`${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`, rawJson);
    },
    async deleteAntigravityCredential() {
      deleteCount++;
      secrets.delete(`${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`);
    },
    async readOrCreateVaultKey() { return vaultKey; },
    syncStandaloneFallbackFile: rawJson => syncStandaloneFallbackFile(rawJson, { home }),
    clearDesktopUserScope: () => clearDesktopUserScope({ profileDir }),
    clearCachedVaultKey() {},
  };
}

function createFakeSpawnChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.exitCode = null;
  child.stdinChunks = [];
  child.stdin.on('data', chunk => child.stdinChunks.push(chunk.toString('utf8')));
  child.kill = () => {
    child.killed = true;
    child.exitCode = 143;
    setImmediate(() => child.emit('close', 143));
    return true;
  };
  child.finish = code => {
    child.exitCode = code;
    child.emit('close', code);
  };
  return child;
}

test('macOS go-keyring-base64 encode/decode and Windows 2560-byte size guard', () => {
  const raw = makeLegacyCredential({ sub: 'sub-1', email: 'alice@example.com' });
  const encoded = encodeDarwinKeyringSecret(raw);
  assert.ok(encoded.startsWith(GO_KEYRING_B64_PREFIX));
  assert.equal(decodeDarwinKeyringSecret(encoded), raw);
  // Hex-encoded output from /usr/bin/security -w
  const hexEncoded = Buffer.from(encoded, 'utf8').toString('hex');
  assert.equal(decodeDarwinKeyringSecret(hexEncoded), raw);
  // Plain JSON passthrough
  assert.equal(decodeDarwinKeyringSecret(raw), raw);

  assert.equal(validateWindowsCredentialSize('{"a":"ok"}'), 10);
  const exact = 'a'.repeat(WIN_CRED_MAX_BYTES);
  assert.equal(validateWindowsCredentialSize(exact), WIN_CRED_MAX_BYTES);
  const tooBig = 'a'.repeat(WIN_CRED_MAX_BYTES + 1);
  assert.throws(() => validateWindowsCredentialSize(tooBig), err => err.code === 'CREDENTIAL_TOO_LARGE');
  // Multi-byte UTF-8 counts bytes, not UTF-16 code units
  const multiByteTooBig = '汉'.repeat(900); // 2700 UTF-8 bytes
  assert.throws(() => validateWindowsCredentialSize(multiByteTooBig), err => err.code === 'CREDENTIAL_TOO_LARGE');
});

test('OS keychain adapters keep secrets out of argv on macOS, Linux, and Windows', async () => {
  const spawnCalls = [];
  const execCalls = [];
  const fakeSpawn = (file, args, options) => {
    const child = createFakeSpawnChild();
    const record = { file, args, options, stdin: '' };
    spawnCalls.push(record);
    child.stdin.on('data', c => { record.stdin += c.toString('utf8'); });
    child.stdin.on('end', () => {
      if (file === 'powershell.exe' && record.stdin.includes('ReadB64')) {
        child.stdout.write('__NOT_FOUND__');
      }
      child.finish(0);
    });
    return child;
  };
  const fakeExec = async (file, args) => {
    execCalls.push({ file, args });
    const err = new Error('not found');
    err.code = file === '/usr/bin/security' ? 44 : 1;
    err.stderr = file === '/usr/bin/security' ? 'The specified item could not be found' : '';
    throw err;
  };

  // macOS: write via security -i stdin (-w "go-keyring-base64:..."), stays under 4096B even for 1.8KB id_token payloads
  const mac = createOsKeychainAdapter({ platform: 'darwin', execFileImpl: fakeExec, spawnImpl: fakeSpawn });
  assert.equal(await mac.readAntigravityCredential(), null);
  const sample = makeModernCredential({ email: 'mac@example.com', accessToken: 'SECRET_MAC_TOKEN' });
  await mac.writeAntigravityCredential(sample);
  assert.equal(spawnCalls[0].file, '/usr/bin/security');
  assert.deepEqual(spawnCalls[0].args, ['-i']);
  assert.equal(spawnCalls[0].args.join(' ').includes('SECRET_MAC_TOKEN'), false);
  assert.match(spawnCalls[0].stdin, /^add-generic-password -U -s gemini -a antigravity -w "go-keyring-base64:[A-Za-z0-9+/=]+"$/m);

  // macOS: 1.8KB credential with id_token fits well below 4000B stdin limit (whereas hex encoding would have overflowed 4096B)
  const bigIdTokenCred = makeLegacyCredential({ sub: 'sub-big', email: 'big@example.com', accessToken: 'ya29.' + 'A'.repeat(400), refreshToken: '1//' + 'R'.repeat(300), extra: { id_token: makeJwt({ sub: 'sub-big', email: 'big@example.com', pad: 'P'.repeat(900) }) } });
  assert.ok(Buffer.byteLength(bigIdTokenCred, 'utf8') > 1700);
  await mac.writeAntigravityCredential(bigIdTokenCred);
  assert.ok(spawnCalls[1].stdin.length <= 4000, `expected <= 4000B, got ${spawnCalls[1].stdin.length}`);

  // macOS: security -i exit 0 with non-empty stderr MUST fail
  const macStderrFail = createOsKeychainAdapter({
    platform: 'darwin',
    execFileImpl: fakeExec,
    spawnImpl: () => {
      const child = createFakeSpawnChild();
      child.stdin.on('end', () => {
        child.stderr.write('security: SecKeychainItemModifyAttributesAndData: errSecAuthFailed\n');
        child.finish(0);
      });
      return child;
    },
  });
  await assert.rejects(() => macStderrFail.writeAntigravityCredential(sample), err => err.code === 'KEYCHAIN_WRITE_FAILED');

  // macOS: >4000B payload falls back cleanly to execFile argv
  const execWriteCalls = [];
  const macFallback = createOsKeychainAdapter({
    platform: 'darwin',
    execFileImpl: async (file, args) => { execWriteCalls.push({ file, args }); return { stdout: '', stderr: '' }; },
    spawnImpl: fakeSpawn,
  });
  await macFallback.writeAntigravityCredential(makeModernCredential({ email: 'huge@example.com', accessToken: 'A'.repeat(3200) }));
  assert.equal(execWriteCalls.length, 1);
  assert.equal(execWriteCalls[0].file, '/usr/bin/security');
  assert.equal(execWriteCalls[0].args[0], 'add-generic-password');

  // Linux: write via secret-tool stdin, missing secret-tool returns KEYCHAIN_UNAVAILABLE
  const linux = createOsKeychainAdapter({ platform: 'linux', execFileImpl: fakeExec, spawnImpl: fakeSpawn });
  assert.equal(await linux.readAntigravityCredential(), null);
  await linux.writeAntigravityCredential(sample);
  const linuxWrite = spawnCalls.at(-1);
  assert.equal(linuxWrite.file, 'secret-tool');
  assert.equal(linuxWrite.args.join(' ').includes('SECRET_MAC_TOKEN'), false);
  assert.equal(linuxWrite.stdin, sample);

  // Windows: auto-slims oversized legacy id_token credentials by preserving id_token_email
  const winOversizedLegacy = JSON.stringify({
    token: { access_token: 'ya29.win', refresh_token: '1//win-rt' },
    auth_method: 'consumer',
    id_token: makeJwt({ sub: 'sub-win', email: 'win.user@example.com', pad: 'Z'.repeat(2200) }),
  });
  assert.ok(Buffer.byteLength(winOversizedLegacy, 'utf8') > WIN_CRED_MAX_BYTES);
  const winSlimmed = encodeWindowsCredential(winOversizedLegacy);
  assert.ok(Buffer.byteLength(winSlimmed, 'utf8') <= WIN_CRED_MAX_BYTES);
  assert.equal(JSON.parse(winSlimmed).id_token, undefined);
  assert.equal(JSON.parse(winSlimmed).id_token_email, 'win.user@example.com');

  const linuxMissing = createOsKeychainAdapter({
    platform: 'linux',
    execFileImpl: async () => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; throw e; },
    spawnImpl: fakeSpawn,
  });
  await assert.rejects(() => linuxMissing.readAntigravityCredential(), err => err.code === 'KEYCHAIN_UNAVAILABLE');

  const linuxHeadlessDbus = createOsKeychainAdapter({
    platform: 'linux',
    execFileImpl: async () => {
      const e = new Error('secret-tool exited with code 1');
      e.code = 1;
      e.stderr = 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY';
      throw e;
    },
    spawnImpl: fakeSpawn,
  });
  await assert.rejects(() => linuxHeadlessDbus.readAntigravityCredential(), err => err.code === 'KEYCHAIN_UNAVAILABLE');

  // Windows: write via powershell stdin + env, rejects oversized payloads before spawn
  const win = createOsKeychainAdapter({ platform: 'win32', execFileImpl: fakeExec, spawnImpl: fakeSpawn });
  assert.equal(await win.readAntigravityCredential(), null);
  await win.writeAntigravityCredential(sample);
  const winWrite = spawnCalls.at(-1);
  assert.equal(winWrite.file, 'powershell.exe');
  assert.equal(winWrite.args.join(' ').includes('SECRET_MAC_TOKEN'), false);
  assert.equal(winWrite.options.env.AG_PULSE_KC_TARGET, `${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`);
  assert.equal(Buffer.from(winWrite.options.env.AG_PULSE_KC_VALUE_B64, 'base64').toString('utf8'), sample);
  await assert.rejects(
    () => win.writeAntigravityCredential('x'.repeat(WIN_CRED_MAX_BYTES + 5)),
    err => err.code === 'CREDENTIAL_TOO_LARGE',
  );
});

test('fallback file sync only updates existing regular files and Desktop scope cleanup ignores absent/symlink targets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const profileDir = join(dir, 'profile');
  await mkdir(join(home, '.gemini'), { recursive: true });
  await mkdir(profileDir, { recursive: true });

  // 1. Absent fallback file must NOT be created
  const absentRes = await syncStandaloneFallbackFile('{"token":{"access_token":"a"}}', { home });
  assert.deepEqual(absentRes, { synced: false, reason: 'absent' });
  await assert.rejects(() => readFile(standaloneFallbackTokenPath(home), 'utf8'));

  // 2. Existing regular fallback file IS updated atomically with 0600 permissions
  const fbPath = standaloneFallbackTokenPath(home);
  await writeFile(fbPath, '{"old":true}', 'utf8');
  const updatedJson = '{"token":{"access_token":"new-tok"}}';
  const okRes = await syncStandaloneFallbackFile(updatedJson, { home });
  assert.deepEqual(okRes, { synced: true });
  assert.equal(await readFile(fbPath, 'utf8'), updatedJson);
  if (process.platform !== 'win32') {
    const mode = (await stat(fbPath)).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  // 3. Desktop credential-user-scope cleanup
  assert.deepEqual(await clearDesktopUserScope({ profileDir }), { cleared: false, reason: 'absent' });
  const scopeFile = join(profileDir, 'credential-user-scope');
  await writeFile(scopeFile, 'cached-scope', 'utf8');
  assert.deepEqual(await clearDesktopUserScope({ profileDir }), { cleared: true });
  await assert.rejects(() => readFile(scopeFile, 'utf8'));

  // 4. Symlink targets are refused
  const decoy = join(dir, 'decoy.txt');
  await writeFile(decoy, 'do-not-touch', 'utf8');
  await symlink(decoy, scopeFile);
  assert.deepEqual(await clearDesktopUserScope({ profileDir }), { cleared: false, reason: 'unsafe-target' });
  assert.equal(await readFile(decoy, 'utf8'), 'do-not-touch');
});

test('parseCredentialIdentity supports legacy id_token, agy 1.5+ id_token_email, and AES-256-GCM vault tamper detection', () => {
  const legacy = parseCredentialIdentity(makeLegacyCredential({ sub: 'google-sub-1', email: 'Alice.Work@Example.COM' }));
  assert.ok(legacy);
  assert.equal(legacy.sub, 'google-sub-1');
  assert.equal(legacy.maskedLabel, 'A***@Example.COM');
  assert.equal(legacy.emailHash, sha256('Alice.Work@Example.COM'));
  assert.equal(legacy.emailLowerHash, sha256('alice.work@example.com'));

  const modern = parseCredentialIdentity(makeModernCredential({ email: 'dev@company.org' }));
  assert.ok(modern);
  assert.equal(modern.sub, null);
  assert.equal(modern.maskedLabel, 'd***@company.org');
  assert.equal(modern.emailLowerHash, sha256('dev@company.org'));

  const tokenOnly = parseCredentialIdentity(JSON.stringify({ token: { refresh_token: '1//only-rt' } }));
  assert.ok(tokenOnly);
  assert.match(tokenOnly.maskedLabel, /^Account [a-f0-9]{6}$/);

  assert.equal(parseCredentialIdentity('not json'), null);
  assert.equal(parseCredentialIdentity('{}'), null);

  // AES-256-GCM round-trip and tamper check
  const key = randomBytes(32);
  const env = encryptVaultPayload({ accounts: [{ id: legacy.id }] }, key);
  assert.deepEqual(decryptVaultPayload(env, key), { accounts: [{ id: legacy.id }] });
  const tampered = { ...env, ciphertext: Buffer.from('tampered').toString('base64') };
  assert.throws(() => decryptVaultPayload(tampered, key));
  assert.throws(() => decryptVaultPayload(env, randomBytes(32)));
});

test('AccountManager enforces opt-in enrollment, encrypted disk storage, quota snapshot join, anti-loss switch, and local-only removal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-mgr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const home = join(dir, 'home');
  const profileDir = join(dir, 'profile');
  await mkdir(join(home, '.gemini'), { recursive: true });
  await mkdir(profileDir, { recursive: true });

  const credA = makeLegacyCredential({
    sub: 'sub-alpha',
    email: 'alpha.personal@gmail.com',
    accessToken: 'ya29.ALPHA_OLD',
    refreshToken: '1//ALPHA_RT',
    extra: { preserve_unknown_field: 'alpha-verbatim-42' },
  });
  const credARenewed = makeLegacyCredential({
    sub: 'sub-alpha',
    email: 'alpha.personal@gmail.com',
    accessToken: 'ya29.ALPHA_RENEWED',
    refreshToken: '1//ALPHA_RT',
    extra: { preserve_unknown_field: 'alpha-verbatim-42' },
  });
  const credB = makeModernCredential({
    email: 'beta.work@corp.dev',
    accessToken: 'ya29.BETA_TOKEN',
    refreshToken: '1//BETA_RT',
    extra: { preserve_unknown_field: 'beta-verbatim-99' },
  });
  const credUnknown = makeModernCredential({
    email: 'gamma.temp@example.net',
    accessToken: 'ya29.GAMMA_TOKEN',
    refreshToken: '1//GAMMA_RT',
  });

  // Seed read-only quota snapshots for A and B
  const quotaSnapshots = new QuotaSnapshotStore({ directory: join(dataDir, 'snapshots') });
  await quotaSnapshots.save(sha256('alpha.personal@gmail.com'), {
    label: 'a***@gmail.com',
    accountCredits: { tierName: 'Google AI Pro' },
    groups: [{ id: 'gemini', name: 'Gemini', windows: { '5h': { available: true, remaining: 0.72 }, weekly: { available: true, remaining: 0.85 } } }],
  });
  await quotaSnapshots.save(sha256('beta.work@corp.dev'), {
    label: 'b***@corp.dev',
    accountCredits: { tierName: 'Google AI Ultra' },
    groups: [{ id: 'gemini', name: 'Gemini', windows: { '5h': { available: true, remaining: 0.94 }, weekly: { available: true, remaining: 0.98 } } }],
  });

  const keychain = createMemoryKeychain({ initialCredential: credA, home, profileDir });
  const mgr = new AccountManager({
    dataDir,
    profileDir,
    home,
    keychain,
    quotaSnapshots,
    existsSyncImpl: () => false,
  });
  t.after(() => mgr.dispose());

  // 1. Passive getStatus NEVER auto-enrolls unknown active login
  const s0 = await mgr.getStatus();
  assert.equal(s0.supported, true);
  assert.equal(s0.accounts.length, 0);
  assert.equal(s0.currentAccountId, null);
  assert.equal(s0.uncollectedLogin?.maskedLabel, 'a***@gmail.com');
  assert.equal(s0.uncollectedLogin?.planTag, 'Pro');
  assert.equal(JSON.stringify(s0).includes('alpha.personal'), false, 'raw email must never leak into DTO');
  assert.equal(JSON.stringify(s0).includes('ya29.'), false, 'access token must never leak into DTO');

  // 2. Explicit importCurrent enrolls Account A
  const impA = await mgr.importCurrent();
  assert.equal(impA.ok, true);
  assert.equal(impA.status.accounts.length, 1);
  assert.equal(impA.status.accounts[0].active, true);
  assert.equal(impA.status.accounts[0].planTag, 'Pro');
  assert.equal(impA.status.accounts[0].groups[0].windows['5h'].remaining, 0.72);
  assert.equal(impA.status.uncollectedLogin, null);

  // Check encrypted vault on disk has zero plaintext secrets and 0600 mode
  const vaultDisk = await readFile(join(dataDir, 'accounts', 'accounts-vault-v1.json'), 'utf8');
  assert.equal(vaultDisk.includes('alpha.personal'), false);
  assert.equal(vaultDisk.includes('ya29.ALPHA_OLD'), false);
  assert.equal(vaultDisk.includes('1//ALPHA_RT'), false);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(dataDir, 'accounts', 'accounts-vault-v1.json'))).mode & 0o777, 0o600);
  }

  // 3. User signs into Account B natively -> importCurrent enrolls B
  await keychain.writeAntigravityCredential(credB);
  const impB = await mgr.importCurrent();
  assert.equal(impB.ok, true);
  assert.equal(impB.status.accounts.length, 2);
  const idA = impA.accountId;
  const idB = impB.accountId;

  // 4. Simulate host renewing Account A's token while A is active, plus Desktop cache files present
  await keychain.writeAntigravityCredential(credARenewed);
  await writeFile(standaloneFallbackTokenPath(home), credA, 'utf8');
  await writeFile(join(profileDir, 'credential-user-scope'), 'scope-A', 'utf8');

  // Switch from A (with renewed token) -> B
  const swToB = await mgr.switchAccount(idB);
  assert.equal(swToB.ok, true);
  assert.equal(swToB.restartRequired, true);
  assert.equal(swToB.fallbackSynced, true);
  assert.equal(swToB.scopeCleared, true);
  assert.equal(await keychain.readAntigravityCredential(), credB, 'target credential written verbatim');
  assert.equal(await readFile(standaloneFallbackTokenPath(home), 'utf8'), credB, 'existing fallback file synced');
  await assert.rejects(() => readFile(join(profileDir, 'credential-user-scope'), 'utf8'), 'scope file cleared');
  assert.equal(swToB.status.switchIncomplete, false);
  assert.equal(swToB.status.currentAccountId, idB);

  // Switch back to A -> verifies renewed access_token of A was preserved!
  const swBackA = await mgr.switchAccount(idA);
  assert.equal(swBackA.ok, true);
  assert.equal(await keychain.readAntigravityCredential(), credARenewed, 'renewed live token captured before earlier switch');

  // 5. Anti-loss stash: unknown login active in OS keychain when user switches to B
  await keychain.writeAntigravityCredential(credUnknown);
  const swStash = await mgr.switchAccount(idB);
  assert.equal(swStash.ok, true);
  assert.equal(swStash.status.stashedLogin?.maskedLabel, 'g***@example.net');
  const restored = await mgr.restoreStashed();
  assert.equal(restored.ok, true);
  assert.equal(restored.status.stashedLogin, null);
  assert.equal(restored.status.accounts.length, 3);

  // 6. Rollback on write failure leaves original keychain intact and does not clear Desktop scope
  await writeFile(join(profileDir, 'credential-user-scope'), 'scope-B', 'utf8');
  keychain.setFailNextWrite(true);
  const failedSw = await mgr.switchAccount(idA);
  assert.equal(failedSw.ok, false);
  assert.equal(await keychain.readAntigravityCredential(), credB, 'original keychain preserved on write failure');
  assert.equal(await readFile(join(profileDir, 'credential-user-scope'), 'utf8'), 'scope-B', 'scope not cleared on failure');

  // 7. Local-only removal NEVER touches OS keychain and suppresses passive nag
  const deletesBefore = keychain.deleteCount;
  const rmB = await mgr.removeAccount(idB);
  assert.equal(rmB.ok, true);
  assert.equal(keychain.deleteCount, deletesBefore, 'removeAccount must never delete OS keychain entry');
  assert.equal(await keychain.readAntigravityCredential(), credB, 'OS keychain untouched after local removal');
  assert.equal(rmB.status.uncollectedLogin, null, 'removed active account is dismissed from passive nag');
});

test('delegated agy acp --login flow supports paste enrollment, cancel rollback, and missing-CLI fallback', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-acp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const credA = makeLegacyCredential({ sub: 'sub-a', email: 'a@example.com', accessToken: 'ya29.A' });
  const credNew = makeModernCredential({ email: 'newuser@example.com', accessToken: 'ya29.NEW' });

  // URL parser safety checks
  assert.equal(
    extractOAuthUrl('\x1b[32mOpen:\x1b[0m https://accounts.google.com/o/oauth2/v2/auth?client_id=123&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback'),
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=123&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback',
  );
  assert.equal(extractOAuthUrl('https://evil.example.com/auth?x=1'), null);

  // Missing CLI fallback
  const keychainMissing = createMemoryKeychain({ initialCredential: credA });
  const mgrMissing = new AccountManager({
    dataDir: join(dir, 'd1'),
    keychain: keychainMissing,
    existsSyncImpl: () => false,
  });
  const missingRes = await mgrMissing.startAcpLogin();
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.code, 'CLI_NOT_FOUND');
  assert.equal(missingRes.cliAvailable, false);

  // Happy path with fake agy acp --login
  const spawned = [];
  const keychain = createMemoryKeychain({ initialCredential: credA });
  const fakeCliPath = '/usr/local/bin/agy';
  const mgr = new AccountManager({
    dataDir: join(dir, 'd2'),
    platform: 'darwin',
    keychain,
    env: { PATH: '/usr/local/bin', SSH_CONNECTION: '1.2.3.4 22', ANTIGRAVITY_FOO: '1' },
    existsSyncImpl: p => p === fakeCliPath,
    spawnImpl: (file, args, options) => {
      const child = createFakeSpawnChild();
      spawned.push({ file, args, options, child });
      setImmediate(() => {
        child.stdout.write('\x1b[36mVisit: https://accounts.google.com/o/oauth2/auth?state=xyz\x1b[0m\n');
      });
      return child;
    },
  });
  t.after(() => mgr.dispose());

  assert.equal(resolveAgyCli({ platform: 'darwin', env: { PATH: '/usr/local/bin' }, existsSyncImpl: p => p === fakeCliPath }), fakeCliPath);

  const started = await mgr.startAcpLogin();
  assert.equal(started.ok, true);
  assert.ok(started.flowId);
  assert.equal(started.authUrl, 'https://accounts.google.com/o/oauth2/auth?state=xyz');
  assert.deepEqual(spawned[0].args, ['acp', '--login']);
  assert.equal(spawned[0].options.env.SSH_CONNECTION, undefined, 'SSH env stripped');
  assert.equal(spawned[0].options.env.ANTIGRAVITY_FOO, undefined, 'ANTIGRAVITY_* env stripped');

  // Simulate user pasting callback URL -> fake agy writes new credential and exits 0
  spawned[0].child.stdin.on('data', async () => {
    await keychain.writeAntigravityCredential(credNew);
    spawned[0].child.finish(0);
  });
  const pasted = await mgr.submitAcpLoginPaste(started.flowId, 'https://antigravity.google/oauth-callback?code=4/abc');
  assert.equal(pasted.ok, true);
  assert.equal(pasted.completed, true);
  assert.equal(pasted.status.restartRequired, true);
  assert.ok(pasted.status.accounts.some(a => a.maskedLabel === 'n***@example.com' && a.active));
  assert.equal(pasted.status.stashedLogin?.maskedLabel, 'a***@example.com', 'prior uncollected login backed up before login');

  // Cancel path restores prior keychain credential if child modified it
  const started2 = await mgr.startAcpLogin();
  assert.equal(started2.ok, true);
  await keychain.deleteAntigravityCredential();
  const cancelled = await mgr.cancelAcpLogin(started2.flowId);
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.cancelled, true);
  assert.equal(await keychain.readAntigravityCredential(), credNew, 'cancel restores backup credential');
});

test('host-settings Accounts UI renders collect/switch/remove/login flows cleanly and resetAll leaves accounts untouched', async () => {
  // Minimal DOM reusing the same shape as host-settings.test.mjs
  class El {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.parentElement = null;
      this.parentNode = null;
      this.childNodes = [];
      this.attributes = new Map();
      this.dataset = {};
      this.listeners = new Map();
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.classList = { add() {}, remove() {} };
    }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === doc.documentElement) return true; return false; }
    get ownerDocument() { return doc; }
    matches(selector) { return selector === ':popover-open' && this.popoverOpen === true; }
    showPopover() { this.popoverOpen = true; }
    hidePopover() { this.popoverOpen = false; }
    focus() { doc.activeElement = this; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 160, bottom: 32, width: 160, height: 32 }; }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() { const i = this.parentNode?.childNodes.indexOf(this) ?? -1; return i >= 0 ? this.parentNode.childNodes[i + 1] || null : null; }
    get id() { return this.getAttribute('id') || ''; }
    set id(v) { this.setAttribute('id', v); }
    get className() { return this.getAttribute('class') || ''; }
    set className(v) { this.setAttribute('class', v); }
    hasAttribute(k) { return this.attributes.has(k); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(n) { if (n.parentNode) n.remove(); n.parentNode = n.parentElement = this; this.childNodes.push(n); return n; }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    insertBefore(n, ref) { if (!ref) return this.appendChild(n); if (n.parentNode) n.remove(); const i = this.childNodes.indexOf(ref); n.parentNode = n.parentElement = this; this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, n); return n; }
    removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = n.parentElement = null; } return n; }
    remove() { this.parentNode?.removeChild(this); }
    replaceChildren(...nodes) { for (const c of [...this.childNodes]) this.removeChild(c); for (const n of nodes) this.appendChild(n); }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
    removeEventListener(type, fn) { const l = this.listeners.get(type); if (l) { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); } }
    click() { for (const fn of [...(this.listeners.get('click') || [])]) fn({ target: this, stopPropagation() {} }); }
    querySelector(sel) {
      const m = sel.match(/^([a-zA-Z]+)?\[([^\]=]+)(?:="([^"]*)")?\]$/);
      for (const c of this.children) {
        if (m) {
          const tagOk = !m[1] || c.tagName === m[1].toUpperCase();
          const val = c.getAttribute(m[2]);
          if (tagOk && (m[3] === undefined ? val !== null : val === m[3])) return c;
        }
        const hit = c.querySelector(sel);
        if (hit) return hit;
      }
      return null;
    }
  }

  const root = new El('html');
  const head = new El('head');
  const body = new El('body');
  root.appendChild(head);
  root.appendChild(body);
  const split = new El('div');
  split.setAttribute('data-testid', 'sidebar-split');
  const nav = new El('div');
  nav.setAttribute('role', 'navigation');
  const navList = new El('div');
  navList.setAttribute('data-testid', 'sidebar-navigation-items');
  const cust = new El('a');
  cust.setAttribute('href', '/customizations');
  navList.appendChild(cust);
  nav.appendChild(navList);
  const pane = new El('div');
  split.appendChild(nav);
  split.appendChild(pane);
  body.appendChild(split);

  const doc = {
    documentElement: root,
    head,
    body,
    listeners: new Map(),
    defaultView: { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const list = this.listeners.get(type) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); },
    createElement: tag => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: id => root.querySelector(`[id="${id}"]`),
    querySelector: sel => root.querySelector(sel),
  };

  const calls = [];
  let state = {
    ok: true,
    supported: true,
    platform: 'darwin',
    cliAvailable: true,
    currentAccountId: 'aaaaaaaaaaaaaaaa',
    restartRequired: false,
    switchIncomplete: false,
    accounts: [
      {
        id: 'aaaaaaaaaaaaaaaa',
        maskedLabel: 'a***@gmail.com',
        active: true,
        planTag: 'Pro',
        groups: [{ id: 'gemini', name: 'Gemini', windows: { '5h': { available: true, remaining: 0.72 }, weekly: { available: true, remaining: 0.85 } } }],
      },
      {
        id: 'bbbbbbbbbbbbbbbb',
        maskedLabel: 'b***@corp.dev',
        active: false,
        planTag: 'Ultra',
        groups: [],
      },
    ],
    uncollectedLogin: null,
    stashedLogin: null,
    activeLogin: null,
    lastLoginOutcome: null,
  };

  const accountsBridge = async payload => {
    calls.push(payload);
    if (payload.action === 'status') return state;
    if (payload.action === 'switch') {
      state = {
        ...state,
        currentAccountId: payload.accountId,
        restartRequired: true,
        accounts: state.accounts.map(a => ({ ...a, active: a.id === payload.accountId })),
      };
      return { ok: true, restartRequired: true, status: state };
    }
    if (payload.action === 'remove') {
      state = { ...state, accounts: state.accounts.filter(a => a.id !== payload.accountId) };
      return { ok: true, removedId: payload.accountId, status: state };
    }
    if (payload.action === 'relaunch') return { ok: true, scheduled: true };
    return { ok: true, status: state };
  };

  const language = createDashboardI18n('zh-CN');
  const write = async input => ({ ...input, revision: 1 });
  const winListeners = {};
  const win = {
    addEventListener(type, fn) { winListeners[type] = fn; },
    removeEventListener(type) { delete winListeners[type]; },
  };
  win.top = win;
  const accountSwitcher = language.connectAccountSwitcher({ write, changed: () => hs?.sync() });
  let hs = createHostSettings({
    language,
    preferences: language.connectPreferences({ read: async () => ({ language: 'zh-CN' }), write, cache: () => {} }),
    barPrefs: language.connectBarPreferences({ write }),
    barColorsPref: language.connectBarColors({ write }),
    themeModePref: language.connectThemeMode({ write }),
    cacheHitTone: language.connectCacheHitTone({ write }),
    cacheHitTiers: language.connectCacheHitTiers({ write }),
    inlineCacheHit: language.connectInlineCacheHit({ write }),
    cacheChipMode: language.connectCacheChipMode({ write }),
    quotaDisplay: language.connectQuotaDisplay({ write }),
    speedStyle: language.connectSpeedStyle({ write }),
    hostUiLocalization: language.connectHostUiLocalization({ write }),
    stripMode: language.connectStripMode({ write }),
    barPlacement: language.connectBarPlacement({ write }),
    barVisualStyle: language.connectBarVisualStyle({ write }),
    turnFooter: language.connectTurnFooter({ write }),
    sidebarDashboard: language.connectSidebarDashboard({ write }),
    quotaFetch: language.connectQuotaFetch({ write }),
    accountSwitcher,
    accounts: accountsBridge,
    document: doc,
    window: win,
    MutationObserver: null,
  });

  const navBtn = doc.querySelector('[data-testid="sidebar-nav-item-antigravity-pulse"]');
  navBtn.click();
  await new Promise(r => setImmediate(r));
  let sec = pane.querySelector('[data-accounts-section="true"]');
  assert.ok(sec, 'accounts section renders inside Settings');
  assert.equal(sec.querySelector('[data-accounts-experimental="true"]')?.textContent, '实验功能版');
  // Default OFF: zero account status calls, disabled notice shown, official Google Chinese & Antigravity policy links present
  assert.equal(calls.length, 0, 'must not query accounts/keychain while accountSwitcher is Off by default');
  assert.ok(sec.querySelector('[data-accounts-disabled-note="true"]'));
  assert.equal(sec.querySelector('[data-accounts-policy-google="true"]')?.href, 'https://policies.google.com/terms?hl=zh-CN');
  assert.equal(sec.querySelector('[data-accounts-policy-agy="true"]')?.href, 'https://antigravity.google/terms/');
  assert.equal(sec.querySelector('[data-account-row="aaaaaaaaaaaaaaaa"]'), null);

  // User explicitly clicks "开启" (On) -> loads accounts
  sec.querySelector('[data-account-switcher-choice="true"]').click();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  sec = pane.querySelector('[data-accounts-section="true"]');
  assert.equal(accountSwitcher.enabled, true);
  assert.ok(sec.querySelector('[data-account-row="aaaaaaaaaaaaaaaa"]'));
  assert.ok(sec.querySelector('[data-account-switch="bbbbbbbbbbbbbbbb"]'));

  // Switch to account B -> restart banner appears
  sec.querySelector('[data-account-switch="bbbbbbbbbbbbbbbb"]').click();
  await new Promise(r => setImmediate(r));
  assert.ok(calls.some(c => c.action === 'switch' && c.accountId === 'bbbbbbbbbbbbbbbb'));
  assert.ok(pane.querySelector('[data-account-restart-banner="true"]'));

  // Two-click remove confirmation for account A
  pane.querySelector('[data-account-remove="aaaaaaaaaaaaaaaa"]').click();
  const confirmBtn = pane.querySelector('[data-account-remove-confirm="aaaaaaaaaaaaaaaa"]');
  assert.ok(confirmBtn, 'first click reveals inline confirmation button');
  confirmBtn.click();
  await new Promise(r => setImmediate(r));
  assert.ok(calls.some(c => c.action === 'remove' && c.accountId === 'aaaaaaaaaaaaaaaa'));
  assert.equal(pane.querySelector('[data-account-row="aaaaaaaaaaaaaaaa"]'), null);

  // Resetting display preferences turns accountSwitcher back Off without invoking any account mutation
  const countBeforeReset = calls.length;
  pane.querySelector('[id="host-settings-reset"]').click();
  await new Promise(r => setImmediate(r));
  assert.equal(calls.length, countBeforeReset, 'resetAll must not touch accounts');
  assert.equal(accountSwitcher.enabled, false, 'resetAll returns experimental account switcher to Off');
  assert.ok(pane.querySelector('[data-accounts-disabled-note="true"]'));

  // Re-enable to verify manual-only import & active-only refresh guards
  pane.querySelector('[data-account-switcher-choice="true"]').click();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  // Strict manual-only import guard: opening Import panel must NOT fire scan-local or import-local automatically
  pane.querySelector('[data-account-action="import-local-toggle"]').click();
  await new Promise(r => setImmediate(r));
  assert.ok(pane.querySelector('[data-account-import-box="true"]'));
  assert.equal(calls.some(c => c.action === 'scan-local' || c.action === 'import-local'), false, 'opening import panel must not auto-scan or auto-import');

  // Active row has refresh-quota button and plan tier pill; inactive row with no snapshot shows switch-to-check hint and no refresh-quota button
  assert.ok(pane.querySelector('[data-account-refresh-quota="bbbbbbbbbbbbbbbb"]'));
  assert.ok(pane.querySelector('[data-account-plan="Ultra"]'));
  assert.ok(pane.querySelector('[data-account-quota-empty="true"]'));

  // Escape while import drawer is open closes only the import drawer, keeping Settings open
  assert.ok(pane.querySelector('[data-account-import-box="true"]'));
  winListeners.keydown?.({ key: 'Escape' });
  assert.equal(pane.querySelector('[data-account-import-box="true"]'), null, 'Escape closes import drawer first');
  assert.equal(pane.getAttribute('data-ag-pulse-settings-active'), 'true', 'Settings page stays open');

  // Stale lastLoginOutcome.error is surfaced once per flowId and never re-injected on subsequent Refresh
  state = {
    ...state,
    lastLoginOutcome: { flowId: 'flow-err-1', status: 'error', error: 'One-time login error' },
  };
  pane.querySelector('[data-account-action="refresh"]').click();
  await new Promise(r => setImmediate(r));
  assert.equal(
    pane.querySelector('[data-accounts-section="true"]').children.some(c => c.textContent === 'One-time login error'),
    true,
  );
  // Second refresh with same lastLoginOutcome.flowId must clear transient error instead of sticking forever
  pane.querySelector('[data-account-action="refresh"]').click();
  await new Promise(r => setImmediate(r));
  assert.equal(
    pane.querySelector('[data-accounts-section="true"]').children.some(c => c.textContent === 'One-time login error'),
    false,
    'already-handled lastLoginOutcome must not stick across subsequent actions',
  );

  // External preference sync (e.g. toggling Off from inline status-bar modal) scrubs all account UI state immediately with zero extra bridge calls
  pane.querySelector('[data-account-action="import-local-toggle"]').click();
  await new Promise(r => setImmediate(r));
  assert.ok(pane.querySelector('[data-account-import-box="true"]'));
  const countBeforeExternalOff = calls.length;
  accountSwitcher.sync({ language: 'zh-CN', accountSwitcher: false, revision: 99 });
  await new Promise(r => setImmediate(r));
  assert.equal(calls.length, countBeforeExternalOff, 'external Off sync must not invoke accounts bridge');
  assert.equal(pane.querySelector('[data-account-import-box="true"]'), null, 'import drawer unmounted on Off');
  assert.equal(pane.querySelector('[data-account-row="bbbbbbbbbbbbbbbb"]'), null, 'account rows unmounted on Off');
  assert.ok(pane.querySelector('[data-accounts-disabled-note="true"]'), 'disabled notice rendered on Off');

  hs.dispose();
});

test('compliance guard: account modules contain zero outbound HTTP/OAuth calls, zero auto-rotation timers, and enforce single-file manual import + active-only quota refresh', async t => {
  const modDir = new URL('..', import.meta.url);
  for (const name of ['account-keychain.mjs', 'account-manager.mjs']) {
    const src = await readFile(new URL(name, modDir), 'utf8');
    assert.doesNotMatch(src, /\bfetch\s*\(|node:https?|https?\.request|oauth2\.googleapis|cloudcode-pa|\bsetInterval\s*\(/i, `${name} must never perform direct HTTP/OAuth requests or polling timers`);
  }

  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-comp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const dataDir = join(dir, 'data');
  await mkdir(join(home, 'some-dir'), { recursive: true });

  const credA = makeLegacyCredential({ sub: 'sub-a', email: 'ultra.user@gmail.com', accessToken: 'ya29.A', refreshToken: '1//A' });
  const credB = makeModernCredential({ email: 'pro.user@gmail.com', accessToken: 'ya29.B', refreshToken: '1//B' });
  const keychain = createMemoryKeychain({ initialCredential: credA, home });

  let refreshCount = 0;
  let liveIdentityHash = sha256('ultra.user@gmail.com');
  const mgr = new AccountManager({
    dataDir,
    home,
    keychain,
    getLiveActiveQuota: () => ({
      identityHash: liveIdentityHash,
      planTag: 'Ultra',
      quotaUpdatedAt: new Date().toISOString(),
      groups: [{ id: 'gemini', name: 'Gemini', windows: { '5h': { available: true, remaining: 0.83, resetAt: '2026-12-08T04:20:00Z' }, weekly: { available: true, remaining: 0.22, resetAt: '2026-12-13T01:40:00Z' } } }],
    }),
    refreshActiveQuota: async () => { refreshCount++; },
  });
  t.after(() => mgr.dispose());

  // 1. Repeated passive status reads NEVER auto-enroll or create vault file
  for (let i = 0; i < 3; i++) {
    const st = await mgr.getStatus();
    assert.equal(st.accounts.length, 0);
    assert.equal(st.uncollectedLogin?.planTag, 'Ultra');
  }
  await assert.rejects(() => readFile(join(dataDir, 'accounts', 'accounts-vault-v1.json'), 'utf8'));

  // 2. Manual path import rejects directories
  const dirScan = await mgr.scanLocalImport(join(home, 'some-dir'));
  assert.equal(dirScan.ok, false);
  assert.equal(dirScan.code, 'NOT_A_FILE');

  // 3. Active live quota shows Ultra + 5h/weekly + refreshActiveAccountQuota only invokes local refresh
  await mgr.importCurrent();
  await keychain.writeAntigravityCredential(credB);
  const impB = await mgr.importCurrent();
  // Before restart, running host still holds credA's identityHash -> credB must NOT inherit credA's live quota!
  const stMismatch = await mgr.getStatus();
  const rowB = stMismatch.accounts.find(a => a.id === impB.accountId);
  assert.equal(rowB.active, true);
  assert.equal(rowB.quotaLive, false, 'mismatched running process quota must never attach to newly switched account');
  assert.equal(rowB.groups.length, 0);

  // Switch back to A -> matches running host identityHash -> shows live Ultra quota
  const rowAId = stMismatch.accounts.find(a => a.id !== impB.accountId).id;
  await mgr.switchAccount(rowAId);
  const refreshed = await mgr.request({ action: 'refresh-quota' });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshCount, 1);
  const rowA = refreshed.status.accounts.find(a => a.id === rowAId);
  assert.equal(rowA.planTag, 'Ultra');
  assert.equal(rowA.quotaLive, true);
  assert.equal(rowA.groups[0].windows['5h'].remaining, 0.83);

  // 4. Local credential health checks: stale legacy backup, expired token-only block, and /logout metadata shell
  const nowMs = Date.parse('2026-12-07T18:00:00Z');
  const legacyOld = JSON.stringify({ auth_method: 'consumer', id_token_email: 'old@example.com', token: { access_token: 'a', refresh_token: 'r', expiry: '2026-10-29T12:00:00Z' } });
  const hOld = inspectCredentialHealth(legacyOld, nowMs);
  assert.equal(hOld.locallyExpired, false);
  assert.equal(hOld.staleWarning, true, 'old backup without writer_id must be flagged as stale');

  const freshModern = JSON.stringify({ auth_method: 'consumer', writer_id: 'w1', id_token_email: 'fresh@example.com', token: { access_token: 'a', refresh_token: 'r', expiry: '2026-12-07T19:00:00Z' } });
  const hFresh = inspectCredentialHealth(freshModern, nowMs);
  assert.equal(hFresh.locallyExpired, false);
  assert.equal(hFresh.staleWarning, false);

  const expiredNoRefresh = JSON.stringify({ auth_method: 'consumer', writer_id: 'w1', id_token_email: 'exp@example.com', token: { access_token: 'a', expiry: '2026-12-01T00:00:00Z' } });
  assert.equal(inspectCredentialHealth(expiredNoRefresh, nowMs).locallyExpired, true);
  assert.equal(isLoggedOutMetadataJson(JSON.stringify({ writer_id: 'w1', auth_method: 'consumer' })), true);
  assert.equal(isLoggedOutMetadataJson(freshModern), false);

  // Expired account without refresh_token is blocked from switching with REAUTH_REQUIRED
  await keychain.writeAntigravityCredential(expiredNoRefresh);
  const impExp = await mgr.importCurrent();
  assert.equal(impExp.ok, true);
  await keychain.writeAntigravityCredential(credA);
  const swExp = await mgr.switchAccount(impExp.accountId);
  assert.equal(swExp.ok, false);
  assert.equal(swExp.code, 'REAUTH_REQUIRED');
});

test('local credential scanner and JSON importer support native ~/.gemini files, multi-account JSON, picker, and safety guards', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-import-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const dataDir = join(dir, 'data');
  await mkdir(join(home, '.gemini', 'account-login', 'work', '.gemini', 'antigravity-cli'), { recursive: true });
  await mkdir(join(home, 'exports'), { recursive: true });

  const credActive = makeLegacyCredential({ sub: 'sub-1', email: 'active.live@gmail.com', accessToken: 'ya29.LIVE_NEWEST', refreshToken: '1//RT1' });
  const credActiveOlder = makeLegacyCredential({ sub: 'sub-1', email: 'active.live@gmail.com', accessToken: 'ya29.OLDER_BACKUP', refreshToken: '1//RT1' });
  const credNativeWork = makeModernCredential({ email: 'work.cli@company.dev', accessToken: 'ya29.WORK', refreshToken: '1//RT2' });
  const credExtra1 = makeLegacyCredential({ sub: 'sub-3', email: 'extra.one@gmail.com', accessToken: 'ya29.EX1', refreshToken: '1//RT3' });
  const credExtra2 = makeLegacyCredential({ sub: 'sub-4', email: 'extra.two@gmail.com', accessToken: 'ya29.EX2', refreshToken: '1//RT4' });
  const credReauth = makeLegacyCredential({ sub: 'sub-5', email: 'stale.reauth@gmail.com', accessToken: 'ya29.STALE', refreshToken: '1//RT5' });

  // Pure extractCredentialsFromJson checks
  const direct = extractCredentialsFromJson(credNativeWork, { sourceName: 'native' });
  assert.equal(direct.length, 1);
  assert.equal(direct[0].rawCredential, credNativeWork, 'single native JSON preserved verbatim');
  assert.equal(direct[0].identity.maskedLabel, 'w***@company.dev');

  const multiPayload = JSON.stringify({
    version: 1,
    accounts: {
      'sub-1': { sub: 'sub-1', email: 'active.live@gmail.com', credential: JSON.parse(credActiveOlder), authenticated_at: 1700000000, requires_reauth: false },
      'sub-3': { sub: 'sub-3', email: 'extra.one@gmail.com', credential: JSON.parse(credExtra1), authenticated_at: 1700000100, requires_reauth: false },
      'sub-4': { sub: 'sub-4', email: 'extra.two@gmail.com', credential: JSON.parse(credExtra2), authenticated_at: 1700000200, requires_reauth: false },
      'sub-5': { sub: 'sub-5', email: 'stale.reauth@gmail.com', credential: JSON.parse(credReauth), authenticated_at: 1700000050, requires_reauth: true },
    },
  });
  const multiParsed = extractCredentialsFromJson(multiPayload, { sourceName: 'backup.json' });
  assert.equal(multiParsed.length, 4);
  assert.equal(multiParsed.find(x => x.identity.sub === 'sub-5')?.requiresReauth, true);

  // Path expansion strips quotes and expands ~
  assert.equal(expandHomePath('"~/exports/backup.json"', home), join(home, 'exports', 'backup.json'));

  // Write native ~/.gemini/ files and a symlink decoy
  await writeFile(join(home, '.gemini', 'jetski-standalone-oauth-token.backup'), credActiveOlder, 'utf8');
  await writeFile(join(home, '.gemini', 'account-login', 'work', '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), credNativeWork, 'utf8');
  const decoyTarget = join(dir, 'decoy.json');
  await writeFile(decoyTarget, credExtra1, 'utf8');
  await symlink(decoyTarget, join(home, '.gemini', 'jetski-standalone-oauth-token.link'));

  const nativeFiles = await discoverNativeGeminiCredentialFiles({ home });
  assert.equal(nativeFiles.length, 2, 'symlink inside ~/.gemini must be ignored');

  // Write multi-account export JSON and a symlink to it
  const multiFile = join(home, 'exports', 'accounts-export.json');
  await writeFile(multiFile, multiPayload, 'utf8');
  const multiLink = join(home, 'exports', 'symlink.json');
  await symlink(multiFile, multiLink);

  // Oversized file guard (>2 MiB)
  const hugeFile = join(home, 'exports', 'huge.json');
  await writeFile(hugeFile, 'x'.repeat(2 * 1024 * 1024 + 64), 'utf8');

  const keychain = createMemoryKeychain({ initialCredential: credActive, home });
  const pickerCalls = [];
  const mgr = new AccountManager({
    dataDir,
    home,
    platform: 'darwin',
    keychain,
    spawnImpl: (file, args) => {
      pickerCalls.push({ file, args });
      const child = createFakeSpawnChild();
      setImmediate(() => {
        child.stdout.write(`${multiFile}\n`);
        child.finish(0);
      });
      return child;
    },
  });
  t.after(() => mgr.dispose());

  // Enroll active account first with its newest live token
  const impLive = await mgr.importCurrent();
  assert.equal(impLive.ok, true);
  const kcWritesBefore = keychain.writeCount;

  // 1. Scan native ~/.gemini/ -> finds 2 (1 alreadySaved, 1 new) without exposing raw secrets
  const nativeScan = await mgr.scanLocalImport(null);
  assert.equal(nativeScan.ok, true);
  assert.equal(nativeScan.mode, 'native');
  assert.equal(nativeScan.totalFound, 2);
  assert.equal(nativeScan.newCount, 1);
  assert.equal(JSON.stringify(nativeScan).includes('ya29.'), false);
  assert.equal(JSON.stringify(nativeScan).includes('work.cli'), false);

  // Import native ~/.gemini/ -> adds work account, does NOT overwrite active live token or touch keychain
  const nativeImp = await mgr.importLocalAccounts({});
  assert.equal(nativeImp.ok, true);
  assert.equal(nativeImp.importedCount, 1);
  assert.equal(nativeImp.skippedCount, 1);
  assert.equal(keychain.writeCount, kcWritesBefore, 'local import must never write OS keychain');
  assert.equal(nativeImp.status.accounts.length, 2);

  // 2. Scan multi-account JSON via ~/ path -> 4 total, 2 new (1 alreadySaved + 1 requiresReauth skipped by default)
  const pathScan = await mgr.scanLocalImport('~/exports/accounts-export.json');
  assert.equal(pathScan.ok, true);
  assert.equal(pathScan.mode, 'path');
  assert.equal(pathScan.displayPath, '~/exports/accounts-export.json');
  assert.equal(pathScan.totalFound, 4);
  assert.equal(pathScan.newCount, 2);
  assert.equal(JSON.stringify(pathScan).includes('extra.one'), false);

  // Safety guards reject symlinks and >2MiB files
  const linkScan = await mgr.scanLocalImport(multiLink);
  assert.equal(linkScan.ok, false);
  assert.equal(linkScan.code, 'UNSAFE_PATH');
  const hugeScan = await mgr.scanLocalImport(hugeFile);
  assert.equal(hugeScan.ok, false);
  assert.equal(hugeScan.code, 'FILE_TOO_LARGE');

  // Import from multi-account JSON -> adds 2 new accounts, skips 1 existing + 1 requiresReauth
  const multiImp = await mgr.importLocalAccounts({ path: '~/exports/accounts-export.json' });
  assert.equal(multiImp.ok, true);
  assert.equal(multiImp.importedCount, 2);
  assert.equal(multiImp.skippedCount, 2);
  assert.equal(multiImp.status.accounts.length, 4);
  assert.equal(keychain.writeCount, kcWritesBefore, 'still never touches OS keychain');

  // Verify existing active account kept its newest live token rather than the older backup
  const vault = await mgr.readVault();
  const savedActive = vault.accounts.find(a => a.sub === 'sub-1');
  assert.equal(savedActive.rawCredential, credActive, 'existing enrolled account must not be overwritten by older backup');

  // 3. Native file picker returns picked displayPath + masked scan preview
  const picked = await mgr.pickLocalFile();
  assert.equal(picked.ok, true);
  assert.equal(picked.status, 'picked');
  assert.equal(picked.path, '~/exports/accounts-export.json');
  assert.equal(picked.scan?.totalFound, 4);
  assert.equal(picked.scan?.newCount, 0);
  assert.equal(pickerCalls[0].file, 'osascript');
});

test('auth hardening: state-checked paste validation, browser shim isolation, active live token refresh, multi-slot stash, and gateway detection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-harden-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const dataDir = join(dir, 'data');
  await mkdir(join(home, '.gemini', 'config'), { recursive: true });

  // 1. Strict OAuth URL & callback state validation
  const validAuth = parseAuthorizationUrl(
    'https://accounts.google.com/o/oauth2/auth?client_id=abc&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=st_123',
  );
  assert.ok(validAuth);
  assert.equal(validAuth.state, 'st_123');
  assert.equal(validAuth.strictState, true);
  assert.equal(
    parseAuthorizationUrl('https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fevil.example%2Fcb&response_type=code&state=s'),
    null,
  );
  assert.equal(validateAcpLoginPaste('4/0AanRRrt_clean-code~1', validAuth), '4/0AanRRrt_clean-code~1');
  assert.equal(
    validateAcpLoginPaste('https://antigravity.google/oauth-callback?code=4/0Aok&state=st_123', validAuth),
    'https://antigravity.google/oauth-callback?code=4/0Aok&state=st_123',
  );
  assert.equal(
    validateAcpLoginPaste('https://antigravity.google/oauth-callback?code=4/0Aok&state=WRONG_STATE', validAuth),
    null,
  );
  assert.equal(validateAcpLoginPaste('accidental@gmail.com', validAuth), null);
  assert.equal(validateAcpLoginPaste('random clipboard words', validAuth), null);

  // 2. Windows resolveAgyCli splits ';'-delimited PATH on any host and prefers native agy.exe over earlier PATH agy.cmd stub
  const winStubCalls = [];
  const winChosen = resolveAgyCli({
    platform: 'win32',
    home: 'C:\\Users\\dev',
    env: { PATH: 'C:\\OldStub;C:\\Other', LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
    existsSyncImpl: p => {
      winStubCalls.push(p);
      return p.endsWith('OldStub\\agy.cmd') || p.endsWith('OldStub/agy.cmd') || (p.includes('resources') && p.endsWith('agy.exe'));
    },
  });
  assert.equal(winChosen, 'C:\\Users\\dev\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\agy.exe');
  assert.equal(winStubCalls.some(p => p.startsWith('C:\\OldStub\\')), true, 'Windows PATH must split on semicolon and use win32 separators on any host');

  // 3. Invalid paste keeps stdin open & awaiting_paste; env strips file-token/API-key/gateway vars and injects no-browser shim
  const credStaleLegacy = JSON.stringify({
    auth_method: 'consumer',
    id_token: makeJwt({ sub: 'sub-cross', email: 'cross@example.com' }),
    token: { access_token: 'ya29.OLD', refresh_token: '1//SHARED_RT', expiry: '2026-10-01T00:00:00Z' },
  });
  const credFreshModern = JSON.stringify({
    auth_method: 'consumer',
    writer_id: 'w-15',
    id_token_email: 'cross@example.com',
    token: { access_token: 'ya29.FRESH', refresh_token: '1//SHARED_RT', expiry: '2026-12-08T19:00:00Z' },
  });
  const keychain = createMemoryKeychain({ initialCredential: credStaleLegacy, home });
  const spawned = [];
  const fakeCli = '/usr/local/bin/agy';
  const mgr = new AccountManager({
    dataDir,
    home,
    platform: 'darwin',
    keychain,
    now: () => Date.parse('2026-12-08T18:00:00Z'),
    env: {
      PATH: '/usr/bin:/bin',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      AGY_LLM_GATEWAY_URL: 'https://gw.internal',
      GEMINI_API_KEY: 'AIza-test',
      GOOGLE_GEMINI_BASE_URL: 'https://proxy.example',
    },
    existsSyncImpl: p => p === fakeCli || p === home,
    spawnImpl: (file, args, options) => {
      const child = createFakeSpawnChild();
      spawned.push({ file, args, options, child });
      setImmediate(() => {
        child.stdout.write(
          'https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=live_state_99\n',
        );
      });
      return child;
    },
  });
  t.after(() => mgr.dispose());

  // Enroll legacy stale credential -> initially flagged staleWarning: true
  const impLegacy = await mgr.importCurrent();
  assert.equal(impLegacy.ok, true);
  const originalId = impLegacy.accountId;
  assert.equal(impLegacy.status.accounts[0].staleWarning, true);
  assert.equal(impLegacy.status.gatewayInUse, true, 'gateway env detected');

  // Simulate Antigravity 1.5 renewing the active account in OS keychain (strips id_token, adds writer_id)
  await keychain.writeAntigravityCredential(credFreshModern);
  const refreshedStatus = await mgr.getStatus();
  assert.equal(refreshedStatus.accounts.length, 1, 'must not duplicate sub: vs email: account');
  assert.equal(refreshedStatus.accounts[0].id, originalId, 'canonical account id preserved');
  assert.equal(refreshedStatus.accounts[0].active, true);
  assert.equal(refreshedStatus.accounts[0].staleWarning, false, 'staleWarning cleared once live keychain token is refreshed');

  // Start ACP login: verify env isolation, no-browser shim, and non-destructive invalid paste handling
  const login = await mgr.startAcpLogin();
  assert.equal(login.ok, true);
  const childEnv = spawned[0].options.env;
  assert.equal(childEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);
  assert.equal(childEnv.AGY_LLM_GATEWAY_URL, undefined);
  assert.equal(childEnv.GEMINI_API_KEY, undefined);
  assert.equal(childEnv.GOOGLE_GEMINI_BASE_URL, undefined);
  assert.ok(childEnv.PATH.startsWith(join(dataDir, 'accounts', 'no-browser')), 'no-browser shim prepended to PATH');
  assert.equal(spawned[0].options.cwd, home);

  const badPaste = await mgr.submitAcpLoginPaste(
    login.flowId,
    'https://antigravity.google/oauth-callback?code=4/abc&state=MISMATCHED_STATE',
  );
  assert.equal(badPaste.ok, false);
  assert.equal(badPaste.code, 'INVALID_PASTE');
  assert.equal(spawned[0].child.stdinChunks.length, 0, 'invalid paste must not write to or close child stdin');
  assert.equal(badPaste.status.activeLogin?.status, 'awaiting_paste');

  // Valid state-matched paste succeeds immediately on the same running child
  spawned[0].child.stdin.on('data', async () => {
    await keychain.writeAntigravityCredential(credFreshModern);
    spawned[0].child.finish(0);
  });
  const goodPaste = await mgr.submitAcpLoginPaste(
    login.flowId,
    'https://antigravity.google/oauth-callback?code=4/good_code&state=live_state_99',
  );
  assert.equal(goodPaste.ok, true);
  assert.equal(goodPaste.completed, true);
  assert.equal(goodPaste.accountId, originalId, 're-authing existing account preserves canonical id');

  // 4. Multi-slot loginStashes preserves multiple uncollected accounts + unrecognized payloads
  const uncollected1 = makeModernCredential({ email: 'stash.one@example.com', refreshToken: '1//ST1' });
  const uncollected2 = makeModernCredential({ email: 'stash.two@example.com', refreshToken: '1//ST2' });
  await keychain.writeAntigravityCredential(uncollected1);
  await mgr.switchAccount(originalId);
  await keychain.writeAntigravityCredential(uncollected2);
  await mgr.switchAccount(originalId);
  await keychain.writeAntigravityCredential('{"future_unknown_schema":true}');
  const afterMultiStash = await mgr.switchAccount(originalId);
  assert.equal(afterMultiStash.status.stashedLogin?.count, 2);
  assert.equal(afterMultiStash.status.stashedLogin?.maskedLabel, 's***@example.com');
  const vaultCheck = await mgr.readVault();
  assert.equal(vaultCheck.loginStashes.some(s => s.unrecognized), true, 'unrecognized non-empty keychain payload preserved');

  const r1 = await mgr.restoreStashed();
  assert.equal(r1.ok, true);
  assert.equal(r1.status.stashedLogin?.count, 1);
  const r2 = await mgr.restoreStashed();
  assert.equal(r2.ok, true);
  assert.equal(r2.status.stashedLogin, null);
  assert.equal(r2.status.accounts.length, 3);

  // 5. Enterprise Gateway config file detection & older CLI --login unsupported detection
  await writeFile(join(home, '.gemini', 'config', 'config.json'), JSON.stringify({ gateway: { enabled: true } }), 'utf8');
  assert.equal(await detectGatewayInUse({ home, env: {} }), true);
  await writeFile(join(home, '.gemini', 'config', 'config.json'), JSON.stringify({ gateway: { enabled: false } }), 'utf8');
  assert.equal(await detectGatewayInUse({ home, env: {} }), false);

  const mgrOldCli = new AccountManager({
    dataDir: join(dir, 'd-old-cli'),
    home,
    platform: 'darwin',
    keychain,
    existsSyncImpl: p => p === fakeCli,
    spawnImpl: () => {
      const child = createFakeSpawnChild();
      setImmediate(() => {
        child.stderr.write('Error: unknown flag: --login\n');
        child.finish(1);
      });
      return child;
    },
  });
  t.after(() => mgrOldCli.dispose());
  const oldRes = await mgrOldCli.startAcpLogin();
  assert.equal(oldRes.ok, false);
  assert.equal(oldRes.code, 'CLI_LOGIN_UNSUPPORTED');
});

test('true shutoff when disabled: zero OS keychain calls, zero ~/.gemini or CLI probes, zero vault files, and immediate teardown on Off', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-acc-shutoff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const dataDir = join(dir, 'data');
  await mkdir(join(home, '.gemini', 'config'), { recursive: true });
  const credLocal = makeModernCredential({ email: 'local.secret@gmail.com', refreshToken: '1//LOCAL' });
  await writeFile(join(home, '.gemini', 'jetski-standalone-oauth-token'), credLocal, 'utf8');
  await writeFile(join(home, '.gemini', 'oauth_creds.json'), credLocal, 'utf8');
  await writeFile(join(home, '.gemini', 'config', 'config.json'), JSON.stringify({ gateway: { enabled: true } }), 'utf8');

  let readCount = 0;
  let writeCount = 0;
  let deleteCount = 0;
  let vaultKeyCount = 0;
  let clearVaultKeyCount = 0;
  const baseKc = createMemoryKeychain({ initialCredential: credLocal, home });
  const instrumentedKeychain = {
    ...baseKc,
    async readSecret(...args) { readCount++; return baseKc.readSecret(...args); },
    async writeSecret(...args) { writeCount++; return baseKc.writeSecret(...args); },
    async deleteSecret(...args) { deleteCount++; return baseKc.deleteSecret(...args); },
    async readAntigravityCredential() { readCount++; return baseKc.readAntigravityCredential(); },
    async writeAntigravityCredential(raw) { writeCount++; return baseKc.writeAntigravityCredential(raw); },
    async deleteAntigravityCredential() { deleteCount++; return baseKc.deleteAntigravityCredential(); },
    async readOrCreateVaultKey() { vaultKeyCount++; return baseKc.readOrCreateVaultKey(); },
    clearCachedVaultKey() { clearVaultKeyCount++; baseKc.clearCachedVaultKey(); },
  };

  const existsCalls = [];
  const spawnCalls = [];
  let quotaListCalls = 0;
  let refreshCalls = 0;
  let relaunchCalls = 0;
  let switcherEnabled = false;

  const mgr = new AccountManager({
    dataDir,
    home,
    platform: 'darwin',
    keychain: instrumentedKeychain,
    isEnabled: () => switcherEnabled,
    quotaSnapshots: { list: async () => { quotaListCalls++; return []; } },
    refreshActiveQuota: async () => { refreshCalls++; },
    relaunch: async () => { relaunchCalls++; return { scheduled: true }; },
    existsSyncImpl: p => { existsCalls.push(p); return true; },
    spawnImpl: (file, args, options) => {
      const child = createFakeSpawnChild();
      spawnCalls.push({ file, args, options, child });
      setImmediate(() => {
        child.stdout.write('https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=shutoff_st\n');
      });
      return child;
    },
  });
  t.after(() => mgr.dispose());

  // 1. Exercise EVERY public entrypoint while disabled -> 0 keychain, 0 existsSync, 0 spawn, 0 disk activity
  const st1 = await mgr.getStatus();
  const st2 = await mgr.request({ action: 'status' });
  assert.equal(st1.ok, true);
  assert.equal(st1.enabled, false);
  assert.deepEqual(st1.accounts, []);
  assert.equal(st2.enabled, false);

  const disabledResults = await Promise.all([
    mgr.scanLocalImport(),
    mgr.scanLocalImport(join(home, '.gemini', 'oauth_creds.json')),
    mgr.importLocalAccounts(),
    mgr.pickLocalFile(),
    mgr.importCurrent(),
    mgr.restoreStashed(),
    mgr.switchAccount('aaaaaaaaaaaaaaaa'),
    mgr.removeAccount('aaaaaaaaaaaaaaaa'),
    mgr.startAcpLogin(),
    mgr.submitAcpLoginPaste('11111111-1111-1111-1111-111111111111', '4/code'),
    mgr.refreshActiveAccountQuota(),
    mgr.relaunchHost(),
    mgr.request({ action: 'scan-local' }),
    mgr.request({ action: 'import-local' }),
    mgr.request({ action: 'pick-file' }),
    mgr.request({ action: 'import-current' }),
    mgr.request({ action: 'switch', accountId: 'aaaaaaaaaaaaaaaa' }),
    mgr.request({ action: 'login-start' }),
  ]);
  for (const res of disabledResults) {
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ACCOUNT_SWITCHER_DISABLED');
  }

  assert.equal(readCount, 0, 'zero OS keychain reads while disabled');
  assert.equal(writeCount, 0, 'zero OS keychain writes while disabled');
  assert.equal(deleteCount, 0, 'zero OS keychain deletes while disabled');
  assert.equal(vaultKeyCount, 0, 'zero vault key accesses while disabled');
  assert.equal(existsCalls.length, 0, 'zero filesystem CLI probes while disabled');
  assert.equal(spawnCalls.length, 0, 'zero child processes spawned while disabled');
  assert.equal(quotaListCalls, 0, 'zero multi-account quota snapshot reads while disabled');
  assert.equal(refreshCalls, 0, 'zero active quota refresh RPCs triggered via account manager while disabled');
  assert.equal(relaunchCalls, 0, 'zero host relaunches while disabled');
  await assert.rejects(() => readdir(dataDir), { code: 'ENOENT' }, 'dataDir must remain completely untouched while disabled');

  // 2. Turn On -> enroll + start login -> Turn Off + dispose -> kills login subprocess & wipes vault key immediately
  switcherEnabled = true;
  const enrolled = await mgr.importCurrent();
  assert.equal(enrolled.ok, true);
  const started = await mgr.startAcpLogin();
  assert.equal(started.ok, true);
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].child.killed, false);

  switcherEnabled = false;
  mgr.dispose();
  assert.equal(spawnCalls[0].child.killed, true, 'active agy acp --login child killed immediately on Off');
  assert.equal(mgr.activeLogin, null);
  assert.equal(clearVaultKeyCount >= 1, true, 'cached vault key wiped from memory on Off');

  const readsAfterOff = readCount;
  const existsAfterOff = existsCalls.length;
  const postOffStatus = await mgr.request({ action: 'status' });
  assert.equal(postOffStatus.enabled, false);
  assert.equal(readCount, readsAfterOff, 'zero keychain reads after turning Off');
  assert.equal(existsCalls.length, existsAfterOff, 'zero CLI probes after turning Off');
});
