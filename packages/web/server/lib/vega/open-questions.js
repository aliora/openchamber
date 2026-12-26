// A question left overnight is no longer what the talk is about.
const MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function createOpenQuestions({ save, saved, publish, now = Date.now }) {
  const byChat = new Map();

  const current = (chatId) => {
    if (!byChat.has(chatId)) byChat.set(chatId, saved(chatId) ?? null);
    const asked = byChat.get(chatId);
    return asked && now() - asked.at < MAX_AGE_MS ? asked : null;
  };

  return {
    current,
    open(chatId, asked) {
      const question = { ...asked, at: now() };
      byChat.set(chatId, question);
      save(chatId, { ...question, open: true });
      publish();
    },
    withoutForm(chatId) {
      const { form, ...question } = current(chatId);
      byChat.set(chatId, question);
      save(chatId, { ...question, open: true });
    },
    close(chatId, id = current(chatId)?.id) {
      if (!id || current(chatId)?.id !== id) return;
      byChat.set(chatId, null);
      save(chatId, { id, open: false });
      publish();
    },
    clear() {
      byChat.clear();
      publish();
    },
  };
}
