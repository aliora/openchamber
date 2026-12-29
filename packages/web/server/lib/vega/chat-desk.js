import { createWorkCards } from './work-cards.js';

const MAX_NOTICE_CHARS = 140;

/**
 * What the broker keeps apart for each chat, and what a client is told about all of them. Without `chats` there is
 * one conversation and everything is on the screen.
 */
export function createChatDesk({ chats, now, savedWork, publishCard, saveCard, publishChats, publishNotice, isWaiting, onWork = () => {} }) {
  const cards = new Map();
  let published = '';

  const isShown = () => !chats || chats.here === chats.activeId;
  /** The chat a job or a card was started in; one whose chat is gone, or older than chats, shows in the active one. */
  const chatIdOf = ({ chatId }) => chats && (chats.get(chatId)?.id ?? chats.activeId);

  const cardsOf = (chatId) => {
    if (!cards.has(chatId)) {
      cards.set(
        chatId,
        createWorkCards({
          now,
          saved: savedWork(chatId),
          publish: (card) => {
            if (!chats || chatId === chats.activeId) publishCard(card);
            onWork();
            publish();
          },
          save: (card) => saveCard(card, chatId),
        }),
      );
    }
    return cards.get(chatId);
  };

  const isRunning = (chatId) => cards.get(chatId)?.isOpen ?? false;

  const message = () => ({
    type: 'chats',
    activeId: chats.activeId,
    chats: chats.list().map(({ id, name, lastLine, usedAt, archived, empty }) => ({
      id,
      name,
      lastLine,
      usedAt,
      archived,
      empty,
      state: isWaiting(id) ? 'waiting' : isRunning(id) ? 'running' : 'idle',
    })),
  });

  /** Tells the clients about the chats when anything they show of them changed. */
  const publish = () => {
    if (!chats) return;
    const next = message();
    const text = JSON.stringify(next);
    if (text === published) return;
    published = text;
    publishChats(next);
  };

  return {
    isShown,
    chatIdOf,
    message,
    /** The work cards of the chat this work belongs to. */
    get cards() {
      return cardsOf(chats?.here);
    },
    cardsOf,
    /** The work cards of every chat that did something since the start. */
    allCards: () => [...cards.values()].flatMap((own) => own.list()),
    /** The ids of the work of every chat that a restart would cut off. */
    underWay: () => [...cards.values()].flatMap((own) => own.underWay()),
    /** Whether that chat's work goes on right now. */
    isRunning,
    run: (chatId, work) => (chats && chatId ? chats.run(chatId, work) : work()),
    outside: (work) => (chats ? chats.outside(work) : work()),
    publish,
    /** Something happened in a chat that is not on the screen. */
    notice(kind, text) {
      const chat = chats.get(chats.here);
      publish();
      publishNotice({ type: 'chat.notice', chatId: chat.id, name: chat.name, kind, text: String(text).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTICE_CHARS) });
    },
    /** One chat's jobs move that chat's cards. */
    syncJobs(jobs) {
      for (const [chatId, own] of Map.groupBy(jobs, chatIdOf)) {
        if (cards.has(chatId) || own.some(({ status }) => status === 'running' || status === 'waiting')) cardsOf(chatId).syncJobs(own);
      }
    },
    clear() {
      for (const own of cards.values()) own.clear();
      cards.clear();
    },
  };
}
