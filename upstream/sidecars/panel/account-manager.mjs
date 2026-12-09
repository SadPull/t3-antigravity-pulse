// Local manual multi-account switcher backed by OS keychain and AES-256-GCM vault.
// Compliance invariants:
// 1. Zero direct OAuth/API network requests from this plugin.
// 2. Manual user-triggered switches only (never auto-rotates on quota/errors).
// 3. Preserves native Antigravity credential JSON verbatim; zero raw tokens/emails in public DTOs.
import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, posix, resolve, win32 } from 'node:path';
import {
  createOsKeychainAdapter,
  encodeWindowsCredential,
} from './account-keychain.mjs';
import { maskAccountEmail } from './quota-snapshots.mjs';

const VAULT_SCHEMA = 1;
const VAULT_ALG = 'aes-256-gcm';
const VAULT_AAD = Buffer.from('antigravity-pulse:accounts-vault:v1', 'utf8');
const MAX_ACCOUNTS = 16;
const MAX_STASHED_LOGINS = 16;
const MAX_DISMISSED = 64;
const MAX_PASTE_CHARS = 4096;
const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMPORT_FILES = 64;
const MAX_IMPORT_PATH_CHARS = 512;
const DEFAULT_LOGIN_URL_TIMEOUT_MS = 10_000;
const DEFAULT_PASTE_WAIT_MS = 10_000;
const DEFAULT_LOGIN_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PICK_WAIT_MS = 12_000;
const DEFAULT_PICK_TTL_MS = 3 * 60 * 1000;

const STALE_CREDENTIAL_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const ANTIGRAVITY_OAUTH_REDIRECT_URI = 'https://antigravity.google/oauth-callback';
const AUTH_CODE_TOKEN_RE = /^[A-Za-z0-9_./~-]{1,2048}$/;

const NATIVE_TOKEN_FILE_RE = /^(jetski-standalone-oauth-token|antigravity-oauth-token)/i;

const ACCOUNT_ID_RE = /^[a-f0-9]{16}$/;
const FLOW_ID_RE = /^[a-f0-9-]{8,64}$/i;
// Strips SGR/CSI ANSI escape sequences before matching OAuth URLs printed by agy CLI.
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const sha256Hex = value => createHash('sha256').update(value, 'utf8').digest('hex');

function makeCodedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function cleanSingleLine(value, max = 256) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);
}

function decodeJwtPayload(jwt) {
  if (typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseCredentialIdentity(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const token = parsed.token && typeof parsed.token === 'object' && !Array.isArray(parsed.token)
    ? parsed.token
    : null;
  const accessToken = typeof token?.access_token === 'string' ? token.access_token.trim() : '';
  const refreshToken = typeof token?.refresh_token === 'string' ? token.refresh_token.trim() : '';
  if (!accessToken && !refreshToken) return null;

  const claims = decodeJwtPayload(parsed.id_token);
  const sub = cleanSingleLine(claims?.sub, 128) || null;
  const emailRaw = cleanSingleLine(claims?.email || parsed.id_token_email, 256) || null;
  const nameRaw = cleanSingleLine(claims?.name, 128) || null;
  const emailLower = emailRaw ? emailRaw.toLowerCase() : null;

  let idSource;
  if (sub) idSource = `sub:${sub}`;
  else if (emailLower) idSource = `email:${emailLower}`;
  else if (refreshToken) idSource = `rt:${refreshToken}`;
  else idSource = `at:${accessToken}`;

  const id = sha256Hex(idSource).slice(0, 16);
  const emailHash = emailRaw ? sha256Hex(emailRaw) : null;
  const emailLowerHash = emailLower ? sha256Hex(emailLower) : null;
  const refreshTokenHash = refreshToken ? sha256Hex(refreshToken) : null;
  const maskedLabel = maskAccountEmail(emailRaw)
    || (nameRaw ? `${[...nameRaw][0] || '*'}***` : `Account ${id.slice(0, 6)}`);

  return {
    id,
    sub,
    emailHash,
    emailLowerHash,
    refreshTokenHash,
    maskedLabel,
  };
}

export function encryptVaultPayload(payload, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw makeCodedError('INVALID_VAULT_KEY', 'Vault encryption key must be 32 bytes');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv(VAULT_ALG, key, iv);
  cipher.setAAD(VAULT_AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    schema: VAULT_SCHEMA,
    alg: VAULT_ALG,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function decryptVaultPayload(envelope, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw makeCodedError('INVALID_VAULT_KEY', 'Vault encryption key must be 32 bytes');
  }
  if (!envelope || typeof envelope !== 'object' || envelope.schema !== VAULT_SCHEMA || envelope.alg !== VAULT_ALG) {
    throw makeCodedError('VAULT_CORRUPT', 'Unsupported encrypted vault envelope');
  }
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64');
  if (iv.length !== 12 || tag.length !== 16) {
    throw makeCodedError('VAULT_CORRUPT', 'Malformed encrypted vault parameters');
  }
  const decipher = createDecipheriv(VAULT_ALG, key, iv);
  decipher.setAAD(VAULT_AAD);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plaintext);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw makeCodedError('VAULT_CORRUPT', 'Decrypted vault root is not an object');
  }
  return parsed;
}

export function parseAuthorizationUrl(text) {
  if (typeof text !== 'string' || !text) return null;
  const clean = text.replace(ANSI_RE, '');
  const match = clean.match(/https:\/\/accounts\.google\.com\/[^\s"'<>)\]]+/);
  if (!match || match[0].length > 4096) return null;
  try {
    const parsed = new URL(match[0]);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'accounts.google.com' ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.hash !== '' ||
      !parsed.pathname.startsWith('/o/oauth2/')
    ) {
      return null;
    }
    const redirectUris = parsed.searchParams.getAll('redirect_uri');
    if (redirectUris.length > 1) return null;
    const redirectUri = redirectUris[0] || null;
    if (redirectUri && redirectUri !== ANTIGRAVITY_OAUTH_REDIRECT_URI) return null;

    const responseTypes = parsed.searchParams.getAll('response_type');
    if (responseTypes.length > 1) return null;
    if (responseTypes.length === 1 && responseTypes[0] !== 'code') return null;

    const states = parsed.searchParams.getAll('state');
    if (states.length > 1) return null;
    const state = states[0] || null;
    if (state !== null && (!state || state.length > 512 || /\s/.test(state))) return null;

    return {
      authUrl: parsed.toString(),
      redirectUri,
      state,
      strictState: Boolean(redirectUri && state),
    };
  } catch {
    return null;
  }
}

export function extractOAuthUrl(text) {
  return parseAuthorizationUrl(text)?.authUrl || null;
}

export function validateAcpLoginPaste(rawInput, expectedAuth = null) {
  const cleaned = cleanSingleLine(rawInput, MAX_PASTE_CHARS);
  if (!cleaned || /\s/.test(cleaned)) return null;
  if (!cleaned.includes('://') && AUTH_CODE_TOKEN_RE.test(cleaned)) {
    return cleaned;
  }
  let url;
  let expectedUrl;
  try {
    url = new URL(cleaned);
    expectedUrl = new URL(expectedAuth?.redirectUri || ANTIGRAVITY_OAUTH_REDIRECT_URI);
  } catch {
    return null;
  }
  if (
    url.protocol !== expectedUrl.protocol ||
    url.hostname !== expectedUrl.hostname ||
    url.port !== expectedUrl.port ||
    url.pathname !== expectedUrl.pathname ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null;
  }
  const codes = url.searchParams.getAll('code');
  if (codes.length !== 1 || !codes[0]?.trim()) return null;
  const states = url.searchParams.getAll('state');
  if (states.length > 1) return null;
  if (expectedAuth?.strictState && states[0] !== expectedAuth.state) return null;
  if (states.length === 1 && expectedAuth?.state && states[0] !== expectedAuth.state) return null;
  return cleaned;
}

function parseTimestampScore(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function refreshTokenFromJson(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  try {
    const parsed = JSON.parse(rawJson);
    const rt = parsed?.token?.refresh_token;
    return typeof rt === 'string' && rt.trim() ? rt.trim() : null;
  } catch {
    return null;
  }
}

export function inspectCredentialHealth(rawJson, nowMs = Date.now()) {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { tokenExpiry: null, hasRefreshToken: false, hasWriterId: false, locallyExpired: true, staleWarning: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { tokenExpiry: null, hasRefreshToken: false, hasWriterId: false, locallyExpired: true, staleWarning: false };
  }
  const tok = parsed?.token && typeof parsed.token === 'object' && !Array.isArray(parsed.token) ? parsed.token : null;
  const hasRefreshToken = typeof tok?.refresh_token === 'string' && tok.refresh_token.trim().length > 0;
  const hasAccessToken = typeof tok?.access_token === 'string' && tok.access_token.trim().length > 0;
  const hasWriterId = typeof parsed?.writer_id === 'string' && parsed.writer_id.trim().length > 0;
  const expiryRaw = typeof tok?.expiry === 'string' ? tok.expiry.trim() : '';
  const expiryMs = expiryRaw ? Date.parse(expiryRaw) : NaN;
  const tokenExpiry = Number.isFinite(expiryMs) ? new Date(expiryMs).toISOString() : null;
  const locallyExpired = (!hasRefreshToken && !hasAccessToken) || (!hasRefreshToken && Number.isFinite(expiryMs) && expiryMs <= nowMs);
  // Flag backups older than 14 days or missing writer_id (legacy pre-1.5 CLI format)
  // because Google may have revoked superseded refresh tokens.
  const staleWarning = !locallyExpired && (!hasWriterId || (Number.isFinite(expiryMs) && (nowMs - expiryMs) > STALE_CREDENTIAL_AGE_MS));
  return { tokenExpiry, hasRefreshToken, hasWriterId, locallyExpired, staleWarning };
}

const LOGGED_OUT_META_KEYS = new Set(['writer_id', 'auth_method', 'token', 'id_token', 'id_token_email']);

export function isLoggedOutMetadataJson(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return false;
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const keys = Object.keys(parsed);
  if (keys.length === 0) return true;
  if (keys.some(k => !LOGGED_OUT_META_KEYS.has(k))) return false;
  if (typeof parsed.id_token === 'string' && parsed.id_token.trim()) return false;
  const tok = parsed.token;
  if (tok === undefined || tok === null) return true;
  if (typeof tok === 'object' && !Array.isArray(tok)) {
    const hasAt = typeof tok.access_token === 'string' && tok.access_token.trim().length > 0;
    const hasRt = typeof tok.refresh_token === 'string' && tok.refresh_token.trim().length > 0;
    return !hasAt && !hasRt && Object.keys(tok).length === 0;
  }
  return false;
}

function hasRefreshTokenInJson(rawJson) {
  return Boolean(refreshTokenFromJson(rawJson));
}

function dedupeImportEntries(entries) {
  const chosen = [];
  for (const item of entries) {
    const idx = chosen.findIndex(existing => matchesIdentity(existing.identity, item.identity));
    if (idx < 0) {
      chosen.push(item);
      continue;
    }
    const prev = chosen[idx];
    const rank = e => [
      e.requiresReauth ? 0 : 1,
      e.hasRefreshToken ? 1 : 0,
      e.scoreTime || 0,
    ];
    const [a0, a1, a2] = rank(item);
    const [b0, b1, b2] = rank(prev);
    if (a0 > b0 || (a0 === b0 && (a1 > b1 || (a1 === b1 && a2 > b2)))) {
      chosen[idx] = item;
    }
  }
  return chosen;
}

export function extractCredentialsFromJson(rawText, { sourceName = 'file', mtimeMs = 0 } = {}) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const directId = parseCredentialIdentity(rawText);
  if (directId) {
    return [{
      identity: directId,
      rawCredential: rawText,
      requiresReauth: false,
      hasRefreshToken: hasRefreshTokenInJson(rawText),
      scoreTime: mtimeMs,
      sourceName,
    }];
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];

  const containers = [];
  if (Array.isArray(parsed)) {
    containers.push(...parsed);
  } else {
    if (Array.isArray(parsed.accounts)) containers.push(...parsed.accounts);
    else if (parsed.accounts && typeof parsed.accounts === 'object') containers.push(...Object.values(parsed.accounts));
    if (parsed.credential || parsed.rawCredential) containers.push(parsed);
  }

  const found = [];
  for (const entry of containers) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    let rawCredential = null;
    if (typeof entry.rawCredential === 'string' && entry.rawCredential.trim()) {
      rawCredential = entry.rawCredential;
    } else if (typeof entry.credential === 'string' && entry.credential.trim()) {
      rawCredential = entry.credential;
    } else if (entry.credential && typeof entry.credential === 'object' && !Array.isArray(entry.credential)) {
      rawCredential = JSON.stringify(entry.credential);
    } else if (entry.token && typeof entry.token === 'object') {
      rawCredential = JSON.stringify(entry);
    }
    if (!rawCredential) continue;
    const identity = parseCredentialIdentity(rawCredential);
    if (!identity) continue;
    const scoreTime = Math.max(
      parseTimestampScore(entry.authenticated_at),
      parseTimestampScore(entry.updatedAt),
      parseTimestampScore(entry.updated_at),
      mtimeMs,
    );
    found.push({
      identity,
      rawCredential,
      requiresReauth: entry.requires_reauth === true || entry.requiresReauth === true,
      hasRefreshToken: hasRefreshTokenInJson(rawCredential),
      scoreTime,
      sourceName,
    });
  }
  return dedupeImportEntries(found);
}

export function expandHomePath(rawPath, home = homedir()) {
  if (typeof rawPath !== 'string') throw makeCodedError('INVALID_PATH', 'Import path must be a string');
  let cleaned = rawPath.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned.length > MAX_IMPORT_PATH_CHARS) {
    throw makeCodedError('INVALID_PATH', 'Import path is empty or too long');
  }
  if (cleaned === '~') return resolve(home);
  if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    return resolve(join(home, cleaned.slice(2)));
  }
  return resolve(cleaned);
}

