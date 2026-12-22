import { z } from 'zod';

import { ACCOUNT_READ_TOOLS, ACCOUNT_WRITE_TOOLS } from './accounts.js';
import { LOCAL_HOST_ID, asksBeforeTools } from './hosts.js';
import { MASK, maskSecrets } from './secret-mask.js';
import { words } from './turkish-words.js';

const MAX_LISTED_SESSIONS = 12;
const RECENT_WHEN_ALL_IDLE = 5;
const MAX_CANDIDATES = 5;
const MAX_MESSAGE_CHARS = 600;
const MAX_LISTED_TASKS = 30;
const MAX_LISTED_SETTINGS = 30;
const MAX_LISTED_KEYS = 80;
const MAX_SETTING_VALUE_CHARS = 200;
const MAX_SPOKEN_ANSWER_CHARS = 120;
const MAX_CARD_DETAIL_CHARS = 400;
const MAX_SESSION_MESSAGE_CHARS = 4000;
const MIN_ID_PREFIX = 6;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const STATE_LABELS = {
  'waiting-input': 'soru bekliyor',
  'waiting-permission': 'izin bekliyor',
  running: 'çalışıyor',
  failed: 'hata verdi',
  idle: 'boşta',
};
const WAITING_STATES = ['waiting-input', 'waiting-permission'];
const STATE_FILTERS = { waiting: WAITING_STATES, running: ['running'], failed: ['failed'], idle: ['idle'] };
const STATE_ORDER = ['waiting-input', 'waiting-permission', 'running', 'failed', 'idle'];
// Only how things look, sound and notify: any other key can run a program, steer every session or loosen a guard.
const VOICE_SETTING =
  /^(?:notifyOn\w+|nativeNotificationsEnabled|agentNotifyToolEnabled|theme\w*|useSystemTheme|lightThemeId|darkThemeId|showReasoningTraces|collapsibleThinkingBlocks|timeFormatPreference|weekStartPreference|sidebar\w*SortOrder|usageDisplayMode|toolJsonViewMode|workStatusPanelEnabled|vegaVoice|vegaSilenceTimeoutSec|vegaEndOfSpeechMs)$/;
// A message or answer that asks another session to delete, push, deploy or pay: the four Face ID classes.
const IRREVERSIBLE_INTENTS = {
  delete: /\b(?:sil|kaldir|delete|remove|rm|drop|wipe|purge|erase|temizle|sifirla|bosalt|reset|truncate)/,
  push: /\b(?:push|merge|birlestir)/,
  deploy: /\b(?:deploy|canli|prod|production|yayinla|release|publish|restart|reboot)/,
  payment: /\b(?:ode|payment|pay|paypal|satin|purchase|checkout|siparis|order|stripe|iyzico)/,
};
const intentsOf = (text) => Object.keys(IRREVERSIBLE_INTENTS).filter((intent) => IRREVERSIBLE_INTENTS[intent].test(fold(text)));
/** The write runs tools without anyone being asked. */
const UNATTENDED = 'unattended';
/** `rule` names every reason the write is irreversible; "always approve" covers only the same set of reasons. */
const irreversibleBy = (reasons) => (reasons.length > 0 ? { irreversible: true, rule: reasons.join('+') } : { irreversible: false });
// A setting named like a secret is never shown, whatever its value looks like.
const SECRET_SETTING = /token|secret|password|passwd|pwd|credential|auth|cookie|private|key$/i;
// An answer that declines: the question's own intent does not carry over to it.
const DECLINING_ANSWER = /^(?:hayir|iptal|vazgec|dursun|yapma|istemiyorum|no|cancel|reject|skip)\b/;
const TRUE_WORDS = new Set(['true', 'acik', 'ac', 'evet', 'on', '1']);
const FALSE_WORDS = new Set(['false', 'kapali', 'kapat', 'hayir', 'off', '0']);
const RECOMMENDED_MARK = /\((?:önerilen|recommended)\)/gi;

const ALL_HOSTS = { type: 'STRING', description: 'Makine adı; boşsa tüm makineler.' };
const SESSION = { type: 'STRING', description: 'Oturumun başlığı ya da list_sessions sonucundaki id.' };

