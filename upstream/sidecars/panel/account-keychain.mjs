// Cross-platform OS keychain adapter and Desktop credential cache hygiene helpers.
// Strictly local OS storage only: never performs OAuth or external network calls.
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { platformPaths } from '../../compat/platform.mjs';

export const KEYRING_SERVICE = 'gemini';
export const KEYRING_ACCOUNT = 'antigravity';
export const VAULT_KEY_SERVICE = 'antigravity-pulse';
export const VAULT_KEY_ACCOUNT = 'accounts-vault-key-v1';
export const GO_KEYRING_B64_PREFIX = 'go-keyring-base64:';
export const WIN_CRED_MAX_BYTES = 2560;

const SAFE_KEYCHAIN_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_KEYCHAIN_ASCII_VALUE = /^[A-Za-z0-9+/=:-]+$/;
const DARWIN_SECURITY_BIN = '/usr/bin/security';
// macOS /usr/bin/security -i enforces a 4096-byte interactive command line buffer.
const DARWIN_INTERACTIVE_LINE_LIMIT = 4000;
const KEYCHAIN_TIMEOUT_MS = 8000;

function makeCodedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function assertKeychainIds(service, account) {
  if (!SAFE_KEYCHAIN_ID.test(String(service || '')) || !SAFE_KEYCHAIN_ID.test(String(account || ''))) {
    throw makeCodedError('INVALID_KEYCHAIN_ID', 'Invalid keychain service or account identifier');
  }
}

export function encodeDarwinKeyringSecret(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson) {
    throw makeCodedError('INVALID_CREDENTIAL', 'Credential payload must be a non-empty string');
  }
  return GO_KEYRING_B64_PREFIX + Buffer.from(rawJson, 'utf8').toString('base64');
}

export function decodeDarwinKeyringSecret(stored) {
  if (typeof stored !== 'string') return null;
  let text = stored.trim();
  if (!text) return null;
  if (text.startsWith(GO_KEYRING_B64_PREFIX)) {
    return Buffer.from(text.slice(GO_KEYRING_B64_PREFIX.length), 'base64').toString('utf8');
  }
  // /usr/bin/security -w prints hex when stored bytes are non-ASCII or contain newlines.
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0 && !text.startsWith('{')) {
    const decoded = Buffer.from(text, 'hex').toString('utf8').trim();
    if (decoded.startsWith(GO_KEYRING_B64_PREFIX)) {
      return Buffer.from(decoded.slice(GO_KEYRING_B64_PREFIX.length), 'base64').toString('utf8');
    }
    if (decoded.startsWith('{')) return decoded;
  }
  return text;
}

export function validateWindowsCredentialSize(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson) {
    throw makeCodedError('INVALID_CREDENTIAL', 'Credential payload must be a non-empty string');
  }
  const bytes = Buffer.byteLength(rawJson, 'utf8');
  if (bytes > WIN_CRED_MAX_BYTES) {
    throw makeCodedError(
      'CREDENTIAL_TOO_LARGE',
      `Credential payload (${bytes} bytes) exceeds Windows Credential Manager limit (${WIN_CRED_MAX_BYTES} bytes)`,
    );
  }
  return bytes;
}

// Windows Generic Credential blobs cap at 2560 bytes. When a legacy credential with
// id_token exceeds that limit, preserve id_token_email and drop id_token (matching agy 1.5+).
export function encodeWindowsCredential(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson) {
    throw makeCodedError('INVALID_CREDENTIAL', 'Credential payload must be a non-empty string');
  }
  if (Buffer.byteLength(rawJson, 'utf8') <= WIN_CRED_MAX_BYTES) return rawJson;
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.id_token === 'string') {
      const parts = parsed.id_token.split('.');
      if (!parsed.id_token_email && parts.length === 3 && parts[1]) {
        try {
          const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
          const claims = JSON.parse(Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8'));
          if (typeof claims?.email === 'string' && claims.email.trim()) {
            parsed.id_token_email = claims.email.trim();
          }
        } catch {}
      }
      delete parsed.id_token;
      const slim = JSON.stringify(parsed);
      if (Buffer.byteLength(slim, 'utf8') <= WIN_CRED_MAX_BYTES) return slim;
    }
  } catch {}
  validateWindowsCredentialSize(rawJson);
  return rawJson;
}

export function standaloneFallbackTokenPath(home = homedir()) {
  return join(home, '.gemini', 'jetski-standalone-oauth-token');
}

export function desktopUserScopePath(profileDir) {
  if (typeof profileDir !== 'string' || !profileDir) return null;
  return join(profileDir, 'credential-user-scope');
}

