import crypto from 'node:crypto';
import { once } from 'node:events';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { LOCAL_HOST_ID } from './hosts.js';
import { describeMedia, textProblem } from './media-info.js';
import { isDeniedPath } from './read-tools.js';

const MAX_KEPT_BYTES = 1024 * 1024 * 1024;
const MAX_ATTACHMENTS = 500;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A failure with the HTTP status the media route answers and a `code` the client can tell apart. */
export class MediaError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

const gone = () => new MediaError(410, 'gone', 'Bu dosya artık yok.');
const rawRoute = (entry) => entry.route ?? `/api/fs/raw?${new URLSearchParams({ path: entry.path, directory: entry.root })}`;
const baseName = (file) => String(file).split(/[\\/]/).at(-1);

/** A name that is safe on every disk and in a prompt, with its ending kept. */
const safeName = (name) => {
  const cleaned = baseName(name ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}"'`<>:|?*\\/]+/gu, '').replace(/\s+/g, ' ').replace(/^\.+/, '').trim();
  const { name: stem, ext } = path.parse(cleaned || 'dosya');
  return `${stem.slice(0, 80)}${ext.slice(0, 12)}`;
};

const isInside = (file, dir) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

const removeOwn = async (dir) => fs.rm(dir, { recursive: true, force: true });

/** Deletes everything the store keeps: its index, received files and Vega's own output folder. */
export const clearMedia = async (dir) => {
  await Promise.all(['index', 'in', 'out'].map((name) => removeOwn(path.join(dir, name))));
};

/**
 * The files of the conversation. A client only ever sees an id; which machine and path it stands for is kept in
 * `<dir>/index/<id>.json`. A shown file stays where it is and is read on every request, so one deleted later is
 * reported as gone. What the user sends is kept in `<dir>/in`, what Vega makes only to show in `<dir>/out`; both
 * stay as long as the chats that show them, and go oldest first only past 1 GB. `locate(hostId, path)` resolves a path inside the folders
 * Vega may read.
 */
