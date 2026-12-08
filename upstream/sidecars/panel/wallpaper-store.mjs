// Isolated binary storage for optional panel custom wallpaper images.
// Stored alongside preferences.json so preferences.json stays small and atomic.
import { open, readdir, readFile, rename, rm, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_WALLPAPER_BYTES = 4 * 1024 * 1024;
const FILE_PREFIX = 'panel-wallpaper.';
const ALLOWED_EXTS = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);

export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  const head6 = buffer.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { ext: '.gif', mime: 'image/gif' };
  }
  return null;
}

export function decodeWallpaperBase64(input) {
  if (typeof input !== 'string') throw new Error('Invalid wallpaper payload');
  let raw = input.trim();
  const commaIdx = raw.indexOf(',');
  if (raw.startsWith('data:') && commaIdx > 0) {
    const header = raw.slice(0, commaIdx);
    if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64$/i.test(header)) {
      throw new Error('Unsupported wallpaper image type');
    }
    raw = raw.slice(commaIdx + 1);
  }
  raw = raw.replace(/\s+/g, '');
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw new Error('Invalid base64 wallpaper data');
  }
  const estimatedBytes = Math.floor((raw.length * 3) / 4);
  if (estimatedBytes > MAX_WALLPAPER_BYTES + 4) {
    throw new Error('Wallpaper exceeds 4 MiB limit');
  }
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length || buffer.length > MAX_WALLPAPER_BYTES) {
    throw new Error('Wallpaper exceeds 4 MiB limit');
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    throw new Error('Unsupported wallpaper image format');
  }
  return { buffer, ...detected };
}

export class WallpaperStore {
  constructor({ dir }) {
    if (typeof dir !== 'string' || !dir) throw new Error('WallpaperStore requires dir');
    this.dir = dir;
    this.queue = Promise.resolve();
  }

  async _findCurrent() {
    let entries;
    try { entries = await readdir(this.dir); }
    catch { return null; }
    let latest = null;
    for (const name of entries) {
      if (!name.startsWith(FILE_PREFIX)) continue;
      const ext = name.slice(FILE_PREFIX.length - 1);
      const mime = ALLOWED_EXTS.get(ext);
      if (!mime) continue;
      const file = join(this.dir, name);
      try {
        const info = await stat(file);
        if (!info.isFile() || info.size <= 0 || info.size > MAX_WALLPAPER_BYTES) continue;
        if (!latest || info.mtimeMs > latest.mtimeMs) {
          latest = { file, ext, mime, size: info.size, mtimeMs: info.mtimeMs };
        }
      } catch {}
    }
    return latest;
  }

  async read() {
    await this.queue;
    const found = await this._findCurrent();
    if (!found) return null;
    try {
      const buffer = await readFile(found.file);
      const detected = detectImageType(buffer);
      if (!detected || buffer.length > MAX_WALLPAPER_BYTES) return null;
      return {
        buffer,
        mime: detected.mime,
        bytes: buffer.length,
        rev: Math.max(1, Math.floor(found.mtimeMs)),
      };
    } catch {
      return null;
    }
  }

  async saveFromBase64(dataBase64) {
    const { buffer, ext, mime } = decodeWallpaperBase64(dataBase64);
    const op = this.queue.then(async () => {
      await mkdir(this.dir, { recursive: true });
      const target = join(this.dir, `${FILE_PREFIX.slice(0, -1)}${ext}`);
      const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        const handle = await open(temp, 'wx', 0o600);
        try {
          await handle.writeFile(buffer);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temp, target);
      } finally {
        await rm(temp, { force: true });
      }
      for (const otherExt of ALLOWED_EXTS.keys()) {
        if (otherExt !== ext) {
          await rm(join(this.dir, `${FILE_PREFIX.slice(0, -1)}${otherExt}`), { force: true }).catch(() => {});
        }
      }
      return { ok: true, mime, bytes: buffer.length, rev: Date.now() };
    });
    this.queue = op.catch(() => {});
    return op;
  }

  async remove() {
    const op = this.queue.then(async () => {
      for (const ext of ALLOWED_EXTS.keys()) {
        await rm(join(this.dir, `${FILE_PREFIX.slice(0, -1)}${ext}`), { force: true }).catch(() => {});
      }
      return { ok: true };
    });
    this.queue = op.catch(() => {});
    return op;
  }
}
