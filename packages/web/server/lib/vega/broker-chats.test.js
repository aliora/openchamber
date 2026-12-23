import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBrain } from './brain.js';
import { createBroker } from './broker.js';
import { createChats } from './chats.js';
import { createConversationLog } from './conversation-log.js';
import { createJobStore } from './jobs.js';
import { ACK_LINES } from './spoken-reply.js';

const isTalk = ({ text }) => !ACK_LINES.includes(text);

class Client extends EventEmitter {
  readyState = 1;
  messages = [];

  send(data) {
    if (!Buffer.isBuffer(data)) this.messages.push(JSON.parse(data));
  }

  say(message) {
    this.emit('message', Buffer.from(JSON.stringify(message)), false);
  }

  of(type) {
    return this.messages.filter((message) => message.type === type);
  }

  last(type) {
    return this.of(type).at(-1);
  }

  /** What the screen shows: the last history and the finished lines after it. */
  screen() {
    const from = this.messages.findLastIndex(({ type }) => type === 'history');
    const lines = new Map((this.messages[from]?.lines ?? []).filter(isTalk).map((line) => [line.id, line.text]));
    for (const message of this.messages.slice(from + 1)) {
      if (message.type === 'transcript' && message.final && isTalk(message)) lines.set(message.id, message.text);
      if (message.type === 'transcript.remove') lines.delete(message.id);
    }
    return [...lines.values()];
  }
}

class Voice extends EventEmitter {
  spoken = [];
  stopped = 0;

  async connect() {}
  sendAudio() {}
  sendText() {}
  close() {}
  stopSpeaking() {
    this.stopped += 1;
  }
  speak(text) {
    this.spoken.push(text);
    setImmediate(() => {
      this.emit('outputTranscript', { text });
      this.emit('audio', Buffer.alloc(2));
      this.emit('turnComplete');
    });
  }
}

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const silent = { info() {}, warn() {} };

