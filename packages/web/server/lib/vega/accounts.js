import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { failureDetail } from './errors.js';
import { words } from './turkish-words.js';

const ENGINES = ['claude', 'codex', 'antigravity'];
const ENGINE_LABELS = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const VEGA_ENGINE = 'claude';
const DEFAULT_ACCOUNT = 'default';
const DAY_MS = 86_400_000;
const STILL_ANSWERING = /still answering/i;
const WEEKDAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const choiceSchema = z.record(z.string(), z.string());

export const ACCOUNT_READ_TOOLS = [
  {
    name: 'list_accounts',
    description:
      'Claude, Codex ve Antigravity hesaplarını makine makine listeler: 5 saatlik ve haftalık kalan kota yüzdesi, ne zaman yenileneceği, Vega\'nın hangi hesabı kullandığı. "Kotam ne durumda", "hangi hesapta kota var" gibi sorularda çağır.',
    parameters: { type: 'OBJECT', properties: { host: { type: 'STRING', description: 'Makine adı; boşsa tüm makineler.' } } },
  },
];

export const ACCOUNT_WRITE_TOOLS = [
  {
    name: 'switch_account',
    description:
      'Vega\'nın Claude oturumlarını (yönetici, beyin, okuyucu, Vega\'nın işleri ve bundan sonra açtıkları) başka bir Claude hesabına geçirir. Yalnız kullanıcı açıkça isteyince ya da kota önerisine evet deyince çağır.',
    parameters: {
      type: 'OBJECT',
      properties: {
        account: { type: 'STRING', description: 'Hesabın adı (list_accounts sonucundaki label) ya da id.' },
        host: { type: 'STRING', description: 'Makine adı; boşsa bu makine.' },
      },
      required: ['account'],
    },
  },
];

const pad = (value) => String(value).padStart(2, '0');

/** Within a day "02:50", later "Cumartesi 17:00", in the server's local time. */
export function formatReset(resetAt, now) {
  if (!resetAt) return null;
  const date = new Date(resetAt);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return resetAt - now < DAY_MS ? time : `${WEEKDAYS[date.getDay()]} ${time}`;
}