function formatDisplayPath(absPath, home = homedir()) {
  const normHome = resolve(home);
  if (absPath === normHome) return '~';
  if (absPath.startsWith(normHome + '/') || absPath.startsWith(normHome + '\\')) {
    return '~/' + absPath.slice(normHome.length + 1).replace(/\\/g, '/');
  }
  return absPath;
}

async function listSafeRegularFiles(dir, matcher, limit = MAX_IMPORT_FILES) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (out.length >= limit) break;
    if (!matcher(name)) continue;
    const full = join(dir, name);
    try {
      const info = await lstat(full);
      if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_IMPORT_FILE_BYTES) continue;
      out.push({ file: full, sourceName: name, mtimeMs: Number.isFinite(info.mtimeMs) ? info.mtimeMs : 0 });
    } catch {}
  }
  return out;
}

// Scans only Antigravity's own ~/.gemini/ directory for native standalone/CLI OAuth token files.
export async function discoverNativeGeminiCredentialFiles({ home = homedir() } = {}) {
  const geminiDir = join(home, '.gemini');
  const files = [];
  files.push(...await listSafeRegularFiles(geminiDir, name => NATIVE_TOKEN_FILE_RE.test(name), 24));
  files.push(...await listSafeRegularFiles(join(geminiDir, 'antigravity-cli'), name => NATIVE_TOKEN_FILE_RE.test(name), 8));

  const loginRoot = join(geminiDir, 'account-login');
  try {
    const loginStat = await lstat(loginRoot);
    if (!loginStat.isSymbolicLink() && loginStat.isDirectory()) {
      const profiles = (await readdir(loginRoot)).slice(0, 32);
      for (const profile of profiles) {
        const subDir = join(loginRoot, profile, '.gemini', 'antigravity-cli');
        const found = await listSafeRegularFiles(subDir, name => NATIVE_TOKEN_FILE_RE.test(name), 4);
        for (const item of found) {
          files.push({ ...item, sourceName: `${profile}/${item.sourceName}` });
        }
      }
    }
  } catch {}

  files.sort((a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
  return files.slice(0, MAX_IMPORT_FILES);
}

async function collectImportFilesFromTarget(rawPath, home) {
  const target = expandHomePath(rawPath, home);
  let info;
  try {
    info = await lstat(target);
  } catch (err) {
    if (err?.code === 'ENOENT') throw makeCodedError('PATH_NOT_FOUND', 'File or folder not found');
    throw err;
  }
  if (info.isSymbolicLink()) {
    throw makeCodedError('UNSAFE_PATH', 'Symbolic links are not accepted for credential import');
  }
  if (info.isFile()) {
    if (info.size <= 0) throw makeCodedError('EMPTY_FILE', 'Selected file is empty');
    if (info.size > MAX_IMPORT_FILE_BYTES) {
      throw makeCodedError('FILE_TOO_LARGE', 'Selected file exceeds the 2 MiB import limit');
    }
    return {
      displayPath: formatDisplayPath(target, home),
      files: [{ file: target, sourceName: basename(target), mtimeMs: Number.isFinite(info.mtimeMs) ? info.mtimeMs : 0 }],
    };
  }
  throw makeCodedError('NOT_A_FILE', 'Select a single local JSON credential file (directories are not scanned automatically)');
}

function spawnNativeFilePicker(spawnImpl, platform, env) {
  if (platform === 'darwin') {
    return spawnImpl(
      'osascript',
      ['-e', 'POSIX path of (choose file with prompt "Select local credential JSON file" invisibles true)'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env },
    );
  }
  if (platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      '$d.Filter = "JSON files (*.json)|*.json|All files (*.*)|*.*"',
      'if ($d.ShowDialog() -eq "OK") { [Console]::Out.Write($d.FileName) }',
    ].join('; ');
    return spawnImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env },
    );
  }
  if (platform === 'linux') {
    return spawnImpl(
      'zenity',
      ['--file-selection', '--title=Select local credential JSON file'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env },
    );
  }
  return null;
}