const OPENCHAMBER_READ_TOOLS = [
  {
    name: 'list_sessions',
    description:
      'Tüm makinelerdeki OpenChamber oturumlarını listeler: sessions normal oturumlar, vega_jobs Vega\'nın kendi açtığı işler (ayrı söyle): başlık, durum (çalışıyor, soru bekliyor, izin bekliyor, hata verdi, boşta), proje. "Aktif oturumlar", "bekleyen soru var mı", "MSI\'da ne çalışıyor" gibi sorularda çağır.',
    parameters: {
      type: 'OBJECT',
      properties: {
        host: ALL_HOSTS,
        state: {
          type: 'STRING',
          enum: ['waiting', 'running', 'failed', 'idle', 'all'],
          description: 'Süzgeç; waiting soru ya da izin bekleyenler. Boşsa boşta olmayanlar.',
        },
      },
    },
  },
  {
    name: 'session_detail',
    description: 'Bir oturumun durumunu, son ajan mesajını, bekleyen sorusunu (seçenekleriyle) ve bekleyen izin isteğini getirir.',
    parameters: { type: 'OBJECT', properties: { session: SESSION, host: ALL_HOSTS }, required: ['session'] },
  },
  {
    name: 'list_scheduled',
    description: 'Planlı görevleri listeler: ad, açık mı, zamanlama, son ve sonraki çalışma, son sonuç.',
    parameters: { type: 'OBJECT', properties: { host: ALL_HOSTS } },
  },
  {
    name: 'read_settings',
    description: 'OpenChamber ayarlarını okur. Anahtarlar İngilizce camelCase; query\'yi İngilizce ver (ör. "theme", "notification"). query boşsa yalnız anahtar adları döner.',
    parameters: {
      type: 'OBJECT',
      properties: { query: { type: 'STRING' }, host: { type: 'STRING', description: 'Makine adı; boşsa bu makine.' } },
    },
  },
];

const OPENCHAMBER_WRITE_TOOLS = [
  {
    name: 'answer_question',
    description:
      'Bir oturumun bekleyen sorusunu kullanıcının cevabıyla yanıtlar. Önce session_detail ile soruyu ve seçenekleri kullanıcıya oku, kullanıcı cevaplayınca çağır.',
    parameters: {
      type: 'OBJECT',
      properties: {
        session: SESSION,
        host: ALL_HOSTS,
        answers: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              question: { type: 'STRING', description: 'Sorunun sıra numarası (1, 2…) ya da başlığı.' },
              choices: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Seçilen seçeneklerin sıra numarası ya da etiketi; seçeneklerde yoksa kullanıcının sözü.',
              },
            },
            required: ['question', 'choices'],
          },
        },
      },
      required: ['session', 'answers'],
    },
  },
  {
    name: 'reply_permission',
    description: 'Bir oturumun bekleyen izin isteğine kullanıcının kararını iletir. Yalnız kullanıcı açıkça onayla ya da reddet dediyse çağır.',
    parameters: {
      type: 'OBJECT',
      properties: { session: SESSION, host: ALL_HOSTS, decision: { type: 'STRING', enum: ['approve', 'deny'] } },
      required: ['session', 'decision'],
    },
  },
  {
    name: 'send_to_session',
    description: 'Bir oturuma kullanıcının mesajını gönderir; Vega\'nın açmadığı oturumlar da olur.',
    parameters: {
      type: 'OBJECT',
      properties: { session: SESSION, host: ALL_HOSTS, message: { type: 'STRING', description: 'Kullanıcının mesajı, eksiksiz.' } },
      required: ['session', 'message'],
    },
  },
  {
    name: 'run_scheduled',
    description: 'Bir planlı görevi şimdi çalıştırır.',
    parameters: { type: 'OBJECT', properties: { task: { type: 'STRING', description: 'Görevin adı ya da id\'si.' }, host: ALL_HOSTS }, required: ['task'] },
  },
  {
    name: 'toggle_scheduled',
    description: 'Bir planlı görevi açar ya da kapatır.',
    parameters: {
      type: 'OBJECT',
      properties: { task: { type: 'STRING', description: 'Görevin adı ya da id\'si.' }, host: ALL_HOSTS, enabled: { type: 'BOOLEAN' } },
      required: ['task', 'enabled'],
    },
  },
  {
    name: 'change_setting',
    description: 'Bir OpenChamber ayarını değiştirir. Anahtarı önce read_settings ile bul.',
    parameters: {
      type: 'OBJECT',
      properties: {
        key: { type: 'STRING' },
        value: { type: 'STRING', description: 'Yeni değer; açık/kapalı ayarlarda true ya da false.' },
        host: { type: 'STRING', description: 'Makine adı; boşsa bu makine.' },
      },
      required: ['key', 'value'],
    },
  },
];