// Updates ~/.gemini/jetski-standalone-oauth-token only when it already exists as a regular file.
export async function syncStandaloneFallbackFile(rawJson, { home = homedir() } = {}) {
  const file = standaloneFallbackTokenPath(home);
  let info;
  try {
    info = await lstat(file);
  } catch (err) {
    if (err?.code === 'ENOENT') return { synced: false, reason: 'absent' };
    throw err;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    return { synced: false, reason: 'unsafe-target' };
  }
  const tmp = join(dirname(file), `.jetski-standalone-oauth-token.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, rawJson, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') await chmod(tmp, 0o600).catch(() => {});
    await rename(tmp, file);
    return { synced: true };
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function clearDesktopUserScope({ profileDir } = {}) {
  const file = desktopUserScopePath(profileDir);
  if (!file) return { cleared: false, reason: 'no-profile' };
  let info;
  try {
    info = await lstat(file);
  } catch (err) {
    if (err?.code === 'ENOENT') return { cleared: false, reason: 'absent' };
    throw err;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    return { cleared: false, reason: 'unsafe-target' };
  }
  await unlink(file).catch(err => {
    if (err?.code !== 'ENOENT') throw err;
  });
  return { cleared: true };
}

function invokeExecFile(execFileImpl, file, args, options = {}) {
  if (execFileImpl !== execFile && execFileImpl.length < 4) {
    return Promise.resolve(execFileImpl(file, args, options)).then(res => ({
      stdout: String(res?.stdout ?? ''),
      stderr: String(res?.stderr ?? ''),
    }));
  }
  return new Promise((resolve, reject) => {
    execFileImpl(file, args, { timeout: KEYCHAIN_TIMEOUT_MS, maxBuffer: 256 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = String(stdout ?? '');
        error.stderr = String(stderr ?? '');
        reject(error);
      } else {
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    });
  });
}

function invokeSpawnStdin(spawnImpl, file, args, stdinText, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...options });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill?.('SIGTERM'); } catch {}
      done(makeCodedError('KEYCHAIN_TIMEOUT', `${file} timed out after ${KEYCHAIN_TIMEOUT_MS}ms`));
    }, KEYCHAIN_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.setEncoding?.('utf8');
    child.stderr?.setEncoding?.('utf8');
    child.stdout?.on?.('data', chunk => { stdout += chunk; });
    child.stderr?.on?.('data', chunk => { stderr += chunk; });
    child.on?.('error', err => done(err));
    child.on?.('close', code => {
      if (code === 0) done(null, { stdout, stderr });
      else {
        const err = new Error(stderr.trim() || `${file} exited with code ${code}`);
        err.code = code;
        err.stdout = stdout;
        err.stderr = stderr;
        done(err);
      }
    });
    try {
      child.stdin?.end?.(stdinText, 'utf8');
    } catch (err) {
      done(err);
    }
  });
}

// Windows Generic Credential Manager via advapi32.dll matching go-keyring layout
// (TargetName = "<service>:<account>", UserName = "<account>", raw UTF-8 bytes).
const WIN_CRED_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
public static class AgPulseWinCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credentialPtr);
  [DllImport("advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);
  [DllImport("advapi32.dll", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll", EntryPoint="CredFree")]
  public static extern void CredFree(IntPtr buffer);
  public static string ReadB64(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1168) return "__NOT_FOUND__";
      throw new Exception("CredRead failed: " + err);
    }
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      byte[] bytes = new byte[cred.CredentialBlobSize];
      if (cred.CredentialBlobSize > 0 && cred.CredentialBlob != IntPtr.Zero) {
        Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
      }
      return Convert.ToBase64String(bytes);
    } finally { CredFree(ptr); }
  }
  public static void WriteB64(string target, string user, string b64) {
    byte[] bytes = Convert.FromBase64String(b64);
    IntPtr blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      if (bytes.Length > 0) Marshal.Copy(bytes, 0, blob, bytes.Length);
      CREDENTIAL cred = new CREDENTIAL();
      cred.Type = 1;
      cred.TargetName = target;
      cred.UserName = user;
      cred.CredentialBlobSize = (uint)bytes.Length;
      cred.CredentialBlob = blob;
      cred.Persist = 2;
      if (!CredWrite(ref cred, 0)) throw new Exception("CredWrite failed: " + Marshal.GetLastWin32Error());
    } finally { Marshal.FreeCoTaskMem(blob); }
  }
  public static void DeleteTarget(string target) {
    if (!CredDelete(target, 1, 0)) {
      int err = Marshal.GetLastWin32Error();
      if (err != 1168) throw new Exception("CredDelete failed: " + err);
    }
  }
}
`;

function buildWindowsPsScript(action) {
  return [
    '$ErrorActionPreference = "Stop"',
    `Add-Type -TypeDefinition @'\n${WIN_CRED_HELPER_CS}\n'@`,
    action === 'read'
      ? '[Console]::Out.Write([AgPulseWinCred]::ReadB64($env:AG_PULSE_KC_TARGET))'
      : action === 'write'
        ? '[AgPulseWinCred]::WriteB64($env:AG_PULSE_KC_TARGET, $env:AG_PULSE_KC_USER, $env:AG_PULSE_KC_VALUE_B64)'
        : '[AgPulseWinCred]::DeleteTarget($env:AG_PULSE_KC_TARGET)',
    '',
  ].join('\n');
}

function isDarwinNotFound(err) {
  return err?.code === 44 || /could not be found|-25300/i.test(`${err?.stderr || ''} ${err?.message || ''}`);
}

function isLinuxNotFound(err) {
  return err?.code === 1 && !String(err?.stderr || '').trim();
}

function isLinuxKeychainUnavailable(err) {
  if (err?.code === 'ENOENT') return true;
  const detail = `${err?.stderr || ''} ${err?.message || ''}`;
  return /Cannot autolaunch D-Bus|DBus\.Error|Cannot connect to bus|No such interface|secret service.*unavailable/i.test(detail);
}

export function createOsKeychainAdapter({
  platform = process.platform,
  home = homedir(),
  env = process.env,
  profileDir = null,
  execFileImpl = execFile,
  spawnImpl = spawn,
} = {}) {
  const supported = platform === 'darwin' || platform === 'linux' || platform === 'win32';
  const resolvedProfile = profileDir || (() => {
    try { return platformPaths({ platform, home, env }).profile; } catch { return null; }
  })();
  let cachedVaultKey = null;

  async function readSecret(service, account) {
    assertKeychainIds(service, account);
    if (!supported) throw makeCodedError('KEYCHAIN_UNSUPPORTED', `Unsupported platform: ${platform}`);
    if (platform === 'darwin') {
      try {
        const { stdout } = await invokeExecFile(execFileImpl, DARWIN_SECURITY_BIN, [
          'find-generic-password', '-s', service, '-a', account, '-w',
        ]);
        const value = stdout.replace(/\r?\n$/, '');
        return value || null;
      } catch (err) {
        if (isDarwinNotFound(err)) return null;
        throw err;
      }
    }
    if (platform === 'linux') {
      try {
        const { stdout } = await invokeExecFile(execFileImpl, 'secret-tool', [
          'lookup', 'service', service, 'username', account,
        ], { env });
        const value = stdout.replace(/\r?\n$/, '');
        return value || null;
      } catch (err) {
        if (isLinuxKeychainUnavailable(err)) throw makeCodedError('KEYCHAIN_UNAVAILABLE', 'Linux Secret Service is unavailable');
        if (isLinuxNotFound(err)) return null;
        throw err;
      }
    }
    const { stdout } = await invokeSpawnStdin(
      spawnImpl,
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '-'],
      buildWindowsPsScript('read'),
      { env: { ...env, AG_PULSE_KC_TARGET: `${service}:${account}` } },
    );
    const trimmed = stdout.trim();
    if (!trimmed || trimmed === '__NOT_FOUND__') return null;
    return Buffer.from(trimmed, 'base64').toString('utf8');
  }

  async function writeSecret(service, account, value) {
    assertKeychainIds(service, account);
    if (typeof value !== 'string' || !value) {
      throw makeCodedError('INVALID_CREDENTIAL', 'Secret value must be a non-empty string');
    }
    if (!supported) throw makeCodedError('KEYCHAIN_UNSUPPORTED', `Unsupported platform: ${platform}`);
    if (platform === 'darwin') {
      // Base64 / go-keyring-base64 values fit cleanly inside quoted -w over security -i stdin
      // without hex doubling, staying below security -i's 4096-byte line buffer.
      if (SAFE_KEYCHAIN_ASCII_VALUE.test(value)) {
        const line = `add-generic-password -U -s ${service} -a ${account} -w "${value}"\n`;
        if (line.length <= DARWIN_INTERACTIVE_LINE_LIMIT) {
          const out = await invokeSpawnStdin(spawnImpl, DARWIN_SECURITY_BIN, ['-i'], line);
          // security -i can exit 0 even when an inner subcommand fails and prints to stderr.
          if (String(out?.stderr || '').trim()) {
            throw makeCodedError('KEYCHAIN_WRITE_FAILED', out.stderr.trim());
          }
          return;
        }
        await invokeExecFile(execFileImpl, DARWIN_SECURITY_BIN, [
          'add-generic-password', '-U', '-s', service, '-a', account, '-w', value,
        ]);
        return;
      }
      const hex = Buffer.from(value, 'utf8').toString('hex');
      const hexLine = `add-generic-password -U -s ${service} -a ${account} -X ${hex}\n`;
      if (hexLine.length <= DARWIN_INTERACTIVE_LINE_LIMIT) {
        const out = await invokeSpawnStdin(spawnImpl, DARWIN_SECURITY_BIN, ['-i'], hexLine);
        if (String(out?.stderr || '').trim()) {
          throw makeCodedError('KEYCHAIN_WRITE_FAILED', out.stderr.trim());
        }
        return;
      }
      await invokeExecFile(execFileImpl, DARWIN_SECURITY_BIN, [
        'add-generic-password', '-U', '-s', service, '-a', account, '-X', hex,
      ]);
      return;
    }
    if (platform === 'linux') {
      try {
        await invokeSpawnStdin(
          spawnImpl,
          'secret-tool',
          ['store', `--label=${service}:${account}`, 'service', service, 'username', account],
          value,
          { env },
        );
        return;
      } catch (err) {
        if (isLinuxKeychainUnavailable(err)) throw makeCodedError('KEYCHAIN_UNAVAILABLE', 'Linux Secret Service is unavailable');
        throw err;
      }
    }
    validateWindowsCredentialSize(value);
    await invokeSpawnStdin(
      spawnImpl,
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '-'],
      buildWindowsPsScript('write'),
      {
        env: {
          ...env,
          AG_PULSE_KC_TARGET: `${service}:${account}`,
          AG_PULSE_KC_USER: account,
          AG_PULSE_KC_VALUE_B64: Buffer.from(value, 'utf8').toString('base64'),
        },
      },
    );
  }

  async function deleteSecret(service, account) {
    assertKeychainIds(service, account);
    if (!supported) throw makeCodedError('KEYCHAIN_UNSUPPORTED', `Unsupported platform: ${platform}`);
    if (platform === 'darwin') {
      try {
        await invokeExecFile(execFileImpl, DARWIN_SECURITY_BIN, [
          'delete-generic-password', '-s', service, '-a', account,
        ]);
      } catch (err) {
        if (!isDarwinNotFound(err)) throw err;
      }
      return;
    }
    if (platform === 'linux') {
      try {
        await invokeExecFile(execFileImpl, 'secret-tool', [
          'clear', 'service', service, 'username', account,
        ], { env });
      } catch (err) {
        if (isLinuxKeychainUnavailable(err)) throw makeCodedError('KEYCHAIN_UNAVAILABLE', 'Linux Secret Service is unavailable');
        if (!isLinuxNotFound(err)) throw err;
      }
      return;
    }
    await invokeSpawnStdin(
      spawnImpl,
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '-'],
      buildWindowsPsScript('delete'),
      { env: { ...env, AG_PULSE_KC_TARGET: `${service}:${account}` } },
    );
  }

  async function readAntigravityCredential() {
    const raw = await readSecret(KEYRING_SERVICE, KEYRING_ACCOUNT);
    if (raw === null) return null;
    return platform === 'darwin' ? decodeDarwinKeyringSecret(raw) : raw;
  }

  async function writeAntigravityCredential(rawJson) {
    const payload = platform === 'darwin'
      ? encodeDarwinKeyringSecret(rawJson)
      : platform === 'win32'
        ? encodeWindowsCredential(rawJson)
        : rawJson;
    await writeSecret(KEYRING_SERVICE, KEYRING_ACCOUNT, payload);
  }

  async function deleteAntigravityCredential() {
    await deleteSecret(KEYRING_SERVICE, KEYRING_ACCOUNT);
  }

  async function readOrCreateVaultKey() {
    if (cachedVaultKey) return cachedVaultKey;
    const existing = await readSecret(VAULT_KEY_SERVICE, VAULT_KEY_ACCOUNT);
    if (existing) {
      const buf = Buffer.from(existing.trim(), 'base64');
      if (buf.length === 32) {
        cachedVaultKey = buf;
        return buf;
      }
    }
    const generated = randomBytes(32);
    const encoded = generated.toString('base64');
    await writeSecret(VAULT_KEY_SERVICE, VAULT_KEY_ACCOUNT, encoded);
    const verify = await readSecret(VAULT_KEY_SERVICE, VAULT_KEY_ACCOUNT);
    if (!verify || Buffer.from(verify.trim(), 'base64').compare(generated) !== 0) {
      throw makeCodedError('VAULT_KEY_VERIFY_FAILED', 'Vault encryption key could not be verified in OS keychain');
    }
    cachedVaultKey = generated;
    return generated;
  }

  return {
    platform,
    supported,
    profileDir: resolvedProfile,
    readSecret,
    writeSecret,
    deleteSecret,
    readAntigravityCredential,
    writeAntigravityCredential,
    deleteAntigravityCredential,
    readOrCreateVaultKey,
    syncStandaloneFallbackFile: rawJson => syncStandaloneFallbackFile(rawJson, { home }),
    clearDesktopUserScope: () => clearDesktopUserScope({ profileDir: resolvedProfile }),
    clearCachedVaultKey() { cachedVaultKey = null; },
  };
}