export function resolveAgyCli({
  platform = process.platform,
  home = homedir(),
  env = process.env,
  existsSyncImpl = existsSync,
} = {}) {
  if (typeof env?.ANTIGRAVITY_CLI_EXE === 'string' && env.ANTIGRAVITY_CLI_EXE.trim()) {
    const explicit = env.ANTIGRAVITY_CLI_EXE.trim();
    if (existsSyncImpl(explicit)) return explicit;
  }
  const pathJoin = platform === 'win32' ? win32.join : posix.join;
  const names = platform === 'win32' ? ['agy.exe', 'agy.cmd'] : ['agy'];
  const pathDelim = platform === 'win32' ? ';' : ':';
  const pathDirs = String(env?.PATH || env?.Path || '').split(pathDelim).filter(Boolean);
  const extraDirs = platform === 'win32'
    ? [
        pathJoin(env?.LOCALAPPDATA || pathJoin(home, 'AppData', 'Local'), 'Programs', 'antigravity', 'resources', 'bin'),
        pathJoin(home, '.local', 'bin'),
      ]
    : [
        pathJoin(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        pathJoin(home, '.antigravity', 'bin'),
        ...(platform === 'darwin' ? ['/Applications/Antigravity.app/Contents/Resources/bin'] : []),
      ];
  const allDirs = [];
  const seen = new Set();
  for (const dir of [...pathDirs, ...extraDirs]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    allDirs.push(dir);
  }
  // Prefer native agy.exe across all candidate dirs before falling back to .cmd wrappers on Windows.
  for (const name of names) {
    for (const dir of allDirs) {
      const candidate = pathJoin(dir, name);
      try {
        if (existsSyncImpl(candidate)) return candidate;
      } catch {}
    }
  }
  return null;
}

function buildSanitizedLoginEnv(env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    // Strip SSH, file-storage, API-key, and gateway overrides so agy performs Google OAuth into OS keychain.
    if (
      upper === 'ELECTRON_RUN_AS_NODE' ||
      upper.startsWith('ANTIGRAVITY_') ||
      upper === 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE' ||
      upper.startsWith('AGY_LLM_GATEWAY_') ||
      upper === 'GEMINI_API_KEY' ||
      upper === 'GOOGLE_GEMINI_BASE_URL' ||
      upper === 'SSH_CONNECTION' ||
      upper === 'SSH_CLIENT' ||
      upper === 'SSH_TTY'
    ) continue;
    clean[key] = value;
  }
  return clean;
}

async function prepareLoginSpawnEnv({ env = process.env, platform = process.platform, vaultDir = null, cliPath = '' } = {}) {
  const clean = buildSanitizedLoginEnv(env);
  if (platform === 'win32') {
    // Native .exe runs without PATH; clearing PATH prevents agy from auto-launching rundll32 browser tabs.
    if (typeof cliPath === 'string' && !cliPath.toLowerCase().endsWith('.cmd')) {
      clean.PATH = '';
      delete clean.Path;
    }
    return clean;
  }
  if (platform !== 'darwin' && platform !== 'linux') return clean;
  const opener = platform === 'darwin' ? 'open' : 'xdg-open';
  const script = '#!/bin/sh\nexit 0\n';
  if (vaultDir) {
    const shimDir = join(vaultDir, 'no-browser');
    const shimBin = join(shimDir, opener);
    try {
      await mkdir(shimDir, { recursive: true, mode: 0o700 });
      await chmod(shimDir, 0o700).catch(() => {});
      let ready = false;
      try {
        const info = await lstat(shimBin);
        if (!info.isSymbolicLink() && info.isFile() && (info.mode & 0o777) === 0o700) {
          ready = (await readFile(shimBin, 'utf8')) === script;
        }
      } catch {}
      if (!ready) {
        const tmp = join(shimDir, `.${opener}.${randomUUID()}.tmp`);
        try {
          await writeFile(tmp, script, { encoding: 'utf8', mode: 0o700 });
          await chmod(tmp, 0o700);
          await rename(tmp, shimBin);
        } catch (err) {
          await unlink(tmp).catch(() => {});
          throw err;
        }
      }
      const existingPath = String(clean.PATH || '').split(':').filter(Boolean);
      clean.PATH = [shimDir, ...existingPath].join(':');
      return clean;
    } catch {}
  }
  const filtered = String(clean.PATH || '')
    .split(':')
    .filter(dir => dir && !existsSync(join(dir, opener)));
  clean.PATH = filtered.join(':');
  return clean;
}

export async function detectGatewayInUse({ home = homedir(), env = process.env } = {}) {
  const envEnabled = String(env?.AGY_LLM_GATEWAY_ENABLED || '').trim().toLowerCase();
  if (envEnabled === '1' || envEnabled === 'true' || String(env?.AGY_LLM_GATEWAY_URL || '').trim()) {
    return true;
  }
  const cfgPath = join(home, '.gemini', 'config', 'config.json');
  try {
    const info = await lstat(cfgPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > 256 * 1024) return false;
    const parsed = JSON.parse(await readFile(cfgPath, 'utf8'));
    return parsed?.gateway?.enabled === true;
  } catch {
    return false;
  }
}

function emptyVault() {
  return {
    accounts: [],
    loginStash: null,
    loginStashes: [],
    dismissed: [],
    switchIncomplete: false,
    lastSwitchedTo: null,
    lastSwitchedAt: null,
  };
}

function normalizeStashEntry(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.rawCredential !== 'string' || !item.rawCredential || isLoggedOutMetadataJson(item.rawCredential)) {
    return null;
  }
  const parsed = parseCredentialIdentity(item.rawCredential);
  const capturedAt = typeof item.capturedAt === 'string' ? item.capturedAt : new Date().toISOString();
  if (parsed) {
    return {
      id: parsed.id,
      sub: parsed.sub,
      emailHash: parsed.emailHash,
      emailLowerHash: parsed.emailLowerHash,
      refreshTokenHash: parsed.refreshTokenHash,
      maskedLabel: parsed.maskedLabel,
      unrecognized: false,
      capturedAt,
      rawCredential: item.rawCredential,
    };
  }
  return {
    id: 'unrecognized',
    sub: null,
    emailHash: null,
    emailLowerHash: null,
    refreshTokenHash: null,
    maskedLabel: 'Unrecognized login',
    unrecognized: true,
    capturedAt,
    rawCredential: item.rawCredential,
  };
}

function normalizeVault(raw) {
  const base = emptyVault();
  if (!raw || typeof raw !== 'object') return base;
  if (Array.isArray(raw.accounts)) {
    for (const item of raw.accounts) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.id !== 'string' || !ACCOUNT_ID_RE.test(item.id)) continue;
      if (typeof item.rawCredential !== 'string' || !item.rawCredential) continue;
      const rt = refreshTokenFromJson(item.rawCredential);
      const refreshTokenHash = typeof item.refreshTokenHash === 'string' && item.refreshTokenHash
        ? item.refreshTokenHash
        : (rt ? sha256Hex(rt) : null);
      base.accounts.push({
        id: item.id,
        sub: typeof item.sub === 'string' && item.sub ? item.sub : null,
        emailHash: typeof item.emailHash === 'string' && item.emailHash ? item.emailHash : null,
        emailLowerHash: typeof item.emailLowerHash === 'string' && item.emailLowerHash ? item.emailLowerHash : null,
        refreshTokenHash,
        maskedLabel: cleanSingleLine(item.maskedLabel, 80) || `Account ${item.id.slice(0, 6)}`,
        addedAt: typeof item.addedAt === 'string' ? item.addedAt : new Date().toISOString(),
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
        rawCredential: item.rawCredential,
      });
      if (base.accounts.length >= MAX_ACCOUNTS) break;
    }
  }
  const rawStashes = [
    ...(Array.isArray(raw.loginStashes) ? raw.loginStashes : []),
    ...(raw.loginStash && typeof raw.loginStash === 'object' ? [raw.loginStash] : []),
  ];
  for (const item of rawStashes) {
    const entry = normalizeStashEntry(item);
    if (!entry) continue;
    const dup = base.loginStashes.some(existing => (
      entry.unrecognized ? existing.unrecognized : (!existing.unrecognized && matchesIdentity(existing, entry))
    ));
    if (dup) continue;
    base.loginStashes.push(entry);
    if (base.loginStashes.length >= MAX_STASHED_LOGINS) break;
  }
  base.loginStash = base.loginStashes.find(s => !s.unrecognized) || null;
  if (Array.isArray(raw.dismissed)) {
    for (const item of raw.dismissed) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.id !== 'string' || !ACCOUNT_ID_RE.test(item.id)) continue;
      base.dismissed.push({
        id: item.id,
        emailLowerHash: typeof item.emailLowerHash === 'string' ? item.emailLowerHash : null,
        refreshTokenHash: typeof item.refreshTokenHash === 'string' ? item.refreshTokenHash : null,
        dismissedAt: typeof item.dismissedAt === 'string' ? item.dismissedAt : new Date().toISOString(),
      });
      if (base.dismissed.length >= MAX_DISMISSED) break;
    }
  }
  base.switchIncomplete = raw.switchIncomplete === true;
  base.lastSwitchedTo = typeof raw.lastSwitchedTo === 'string' && ACCOUNT_ID_RE.test(raw.lastSwitchedTo) ? raw.lastSwitchedTo : null;
  base.lastSwitchedAt = typeof raw.lastSwitchedAt === 'string' ? raw.lastSwitchedAt : null;
  return base;
}

