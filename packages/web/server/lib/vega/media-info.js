import path from 'node:path';

import { maskKnownKeys } from './secret-mask.js';

const HEAD_BYTES = 256 * 1024;
const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const MAX_ATOMS = 200;
const SCAN_CHUNK_BYTES = 1024 * 1024;
// A key cut by the end of one chunk is found whole at the start of the next.
const SCAN_OVERLAP_BYTES = 4096;
const MAX_SCAN_BYTES = 20 * 1024 * 1024;

/** The kinds an iPhone plays or draws itself; everything else is a file it opens in a preview. */
const TYPES = {
  '.png': ['image', 'image/png'],
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.webp': ['image', 'image/webp'],
  '.gif': ['image', 'image/gif'],
  '.heic': ['image', 'image/heic'],
  '.mp4': ['video', 'video/mp4'],
  '.m4v': ['video', 'video/mp4'],
  '.mov': ['video', 'video/quicktime'],
  '.mp3': ['audio', 'audio/mpeg'],
  '.m4a': ['audio', 'audio/mp4'],
  '.aac': ['audio', 'audio/aac'],
  '.wav': ['audio', 'audio/wav'],
  '.aiff': ['audio', 'audio/aiff'],
  '.caf': ['audio', 'audio/x-caf'],
  '.flac': ['audio', 'audio/flac'],
  '.webm': ['file', 'video/webm'],
  '.ogg': ['file', 'audio/ogg'],
  '.pdf': ['file', 'application/pdf'],
  '.csv': ['file', 'text/csv'],
  '.tsv': ['file', 'text/tab-separated-values'],
  '.txt': ['file', 'text/plain'],
  '.log': ['file', 'text/plain'],
  '.md': ['file', 'text/markdown'],
  '.json': ['file', 'application/json'],
  '.html': ['file', 'text/html'],
  '.htm': ['file', 'text/html'],
  '.svg': ['file', 'image/svg+xml'],
  '.zip': ['file', 'application/zip'],
  '.doc': ['file', 'application/msword'],
  '.docx': ['file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.xls': ['file', 'application/vnd.ms-excel'],
  '.xlsx': ['file', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  '.ppt': ['file', 'application/vnd.ms-powerpoint'],
  '.pptx': ['file', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
};

export const typeOf = (name) => {
  const [kind, mime] = TYPES[path.extname(String(name)).toLowerCase()] ?? ['file', 'application/octet-stream'];
  return { kind, mime };
};

const pngSize = (head) =>
  head.length >= 24 && head.readUInt32BE(0) === 0x89504e47 ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : null;

const gifSize = (head) =>
  head.length >= 10 && head.toString('latin1', 0, 4) === 'GIF8' ? { width: head.readUInt16LE(6), height: head.readUInt16LE(8) } : null;

const webpSize = (head) => {
  if (head.length < 30 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WEBP') return null;
  const format = head.toString('latin1', 12, 16);
  if (format === 'VP8X') return { width: head.readUIntLE(24, 3) + 1, height: head.readUIntLE(27, 3) + 1 };
  if (format === 'VP8 ') return { width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff };
  if (format !== 'VP8L') return null;
  const bits = head.readUInt32LE(21);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
};

/** Whether the EXIF block turns the picture on its side, as phone photos often are. */
const exifTurns = (segment) => {
  if (segment.toString('latin1', 0, 6) !== 'Exif\0\0' || segment.length < 14) return false;
  const tiff = segment.subarray(6);
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const start = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (start + 2 > tiff.length) return false;
  for (let index = 0, at = start + 2; index < u16(start) && at + 12 <= tiff.length; index += 1, at += 12) {
    if (u16(at) === 0x0112) return u16(at + 8) >= 5;
  }
  return false;
};

const jpegSize = (head) => {
  if (head.length < 4 || head.readUInt16BE(0) !== 0xffd8) return null;
  let turned = false;
  let at = 2;
  while (at + 9 < head.length && head[at] === 0xff) {
    const marker = head[at + 1];
    const length = head.readUInt16BE(at + 2);
    if (marker === 0xe1) turned ||= exifTurns(head.subarray(at + 4, at + 2 + length));
    // Every start-of-frame marker holds the size; C4, C8 and CC are other tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = head.readUInt16BE(at + 5);
      const width = head.readUInt16BE(at + 7);
      return turned ? { width: height, height: width } : { width, height };
    }
    at += 2 + length;
  }
  return null;
};

const atomsIn = function* atomsIn(buffer, start, end) {
  let at = start;
  while (at + 8 <= end) {
    const size = buffer.readUInt32BE(at);
    if (size < 8 || at + size > end) return;
    yield { type: buffer.toString('latin1', at + 4, at + 8), body: at + 8, end: at + size };
    at += size;
  }
};

const movieFacts = (moov) => {
  const facts = {};
  for (const atom of atomsIn(moov, 0, moov.length)) {
    if (atom.type === 'mvhd') {
      const long = moov[atom.body] === 1;
      const scale = moov.readUInt32BE(atom.body + (long ? 20 : 12));
      const length = long ? Number(moov.readBigUInt64BE(atom.body + 24)) : moov.readUInt32BE(atom.body + 16);
      if (scale) facts.duration = Math.round((length / scale) * 10) / 10;
    }
    if (atom.type !== 'trak' || facts.width) continue;
    for (const inner of atomsIn(moov, atom.body, atom.end)) {
      if (inner.type !== 'tkhd') continue;
      const matrix = inner.body + (moov[inner.body] === 1 ? 52 : 40);
      const width = Math.round(moov.readUInt32BE(matrix + 36) / 65536);
      const height = Math.round(moov.readUInt32BE(matrix + 40) / 65536);
      // A quarter turn has nothing on the diagonal of its matrix.
      const turned = moov.readInt32BE(matrix) === 0 && moov.readInt32BE(matrix + 4) !== 0;
      if (width && height) Object.assign(facts, turned ? { width: height, height: width } : { width, height });
    }
  }
  return facts;
};

/** Length and frame size of an MP4 or MOV, whose index may sit at either end of the file. */
const movieInfo = async (read, size) => {
  let at = 0;
  for (let count = 0; at + 8 <= size && count < MAX_ATOMS; count += 1) {
    const header = await read(at, 16);
    if (header.length < 8) return {};
    let length = header.readUInt32BE(0);
    let body = 8;
    if (length === 1 && header.length === 16) {
      length = Number(header.readBigUInt64BE(8));
      body = 16;
    }
    if (length === 0) length = size - at;
    if (length < body) return {};
    if (header.toString('latin1', 4, 8) === 'moov') return length > MAX_MOOV_BYTES ? {} : movieFacts(await read(at + body, length - body));
    at += length;
  }
  return {};
};

const wavInfo = (head) => {
  if (head.toString('latin1', 0, 4) !== 'RIFF') return {};
  let rate = 0;
  for (let at = 12; at + 8 <= head.length; ) {
    const type = head.toString('latin1', at, at + 4);
    const length = head.readUInt32LE(at + 4);
    if (type === 'fmt ' && at + 20 <= head.length) rate = head.readUInt32LE(at + 16);
    if (type === 'data') return rate ? { duration: Math.round((length / rate) * 10) / 10 } : {};
    at += 8 + length + (length % 2);
  }
  return {};
};

const MP3_KBPS = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES = [44100, 48000, 32000];

/** The first frame says how many follow; without that count every frame is taken to be as big as the first. */
const mp3Info = async (read, size) => {
  const tag = await read(0, 10);
  let start = 0;
  if (tag.length === 10 && tag.toString('latin1', 0, 3) === 'ID3') {
    start = 10 + ((tag[6] & 0x7f) << 21 | (tag[7] & 0x7f) << 14 | (tag[8] & 0x7f) << 7 | (tag[9] & 0x7f));
  }
  const frame = await read(start, 64);
  // Eleven set bits, then the version, then layer III.
  if (frame.length < 64 || frame[0] !== 0xff || (frame[1] & 0xe6) !== 0xe2) return {};
  const version = (frame[1] >> 3) & 3;
  const base = MP3_RATES[(frame[2] >> 2) & 3];
  const kbps = MP3_KBPS[version === 3 ? 1 : 2][frame[2] >> 4];
  if (version === 1 || !base || !kbps) return {};
  const rate = base / { 3: 1, 2: 2, 0: 4 }[version];
  const mono = frame[3] >> 6 === 3;
  const count = 4 + (version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17);
  const counted = ['Xing', 'Info'].includes(frame.toString('latin1', count, count + 4)) && frame[count + 7] & 1;
  const seconds = counted ? (frame.readUInt32BE(count + 8) * (version === 3 ? 1152 : 576)) / rate : ((size - start) * 8) / (kbps * 1000);
  return { duration: Math.round(seconds * 10) / 10 };
};

/**
 * What a client needs before it has the file: kind, type, frame size and length. `read(offset, length)` answers the
 * bytes there, from this machine or another one. A file that is not what its name says simply has no size or length.
 */
export async function describeMedia({ name, size, read }) {
  const type = typeOf(name);
  try {
    if (type.kind === 'image') {
      const head = await read(0, HEAD_BYTES);
      return { ...type, ...(pngSize(head) ?? jpegSize(head) ?? gifSize(head) ?? webpSize(head) ?? {}) };
    }
    if (type.mime === 'audio/wav') return { ...type, ...wavInfo(await read(0, 4096)) };
    if (type.mime === 'audio/mpeg') return { ...type, ...(await mp3Info(read, size)) };
    if (type.kind === 'video' || type.mime === 'audio/mp4') return { ...type, ...(await movieInfo(read, size)) };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return type;
}

/**
 * Why a text file must stay off the screen, or null. A shown file goes out byte for byte, so a key in it cannot be
 * masked the way Vega's own texts are; the whole file is refused instead.
 */
export async function textProblem({ name, size, read }) {
  if (typeOf(name).kind !== 'file') return null;
  if ((await read(0, 4096)).includes(0) || typeOf(name).mime === 'application/pdf') return null;
  if (size > MAX_SCAN_BYTES) return 'metin dosyası çok büyük';
  for (let at = 0; at < size; at += SCAN_CHUNK_BYTES) {
    const text = (await read(at, SCAN_CHUNK_BYTES + SCAN_OVERLAP_BYTES)).toString('utf8');
    if (maskKnownKeys(text) !== text) return 'içinde anahtar ya da şifre var';
  }
  return null;
}
