const plain = (text) => text.toLocaleLowerCase('tr').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Only a sentence that is nothing but the command; "dün yeni sohbet açtım" is something the user tells.
const COMMANDS = [
  [/^(?:vega )?(?:bana )?yeni (?:bir )?sohbet (?:aç|açar mısın|açalım|başlat|başlatır mısın|başlatalım)$/, () => ({ move: 'new' })],
  [/^(?:vega )?yeni (?:bir )?sohbete (?:geç|geçelim|başla|başlayalım)$/, () => ({ move: 'new' })],
  [/^(?:vega )?(?:bu sohbetin )?bağlamı? (?:sıfırla|sıfırlar mısın|sıfırlayalım|temizle)$/, () => ({ move: 'reset' })],
  [/^(?:vega )?(?:bir )?önceki sohbete (?:dön|döner misin|dönelim|geç|geçelim)$/, () => ({ move: 'open', name: null })],
  [/^(?:vega )?(.+) sohbetine (?:dön|döner misin|dönelim|geç|geçer misin|geçelim)$/, ([, name]) => ({ move: 'open', name })],
];

/** The chat move a spoken sentence asks for: `{ move: 'new' | 'reset' | 'open', name? }`, or null. */
export const chatCommand = (sentence) => {
  const words = plain(sentence);
  for (const [pattern, read] of COMMANDS) {
    const match = words.match(pattern);
    if (match) return read(match);
  }
  return null;
};

/** The chat meant: by its name, else the one used before the active one. Null when none, or more than one, fits. */
export const chatToOpen = ({ name }, chats, activeId) => {
  if (!name) return chats.find((chat) => chat.id !== activeId && !chat.archived && !chat.empty) ?? null;
  const same = chats.filter((chat) => plain(chat.name) === name);
  const fitting = same.length > 0 ? same : chats.filter((chat) => ` ${plain(chat.name)} `.includes(` ${name} `));
  return fitting.length === 1 ? fitting[0] : null;
};