const READ_TOOLS = [...OPENCHAMBER_READ_TOOLS, ...ACCOUNT_READ_TOOLS];
const WRITE_TOOLS = [...OPENCHAMBER_WRITE_TOOLS, ...ACCOUNT_WRITE_TOOLS];
export const OPENCHAMBER_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS];
export const OPENCHAMBER_READ_TOOL_NAMES = new Set(READ_TOOLS.map((tool) => tool.name));
export const OPENCHAMBER_WRITE_TOOL_NAMES = new Set(WRITE_TOOLS.map((tool) => tool.name));

const clip = (text, max) => {
  const value = String(text ?? '').trim();
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${space > max / 2 ? cut.slice(0, space) : cut}…`;
};

const fold = (text) => words(String(text ?? '').replace(RECOMMENDED_MARK, ' ')).join(' ');

const durationText = (ms) => {
  if (ms < HOUR_MS) return `${Math.max(1, Math.round(ms / MINUTE_MS))} dk`;
  if (ms < DAY_MS) return `${Math.round(ms / HOUR_MS)} saat`;
  return `${Math.round(ms / DAY_MS)} gün`;
};

const failure = (reason, extra = {}) => ({ ok: false, reason: maskSecrets(reason), ...extra });

/** Picks one of a field's options from a spoken choice: its number, its label, or a label it uniquely starts. */
export function pickOption(field, choice) {
  const options = field.options ?? [];
  const text = String(choice ?? '').trim();
  if (/^\d+$/.test(text)) return options[Number(text) - 1]?.value ?? null;
  const wanted = fold(text);
  if (!wanted) return null;
  const labels = options.map((option) => ({ value: option.value, label: fold(option.label) }));
  const exact = labels.filter((option) => option.label === wanted);
  if (exact.length === 1) return exact[0].value;
  // The choice must sit inside the label, never the reverse: "kaldırma" must not pick "Kaldır".
  const partial = labels.filter((option) => option.label.includes(wanted));
  return partial.length === 1 ? partial[0].value : null;
}

const acceptsFreeText = (field) => field.custom === true || !(field.options ?? []).length;

const describeField = (field, index) => ({
  n: index + 1,
  title: maskSecrets(field.title ?? ''),
  question: maskSecrets(field.description ?? field.title ?? ''),
  options: (field.options ?? []).map((option) => maskSecrets(option.label)),
  multiple: field.type === 'multiselect',
  free_text: acceptsFreeText(field),
});

const fieldFor = (fields, ref) => {
  if (fields.length === 1) return fields[0];
  const text = String(ref ?? '').trim();
  if (/^\d+$/.test(text)) return fields[Number(text) - 1] ?? null;
  const wanted = fold(text);
  return fields.find((field) => field.key === text || fold(field.title) === wanted) ?? null;
};

/** Maps the user's spoken answers onto a pending form; every required field must be answered before anything is sent. */
export function buildFormAnswer(form, answers) {
  const fields = form.fields ?? [];
  const values = new Map();
  for (const { question, choices } of Array.isArray(answers) ? answers : []) {
    const field = fieldFor(fields, question);
    if (!field) return { error: `"${question}" diye bir soru yok`, details: { questions: fields.map(describeField) } };
    const spoken = (Array.isArray(choices) ? choices : [choices]).map((choice) => String(choice ?? '').trim()).filter(Boolean);
    if (spoken.length === 0) continue;
    const picked = [];
    for (const choice of spoken) {
      const value = pickOption(field, choice) ?? (acceptsFreeText(field) ? choice : null);
      if (value === null) return { error: `"${choice}" seçeneklerde yok`, details: { options: field.options.map((option) => option.label) } };
      picked.push(value);
    }
    values.set(field.key, field.type === 'multiselect' ? picked : picked.join(', '));
  }
  const missing = fields.map(describeField).filter((_, index) => fields[index].required !== false && !values.has(fields[index].key));
  if (missing.length) return { error: 'bütün sorular cevaplanmadı', details: { missing } };
  const lines = fields
    .filter((field) => values.has(field.key))
    .map((field) => ({ title: field.title, description: field.description ?? '', value: [values.get(field.key)].flat().join(', ') }));
  return { answer: Object.fromEntries(values), lines };
}

const settingValue = (current, raw) => {
  if (z.boolean().safeParse(current).success) {
    const word = fold(raw);
    if (TRUE_WORDS.has(word)) return { value: true };
    if (FALSE_WORDS.has(word)) return { value: false };
    return { error: 'bu ayar açık ya da kapalı olur' };
  }
  if (z.number().safeParse(current).success) {
    const value = Number(raw);
    return Number.isFinite(value) ? { value } : { error: 'bu ayar sayı olur' };
  }
  if (z.string().safeParse(current).success) return { value: String(raw ?? '') };
  return { error: 'bu ayar liste ya da nesne; ekrandan değiştir' };
};

/**
 * Vega's view of the OpenChamber servers: every session with its live state, pending questions and permissions,
 * scheduled tasks and settings, read over each host's HTTP API. Reads answer at once and are masked; writes are
 * only prepared here, as actions the broker runs after its approval gate.
 */
export function createOpenChamberTools({ hosts, classify, accounts, isOwnSession = () => false, isVegaHome = () => false, now = Date.now }) {
  const sessionsByHost = new Map();
  const tasksByHost = new Map();

  const unknownHost = () => failure('böyle bir makine yok', { hosts: hosts.list().map((host) => host.label) });
  const hostIds = (hostId) => (hostId ? [hostId] : hosts.list().map((host) => host.id));

  const fetchSessions = async (hostId) => {
    const summary = await hosts.getJson(hostId, '/api/sessions/summary');
    const projects = new Map((summary?.projects ?? []).map((project) => [project.id, project.label]));
    const rows = (summary?.sessions ?? [])
      .filter((session) => !isVegaHome(hostId, session.id))
      .map((session) => ({ ...session, hostId, hostLabel: hosts.labelOf(hostId), project: projects.get(session.projectId) ?? null }));
    sessionsByHost.set(hostId, rows);
    return rows;
  };

  const fetchAll = async (ids, fetch) => {
    const settled = await Promise.allSettled(ids.map(fetch));
    return {
      rows: settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])),
      unreachable: ids.filter((_, index) => settled[index].status === 'rejected').map((id) => hosts.labelOf(id)),
    };
  };

  const ago = (at) => (at ? `${durationText(Math.max(0, now() - at))} önce` : null);
  const later = (at) => (at ? `${durationText(Math.max(0, at - now()))} sonra` : null);

  const describeSession = (row) => ({
    host: row.hostLabel,
    id: row.id.slice(0, 8),
    title: maskSecrets(row.title),
    state: STATE_LABELS[row.state] ?? row.state,
    project: row.project,
    updated: ago(row.updatedAt),
  });

  const isVegaJob = (row) => Boolean(row.parentID) && isVegaHome(row.hostId, row.parentID);

  /** The top of a session's parentID chain, where a job's input goes; null when a parent is not in the host's list. */
  const mainSessionOf = (row) => {
    const byId = new Map((sessionsByHost.get(row.hostId) ?? []).map((entry) => [entry.id, entry]));
    const seen = new Set();
    let main = row;
    while (main.parentID && !isVegaHome(main.hostId, main.parentID) && !seen.has(main.id)) {
      seen.add(main.id);
      main = byId.get(main.parentID);
      if (!main) return null;
    }
    return main;
  };

  const describeListed = (row) => {
    const main = mainSessionOf(row);
    return main && main !== row ? { ...describeSession(row), under: maskSecrets(main.title) } : describeSession(row);
  };

  const byPriority = (a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0);

  const listSessions = async ({ state }, hostId) => {
    const { rows, unreachable } = await fetchAll(hostIds(hostId), fetchSessions);
    const filter = STATE_FILTERS[state];
    let chosen = state === 'all' ? rows : rows.filter((row) => (filter ? filter.includes(row.state) : row.state !== 'idle'));
    const onlyRecent = !state && chosen.length === 0;
    if (onlyRecent) chosen = [...rows].sort(byPriority).slice(0, RECENT_WHEN_ALL_IDLE);
    const sorted = [...chosen].sort(byPriority);
    const byHost = hostIds(hostId)
      .filter((id) => !unreachable.includes(hosts.labelOf(id)))
      .map((id) => {
        const own = rows.filter((row) => row.hostId === id);
        return {
          host: hosts.labelOf(id),
          total: own.length,
          running: own.filter((row) => row.state === 'running').length,
          waiting: own.filter((row) => WAITING_STATES.includes(row.state)).length,
        };
      });
    return {
      ok: true,
      count: onlyRecent ? 0 : chosen.length,
      waiting: rows.filter((row) => WAITING_STATES.includes(row.state)).length,
      by_host: byHost,
      note: onlyRecent ? 'hepsi boşta; son oturumlar' : null,
      sessions: sorted.filter((row) => !isVegaJob(row)).slice(0, MAX_LISTED_SESSIONS).map(describeListed),
      vega_jobs: sorted.filter(isVegaJob).slice(0, MAX_LISTED_SESSIONS).map(describeSession),
      unreachable,
    };
  };

  /** One session by id, id prefix or title words; several matches prefer the one that is not idle. */
  const resolveSession = async (ref, hostId) => {
    const { rows } = await fetchAll(hostIds(hostId), fetchSessions);
    const wanted = String(ref ?? '').trim();
    if (!wanted) return { error: failure('oturum adı gerekli') };
    const byId = rows.filter((row) => row.id === wanted || (wanted.length >= MIN_ID_PREFIX && row.id.startsWith(wanted)));
    if (byId.length === 1) return { row: byId[0] };
    const wantedWords = words(wanted).filter((word) => word.length > 1);
    const byTitle = wantedWords.length
      ? rows.filter((row) => {
          const titleWords = words(row.title);
          return wantedWords.every((word) => titleWords.some((titleWord) => titleWord.startsWith(word)));
        })
      : [];
    if (byTitle.length === 1) return { row: byTitle[0] };
    const live = byTitle.filter((row) => row.state !== 'idle');
    if (live.length === 1) return { row: live[0] };
    if (byTitle.length === 0) return { error: failure('bu adda oturum bulamadım') };
    return { error: failure('birden çok oturum uyuyor, hangisi?', { candidates: byTitle.sort(byPriority).slice(0, MAX_CANDIDATES).map(describeSession) }) };
  };

  const pendingOf = async (row) => {
    const directory = encodeURIComponent(row.directory);
    const [forms, permissions] = await Promise.all([
      hosts.getJson(row.hostId, `/api/form?directory=${directory}`),
      hosts.getJson(row.hostId, `/api/permission/request?directory=${directory}`),
    ]);
    return {
      form: (forms?.data ?? []).find((form) => form.sessionID === row.id) ?? null,
      permission: (permissions?.data ?? []).find((request) => request.sessionID === row.id) ?? null,
    };
  };

  const describePermission = (request) => ({
    tool: request.action,
    detail: maskSecrets(clip(request.resources?.[0] ?? request.message ?? '', MAX_SPOKEN_ANSWER_CHARS)),
  });

  const sessionDetail = async ({ session }, hostId) => {
    const { row, error } = await resolveSession(session, hostId);
    if (error) return error;
    const [messages, pending] = await Promise.all([
      hosts.execute(row.hostId, 'session.messages', { sessionId: row.id, lastAssistant: true }).catch(() => null),
      pendingOf(row),
    ]);
    return {
      ok: true,
      ...describeSession(row),
      last_message: maskSecrets(clip(messages?.messages?.at(-1)?.text ?? '', MAX_MESSAGE_CHARS)),
      question: pending.form && { title: maskSecrets(pending.form.title ?? ''), fields: (pending.form.fields ?? []).map(describeField) },
      permission: pending.permission && describePermission(pending.permission),
    };
  };

  const fetchTasks = async (hostId) => {
    const { projects = [] } = await hosts.execute(hostId, 'projects.list');
    const lists = await Promise.all(
      projects.map(async (project) => {
        const { tasks = [] } = await hosts.execute(hostId, 'schedule.list', { projectId: project.id });
        return tasks.map((task) => ({ task, hostId, projectId: project.id, project: project.label }));
      }),
    );
    const rows = lists.flat();
    tasksByHost.set(hostId, rows);
    return rows;
  };

  const scheduleText = (schedule) => schedule?.cron ?? schedule?.kind ?? null;

  const describeTask = ({ task, hostId, project }) => ({
    host: hosts.labelOf(hostId),
    id: task.id,
    name: maskSecrets(task.name ?? task.id),
    project,
    enabled: task.enabled === true,
    schedule: scheduleText(task.schedule),
    last_run: ago(task.state?.lastRunAt),
    next_run: task.enabled ? later(task.state?.nextRunAt) : null,
    last_status: task.state?.lastStatus ?? null,
  });

  const listScheduled = async (_args, hostId) => {
    const { rows, unreachable } = await fetchAll(hostIds(hostId), fetchTasks);
    const sorted = [...rows].sort((a, b) => Number(b.task.enabled === true) - Number(a.task.enabled === true));
    return {
      ok: true,
      count: rows.length,
      enabled: rows.filter((row) => row.task.enabled === true).length,
      tasks: sorted.slice(0, MAX_LISTED_TASKS).map(describeTask),
      unreachable,
    };
  };

  const resolveTask = async (ref, hostId) => {
    const { rows } = await fetchAll(hostIds(hostId), fetchTasks);
    const wanted = String(ref ?? '').trim();
    const byId = rows.filter((row) => row.task.id === wanted);
    if (byId.length === 1) return { row: byId[0] };
    const folded = fold(wanted);
    const byName = folded ? rows.filter((row) => fold(row.task.name ?? row.task.id).includes(folded)) : [];
    if (byName.length === 1) return { row: byName[0] };
    if (byName.length === 0) return { error: failure('bu adda planlı görev bulamadım') };
    return { error: failure('birden çok görev uyuyor, hangisi?', { candidates: byName.slice(0, MAX_CANDIDATES).map(describeTask) }) };
  };

  const readSettingsOf = async (hostId) => hosts.getJson(hostId, '/api/config/settings');

  const readSettings = async ({ query }, hostId) => {
    const settings = await readSettingsOf(hostId);
    const entries = Object.entries(settings ?? {}).filter(([key]) => !key.startsWith('_'));
    const wanted = words(query);
    if (wanted.length === 0) return { ok: true, count: entries.length, keys: entries.slice(0, MAX_LISTED_KEYS).map(([key]) => key) };
    const matches = entries.filter(([key]) => wanted.some((word) => key.toLowerCase().includes(word)));
    return {
      ok: true,
      count: matches.length,
      settings: matches.slice(0, MAX_LISTED_SETTINGS).map(([key, value]) => ({
        key,
        value: SECRET_SETTING.test(key) ? MASK : maskSecrets(clip(JSON.stringify(value) ?? 'null', MAX_SETTING_VALUE_CHARS)),
        voice_change: VOICE_SETTING.test(key),
      })),
    };
  };

  const READS = {
    list_sessions: listSessions,
    session_detail: sessionDetail,
    list_scheduled: listScheduled,
    read_settings: readSettings,
    list_accounts: (args, hostId) => accounts.listAccounts(args, hostId),
  };

  /** A mode that cannot be read counts as one that runs tools without asking. */
  const runsWithoutAsking = (row) => hosts.sessionAsks(row.hostId, row.id).then((asks) => !asks, () => true);

  const writeRisk = async (row, text) => irreversibleBy([...intentsOf(text), ...((await runsWithoutAsking(row)) ? [UNATTENDED] : [])]);

  /** A scheduled task runs on its own, so its own mode and auto-accept decide; an unknown engine counts as unsafe. */
  const taskRunsWithoutAsking = async ({ task, hostId }) => {
    const execution = task.execution ?? {};
    if (execution.permissionAutoAccept === true) return true;
    // A task aimed at an existing session runs in that session's own mode; execution.permissionMode is not applied.
    if (task.targetSessionId) return runsWithoutAsking({ hostId, id: task.targetSessionId });
    try {
      const { data: controls } = await hosts.getJson(hostId, '/api/engines/controls');
      const engine = controls.find((entry) => entry.providerID === execution.providerID);
      return !asksBeforeTools(engine, execution.permissionMode || engine?.defaultPermissionMode);
    } catch {
      return true;
    }
  };

  const taskRisk = async (row) => {
    const { name, execution } = row.task;
    const prompt = String(execution?.prompt ?? '');
    const { tier, rule } = classify({ tool: 'bash', input: { command: prompt } });
    return irreversibleBy([
      ...intentsOf(`${name ?? ''} ${prompt}`),
      ...(tier === 'irreversible' ? [rule] : []),
      ...((await taskRunsWithoutAsking(row)) ? [UNATTENDED] : []),
    ]);
  };

  const taskCardDetail = ({ task }) => cardDetail([task.name ?? task.id, task.execution?.prompt].filter(Boolean).join('\n'));

  const shortTitle = (row) => clip(row.title || row.id.slice(0, 8), 40);
  const cardDetail = (text) => maskSecrets(clip(text, MAX_CARD_DETAIL_CHARS));

  const answerQuestion = async ({ session, answers }, hostId) => {
    const { row, error } = await resolveSession(session, hostId);
    if (error) return error;
    const { form } = await pendingOf(row);
    if (!form) return failure('bu oturumda bekleyen soru yok');
    const built = buildFormAnswer(form, answers);
    if (built.error) return failure(built.error, built.details);
    const spoken = clip(built.lines.map((line) => line.value).join('; '), MAX_SPOKEN_ANSWER_CHARS);
    return {
      ok: true,
      action: {
        kind: 'answer_question',
        hostId: row.hostId,
        sessionId: row.id,
        ...(await writeRisk(row, built.lines.map((line) => (DECLINING_ANSWER.test(fold(line.value)) ? line.value : `${form.title ?? ''} ${line.title} ${line.description} ${line.value}`)).join(' '))),
        card: {
          title: `${row.hostLabel} · ${shortTitle(row)} sorusuna cevap`,
          detail: cardDetail([form.title, ...built.lines.map((line) => `${line.description || line.title}: ${line.value}`)].filter(Boolean).join('\n')),
        },
        confirm: maskSecrets(`${shortTitle(row)} oturumuna '${spoken}' diyorum.`),
        run: () => hosts.replyForm(row.hostId, row.id, form.id, built.answer),
      },
    };
  };

  const replyPermission = async ({ session, decision }, hostId) => {
    const { row, error } = await resolveSession(session, hostId);
    if (error) return error;
    const { permission } = await pendingOf(row);
    if (!permission) return failure('bu oturumda bekleyen izin yok');
    const approve = decision === 'approve';
    const described = describePermission(permission);
    return {
      ok: true,
      action: {
        kind: 'reply_permission',
        hostId: row.hostId,
        sessionId: row.id,
        irreversible: approve && classify({ tool: permission.action, input: permission.metadata?.input }).tier === 'irreversible',
        permission: approve ? { tool: permission.action, input: permission.metadata?.input } : undefined,
        card: { title: `${row.hostLabel} · ${shortTitle(row)}: izni ${approve ? 'ver' : 'reddet'}`, detail: cardDetail(`${described.tool}: ${permission.resources?.[0] ?? permission.message ?? ''}`) },
        confirm: `${shortTitle(row)} oturumunun iznini ${approve ? 'veriyorum' : 'reddediyorum'}.`,
        run: () => hosts.replyPermission(row.hostId, row.id, permission.id, approve ? 'once' : 'reject'),
      },
    };
  };

  const sendToSession = async ({ session, message }, hostId) => {
    const text = String(message ?? '').trim();
    if (!text) return failure('mesaj boş');
    if (text.length > MAX_SESSION_MESSAGE_CHARS) return failure('mesaj çok uzun');
    const { row: target, error } = await resolveSession(session, hostId);
    if (error) return error;
    // Workers belong to their main session; the user's input goes there, never into a worker.
    const row = mainSessionOf(target);
    if (!row) return failure('bu bir alt oturum ve ana oturumunu bulamadım; alt oturuma yazmam');
    if (isOwnSession(row.hostId, row.id)) return failure('Vega\'nın kendi oturumuna yazamam');
    const viaMain = row === target ? '' : `${shortTitle(target)} bir alt oturum; `;
    return {
      ok: true,
      action: {
        kind: 'send_to_session',
        hostId: row.hostId,
        sessionId: row.id,
        ...(await writeRisk(row, text)),
        card: { title: `${row.hostLabel} · ${shortTitle(row)} oturumuna mesaj`, detail: cardDetail(text) },
        confirm: `${viaMain}${shortTitle(row)} oturumuna yazıyorum.`,
        run: () => hosts.execute(row.hostId, 'session.send', { sessionId: row.id, prompt: text }),
      },
    };
  };

  const runScheduled = async ({ task }, hostId) => {
    const { row, error } = await resolveTask(task, hostId);
    if (error) return error;
    const name = row.task.name ?? row.task.id;
    return {
      ok: true,
      action: {
        kind: 'run_scheduled',
        hostId: row.hostId,
        ...(await taskRisk(row)),
        card: { title: `${hosts.labelOf(row.hostId)} · planlı görevi çalıştır`, detail: taskCardDetail(row) },
        confirm: `${name} görevini çalıştırıyorum.`,
        run: () => hosts.execute(row.hostId, 'schedule.run', { projectId: row.projectId, taskId: row.task.id }),
      },
    };
  };

  const toggleScheduled = async ({ task, enabled }, hostId) => {
    const wanted = enabled === true || fold(enabled) === 'true';
    const { row, error } = await resolveTask(task, hostId);
    if (error) return error;
    const name = row.task.name ?? row.task.id;
    if ((row.task.enabled === true) === wanted) return { ok: true, unchanged: true, enabled: wanted };
    return {
      ok: true,
      action: {
        kind: 'toggle_scheduled',
        hostId: row.hostId,
        ...(wanted ? await taskRisk(row) : irreversibleBy([])),
        card: { title: `${hosts.labelOf(row.hostId)} · planlı görevi ${wanted ? 'aç' : 'kapat'}`, detail: taskCardDetail(row) },
        confirm: `${name} görevini ${wanted ? 'açıyorum' : 'kapatıyorum'}.`,
        run: () => hosts.execute(row.hostId, 'schedule.toggle', { projectId: row.projectId, taskId: row.task.id, disabled: !wanted }),
      },
    };
  };

  const changeSetting = async ({ key, value }, hostId) => {
    const settings = (await readSettingsOf(hostId)) ?? {};
    const wanted = String(key ?? '').trim();
    const known = Object.keys(settings).filter((name) => !name.startsWith('_'));
    const matches = known.filter((name) => name === wanted || name.toLowerCase() === wanted.toLowerCase());
    const name = matches.length === 1 ? matches[0] : known.includes(wanted) ? wanted : null;
    if (!VOICE_SETTING.test(name ?? wanted)) return failure('bu ayarı sesle değiştirmem; ekrandan değiştir');
    if (!name) return failure('böyle bir ayar yok');
    const parsed = settingValue(settings[name], value);
    if (parsed.error) return failure(parsed.error);
    const shown = maskSecrets(clip(String(parsed.value), MAX_SPOKEN_ANSWER_CHARS));
    return {
      ok: true,
      action: {
        kind: 'change_setting',
        hostId,
        card: { title: `${hosts.labelOf(hostId)} · ayar değişikliği`, detail: cardDetail(`${name}: ${JSON.stringify(settings[name])} → ${JSON.stringify(parsed.value)}`) },
        confirm: `${name} ayarını ${shown} yapıyorum.`,
        run: async () => {
          const saved = await hosts.putSettings(hostId, { [name]: parsed.value });
          if (saved?.[name] !== parsed.value) throw new Error('ayar kaydedilmedi');
        },
      },
    };
  };

  const WRITES = {
    answer_question: answerQuestion,
    reply_permission: replyPermission,
    send_to_session: sendToSession,
    run_scheduled: runScheduled,
    toggle_scheduled: toggleScheduled,
    change_setting: changeSetting,
    switch_account: (args, hostId) => accounts.switchAccount(args, hostId),
  };
  // Settings belong to one server; the other tools look on every machine when none is named.
  const SINGLE_HOST = new Set(['read_settings', 'change_setting', 'switch_account']);

  const call = async (table, name, args, hostId) => {
    const target = hostId ?? (SINGLE_HOST.has(name) ? LOCAL_HOST_ID : null);
    if (target && !hosts.has(target)) return unknownHost();
    try {
      return await table[name](args ?? {}, target);
    } catch (error) {
      return failure(error.message);
    }
  };

  return {
    /** A read: answered now, masked. */
    read: (name, args, hostId) => call(READS, name, args, hostId),
    /** A write, checked and described but not run: `{ok:true, action}` for the broker's gate, or why not. */
    prepare: (name, args, hostId) => call(WRITES, name, args, hostId),
  };
}
