import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const GROUP_TITLE = 'Vega';
const KEY_SEPARATOR = '\n';
const homesSchema = z.record(z.string(), z.string());

const WINDOWS_DRIVE = /^[a-z]:\//i;
// A Windows host may name one folder with either separator and any letter case.
const comparable = (folder) => {
  const slashed = String(folder).replace(/\\/g, '/').replace(/\/+$/, '');
  return WINDOWS_DRIVE.test(slashed) ? slashed.toLowerCase() : slashed;
};
const isInside = (directory, root) => {
  const [inner, outer] = [comparable(directory), comparable(root)];
  return inner === outer || inner.startsWith(`${outer}/`);
};

/**
 * The "Vega" session each host keeps per project, so the sidebar folds Vega's sessions under it. The sidebar nests a
 * child only inside its own project, so one group per host would leave jobs in other projects at the top level.
 */
export function createVegaHome({ hosts, file }) {
  let homes = {};
  try {
    const parsed = homesSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (parsed.success) homes = parsed.data;
  } catch {
    homes = {};
  }
  const pending = new Map();

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(homes)}\n`, { mode: 0o600 });
  };

  /** The project folder holding `directory` on that host, the deepest one; the directory itself outside any project. */
  const scopeOf = async (hostId, directory) => {
    // Without the project list the group sits in the session's own folder, which still keeps it together.
    const { projects = [] } = await hosts.execute(hostId, 'projects.list').catch(() => ({}));
    const roots = projects.map((project) => project.path).filter((root) => root && isInside(directory, root));
    return roots.sort((a, b) => b.length - a.length)[0] ?? directory;
  };

  const stillThere = (hostId, sessionId) => hosts.sessionParent(hostId, sessionId).then(() => true, () => false);

  const open = async (hostId, scope) => {
    const key = `${hostId}${KEY_SEPARATOR}${scope}`;
    const known = homes[key];
    if (known && (await stillThere(hostId, known))) return known;
    const created = await hosts.createGroupSession(hostId, { directory: scope, title: GROUP_TITLE });
    homes = { ...homes, [key]: created };
    save();
    return created;
  };

  /** The group session for a new Vega session in `directory`; parallel calls for one project share one group. */
  const homeFor = async (hostId, directory) => {
    const scope = await scopeOf(hostId, directory);
    const key = `${hostId}${KEY_SEPARATOR}${scope}`;
    if (!pending.has(key)) pending.set(key, open(hostId, scope).finally(() => pending.delete(key)));
    return pending.get(key);
  };

  const homesOn = (hostId) =>
    new Set(Object.entries(homes).filter(([key]) => key.startsWith(`${hostId}${KEY_SEPARATOR}`)).map(([, sessionId]) => sessionId));

  return {
    homeFor,
    /** Whether the session is one of Vega's group sessions on that host. */
    isHome: (hostId, sessionId) => homesOn(hostId).has(sessionId),
    /** Moves a session Vega opened before groups existed under its group; one already there is left alone. */
    async adopt(hostId, sessionId, directory) {
      const parent = await hosts.sessionParent(hostId, sessionId);
      if (parent && homesOn(hostId).has(parent)) return;
      await hosts.setSessionParent(hostId, sessionId, await homeFor(hostId, directory));
    },
  };
}
