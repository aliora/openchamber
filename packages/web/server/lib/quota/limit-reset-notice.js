import { normalizeNotificationLocale, notificationTexts, renderNotificationText } from '../notifications/template-locales.js';

/**
 * Tells the user once that an account was granted a limit reset. The server
 * keeps the record, so several open clients, a reload or a restart do not
 * repeat it.
 */
export const createLimitResetNotice = ({ fsPromises, filePath, readSettings, emitNotification }) => {
  let seen = null;
  let queue = Promise.resolve();

  const loadSeen = async () => {
    try {
      const stored = JSON.parse(await fsPromises.readFile(filePath, 'utf8'));
      return new Set(Array.isArray(stored?.seen) ? stored.seen : []);
    } catch (error) {
      if (error?.code !== 'ENOENT') console.warn('Limit reset notices could not be read:', error?.message);
      return new Set();
    }
  };

  const announce = async ({ account, limitReset }) => {
    seen ??= await loadSeen();
    const key = `${account.id}:${limitReset.grantId}`;
    if (seen.has(key)) return;

    const locale = normalizeNotificationLocale((await readSettings())?.locale);
    const texts = notificationTexts(locale);
    const accountName = account.id === 'default' ? 'Claude' : `Claude (${account.label})`;
    const body = limitReset.expiresAt === null
      ? renderNotificationText(texts.limitResetBody, { account: accountName })
      : renderNotificationText(texts.limitResetBodyUntil, {
        account: accountName,
        date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(limitReset.expiresAt),
      });
    // Usage is mostly read while the app is in front, where a notice stays silent unless asked not to.
    const { status } = await emitNotification({
      title: texts.limitResetTitle,
      body,
      tag: `limit-reset-${key}`,
      showWhenFocused: true,
    });
    // A rate-limited notice was not shown; the next usage read tries again.
    if (status !== 200) return;

    seen.add(key);
    await fsPromises.writeFile(filePath, JSON.stringify({ seen: [...seen] }), { mode: 0o600 });
  };

  /** Never rejects: a notice that fails must not fail the usage read behind it. */
  return (grant) => {
    queue = queue.then(() => announce(grant)).catch((error) => {
      console.warn('Limit reset notice failed:', error?.message);
    });
    return queue;
  };
};