export function createMediaStore({ dir, hosts, locate, maxKeptBytes = MAX_KEPT_BYTES, now = Date.now, logger = console }) {
  const indexDir = path.join(dir, 'index');
  const inDir = path.join(dir, 'in');
  const outDir = path.join(dir, 'out');
  const uploading = new Map();
  /** The state of a text file, by id, in which no key was found. */
  const checked = new Map();
  const attachments = new Map();
  let prunedAt = -Infinity;

  const entryFile = (id) => path.join(indexDir, `${id}.json`);
  const save = async (entry) => {
    await fs.mkdir(indexDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(entryFile(entry.id), JSON.stringify(entry), { mode: 0o600 });
  };
  const load = async (id) => {
    if (!ID.test(String(id))) throw gone();
    try {
      return JSON.parse(await fs.readFile(entryFile(id), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw gone();
      throw error;
    }
  };

  const filesIn = async (folder) => {
    const names = await fs.readdir(folder).catch(() => []);
    const files = await Promise.all(
      names.map(async (name) => {
        const file = path.join(folder, name);
        const stats = await fs.lstat(file).catch(() => null);
        return stats && !stats.isDirectory() ? { file, size: stats.size, at: stats.mtimeMs } : null;
      }),
    );
    return files.filter(Boolean);
  };

  const prune = async () => {
    if (now() - prunedAt < PRUNE_EVERY_MS) return;
    prunedAt = now();
    const kept = [...(await filesIn(inDir)), ...(await filesIn(outDir))].sort((a, b) => b.at - a.at);
    let total = 0;
    for (const { file, size } of kept) {
      total += size;
      if (total > maxKeptBytes) await fs.rm(file, { force: true });
    }
  };
  const pruneQuietly = () => prune().catch((error) => logger.warn('[vega] old media was not removed:', error.message));

  const localStats = async (entry) => {
    // The path was resolved when it was shown; a link put in its place since then would resolve elsewhere.
    const real = await fs.realpath(entry.path).catch(() => null);
    if (real !== entry.path) throw gone();
    const stats = await fs.stat(real).catch(() => null);
    if (!stats?.isFile()) throw gone();
    return { size: stats.size, version: `${stats.size}-${Math.round(stats.mtimeMs)}` };
  };

  const readLocal = (file) => async (offset, length) => {
    const handle = await fs.open(file, 'r');
    try {
      const buffer = Buffer.alloc(Math.max(0, Math.min(length, (await handle.stat()).size - offset)));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  };

  const openRemote = async (entry, range) => {
    let response;
    try {
      response = await hosts.openRaw(entry.hostId, rawRoute(entry), { Range: range });
    } catch (error) {
      logger.warn('[vega] remote file was not read:', error.message);
      throw new MediaError(502, 'unreachable', 'Dosyanın olduğu makineye ulaşılamadı.');
    }
    if (response.ok) return response;
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) throw gone();
    if (response.status === 416) throw new MediaError(416, 'range', 'İstenen bölüm dosyada yok.');
    throw new MediaError(502, 'unreachable', 'Dosya diğer makineden okunamadı.');
  };

  const readRemote = (entry) => async (offset, length) => {
    const response = await openRemote(entry, `bytes=${offset}-${offset + length - 1}`);
    if (response.status !== 206 && offset > 0) throw new MediaError(502, 'unreachable', 'Dosya diğer makineden okunamadı.');
    const chunks = [];
    let received = 0;
    // An older server answers the whole file; only the asked part of it is taken.
    for await (const chunk of response.body) {
      chunks.push(chunk);
      received += chunk.length;
      if (received >= length) break;
    }
    return Buffer.concat(chunks).subarray(0, length);
  };

  const remoteStats = async (entry) => {
    const response = await openRemote(entry, 'bytes=0-0');
    const total = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? response.headers.get('content-length');
    await response.body?.cancel().catch(() => {});
    return { size: Number(total) || 0, version: `${total}-${response.headers.get('last-modified') ?? ''}` };
  };

  const isLocalFile = (entry) => entry.hostId === LOCAL_HOST_ID && !entry.route;
  const readerOf = (entry) => (isLocalFile(entry) ? readLocal(entry.path) : readRemote(entry));
  const statsOf = (entry) => (isLocalFile(entry) ? localStats(entry) : remoteStats(entry));

  const locateFile = async (hostId, file) => {
    if (hostId === LOCAL_HOST_ID) {
      const real = await fs.realpath(path.resolve(outDir, file)).catch(() => null);
      for (const own of [outDir, inDir]) {
        const root = await fs.realpath(own).catch(() => null);
        if (real && root && isInside(real, root)) return isDeniedPath(path.basename(real)) ? { error: 'bu dosya gizli bilgi taşıyabilir' } : { path: real, root };
      }
    }
    return locate(hostId, file);
  };

  const refuseKeys = async (entry, stats) => {
    if (entry.received || checked.get(entry.id) === stats.version) return;
    const problem = await textProblem({ name: entry.name, size: stats.size, read: readerOf(entry) });
    if (problem) throw new MediaError(403, 'refused', `Bu dosyayı gösteremem: ${problem}.`);
    checked.set(entry.id, stats.version);
  };

  const add = async (entry) => {
    const stats = await statsOf(entry);
    await refuseKeys(entry, stats);
    Object.assign(entry, { size: stats.size }, await describeMedia({ name: entry.name, size: stats.size, read: readerOf(entry) }));
    await save(entry);
    void pruneQuietly();
    return { item: itemOf(entry), version: stats.version };
  };
  const refusal = (error) => {
    if (error instanceof MediaError) return { error: error.message.replace(/\.$/, '') };
    logger.warn('[vega] file was not shown:', error.message);
    return { error: 'dosya okunamadı' };
  };

  const itemOf = ({ id, kind, name, mime, size, width, height, duration }) => ({ id, kind, name, mime, size, width, height, duration });

  return {
    outDir,

    /** Makes Vega's output folder; a brain told to put files there must find it. */
    async prepare() {
      await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
      await pruneQuietly();
    },

    /** Gives a file an id clients may ask for: `{ item }`, or `{ error }` with the reason in words. */
    async register(hostId, file) {
      try {
        const found = await locateFile(hostId, file);
        if (found.error) return { error: found.error };
        const added = await add({ id: crypto.randomUUID(), hostId, path: found.path, root: found.root, name: baseName(found.path) });
        return { ...added, path: found.path };
      } catch (error) {
        return refusal(error);
      }
    },

    /** The same for a file a session keeps with its prompt, read from its own machine through `route`. */
    async registerAttachment(hostId, route, name) {
      const key = `${hostId} ${route}`;
      if (!attachments.has(key)) {
        const adding = add({ id: crypto.randomUUID(), hostId, route, name: safeName(name) }).catch(refusal);
        attachments.set(key, adding);
        if ((await adding).error) attachments.delete(key);
        if (attachments.size > MAX_ATTACHMENTS) attachments.delete(attachments.keys().next().value);
        return adding;
      }
      return attachments.get(key);
    },

    /** The whole text of a registered file, for one small enough to become a page. */
    async readText(id, maxBytes) {
      const entry = await load(id);
      return entry.size > maxBytes ? null : (await readerOf(entry)(0, maxBytes)).toString('utf8');
    },

    /** What a media request answers from: the size now, and `open(range)` for the bytes. */
    async open(id) {
      const entry = await load(id);
      if (entry.received !== undefined && entry.received < entry.size) throw gone();
      const stats = await statsOf(entry);
      await refuseKeys(entry, stats);
      return {
        name: entry.name,
        kind: entry.kind,
        mime: entry.mime,
        ...stats,
        async stream({ start, end }) {
          if (stats.size === 0) return Readable.from([]);
          if (isLocalFile(entry)) return fsSync.createReadStream(entry.path, { start, end });
          const response = await openRemote(entry, `bytes=${start}-${end}`);
          // Without a partial answer the bytes would start at the wrong place.
          if (response.status !== 206 && !(start === 0 && end === stats.size - 1)) {
            await response.body?.cancel().catch(() => {});
            throw new MediaError(502, 'unreachable', 'Dosya diğer makineden okunamadı.');
          }
          return Readable.fromWeb(response.body);
        },
      };
    },

    /** Starts a file the user sends; its bytes follow in parts through `append`. */
    async begin({ name, size }) {
      if (!Number.isSafeInteger(size) || size <= 0) throw new MediaError(400, 'empty', 'Dosya boş.');
      if (size > MAX_UPLOAD_BYTES) throw new MediaError(413, 'too-large', `Dosya çok büyük, en çok ${MAX_UPLOAD_BYTES / 1024 / 1024} MB gönderilebilir.`);
      await pruneQuietly();
      await fs.mkdir(inDir, { recursive: true, mode: 0o700 });
      const id = crypto.randomUUID();
      const root = await fs.realpath(inDir);
      const shown = safeName(name);
      const entry = { id, hostId: LOCAL_HOST_ID, root, path: path.join(root, `${id.slice(0, 8)}-${shown}`), name: shown, size, received: 0 };
      await fs.writeFile(entry.path, '', { mode: 0o600, flag: 'wx' });
      await save(entry);
      return { id, offset: 0 };
    },

    /** One part of a sent file. A part that starts elsewhere than the file ends is answered with where to go on. */
    async append(id, offset, body) {
      const entry = await load(id);
      if (entry.received === undefined) throw gone();
      // A phone whose line dropped comes back before the old connection is known to be dead, so the newest part wins.
      while (uploading.has(id)) {
        const { stop, ended } = uploading.get(id);
        stop.abort();
        await ended;
      }
      const stop = new AbortController();
      const { promise: ended, resolve: end } = Promise.withResolvers();
      uploading.set(id, { stop, ended });
      try {
        const { size: received } = await localStats(entry);
        if (offset !== received) throw new MediaError(409, 'offset', 'Yükleme kaldığı yerden sürmeli.', { offset: received });
        let left = entry.size - received;
        const capped = async function* capped(source) {
          for await (const chunk of source) {
            left -= chunk.length;
            if (left < 0) throw new MediaError(413, 'too-large', 'Dosya söylenenden büyük.');
            yield chunk;
          }
        };
        const file = fsSync.createWriteStream(entry.path, { flags: 'a' });
        const closed = once(file, 'close').catch(() => {});
        try {
          await pipeline(body, capped, file, { signal: stop.signal });
        } finally {
          // What was being written still lands, and the next part starts where it ends.
          await closed;
        }
        const { size } = await localStats(entry);
        entry.received = size;
        if (size < entry.size) return { id, offset: size };
        Object.assign(entry, await describeMedia({ name: entry.name, size, read: readLocal(entry.path) }));
        await save(entry);
        return { id, offset: size, item: itemOf(entry) };
      } finally {
        uploading.delete(id);
        end();
      }
    },

    /** The sent files that arrived whole, with the paths the brain opens. */
    async received(ids) {
      const files = [];
      for (const id of ids) {
        const entry = await load(id).catch(() => null);
        if (entry?.received && entry.received === entry.size) files.push({ item: itemOf(entry), path: entry.path });
      }
      return files;
    },

    async clear() {
      checked.clear();
      attachments.clear();
      await clearMedia(dir);
      await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    },
  };
}