const setup = async ({ dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-broker-chats-')), capabilities = ['work', 'confirm', 'chats'] } = {}) => {
  const voice = new Voice();
  let hub;
  const sent = [];
  const gone = new Set();
  const replies = new Map();
  const sessions = { count: Number(fs.existsSync(path.join(dir, 'sessions')) && fs.readFileSync(path.join(dir, 'sessions'), 'utf8')) };
  const hosts = {
    list: () => [{ id: 'local', label: 'Mac', online: true }],
    labelOf: () => 'Mac',
    execute: vi.fn(async (_host, action, args) => {
      if (action === 'session.send') {
        if (gone.has(args.sessionId)) throw new Error('Session not found');
        sent.push(args);
      }
      return { messages: replies.has(args?.sessionId) ? [{ text: replies.get(args.sessionId) }] : [], projects: [] };
    }),
    createBrainSession: vi.fn(async () => {
      sessions.count += 1;
      fs.writeFileSync(path.join(dir, 'sessions'), String(sessions.count));
      return { sessionId: `ses_${sessions.count}` };
    }),
    getJson: vi.fn(async (_host, route) => {
      if ([...gone].some((id) => route.endsWith(`/${id}`))) throw new Error('Session not found');
      return { sessions: [] };
    }),
    replyPermission: vi.fn(async () => {}),
    interruptSession: vi.fn(async () => {}),
    subscribe: (_host, listener) => {
      hub = listener;
      return () => {};
    },
  };
  const chats = createChats({
    dir: path.join(dir, 'chats'),
    legacyDir: path.join(dir, 'conversations'),
    log: createConversationLog({ dir: path.join(dir, 'conversations'), logger: silent }),
    logger: silent,
  });
  const brain = createBrain({
    hosts,
    homeFor: async () => null,
    accountFor: async () => ({}),
    directory: dir,
    permissionModeFor: () => ({}),
    onOpened: chats.setBrain,
  });
  const jobs = createJobStore({ persistPath: path.join(dir, 'jobs.json') });
  const broker = createBroker({
    chats,
    createGemini: () => {
      throw new Error('not used');
    },
    createFallback: () => voice,
    brain,
    speechOut: { warm: async () => {} },
    jobs,
    hosts,
    manager: { summarize: async () => '', rememberConversation: async () => ({}) },
    settings: () => ({ silenceTimeoutSec: 90, voiceApprovable: [], criticalPatterns: [] }),
    getApiKey: () => null,
    honestyLogPath: path.join(dir, 'honesty.log'),
    auditLogPath: path.join(dir, 'audit.jsonl'),
    phoneQueueFile: path.join(dir, 'phone-queue.json'),
    logger: silent,
  });
  let stopped = false;
  const stop = async () => {
    if (!stopped) await broker.stop();
    stopped = true;
  };
  cleanups.push(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const connect = (id = 'phone', has = capabilities) => {
    const client = new Client();
    broker.attachClient(client);
    client.say({ type: 'hello', clientId: id, platform: 'ios', capabilities: has });
    return client;
  };
  const client = connect();
  const ask = async (text) => {
    const before = sent.length;
    client.say({ type: 'text', text });
    await vi.waitFor(() => expect(sent.length).toBe(before + 1));
    return sent.at(-1);
  };
  const event = (type, sessionID, data = {}) => hub({ type, data: { sessionID, ...data } });
  const reply = (sessionID, text) => {
    event('session.execution.started', sessionID);
    replies.set(sessionID, text);
    event('session.execution.succeeded', sessionID);
  };
  const move = async (type, fields = {}) => {
    const before = client.of('history').length;
    client.say({ type, ...fields });
    await vi.waitFor(() => expect(client.of('history').length).toBe(before + 1));
  };
  return { dir, broker, chats, brain, jobs, client, connect, voice, sent, gone, ask, event, reply, move, stop };
};

describe('chats', () => {
  it('starts a new brain session in a new chat and tells it nothing of the one before', async () => {
    const { ask, reply, move, client, chats } = await setup();
    expect((await ask('Kedimin adı Pamuk')).sessionId).toBe('ses_1');
    reply('ses_1', 'Tamam, Pamuk.');
    await vi.waitFor(() => expect(client.screen()).toEqual(['Kedimin adı Pamuk', 'Tamam, Pamuk.']));
    const first = chats.activeId;

    await move('chat.new');
    expect(client.screen()).toEqual([]);
    const told = client.messages.slice(0, client.messages.indexOf(client.last('history')));
    expect(told.findLast(({ type }) => type === 'chats').activeId).toBe(chats.activeId);
    const asked = await ask('Kedimin adı ne?');
    expect(asked.sessionId).toBe('ses_2');
    expect(asked.prompt).not.toContain('Pamuk');

    await move('chat.open', { id: first });
    expect(client.screen()).toEqual(['Kedimin adı Pamuk', 'Tamam, Pamuk.']);
    expect((await ask('Peki kedimin adı ne?')).sessionId).toBe('ses_1');
  });

  it('keeps the text above the line of a reset and gives none of it to the new session', async () => {
    const { ask, reply, move, client, chats } = await setup();
    await ask('Kedimin adı Pamuk');
    reply('ses_1', 'Tamam, Pamuk.');
    await vi.waitFor(() => expect(client.screen()).toHaveLength(2));
    const chat = chats.activeId;
    await move('chat.reset');
    expect(chats.activeId).toBe(chat);
    expect(client.last('history').lines.at(-1)).toMatchObject({ mark: 'reset', text: 'Bağlam sıfırlandı' });
    expect(client.screen()).toHaveLength(3);
    const asked = await ask('Kedimin adı ne?');
    expect(asked.sessionId).toBe('ses_2');
    expect(asked.prompt).not.toContain('Pamuk');
  });

  it('writes a result into the chat that asked for it, with a notice in the other', async () => {
    const { ask, reply, event, move, client, chats, connect } = await setup();
    const web = connect('web', ['work']);
    await ask('Diski ölç');
    const first = chats.activeId;
    event('session.execution.started', 'ses_1');
    await move('chat.new');
    const stateOf = (id) => client.last('chats').chats.find((chat) => chat.id === id).state;
    expect(stateOf(first)).toBe('running');

    reply('ses_1', 'Diskte iki yüz gigabayt boş.');
    await vi.waitFor(() => expect(client.last('chat.notice')).toMatchObject({ chatId: first, name: 'Diski ölç', kind: 'result', text: 'Diskte iki yüz gigabayt boş.' }));
    expect(client.screen()).toEqual([]);
    expect(web.of('chat.notice')).toEqual([]);
    expect(web.of('chats')).toEqual([]);
    await vi.waitFor(() => expect(stateOf(first)).toBe('idle'));

    await move('chat.open', { id: first });
    expect(client.screen()).toEqual(['Diski ölç', 'Diskte iki yüz gigabayt boş.']);
  });

  it('shows a permission only in the chat that asked, and anywhere in an app without chats', async () => {
    const { ask, event, move, client, chats, connect } = await setup();
    const web = connect('web', ['work']);
    await ask('Diski temizle');
    const first = chats.activeId;
    event('session.execution.started', 'ses_1');
    await move('chat.new');
    event('permission.asked', 'ses_1', { id: 'per_1', permission: 'bash', action: 'bash', patterns: ['rm -rf /tmp/x'], resources: ['rm -rf /tmp/x'], metadata: { guard: true, input: { command: 'rm -rf /tmp/x' } } });
    await vi.waitFor(() => expect(web.last('pending').item).not.toBeNull());
    expect(client.last('pending').item).toBeNull();
    expect(client.last('chat.notice')).toMatchObject({ chatId: first, kind: 'approval' });
    expect(client.last('chats').chats.find((chat) => chat.id === first).state).toBe('waiting');
    await move('chat.open', { id: first });
    await vi.waitFor(() => expect(client.last('pending').item).not.toBeNull());
  });

  it('comes back after a restart with its chats and their brain sessions', async () => {
    const before = await setup();
    await before.ask('Kedimin adı Pamuk');
    before.reply('ses_1', 'Tamam.');
    await vi.waitFor(() => expect(before.client.screen()).toHaveLength(2));
    await before.stop();
    const { client, ask } = await setup({ dir: before.dir });
    expect(client.screen()).toEqual(['Kedimin adı Pamuk', 'Tamam.']);
    const asked = await ask('Kedimin adı ne?');
    expect(asked.sessionId).toBe('ses_1');
  });

  it('gives only its own talk to a new session when the old one is gone', async () => {
    const before = await setup();
    const { ask, reply, move, client, chats } = before;
    await ask('Kedimin adı Pamuk');
    reply('ses_1', 'Tamam.');
    await vi.waitFor(() => expect(client.screen()).toHaveLength(2));
    const first = chats.activeId;
    await move('chat.new');
    await ask('Arabamın rengi mavi');
    await move('chat.open', { id: first });
    await before.stop();
    const after = await setup({ dir: before.dir });
    after.gone.add('ses_1');
    const asked = await after.ask('Kedimin adı ne?');
    expect(asked.sessionId).toBe('ses_3');
    expect(asked.prompt).toContain('Pamuk');
    expect(asked.prompt).not.toContain('mavi');
  });

  it('obeys a typed or spoken command without writing it, and not a sentence that only tells', async () => {
    const { ask, client, chats, sent } = await setup();
    await ask('Dün yeni sohbet açtım');
    const first = chats.activeId;
    client.say({ type: 'text', text: 'Yeni sohbet aç.' });
    await vi.waitFor(() => expect(chats.activeId).not.toBe(first));
    expect(client.screen()).toEqual([]);
    await ask('Hava nasıl');
    client.say({ type: 'text', text: 'önceki sohbete dön' });
    await vi.waitFor(() => expect(chats.activeId).toBe(first));
    client.say({ type: 'text', text: 'Yokböyle sohbetine geç' });
    await vi.waitFor(() => expect(client.screen().at(-1)).toContain('tek bir sohbet bulamadım'));
    expect(sent).toHaveLength(2);
  });

  it('keeps the call when a chat is changed, and leaves no trace of the spoken command', async () => {
    const { client, voice, chats, sent } = await setup();
    client.say({ type: 'wake' });
    await vi.waitFor(() => expect(client.last('state').state).toBe('listening'));
    const hear = (text) => {
      voice.emit('inputTranscript', { text });
      voice.emit('heard', { text });
      voice.emit('turnComplete');
    };
    hear('Pamuk nerede');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const first = chats.activeId;
    hear('Yeni sohbet aç');
    await vi.waitFor(() => expect(voice.spoken).toContain('Yeni sohbet açtım.'), { timeout: 4000 });
    expect(chats.activeId).not.toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.screen()).toEqual([]);
    expect(chats.log.readHistory({ chatId: first }).lines.map(({ text }) => text)).not.toContain('Yeni sohbet aç');
    const states = client.of('state').map(({ state }) => state);
    expect(states.slice(states.indexOf('listening'))).not.toContain('asleep');
    hear('Bugün hava nasıl');
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].sessionId).toBe('ses_2');
  });

  it('works for an app without chats with the active one', async () => {
    const { client, ask, reply, chats } = await setup({ capabilities: ['work'] });
    await ask('Merhaba');
    reply('ses_1', 'Merhaba Polat.');
    await vi.waitFor(() => expect(client.screen()).toEqual(['Merhaba', 'Merhaba Polat.']));
    expect(client.of('chats')).toEqual([]);
    expect(chats.list()).toHaveLength(1);
  });
});
