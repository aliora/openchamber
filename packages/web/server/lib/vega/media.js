import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MEDIA_KINDS = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.mp4': 'video',
  '.mov': 'video',
  '.webm': 'video',
};
const MEDIA_PATH_PATTERN = /(?:~|\/)[^\s'"`<>()[\]]*\.(?:png|jpe?g|webp|gif|mp4|mov|webm)(?![\w.])/gi;

/** 'image' | 'video' for a picture or clip file name, otherwise undefined. */
export const mediaKindOf = (file) => MEDIA_KINDS[path.extname(String(file ?? '')).toLowerCase()];

/** Absolute (or ~) picture and clip paths mentioned in a text, each once, in order. */
export const mediaPathsIn = (text) => [...new Set(String(text ?? '').match(MEDIA_PATH_PATTERN) ?? [])];

export const expandHome = (file) => (file === '~' || file.startsWith('~/') ? path.join(os.homedir(), file.slice(1)) : file);

const isInside = (file, dir) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

export const canonical = async (target) => {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
};

/**
 * The file to show, or null when it is not a picture or clip inside one of `allowedDirs`. Both sides are
 * resolved through symlinks first, so neither `../` nor a link can lead outside. Relative paths count
 * from `cwd`; without one they are refused.
 */
export async function resolveMediaFile(file, allowedDirs, { cwd } = {}) {
  const expanded = expandHome(String(file ?? '').trim());
  if (!expanded || (!path.isAbsolute(expanded) && !cwd)) return null;
  const real = await canonical(path.resolve(cwd ?? '/', expanded));
  if (!real || !mediaKindOf(real)) return null;
  const stats = await fs.stat(real).catch(() => null);
  if (!stats?.isFile()) return null;
  for (const dir of allowedDirs) {
    const base = dir ? await canonical(dir) : null;
    if (base && isInside(real, base)) return { path: real, directory: base, kind: mediaKindOf(real) };
  }
  return null;
}

/** The authenticated raw-file route of this server; the client adds its URL token. */
export const mediaUrl = ({ path: file, directory }) => `/api/fs/raw?${new URLSearchParams({ path: file, directory })}`;

const FILE_BLOCK = /<dosya\b([^>]*)>([\s\S]*?)(?:<\/dosya\s*>|$)/gi;
const ATTRIBUTE = /(makine|ad)\s*=\s*"([^"]*)"/gi;
// The path of a picture on this machine; one on the web stays an ordinary picture of the text.
const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\(\s*<?((?:file:\/\/|~\/|\/(?!\/)|[a-z]:[\\/])[^)>\n]+?)>?\s*\)/gi;

export const plainPath = (source) => {
  const file = source.trim().replace(/^file:\/\//i, '');
  try {
    return source === file ? file : decodeURIComponent(file);
  } catch {
    return file;
  }
};

/**
 * The files a reply puts on the screen, and the text without them: `<dosya makine="…" ad="…">path</dosya>` with one
 * path per line, or a Markdown picture with a local path.
 */
export const takeFiles = (reply) => {
  const files = [];
  const text = String(reply ?? '')
    .replace(FILE_BLOCK, (_, attributes, body) => {
      const { makine: host, ad: caption } = Object.fromEntries([...attributes.matchAll(ATTRIBUTE)].map(([, name, value]) => [name.toLowerCase(), value.trim()]));
      for (const line of body.split('\n')) {
        const file = plainPath(line.trim().replace(/^[-*]\s+/, '').replace(/^[`"']|[`"']$/g, ''));
        if (file) files.push({ file, host: host || undefined, caption: caption || undefined });
      }
      return ' ';
    })
    .replace(MARKDOWN_IMAGE, (_, caption, file) => {
      files.push({ file: plainPath(file), caption: caption.trim() || undefined });
      return ' ';
    });
  return { files, text };
};
