import { describe, expect, it } from 'vitest';

import { chatCommand, chatToOpen } from './chat-commands.js';

describe('chatCommand', () => {
  it.each([
    ['Yeni sohbet aç.', { move: 'new' }],
    ['Vega, yeni bir sohbet açar mısın?', { move: 'new' }],
    ['Bağlamı sıfırla', { move: 'reset' }],
    ['Önceki sohbete dön!', { move: 'open', name: null }],
    ['Dash Peak sohbetine geç', { move: 'open', name: 'dash peak' }],
  ])('reads %s', (sentence, command) => expect(chatCommand(sentence)).toEqual(command));

  it.each(['Dün yeni sohbet açtım', 'Yeni sohbet açınca ne oluyor', 'Bağlamı sıfırladım mı', 'Önceki sohbette ne dedim', 'Yeni sohbet aç dedim ama açmadı'])('leaves %s alone', (sentence) =>
    expect(chatCommand(sentence)).toBeNull());
});

describe('chatToOpen', () => {
  const chats = [
    { id: 'a', name: 'Disk temizliği' },
    { id: 'b', name: 'Yeni sohbet', empty: true },
    { id: 'c', name: 'Dash Peak boss', archived: true },
    { id: 'd', name: 'Disk' },
    { id: 'e', name: 'Dash Peak müzik' },
  ];

  it('finds the exact name first, else the only one that has the words', () => {
    expect(chatToOpen({ name: 'disk' }, chats, 'a').id).toBe('d');
    expect(chatToOpen({ name: 'müzik' }, chats, 'a').id).toBe('e');
    expect(chatToOpen({ name: 'dash peak' }, chats, 'a')).toBeNull();
  });

  it('goes back to the last one used that has any talk', () => {
    expect(chatToOpen({ name: null }, chats, 'a').id).toBe('d');
  });
});