/** Which account Vega's Claude sessions use on each host, kept across restarts. */
export function createAccountChoice(file) {
  let choice = {};
  try {
    const parsed = choiceSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (parsed.success) choice = parsed.data;
  } catch {
    choice = {};
  }
  return {
    get: (hostId) => choice[hostId] ?? DEFAULT_ACCOUNT,
    set(hostId, accountId) {
      choice = { ...choice, [hostId]: accountId };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(choice)}\n`, { mode: 0o600 });
    },
  };
}

const windowOf = (usage, key, now) => {
  const entry = usage?.windows?.[key];
  if (!entry) return null;
  return { left_percent: entry.remainingPercent ?? null, resets: formatReset(entry.resetAt, now) };
};

const hasRoom = (account) => [account.five_hour, account.weekly].every((window) => !window || (window.left_percent ?? 0) > 0);

/**
 * Accounts and quota on every host, the account switch for Vega's own sessions, and the account to offer when Vega's
 * current one runs out. `vegaSessions(hostId)` lists the ids of Vega's own Claude sessions on that host.
 */
export function createAccountTools({ hosts, choice, vegaSessions, now = Date.now }) {
  const accountsOn = async (host, engine) => {
    const listed = await hosts.getJson(host.id, `/api/engines/${engine}/accounts`).catch(() => null);
    if (!listed?.supported) return [];
    return Promise.all(
      (listed.data ?? []).map(async (account) => {
        const quota = await hosts.getJson(host.id, `/api/quota/${engine}?accountId=${encodeURIComponent(account.id)}`).catch((error) => ({ ok: false, error: error.message }));
        const current = now();
        return {
          host: host.label,
          host_id: host.id,
          engine: ENGINE_LABELS[engine],
          id: account.id,
          label: account.label,
          host_default: Boolean(account.isDefault),
          vega_uses: engine === VEGA_ENGINE && choice.get(host.id) === account.id,
          plan: quota?.planLabel ?? null,
          five_hour: windowOf(quota?.usage, '5h', current),
          weekly: windowOf(quota?.usage, '7d', current),
          note: quota?.ok === false ? 'kota okunamadı' : null,
        };
      }),
    );
  };

  const signedIn = (hostId, accountId) => hosts
    .getJson(hostId, `/api/engines/${VEGA_ENGINE}/accounts/${encodeURIComponent(accountId)}/auth/status`)
    .then((status) => status?.loggedIn === true, () => false);

  const listOn = async (host) => (await Promise.all(ENGINES.map((engine) => accountsOn(host, engine)))).flat();

  const targets = (hostId) => hosts.list().filter((host) => !hostId || host.id === hostId);

  const listAccounts = async (_args, hostId) => {
    const accounts = (await Promise.all(targets(hostId).map(listOn))).flat();
    return { ok: true, accounts };
  };

  const switchAccount = async ({ account }, hostId) => {
    const host = targets(hostId)[0];
    const claude = await accountsOn(host, VEGA_ENGINE);
    const wanted = String(account ?? '').trim();
    const wantedWords = words(wanted);
    const matches = claude.filter((entry) => entry.id === wanted || (wantedWords.length > 0 && wantedWords.every((word) => words(entry.label).includes(word))));
    if (matches.length !== 1) {
      return { ok: false, reason: matches.length ? 'birden çok hesap uyuyor' : 'böyle bir Claude hesabı yok', accounts: claude.map((entry) => entry.label) };
    }
    const [target] = matches;
    if (target.vega_uses) return { ok: false, reason: `Vega zaten ${target.label} hesabında` };
    const signedOut = `${target.label} hesabına giriş yapılmamış; önce ekrandan giriş yap`;
    if (!(await signedIn(host.id, target.id))) return { ok: false, reason: signedOut };
    return {
      ok: true,
      action: {
        kind: 'switch_account',
        hostId: host.id,
        irreversible: false,
        card: { title: `${host.label} · Vega'yı ${target.label} hesabına geçir`, detail: 'Yönetici, beyin, okuyucu, Vega\'nın işleri ve bundan sonra açtıkları' },
        confirm: `Vega'yı ${target.label} hesabına geçiriyorum.`,
        run: async () => {
          // Checked again: a sign-out between the card and its approval would lock every new Vega session on it.
          if (!(await signedIn(host.id, target.id))) throw new Error(signedOut);
          choice.set(host.id, target.id);
          const results = await Promise.allSettled(vegaSessions(host.id).map((sessionId) => hosts.setSessionAccount(host.id, sessionId, target.id)));
          const errors = results.filter((result) => result.status === 'rejected').map((result) => String(result.reason?.message ?? result.reason));
          const busy = errors.filter((message) => STILL_ANSWERING.test(message)).length;
          const failed = errors.filter((message) => !STILL_ANSWERING.test(message));
          const lines = [
            busy ? `${busy} oturum şu an çalıştığı için eski hesapta bitecek.` : null,
            failed.length ? `${failed.length} oturum geçirilemedi: ${failureDetail(failed[0])}.` : null,
          ].filter(Boolean);
          return { line: lines.join(' ') || null };
        },
      },
    };
  };

  /** Another Claude account on the host with room in both windows, the fullest first; null when there is none. */
  const alternative = async (hostId) => {
    const host = targets(hostId)[0];
    if (!host) return null;
    const candidates = (await accountsOn(host, VEGA_ENGINE)).filter((entry) => !entry.vega_uses && entry.note === null && hasRoom(entry));
    candidates.sort((a, b) => (b.five_hour?.left_percent ?? 0) - (a.five_hour?.left_percent ?? 0));
    return candidates[0] ?? null;
  };

  return { listAccounts, switchAccount, alternative };
}