function matchesIdentity(entry, identity) {
  if (!entry || !identity) return false;
  if (entry.id && identity.id && entry.id === identity.id) return true;
  if (entry.sub && identity.sub && entry.sub === identity.sub) return true;
  if (entry.refreshTokenHash && identity.refreshTokenHash && entry.refreshTokenHash === identity.refreshTokenHash) return true;
  if (entry.emailLowerHash && identity.emailLowerHash && entry.emailLowerHash === identity.emailLowerHash) return true;
  return false;
}

function credentialsEquivalent(a, b) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return a.trim() === b.trim();
}

function credentialsMatchReadBack(actual, expected) {
  if (credentialsEquivalent(actual, expected)) return true;
  const rtActual = refreshTokenFromJson(actual);
  const rtExpected = refreshTokenFromJson(expected);
  return Boolean(rtActual && rtExpected && rtActual === rtExpected);
}

export function makeDisabledAccountStatus() {
  return {
    ok: true,
    enabled: false,
    supported: true,
    accounts: [],
    currentAccountId: null,
    restartRequired: false,
    switchIncomplete: false,
    uncollectedLogin: null,
    stashedLogin: null,
    activeLogin: null,
    lastLoginOutcome: null,
    activePick: null,
    lastPickOutcome: null,
  };
}

function makeDisabledAccountError() {
  return {
    ok: false,
    code: 'ACCOUNT_SWITCHER_DISABLED',
    error: 'Local manual account switcher is turned off in Settings.',
  };
}

export class AccountManager {
  constructor({
    dataDir,
    profileDir = null,
    home = homedir(),
    platform = process.platform,
    env = process.env,
    keychain = null,
    quotaSnapshots = null,
    isEnabled = () => true,
    getLiveActiveQuota = null,
    refreshActiveQuota = null,
    owns = () => true,
    relaunch = null,
    spawnImpl = spawn,
    existsSyncImpl = existsSync,
    now = () => Date.now(),
    loginUrlTimeoutMs = DEFAULT_LOGIN_URL_TIMEOUT_MS,
    pasteWaitMs = DEFAULT_PASTE_WAIT_MS,
    loginTtlMs = DEFAULT_LOGIN_TTL_MS,
    pickWaitMs = DEFAULT_PICK_WAIT_MS,
    pickTtlMs = DEFAULT_PICK_TTL_MS,
  } = {}) {
    this.dataDir = dataDir;
    this.vaultDir = join(dataDir, 'accounts');
    this.vaultFile = join(this.vaultDir, 'accounts-vault-v1.json');
    this.home = home;
    this.platform = platform;
    this.env = env;
    this.keychain = keychain || createOsKeychainAdapter({ platform, home, env, profileDir });
    this.quotaSnapshots = quotaSnapshots;
    this.isEnabled = () => !this.disposed && isEnabled() === true;
    this.getLiveActiveQuota = getLiveActiveQuota;
    this.refreshActiveQuota = refreshActiveQuota;
    this.owns = () => owns() === true;
    this.relaunch = relaunch;
    this.spawnImpl = spawnImpl;
    this.existsSyncImpl = existsSyncImpl;
    this.now = now;
    this.loginUrlTimeoutMs = loginUrlTimeoutMs;
    this.pasteWaitMs = pasteWaitMs;
    this.loginTtlMs = loginTtlMs;
    this.pickWaitMs = pickWaitMs;
    this.pickTtlMs = pickTtlMs;

    this.opQueue = Promise.resolve();
    this.restartRequired = false;
    this.activeLogin = null;
    this.lastLoginOutcome = null;
    this.activePick = null;
    this.lastPickOutcome = null;
    this.disposed = false;
  }

  enqueue(fn) {
    const run = this.opQueue.catch(() => {}).then(fn);
    this.opQueue = run.catch(() => {});
    return run;
  }

  resolveCli() {
    return resolveAgyCli({
      platform: this.platform,
      home: this.home,
      env: this.env,
      existsSyncImpl: this.existsSyncImpl,
    });
  }

  async readVault() {
    let rawText;
    try {
      rawText = await readFile(this.vaultFile, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return emptyVault();
      throw err;
    }
    const key = await this.keychain.readOrCreateVaultKey();
    const envelope = JSON.parse(rawText);
    return normalizeVault(decryptVaultPayload(envelope, key));
  }

  async writeVault(vault) {
    if (!this.owns()) throw makeCodedError('NOT_OWNER', 'Sidecar ownership changed');
    const key = await this.keychain.readOrCreateVaultKey();
    const envelope = encryptVaultPayload(normalizeVault(vault), key);
    await mkdir(this.vaultDir, { recursive: true, mode: 0o700 });
    if (this.platform !== 'win32') await chmod(this.vaultDir, 0o700).catch(() => {});
    const tmp = `${this.vaultFile}.${randomUUID()}.tmp`;
    const payload = JSON.stringify(envelope);
    try {
      await writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600 });
      if (this.platform !== 'win32') await chmod(tmp, 0o600).catch(() => {});
      await rename(tmp, this.vaultFile);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
  }

  async loadQuotaSnapshotIndex() {
    const byShortId = new Map();
    if (!this.quotaSnapshots || typeof this.quotaSnapshots.list !== 'function') return byShortId;
    try {
      const items = await this.quotaSnapshots.list();
      for (const item of items || []) {
        if (item?.id) byShortId.set(item.id, item);
      }
    } catch {}
    return byShortId;
  }

  findQuotaSnapshot(index, entry) {
    for (const hash of [entry?.emailHash, entry?.emailLowerHash]) {
      if (!hash) continue;
      const hit = index.get(hash.slice(0, 12));
      if (hit) return hit;
    }
    return null;
  }

  formatActiveLogin() {
    if (!this.activeLogin) return null;
    const { flowId, status, authUrl, error, startedAt } = this.activeLogin;
    return { flowId, status, authUrl, error, startedAt };
  }

  formatActivePick() {
    if (!this.activePick) return null;
    const { pickId, status, startedAt } = this.activePick;
    return { pickId, status, startedAt };
  }

