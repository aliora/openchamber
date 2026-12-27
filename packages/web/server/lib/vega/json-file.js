import fs from 'node:fs';
import path from 'node:path';

const isRecord = (value) => Object(value) === value && !Array.isArray(value);

/** The record a JSON file holds, empty when there is no file. `name` is what the log calls it. */
export const readJsonRecord = (file, name, logger) => {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  try {
    const parsed = JSON.parse(raw);
    if (isRecord(parsed)) return parsed;
  } catch {
    // Handled with the other unreadable shapes below.
  }
  // Keep the unreadable file for inspection; the next write would otherwise overwrite it.
  const aside = `${file}.corrupt-${Date.now()}`;
  fs.renameSync(file, aside);
  logger.warn(`[vega] ${name} file was unreadable, moved to ${aside}`);
  return {};
};

/** Written to the side and renamed, so a crash never leaves half a file. Readable by the owner alone. */
export const writeJsonRecord = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
};

/** The entries of a saved `{ key: time }`, without what is not a time. */
export const timesOf = (value) => new Map(Object.entries(isRecord(value) ? value : {}).filter(([, at]) => Number.isFinite(at)));
