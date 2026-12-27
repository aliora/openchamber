import { engineLabel } from './composer-words.js';
import { refusal, shown } from './session-composer.js';

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const REACH_WAIT_MS = 8000;
const COPY_WAIT_MS = 60_000;
const COPY_POLL_MS = 300;
const NO_ACCOUNT = 'default';

const inFolder = (route, directory) => `${route}?directory=${encodeURIComponent(directory)}`;
/** The same for every try of one session, so a second try finds the copy the first one made. */
const copyName = (sessionId) => `vega-${sessionId.slice(0, 8)}`;

/**
 * Opens sessions for the phone, which names each one itself: the same id again opens nothing new. A session opens with
 * the project, model, account and permission mode it was asked for, or not at all.
 */
export function createSessionStarter({ hosts, composer, timers = globalThis, now = Date.now }) {
  /** Sessions on their way: `<host> <session>` to what becomes of them. */
  const opening = new Map();

  const projectsOf = async (hostId) =>
    ((await hosts.execute(hostId, 'projects.list')).projects ?? []).map(({ path, label }) => ({ path, label: label || path.split(/[\\/]/).filter(Boolean).at(-1) || path }));

  /** The projects of a machine, and the model it starts with when nobody chose one. */
  const places = async ({ hostId }) => {
    const [projects, settings, first] = await Promise.all([
      projectsOf(hostId),
      hosts.getJson(hostId, '/api/config/settings').catch(() => null),
      hosts.getJson(hostId, '/api/model/default').catch(() => null),
    ]);
    const [providerID, ...id] = String(settings?.defaultModel ?? '').split('/');
    const model = id.length > 0 ? { providerID, id: id.join('/') } : first?.data && { providerID: first.data.providerID, id: first.data.id };
    return { type: 'session.places', hostId, ok: true, projects, model: model || undefined };
  };

  /** Connecting to a machine that is off can take over a minute. Nothing has been changed yet, so giving up is safe. */
  const reach = (question) => {
    const { promise: tooLate, reject } = Promise.withResolvers();
    const timer = timers.setTimeout(() => reject(new Error('the machine is unreachable')), REACH_WAIT_MS);
    return Promise.race([question, tooLate]).finally(() => timers.clearTimeout(timer));
  };

  const isThere = (hostId, sessionId) =>
    hosts.readSession(hostId, sessionId).then(
      () => true,
      (error) => {
        // Only a machine that says it has no such session may be asked for one: the same id again would replace it.
        if (error.status === 404) return false;
        throw error;
      },
    );

  const engineOf = async (hostId, directory, model) => {
    const { engines } = await composer.options({ hostId, directory });
    const engine = engines.find(({ models }) => models.some(({ id, providerID }) => id === model?.id && providerID === model?.providerID));
    if (!engine) throw shown('Bu makine o modeli tanımıyor.');
    if (engine.state === 'not-installed') throw shown(`${engine.label} bu makinede kurulu değil.`);
    return engine;
  };

  /** The account the session is to open on, which has to be signed in. No other one steps in for it. */
  const accountOf = async (hostId, engine, accountId) => {
    const route = `/api/engines/${encodeURIComponent(engine.id)}/accounts`;
    const { supported, data = [] } = await hosts.getJson(hostId, route);
    const account = data.find(({ id, isDefault }) => (accountId ? id === accountId : isDefault));
    if (!account) throw shown('Bu hesap o makinede yok.');
    const isSignedIn = supported === false
      ? engine.state !== 'signed-out'
      : (await hosts.getJson(hostId, `${route}/${encodeURIComponent(account.id)}/auth/status`)).loggedIn === true;
    if (!isSignedIn) throw shown(`${engineLabel(engine.id)} · ${account.label} hesabı oturum açmamış; önce o makinede giriş yap.`);
    return account;
  };

  /** A separate working copy of the project on a branch of its own, ready to work in. */
  const copyOf = async (hostId, directory, sessionId) => {
    const name = copyName(sessionId);
    const copies = await hosts.getJson(hostId, inFolder('/api/git/worktrees', directory));
    if (copies.length === 0) throw shown('Bu proje bir git deposu değil; ayrı çalışma kopyası açılamaz.');
    const { path } = copies.find((copy) => copy.branch === name || copy.name === name) ?? (await hosts.createWorktree(hostId, directory, name));
    const deadline = now() + COPY_WAIT_MS;
    for (;;) {
      const { status, phase, error } = await hosts.getJson(hostId, inFolder('/api/git/worktrees/bootstrap-status', path));
      if (status === 'failed') throw new Error(`çalışma kopyası hazırlanamadı: ${error || 'nedeni belli değil'}`);
      if (status === 'ready' || phase === 'git-ready' || phase === 'setup-ready') return path;
      if (now() >= deadline) throw shown('Çalışma kopyası zamanında hazır olmadı; yeniden dene.');
      await new Promise((resolve) => timers.setTimeout(resolve, COPY_POLL_MS));
    }
  };

  const open = async ({ hostId, sessionId, directory, isSeparate, model, effort, permissionMode, accountId, method }) => {
    if (await reach(isThere(hostId, sessionId))) return;
    if (!(await projectsOf(hostId)).some(({ path }) => path === directory)) throw shown('Bu proje o makinede yok.');
    const engine = await engineOf(hostId, directory, model);
    const mode = permissionMode || engine.defaultMode;
    // The machine's own default may work unasked as well.
    await composer.checkMode(hostId, engine.id, mode, method);
    const account = await accountOf(hostId, engine, accountId);
    const folder = isSeparate === true ? await copyOf(hostId, directory, sessionId) : directory;
    const created = await hosts.openSession(hostId, {
      id: sessionId,
      location: { directory: folder },
      model: { providerID: model.providerID, id: model.id },
      effort: effort || undefined,
      permissionMode: mode,
      accountId: account.id,
    });
    const isAsAsked = created.id === sessionId && (created.accountId ?? NO_ACCOUNT) === account.id && created.permissionMode === mode;
    if (isAsAsked) return;
    // It was made a moment ago and nothing was written to it.
    await hosts.deleteSession(hostId, created.id);
    throw shown('Makine oturumu istenen hesap ve izinle açmadı; oturum açılmadı.');
  };

  /** Opens the session, or finds it open. Two taps at once share one try. */
  const start = (message) => {
    const { hostId, sessionId } = message;
    if (!SESSION_ID.test(sessionId ?? '')) return Promise.reject(new Error('oturum kimliği geçersiz'));
    const key = `${hostId} ${sessionId}`;
    if (!opening.has(key)) {
      const work = open(message).catch((error) => {
        throw refusal(error);
      });
      opening.set(key, work.finally(() => opening.delete(key)));
    }
    return opening.get(key);
  };

  /** Whether a separate working copy of the folder can be made. */
  const isRepository = async (hostId, directory) =>
    (await hosts.getJson(hostId, inFolder('/api/git/check', directory)).catch(() => null))?.isGitRepository === true;

  return { places, start, isRepository };
}