  async buildStatus({ persistActiveRefresh = false } = {}) {
    if (!this.isEnabled()) return makeDisabledAccountStatus();
    const [cliAvailable, gatewayInUse] = await Promise.all([
      Promise.resolve(Boolean(this.resolveCli())),
      detectGatewayInUse({ home: this.home, env: this.env }),
    ]);
    if (!this.keychain?.supported) {
      return {
        ok: true,
        supported: false,
        unavailableReason: 'keychain-unsupported',
        platform: this.platform,
        cliAvailable,
        gatewayInUse,
        currentAccountId: null,
        restartRequired: this.restartRequired,
        switchIncomplete: false,
        accounts: [],
        uncollectedLogin: null,
        stashedLogin: null,
        activeLogin: this.formatActiveLogin(),
        lastLoginOutcome: this.lastLoginOutcome,
        activePick: this.formatActivePick(),
        lastPickOutcome: this.lastPickOutcome,
      };
    }

    let liveRaw = null;
    let vault = emptyVault();
    try {
      liveRaw = await this.keychain.readAntigravityCredential();
      vault = await this.readVault();
    } catch (err) {
      const code = err?.code || 'KEYCHAIN_ERROR';
      if (code === 'KEYCHAIN_UNAVAILABLE' || code === 'KEYCHAIN_UNSUPPORTED') {
        return {
          ok: true,
          supported: false,
          unavailableReason: code.toLowerCase(),
          platform: this.platform,
          cliAvailable,
          gatewayInUse,
          currentAccountId: null,
          restartRequired: this.restartRequired,
          switchIncomplete: false,
          accounts: [],
          uncollectedLogin: null,
          stashedLogin: null,
          activeLogin: this.formatActiveLogin(),
          lastLoginOutcome: this.lastLoginOutcome,
          activePick: this.formatActivePick(),
          lastPickOutcome: this.lastPickOutcome,
        };
      }
      throw err;
    }

    const liveValid = Boolean(liveRaw && !isLoggedOutMetadataJson(liveRaw));
    const liveIdentity = liveValid ? parseCredentialIdentity(liveRaw) : null;
    // Keep already-enrolled active account's vault token fresh when Antigravity renews it in OS keychain
    // (never auto-enrolls uncollected or dismissed logins).
    const activeVaultEntry = liveIdentity ? vault.accounts.find(a => matchesIdentity(a, liveIdentity)) : null;
    if (activeVaultEntry && !credentialsEquivalent(activeVaultEntry.rawCredential, liveRaw)) {
      activeVaultEntry.rawCredential = liveRaw;
      activeVaultEntry.sub = liveIdentity.sub || activeVaultEntry.sub;
      activeVaultEntry.emailHash = liveIdentity.emailHash || activeVaultEntry.emailHash;
      activeVaultEntry.emailLowerHash = liveIdentity.emailLowerHash || activeVaultEntry.emailLowerHash;
      activeVaultEntry.refreshTokenHash = liveIdentity.refreshTokenHash || activeVaultEntry.refreshTokenHash;
      if (liveIdentity.maskedLabel && (!liveIdentity.maskedLabel.startsWith('Account ') || activeVaultEntry.maskedLabel.startsWith('Account '))) {
        activeVaultEntry.maskedLabel = liveIdentity.maskedLabel;
      }
      activeVaultEntry.updatedAt = new Date(this.now()).toISOString();
      if (persistActiveRefresh && !this.disposed && this.owns()) {
        await this.writeVault(vault).catch(() => {});
      }
    }

    const quotaIndex = await this.loadQuotaSnapshotIndex();
    const liveQuota = (() => {
      try { return typeof this.getLiveActiveQuota === 'function' ? this.getLiveActiveQuota() : null; }
      catch { return null; }
    })();
    const matchesLiveQuota = entry => Boolean(
      liveQuota?.identityHash &&
      (liveQuota.identityHash === entry?.emailHash || liveQuota.identityHash === entry?.emailLowerHash),
    );
    let currentAccountId = null;

    const nowMs = this.now();
    const accounts = vault.accounts.map(entry => {
      const active = Boolean(liveIdentity && matchesIdentity(entry, liveIdentity));
      if (active) currentAccountId = entry.id;
      const useLive = active && matchesLiveQuota(entry);
      const snap = useLive ? liveQuota : this.findQuotaSnapshot(quotaIndex, entry);
      const health = inspectCredentialHealth(entry.rawCredential, nowMs);
      return {
        id: entry.id,
        maskedLabel: entry.maskedLabel,
        active,
        addedAt: entry.addedAt,
        updatedAt: entry.updatedAt,
        planTag: snap?.planTag || null,
        planName: snap?.planName || null,
        tierName: snap?.tierName || null,
        quotaLive: useLive,
        quotaUpdatedAt: snap?.quotaUpdatedAt || null,
        groups: Array.isArray(snap?.groups) ? snap.groups : [],
        requiresReauth: health.locallyExpired,
        staleWarning: health.staleWarning,
        tokenExpiry: health.tokenExpiry,
      };
    });
    accounts.sort((a, b) => (a.active ? -1 : b.active ? 1 : Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));

    let uncollectedLogin = null;
    if (liveIdentity && !currentAccountId) {
      const dismissed = vault.dismissed.some(d => matchesIdentity(d, liveIdentity));
      if (!dismissed) {
        const snap = matchesLiveQuota(liveIdentity) ? liveQuota : this.findQuotaSnapshot(quotaIndex, liveIdentity);
        uncollectedLogin = {
          id: liveIdentity.id,
          maskedLabel: liveIdentity.maskedLabel,
          planTag: snap?.planTag || null,
        };
      }
    }

    const restorableStashes = (vault.loginStashes || []).filter(s => !s.unrecognized);
    const primaryStash = restorableStashes[0] || null;
    const stashedLogin = primaryStash
      ? {
          id: primaryStash.id,
          maskedLabel: primaryStash.maskedLabel,
          capturedAt: primaryStash.capturedAt,
          count: restorableStashes.length,
        }
      : null;

    return {
      ok: true,
      supported: true,
      unavailableReason: null,
      platform: this.platform,
      cliAvailable,
      gatewayInUse,
      currentAccountId,
      restartRequired: this.restartRequired,
      switchIncomplete: vault.switchIncomplete,
      accounts,
      uncollectedLogin,
      stashedLogin,
      activeLogin: this.formatActiveLogin(),
      lastLoginOutcome: this.lastLoginOutcome,
      activePick: this.formatActivePick(),
      lastPickOutcome: this.lastPickOutcome,
    };
  }

  getStatus() {
    return this.enqueue(() => this.buildStatus({ persistActiveRefresh: true }));
  }

  upsertAccountInVault(vault, rawCredential, identity) {
    const nowIso = new Date(this.now()).toISOString();
    vault.dismissed = vault.dismissed.filter(d => !matchesIdentity(d, identity));
    let saved = vault.accounts.find(a => matchesIdentity(a, identity));
    if (saved) {
      saved.sub = identity.sub || saved.sub;
      saved.emailHash = identity.emailHash || saved.emailHash;
      saved.emailLowerHash = identity.emailLowerHash || saved.emailLowerHash;
      saved.refreshTokenHash = identity.refreshTokenHash || saved.refreshTokenHash;
      if (identity.maskedLabel && (!identity.maskedLabel.startsWith('Account ') || saved.maskedLabel.startsWith('Account '))) {
        saved.maskedLabel = identity.maskedLabel;
      }
      saved.updatedAt = nowIso;
      saved.rawCredential = rawCredential;
    } else {
      if (vault.accounts.length >= MAX_ACCOUNTS) {
        throw makeCodedError('ACCOUNT_LIMIT_REACHED', `Maximum of ${MAX_ACCOUNTS} saved accounts reached`);
      }
      saved = {
        id: identity.id,
        sub: identity.sub,
        emailHash: identity.emailHash,
        emailLowerHash: identity.emailLowerHash,
        refreshTokenHash: identity.refreshTokenHash,
        maskedLabel: identity.maskedLabel,
        addedAt: nowIso,
        updatedAt: nowIso,
        rawCredential,
      };
      vault.accounts.push(saved);
    }
    vault.loginStashes = (vault.loginStashes || []).filter(s => s.unrecognized || !matchesIdentity(s, identity));
    vault.loginStash = vault.loginStashes.find(s => !s.unrecognized) || null;
    return saved;
  }

  captureLiveIntoVault(vault, liveRaw) {
    if (!liveRaw || isLoggedOutMetadataJson(liveRaw)) return null;
    const nowIso = new Date(this.now()).toISOString();
    const identity = parseCredentialIdentity(liveRaw);
    if (!identity) {
      const unrecognizedEntry = {
        id: 'unrecognized',
        sub: null,
        emailHash: null,
        emailLowerHash: null,
        refreshTokenHash: null,
        maskedLabel: 'Unrecognized login',
        unrecognized: true,
        capturedAt: nowIso,
        rawCredential: liveRaw,
      };
      vault.loginStashes = [
        unrecognizedEntry,
        ...(vault.loginStashes || []).filter(s => !s.unrecognized),
      ].slice(0, MAX_STASHED_LOGINS);
      vault.loginStash = vault.loginStashes.find(s => !s.unrecognized) || null;
      return null;
    }
    const existing = vault.accounts.find(a => matchesIdentity(a, identity));
    if (existing) {
      existing.rawCredential = liveRaw;
      existing.sub = identity.sub || existing.sub;
      existing.emailHash = identity.emailHash || existing.emailHash;
      existing.emailLowerHash = identity.emailLowerHash || existing.emailLowerHash;
      existing.refreshTokenHash = identity.refreshTokenHash || existing.refreshTokenHash;
      existing.updatedAt = nowIso;
      if (identity.maskedLabel && (!identity.maskedLabel.startsWith('Account ') || existing.maskedLabel.startsWith('Account '))) {
        existing.maskedLabel = identity.maskedLabel;
      }
      return identity;
    }
    const stashedEntry = {
      id: identity.id,
      sub: identity.sub,
      emailHash: identity.emailHash,
      emailLowerHash: identity.emailLowerHash,
      refreshTokenHash: identity.refreshTokenHash,
      maskedLabel: identity.maskedLabel,
      unrecognized: false,
      capturedAt: nowIso,
      rawCredential: liveRaw,
    };
    vault.loginStashes = [
      stashedEntry,
      ...(vault.loginStashes || []).filter(s => s.unrecognized || !matchesIdentity(s, identity)),
    ].slice(0, MAX_STASHED_LOGINS);
    vault.loginStash = stashedEntry;
    return identity;
  }

  importCurrent() {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (!this.keychain?.supported) return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };
      const liveRaw = await this.keychain.readAntigravityCredential();
      if (!liveRaw || isLoggedOutMetadataJson(liveRaw)) {
        return { ok: false, code: 'NO_ACTIVE_LOGIN', error: 'No active Antigravity login found in OS keychain' };
      }
      const identity = parseCredentialIdentity(liveRaw);
      if (!identity) return { ok: false, code: 'INVALID_CREDENTIAL', error: 'Current OS keychain credential format is unrecognized' };

