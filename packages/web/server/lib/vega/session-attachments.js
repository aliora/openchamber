import fs from 'node:fs/promises';

const PART_BYTES = 4 * 1024 * 1024;
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
const MAX_KEPT = 200;
const CONTINUES_AT = /continues at byte (\d+)/;

const shown = (line) => Object.assign(new Error(line), { isShown: true });

/**
 * Hands files the phone sent to this server on to the machine whose session gets them. The machine names and places
 * them itself. A transfer cut half way goes on from the byte the machine has, in this call or in the next one.
 */
export function createSessionAttachments({ hosts, media, timers = globalThis }) {
  /** What went to which machine already: `<host> <media id>` to `{ uri, id, offset, isWhole }`. */
  const transfers = new Map();

  const wait = (ms) => new Promise((resolve) => {
    timers.setTimeout(resolve, ms);
  });

  const start = async (hostId, key, { name, mime, size }) => {
    try {
      const { id, uri } = await hosts.beginAttachment(hostId, { name, mime: mime || 'application/octet-stream', size });
      const transfer = { id, uri, offset: 0, isWhole: false };
      transfers.set(key, transfer);
      if (transfers.size > MAX_KEPT) transfers.delete(transfers.keys().next().value);
      return transfer;
    } catch (error) {
      if (error.status === 413) throw shown(`"${name}" bu makineye göndermek için çok büyük.`);
      if (error.status === 404) throw shown(`${hosts.labelOf(hostId)} dosya almıyor; oradaki OpenChamber güncellenmeli.`);
      throw error;
    }
  };

  const putParts = async (hostId, transfer, file, size) => {
    const buffer = Buffer.allocUnsafe(Math.min(PART_BYTES, size || 1));
    do {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, transfer.offset);
      if (bytesRead === 0 && size > 0) throw shown('Dosya okunamadı; yeniden ekle.');
      try {
        const { received, complete } = await hosts.putAttachment(hostId, transfer.id, transfer.offset, buffer.subarray(0, bytesRead));
        transfer.offset = received;
        transfer.isWhole = complete === true;
      } catch (error) {
        const at = error.status === 409 ? CONTINUES_AT.exec(error.message) : null;
        // A part whose answer was lost did arrive; the machine says where to go on.
        if (!at || Number(at[1]) === transfer.offset) throw error;
        transfer.offset = Number(at[1]);
        transfer.isWhole = transfer.offset === size;
      }
    } while (!transfer.isWhole);
  };

  const deliver = async (hostId, { item, path }) => {
    const key = `${hostId} ${item.id}`;
    const file = await fs.open(path, 'r');
    try {
      const { size } = await file.stat();
      for (let attempt = 0; ; attempt += 1) {
        try {
          const transfer = transfers.get(key) ?? (await start(hostId, key, { ...item, size }));
          if (!transfer.isWhole) await putParts(hostId, transfer, file, size);
          return { id: transfer.id, uri: transfer.uri, name: item.name, mime: item.mime || 'application/octet-stream', size };
        } catch (error) {
          // The machine dropped the half it had: from the start again.
          if (error.status === 404) transfers.delete(key);
          else if (error.isShown || error.status) throw error;
          if (attempt >= RETRY_DELAYS_MS.length) throw error;
          await wait(RETRY_DELAYS_MS[attempt]);
        }
      }
    } finally {
      await file.close();
    }
  };

  return {
    /** The addresses of the files on the machine, in the order they were given. */
    async deliver(hostId, mediaIds) {
      if (mediaIds.length === 0) return [];
      const files = (await media?.received(mediaIds)) ?? [];
      if (files.length !== mediaIds.length) throw shown('Eklenen dosya sunucuda bulunamadı; yeniden ekle.');
      const delivered = [];
      for (const file of files) delivered.push(await deliver(hostId, file));
      return delivered;
    },
    /** A session that got the file owns its copy, so the next message needs one of its own. */
    forget(hostId, mediaIds) {
      for (const id of mediaIds) transfers.delete(`${hostId} ${id}`);
    },
  };
}
