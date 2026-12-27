const MAX_PAGES = 200;

const isArchived = (record) => Boolean(record.time?.archived);

/** Every session a machine keeps, the archived ones included. OpenCode hosts answer in pages, engine hosts at once. */
export async function readSessionRecords(hosts, hostId) {
  const records = new Map();
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await hosts.getJson(hostId, cursor ? `/api/session?cursor=${encodeURIComponent(cursor)}` : '/api/session');
    if (!Array.isArray(answer?.data)) throw new Error('the session list came back unreadable');
    const before = records.size;
    for (const record of answer.data) records.set(record.id, record);
    const next = answer.cursor?.next;
    // A host that repeats its last page would otherwise be read forever.
    if (!next || next === cursor || records.size === before) break;
    cursor = next;
  }
  return [...records.values()];
}

/** The sessions OpenChamber's own sidebar lists as active: a sub-session goes away with its archived parent. */
export function activeRecords(records) {
  const byId = new Map(records.map((record) => [record.id, record]));
  return records.filter((record) => !isArchived(record) && !(byId.has(record.parentID) && isArchived(byId.get(record.parentID))));
}

/** A session and everything started below it, the deepest first. */
export function subtreeOf(records, sessionId) {
  const childrenOf = Map.groupBy(records, ({ parentID }) => parentID);
  const found = new Set([sessionId]);
  for (const id of found) for (const child of childrenOf.get(id) ?? []) found.add(child.id);
  const byId = new Map(records.map((record) => [record.id, record]));
  return [...found].reverse().flatMap((id) => byId.get(id) ?? []);
}

/** The ids an archive takes: active sessions below an archived one go too, archived ones keep their own date. */
export const archivableIds = (records, sessionId) => subtreeOf(records, sessionId).filter((record) => !isArchived(record)).map(({ id }) => id);