      const vault = await this.readVault();
      const saved = this.upsertAccountInVault(vault, liveRaw, identity);
      await this.writeVault(vault);
      return { ok: true, accountId: saved.id, status: await this.buildStatus() };
    });
  }

  restoreStashed(stashId = null) {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (!this.keychain?.supported) return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };
      const vault = await this.readVault();
      const stashes = vault.loginStashes || [];
      const targetStash = stashId
        ? stashes.find(s => !s.unrecognized && s.id === stashId)
        : stashes.find(s => !s.unrecognized);
      if (!targetStash) return { ok: false, code: 'NO_STASH', error: 'No stashed login available' };
      const identity = parseCredentialIdentity(targetStash.rawCredential);
      if (!identity) {
        vault.loginStashes = stashes.filter(s => s !== targetStash);
        vault.loginStash = vault.loginStashes.find(s => !s.unrecognized) || null;
        await this.writeVault(vault);
        return { ok: false, code: 'INVALID_CREDENTIAL', error: 'Stashed login payload was invalid' };
      }
      const saved = this.upsertAccountInVault(vault, targetStash.rawCredential, identity);
      await this.writeVault(vault);
      return { ok: true, accountId: saved.id, status: await this.buildStatus() };
    });
  }

  switchAccount(accountId) {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId)) {
        return { ok: false, code: 'INVALID_ACCOUNT_ID', error: 'Invalid account identifier' };
      }
      if (this.activeLogin && ['starting', 'awaiting_paste', 'completing'].includes(this.activeLogin.status)) {
        return { ok: false, code: 'LOGIN_IN_PROGRESS', error: 'Finish or cancel the active add-account flow before switching' };
      }
      if (!this.keychain?.supported) return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };

      const vault = await this.readVault();
      const target = vault.accounts.find(a => a.id === accountId);
      if (!target) return { ok: false, code: 'ACCOUNT_NOT_FOUND', error: 'Account not found in local vault' };

      const targetHealth = inspectCredentialHealth(target.rawCredential, this.now());
      if (targetHealth.locallyExpired) {
        return {
          ok: false,
          code: 'REAUTH_REQUIRED',
          error: 'This account credential has expired; click Re-auth to sign in again',
          status: await this.buildStatus(),
        };
      }

      if (this.platform === 'win32') encodeWindowsCredential(target.rawCredential);

      // Step 1: Capture current live keychain login so no token refresh or unknown login is lost.
      const liveRaw = await this.keychain.readAntigravityCredential();
      const priorTargetRaw = target.rawCredential;
      const liveIdentity = this.captureLiveIntoVault(vault, liveRaw);

      if (liveIdentity && matchesIdentity(target, liveIdentity)) {
        if (!vault.switchIncomplete) {
          if (!credentialsEquivalent(priorTargetRaw, target.rawCredential)) {
            await this.writeVault(vault);
          }
          return {
            ok: true,
            accountId: target.id,
            alreadyActive: true,
            restartRequired: this.restartRequired,
            fallbackSynced: false,
            scopeCleared: false,
            status: await this.buildStatus(),
          };
        }
        // Previous switch updated keychain to target before finishing cache sync; complete without overwriting newer token.
        const fallbackSync = await this.keychain.syncStandaloneFallbackFile(target.rawCredential).catch(err => ({
          synced: false,
          error: err?.message || 'fallback-sync-failed',
        }));
        const scopeClear = await this.keychain.clearDesktopUserScope().catch(err => ({
          cleared: false,
          error: err?.message || 'scope-clear-failed',
        }));
        vault.switchIncomplete = false;
        vault.lastSwitchedTo = target.id;
        vault.lastSwitchedAt = new Date(this.now()).toISOString();
        await this.writeVault(vault);
        return {
          ok: true,
          accountId: target.id,
          restartRequired: this.restartRequired,
          fallbackSynced: fallbackSync?.synced === true,
          scopeCleared: scopeClear?.cleared === true,
          status: await this.buildStatus(),
        };
      }

      // Step 2: Persist switchIncomplete marker before mutating OS keychain.
      vault.switchIncomplete = true;
      await this.writeVault(vault);

      // Step 3: Write target credential verbatim and verify by reading back from OS keychain.
      try {
        await this.keychain.writeAntigravityCredential(target.rawCredential);
        let verifiedOk = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          const verified = await this.keychain.readAntigravityCredential();
          if (credentialsMatchReadBack(verified, target.rawCredential)) {
            verifiedOk = true;
            break;
          }
        }
        if (!verifiedOk) {
          throw makeCodedError('KEYCHAIN_VERIFY_FAILED', 'Keychain read-back did not match target credential');
        }
      } catch (writeErr) {
        if (liveRaw && !isLoggedOutMetadataJson(liveRaw)) {
          try {
            await this.keychain.writeAntigravityCredential(liveRaw);
            const restored = await this.keychain.readAntigravityCredential();
            if (credentialsMatchReadBack(restored, liveRaw)) {
              vault.switchIncomplete = false;
              await this.writeVault(vault).catch(() => {});
            }
          } catch {}
        }
        return {
          ok: false,
          code: writeErr?.code || 'SWITCH_FAILED',
          error: writeErr?.message || 'Failed to write target credential to OS keychain',
          status: await this.buildStatus().catch(() => null),
        };
      }

      // Step 4: Only after verified keychain write, sync standalone fallback (if present) and clear Desktop scope.
      const fallbackSync = await this.keychain.syncStandaloneFallbackFile(target.rawCredential).catch(err => ({
        synced: false,
        error: err?.message || 'fallback-sync-failed',
      }));
      const scopeClear = await this.keychain.clearDesktopUserScope().catch(err => ({
        cleared: false,
        error: err?.message || 'scope-clear-failed',
      }));

      // Step 5: Clear switchIncomplete and mark restartRequired.
      vault.switchIncomplete = false;
      vault.lastSwitchedTo = target.id;
      vault.lastSwitchedAt = new Date(this.now()).toISOString();
      await this.writeVault(vault);
      this.restartRequired = true;

      return {
        ok: true,
        accountId: target.id,
        restartRequired: true,
        fallbackSynced: fallbackSync?.synced === true,
        scopeCleared: scopeClear?.cleared === true,
        status: await this.buildStatus(),
      };
    });
  }

  removeAccount(accountId) {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (typeof accountId !== 'string' || !ACCOUNT_ID_RE.test(accountId)) {
        return { ok: false, code: 'INVALID_ACCOUNT_ID', error: 'Invalid account identifier' };
      }
      if (!this.keychain?.supported) return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };
      const vault = await this.readVault();
      const idx = vault.accounts.findIndex(a => a.id === accountId);
      if (idx < 0) return { ok: false, code: 'ACCOUNT_NOT_FOUND', error: 'Account not found in local vault' };

      const [removed] = vault.accounts.splice(idx, 1);
      vault.dismissed = [
        {
          id: removed.id,
          emailLowerHash: removed.emailLowerHash || null,
          refreshTokenHash: removed.refreshTokenHash || null,
          dismissedAt: new Date(this.now()).toISOString(),
        },
        ...vault.dismissed.filter(d => d.id !== removed.id),
      ].slice(0, MAX_DISMISSED);

      // Local-only deletion: never modifies or clears OS keychain.
      await this.writeVault(vault);
      return { ok: true, removedId: removed.id, status: await this.buildStatus() };
    });
  }

  async restoreLoginBackup(flow) {
    if (!flow || flow.backupRestored || !flow.backupCredential) return;
    flow.backupRestored = true;
    try {
      const current = await this.keychain.readAntigravityCredential();
      if (!credentialsEquivalent(current, flow.backupCredential)) {
        await this.keychain.writeAntigravityCredential(flow.backupCredential);
      }
    } catch {}
  }

  async cleanupActiveLogin({ restoreBackup = true } = {}) {
    const flow = this.activeLogin;
    if (!flow) return;
    if (this.activeLogin === flow) this.activeLogin = null;
    clearTimeout(flow.ttlTimer);
    try {
      if (flow.child && !flow.child.killed && flow.child.exitCode === null) {
        flow.child.kill('SIGTERM');
      }
    } catch {}
    if (restoreBackup) await this.restoreLoginBackup(flow);
  }

  startAcpLogin() {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (!this.keychain?.supported) {
        return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported', status: await this.buildStatus() };
      }
      if (this.activeLogin) {
        await this.cleanupActiveLogin({ restoreBackup: true });
      }
      const cliPath = this.resolveCli();
      if (!cliPath) {
        return {
          ok: false,
          code: 'CLI_NOT_FOUND',
          cliAvailable: false,
          error: 'Antigravity CLI (agy) was not found; sign in natively and click Collect current account.',
          status: await this.buildStatus(),
        };
      }

      // Backup current active login before spawning official agy acp --login.
      const rawBeforeLogin = await this.keychain.readAntigravityCredential();
      const backupCredential = rawBeforeLogin && !isLoggedOutMetadataJson(rawBeforeLogin) ? rawBeforeLogin : null;
      const priorIdentity = backupCredential ? parseCredentialIdentity(backupCredential) : null;
      if (backupCredential) {
        const vault = await this.readVault();
        this.captureLiveIntoVault(vault, backupCredential);
        await this.writeVault(vault);
      }

      const flowId = randomUUID();
      this.lastLoginOutcome = null;
      const flow = {
        flowId,
        status: 'starting',
        authUrl: null,
        parsedAuth: null,
        error: null,
        startedAt: new Date(this.now()).toISOString(),
        backupCredential,
        priorIdentity,
        priorAccountId: priorIdentity?.id || null,
        backupRestored: false,
        child: null,
        ttlTimer: null,
        exitPromise: null,
        completionDone: null,
      };
      this.activeLogin = flow;

      let resolveUrl;
      const urlPromise = new Promise(r => { resolveUrl = r; });
      let resolveExit;
      flow.exitPromise = new Promise(r => { resolveExit = r; });

      const spawnEnv = await prepareLoginSpawnEnv({
        env: this.env,
        platform: this.platform,
        vaultDir: this.vaultDir,
        cliPath,
      });
      const spawnOpts = {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: spawnEnv,
        ...(this.home && this.existsSyncImpl(this.home) ? { cwd: this.home } : {}),
      };
      const child = this.spawnImpl(cliPath, ['acp', '--login'], spawnOpts);
      flow.child = child;

      let buffer = '';
      const onOutput = chunk => {
        buffer += String(chunk);
        if (buffer.length > 16384) buffer = buffer.slice(-8192);
        if (!flow.authUrl) {
          const parsed = parseAuthorizationUrl(buffer);
          if (parsed) {
            flow.parsedAuth = parsed;
            flow.authUrl = parsed.authUrl;
            flow.status = 'awaiting_paste';
            resolveUrl({ found: true, authUrl: parsed.authUrl });
          }
        }
      };
      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      child.stdout?.on?.('data', onOutput);
      child.stderr?.on?.('data', onOutput);

      child.on?.('error', err => {
        flow.status = 'error';
        flow.error = err?.message || 'Failed to launch agy acp --login';
        resolveUrl({ found: false, error: flow.error });
        resolveExit({ code: -1, error: flow.error });
      });

      child.on?.('close', code => {
        resolveUrl({ found: Boolean(flow.authUrl), exited: true, code });
        resolveExit({ code });
      });

      flow.completionDone = flow.exitPromise.then(({ code, error }) => this.enqueue(async () => {
        clearTimeout(flow.ttlTimer);
        if (this.activeLogin !== flow) return { ok: false, cancelled: true };
        if (code === 0) {
          try {
            const freshRaw = await this.keychain.readAntigravityCredential();
            const freshId = freshRaw ? parseCredentialIdentity(freshRaw) : null;
            if (!freshRaw || !freshId) {
              throw makeCodedError('LOGIN_NO_CREDENTIAL', 'Official sign-in finished without writing a readable credential');
            }
            const vault = await this.readVault();
            const saved = this.upsertAccountInVault(vault, freshRaw, freshId);
            await this.writeVault(vault);
            await this.keychain.syncStandaloneFallbackFile(freshRaw).catch(() => {});
            await this.keychain.clearDesktopUserScope().catch(() => {});
            if (!flow.priorIdentity || !matchesIdentity(saved, flow.priorIdentity)) this.restartRequired = true;
            flow.status = 'completed';
            flow.error = null;
            this.lastLoginOutcome = {
              flowId,
              status: 'completed',
              accountId: saved.id,
              error: null,
              finishedAt: new Date(this.now()).toISOString(),
            };
            if (this.activeLogin === flow) this.activeLogin = null;
            return { ok: true, accountId: saved.id };
          } catch (err) {
            await this.restoreLoginBackup(flow);
            flow.status = 'error';
            flow.error = err?.message || 'Could not enroll signed-in account';
            this.lastLoginOutcome = {
              flowId,
              status: 'error',
              accountId: null,
              error: flow.error,
              finishedAt: new Date(this.now()).toISOString(),
            };
            if (this.activeLogin === flow) this.activeLogin = null;
            return { ok: false, error: flow.error };
          }
        }
        await this.restoreLoginBackup(flow);
        flow.status = 'error';
        flow.error = error || `Official sign-in exited with code ${code}`;
        this.lastLoginOutcome = {
          flowId,
          status: 'error',
          accountId: null,
          error: flow.error,
          finishedAt: new Date(this.now()).toISOString(),
        };
        if (this.activeLogin === flow) this.activeLogin = null;
        return { ok: false, error: flow.error };
      }));

      flow.ttlTimer = setTimeout(() => {
        if (this.activeLogin === flow) {
          void this.cleanupActiveLogin({ restoreBackup: true });
        }
      }, this.loginTtlMs);
      flow.ttlTimer.unref?.();

      const waitTimer = new Promise(resolve => {
        const t = setTimeout(() => resolve({ timedOut: true }), this.loginUrlTimeoutMs);
        t.unref?.();
      });
      const outcome = await Promise.race([urlPromise, waitTimer]);

      if (outcome?.found && flow.authUrl) {
        return {
          ok: true,
          flowId,
          authUrl: flow.authUrl,
          status: await this.buildStatus(),
        };
      }
      if (outcome?.exited && outcome.code === 0) {
        return {
          ok: true,
          earlyCompleted: true,
          flow,
        };
      }
      await this.cleanupActiveLogin({ restoreBackup: true });
      const unsupportedFlag = /unknown flag.*--login|flag provided but not defined.*login|unrecognized option.*--login/i.test(buffer);
      return {
        ok: false,
        code: unsupportedFlag ? 'CLI_LOGIN_UNSUPPORTED' : (outcome?.timedOut ? 'LOGIN_START_TIMEOUT' : 'LOGIN_START_FAILED'),
        error: unsupportedFlag
          ? 'Installed agy CLI does not support acp --login; sign in natively and click Collect current account.'
          : (outcome?.error || 'Official CLI did not emit a sign-in link in time'),
        status: await this.buildStatus(),
      };
    }).then(async initial => {
      if (!initial?.earlyCompleted || !initial.flow) return initial;
      const done = await initial.flow.completionDone;
      return {
        ok: Boolean(done?.ok),
        completed: Boolean(done?.ok),
        ...(done?.accountId ? { accountId: done.accountId } : {}),
        ...(done?.error ? { error: done.error } : {}),
        status: await this.buildStatus(),
      };
    });
  }

  async submitAcpLoginPaste(flowId, rawInput) {
    if (!this.isEnabled()) return makeDisabledAccountError();
    const prep = await this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (typeof flowId !== 'string' || !FLOW_ID_RE.test(flowId)) {
        return { ok: false, code: 'INVALID_FLOW_ID', error: 'Invalid login flow identifier' };
      }
      const flow = this.activeLogin;
      if (!flow || flow.flowId !== flowId) {
        return { ok: false, code: 'FLOW_NOT_FOUND', error: 'No matching active login flow', status: await this.buildStatus() };
      }
      const cleaned = cleanSingleLine(rawInput, MAX_PASTE_CHARS);
      if (!cleaned) {
        return { ok: false, code: 'EMPTY_PASTE', error: 'Paste the callback URL or authorization code first' };
      }
      const validated = validateAcpLoginPaste(cleaned, flow.parsedAuth);
      if (!validated) {
        return {
          ok: false,
          code: 'INVALID_PASTE',
          error: 'Paste the authorization code shown on the sign-in page, or the matching callback URL for this sign-in.',
          status: await this.buildStatus(),
        };
      }
      flow.status = 'completing';
      try {
        flow.child?.stdin?.write?.(`${validated}\n`, 'utf8');
        flow.child?.stdin?.end?.();
      } catch (err) {
        await this.cleanupActiveLogin({ restoreBackup: true });
        return { ok: false, code: 'STDIN_WRITE_FAILED', error: err?.message || 'Failed to deliver authorization code', status: await this.buildStatus() };
      }
      return { ok: true, flow };
    });
    if (!prep?.ok || !prep.flow) return prep;

    const waitTimer = new Promise(resolve => {
      const t = setTimeout(() => resolve({ pending: true }), this.pasteWaitMs);
      t.unref?.();
    });
    const outcome = await Promise.race([prep.flow.completionDone, waitTimer]);
    if (outcome?.pending) {
      return { ok: true, pending: true, completed: false, flowId, status: await this.buildStatus() };
    }
    return {
      ok: Boolean(outcome?.ok),
      completed: Boolean(outcome?.ok),
      ...(outcome?.accountId ? { accountId: outcome.accountId } : {}),
      ...(outcome?.error ? { error: outcome.error } : {}),
      status: await this.buildStatus(),
    };
  }

  cancelAcpLogin(flowId = null) {
    return this.enqueue(async () => {
      if (flowId && this.activeLogin && this.activeLogin.flowId !== flowId) {
        return { ok: true, status: await this.buildStatus() };
      }
      await this.cleanupActiveLogin({ restoreBackup: true });
      return { ok: true, cancelled: true, status: await this.buildStatus() };
    });
  }

  async refreshActiveAccountQuota() {
    if (!this.isEnabled()) return makeDisabledAccountError();
    if (typeof this.refreshActiveQuota !== 'function') {
      return { ok: false, code: 'QUOTA_REFRESH_UNAVAILABLE', error: 'Local active quota refresh is unavailable', status: await this.buildStatus() };
    }
    try {
      await this.refreshActiveQuota();
      return { ok: true, status: await this.buildStatus() };
    } catch (err) {
      return {
        ok: false,
        code: 'QUOTA_REFRESH_FAILED',
        error: err?.message || 'Could not refresh active account quota',
        status: await this.buildStatus().catch(() => null),
      };
    }
  }

  async relaunchHost() {
    if (!this.isEnabled()) return makeDisabledAccountError();
    if (typeof this.relaunch !== 'function') {
      return { ok: false, scheduled: false, reason: 'relaunch-unavailable' };
    }
    const result = await this.relaunch();
    if (result?.scheduled) this.restartRequired = false;
    return { ok: Boolean(result?.scheduled), ...result };
  }

  async collectImportCandidates(rawPath = null) {
    const hasPath = typeof rawPath === 'string' && rawPath.trim().length > 0;
    let mode = 'native';
    let displayPath = '~/.gemini';
    let files;
    if (hasPath) {
      mode = 'path';
      const target = await collectImportFilesFromTarget(rawPath, this.home);
      displayPath = target.displayPath;
      files = target.files;
    } else {
      files = await discoverNativeGeminiCredentialFiles({ home: this.home });
    }
    const rawEntries = [];
    for (const item of files) {
      try {
        const text = await readFile(item.file, 'utf8');
        rawEntries.push(...extractCredentialsFromJson(text, {
          sourceName: item.sourceName,
          mtimeMs: item.mtimeMs,
        }));
      } catch {}
    }
    return {
      mode,
      displayPath,
      entries: dedupeImportEntries(rawEntries),
    };
  }

  async scanLocalImport(rawPath = null) {
    if (!this.isEnabled()) return makeDisabledAccountError();
    if (!this.keychain?.supported) {
      return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };
    }
    try {
      const [{ mode, displayPath, entries }, vault, quotaIndex] = await Promise.all([
        this.collectImportCandidates(rawPath),
        this.readVault(),
        this.loadQuotaSnapshotIndex(),
      ]);
      const nowMs = this.now();
      const candidates = entries.map(item => {
        const alreadySaved = vault.accounts.some(a => matchesIdentity(a, item.identity));
        const snap = this.findQuotaSnapshot(quotaIndex, item.identity);
        const health = inspectCredentialHealth(item.rawCredential, nowMs);
        return {
          id: item.identity.id,
          maskedLabel: item.identity.maskedLabel,
          planTag: snap?.planTag || null,
          alreadySaved,
          requiresReauth: item.requiresReauth || health.locallyExpired,
          staleWarning: health.staleWarning,
          hasRefreshToken: item.hasRefreshToken,
          sourceName: item.sourceName,
        };
      });
      candidates.sort((a, b) => (a.alreadySaved === b.alreadySaved ? a.maskedLabel.localeCompare(b.maskedLabel) : (a.alreadySaved ? 1 : -1)));
      const newCount = candidates.filter(c => !c.alreadySaved && !c.requiresReauth).length;
      return {
        ok: true,
        mode,
        displayPath,
        candidates,
        totalFound: candidates.length,
        newCount,
      };
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'IMPORT_SCAN_FAILED',
        error: err?.message || 'Could not inspect local path',
      };
    }
  }

  importLocalAccounts({ path: rawPath = null, accountIds = null } = {}) {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return makeDisabledAccountError();
      if (!this.keychain?.supported) {
        return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };
      }
      let collected;
      try {
        collected = await this.collectImportCandidates(rawPath);
      } catch (err) {
        return {
          ok: false,
          code: err?.code || 'IMPORT_READ_FAILED',
          error: err?.message || 'Could not read local credentials',
        };
      }
      const allowedIds = Array.isArray(accountIds) && accountIds.length > 0
        ? new Set(accountIds.filter(id => typeof id === 'string' && ACCOUNT_ID_RE.test(id)))
        : null;
      const vault = await this.readVault();
      let importedCount = 0;
      let skippedCount = 0;
      let limitHit = false;
      const importedLabels = [];

      for (const item of collected.entries) {
        if (allowedIds && !allowedIds.has(item.identity.id)) continue;
        if (item.requiresReauth && !allowedIds) {
          skippedCount++;
          continue;
        }
        const alreadySaved = vault.accounts.some(a => matchesIdentity(a, item.identity));
        if (alreadySaved) {
          skippedCount++;
          continue;
        }
        if (vault.accounts.length >= MAX_ACCOUNTS) {
          limitHit = true;
          skippedCount++;
          continue;
        }
        this.upsertAccountInVault(vault, item.rawCredential, item.identity);
        importedCount++;
        importedLabels.push(item.identity.maskedLabel);
      }

      if (importedCount > 0) {
        // Local vault import only: never modifies OS keychain or source files.
        await this.writeVault(vault);
      }
      return {
        ok: true,
        mode: collected.mode,
        displayPath: collected.displayPath,
        importedCount,
        skippedCount,
        limitHit,
        importedLabels,
        status: await this.buildStatus(),
      };
    });
  }

  cleanupActivePick() {
    const pick = this.activePick;
    if (!pick) return;
    clearTimeout(pick.ttlTimer);
    try {
      if (pick.child && !pick.child.killed && pick.child.exitCode === null) {
        pick.child.kill('SIGTERM');
      }
    } catch {}
    if (this.activePick === pick) this.activePick = null;
  }

  async pickLocalFile() {
    if (!this.isEnabled()) return makeDisabledAccountError();
    if (!this.keychain?.supported) {
      return { ok: false, code: 'KEYCHAIN_UNSUPPORTED', error: 'OS keychain unsupported' };
    }
    this.cleanupActivePick();
    const child = spawnNativeFilePicker(this.spawnImpl, this.platform, this.env);
    if (!child) {
      return { ok: false, code: 'PICKER_UNSUPPORTED', error: 'Native file picker is not supported on this platform' };
    }
    const pickId = randomUUID();
    this.lastPickOutcome = null;
    const pick = {
      pickId,
      status: 'picking',
      startedAt: new Date(this.now()).toISOString(),
      child,
      ttlTimer: null,
      donePromise: null,
    };
    this.activePick = pick;

    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding?.('utf8');
    child.stderr?.setEncoding?.('utf8');
    child.stdout?.on?.('data', c => { if (stdout.length < 4096) stdout += c; });
    child.stderr?.on?.('data', c => { if (stderr.length < 4096) stderr += c; });

    const exitPromise = new Promise(resolveExit => {
      child.on?.('error', err => resolveExit({ code: -1, error: err?.message || 'Picker failed to start' }));
      child.on?.('close', code => resolveExit({ code }));
    });

    pick.donePromise = exitPromise.then(async ({ code, error }) => {
      clearTimeout(pick.ttlTimer);
      if (this.activePick !== pick) return { ok: true, status: 'cancelled' };
      this.activePick = null;
      const chosen = stdout.trim();
      if (code === 0 && chosen) {
        const displayPath = formatDisplayPath(resolve(chosen), this.home);
        const scan = await this.scanLocalImport(chosen);
        const outcome = {
          pickId,
          status: 'picked',
          path: displayPath,
          scan,
          finishedAt: new Date(this.now()).toISOString(),
        };
        this.lastPickOutcome = outcome;
        return { ok: true, ...outcome };
      }
      const cancelled = code === 1 || /-128|User canceled/i.test(stderr);
      const outcome = {
        pickId,
        status: cancelled ? 'cancelled' : 'error',
        path: null,
        scan: null,
        error: cancelled ? null : (error || stderr.trim() || 'File picker unavailable'),
        finishedAt: new Date(this.now()).toISOString(),
      };
      this.lastPickOutcome = outcome;
      return { ok: cancelled, ...outcome };
    });

    pick.ttlTimer = setTimeout(() => {
      if (this.activePick === pick) this.cleanupActivePick();
    }, this.pickTtlMs);
    pick.ttlTimer.unref?.();

    const waitTimer = new Promise(r => {
      const t = setTimeout(() => r({ pending: true }), this.pickWaitMs);
      t.unref?.();
    });
    const res = await Promise.race([pick.donePromise, waitTimer]);
    if (res?.pending) {
      return { ok: true, pending: true, pickId, status: await this.buildStatus() };
    }
    return { ...res, statusData: await this.buildStatus() };
  }

  async request(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, code: 'INVALID_REQUEST', error: 'Invalid account request' };
    }
    const action = typeof input.action === 'string' ? input.action : 'status';
    if (!this.isEnabled()) {
      if (action === 'status') return makeDisabledAccountStatus();
      if (action === 'login-cancel') {
        this.cleanupActivePick();
        await this.cleanupActiveLogin({ restoreBackup: true });
        return { ok: true, cancelled: true, status: makeDisabledAccountStatus() };
      }
      return makeDisabledAccountError();
    }
    const handlers = {
      status: () => this.getStatus(),
      'import-current': () => this.importCurrent(),
      'restore-stashed': () => this.restoreStashed(input.stashId || null),
      'scan-local': () => this.scanLocalImport(input.path || null),
      'import-local': () => this.importLocalAccounts({ path: input.path || null, accountIds: input.accountIds || null }),
      'pick-file': () => this.pickLocalFile(),
      'refresh-quota': () => this.refreshActiveAccountQuota(),
      switch: () => this.switchAccount(input.accountId),
      remove: () => this.removeAccount(input.accountId),
      'login-start': () => this.startAcpLogin(),
      'login-paste': () => this.submitAcpLoginPaste(input.flowId, input.input),
      'login-cancel': () => this.cancelAcpLogin(input.flowId || null),
      relaunch: () => this.relaunchHost(),
    };
    const handler = handlers[action];
    if (!handler) {
      return { ok: false, code: 'UNKNOWN_ACTION', error: `Unknown account action: ${action}` };
    }
    return await handler();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cleanupActivePick();
    void this.cleanupActiveLogin({ restoreBackup: true });
    this.keychain?.clearCachedVaultKey?.();
  }
}
