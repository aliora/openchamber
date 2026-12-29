import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBrain } from './brain.js';
import { createBroker } from './broker.js';
import { createChats } from './chats.js';
import { createConversationLog } from './conversation-log.js';
import { createFallbackVoiceSession } from './fallback-voice.js';
import { createJobStore } from './jobs.js';
import { OWN_WORK_PHRASES } from './narrator-phrases.js';
import { createSpeechOut } from './speech-out.js';
import { ACK_LINES } from './spoken-reply.js';
import { VoiceServiceError } from './voice-service.js';
import { createVoiceStages } from './voice-stages.js';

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

const APP = ['utterance', 'work', 'media', 'nap', 'confirm', 'phone', 'chats'];
/** What build 4 of the app told about itself. */
const OLD_APP = ['utterance', 'work'];

/** A fast model that leaves everything to the brain. */
const handingTalker = () => ({
  sessionId: 'ses_t',
  warm: async () => {},
  cancel: async () => {},
  forget: async () => {},
  onEvent() {},
  say: async ({ text }) => ({ status: 'done', text: '', handoff: text }),
});

const setup = async ({ createVoice, talker, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-broker-chats-')), capabilities = ['work', 'confirm', 'chats'] } = {}) => {
  const voice = createVoice?.() ?? new Voice();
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
    talker,
    speechOut: { warm: async () => {} },
    jobs,
    hosts,
    manager: { summarize: async () => '', rememberConversation: async () => ({}) },
    settings: () => ({ silenceTimeoutSec: 90, voiceApprovable: [], criticalPatterns: [], hostLogos: {}, hostLabels: {} }),
    getApiKey: () => null,
    honestyLogPath: path.join(dir, 'honesty.log'),
    auditLogPath: path.join(dir, 'audit.jsonl'),
    napPath: path.join(dir, 'nap.json'),
    phoneQueueFile: path.join(dir, 'phone-queue.json'),
    logger: silent,
    now: () => Date.now(),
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
    client.say({ type: 'hello', clientId: id, platform: 'ios', device: 'iPhone 17', capabilities: has });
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
  const askPermission = (sessionID, id) =>
    event('permission.asked', sessionID, { id, action: 'mcp__mail__send_message', metadata: { guard: 'send-outside', input: { to: 'a@example.com', subject: 'Rapor' } } });
  const nap = async (on) => {
    client.say({ type: 'nap', on });
    await vi.waitFor(() => expect(Boolean(client.last('state').nap)).toBe(on));
  };
  const call = async () => {
    client.say({ type: 'wake' });
    await vi.waitFor(() => expect(client.last('state').state).toBe('listening'));
  };
  const saved = (chatId) => chats.log.readHistory({ chatId }).lines.map(({ text }) => text);
  return { askPermission, nap, call, saved, hosts, dir, broker, chats, brain, jobs, client, connect, voice, sent, gone, ask, event, reply, move, stop };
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
    reply('ses_1', 'Merhaba Deniz.');
    await vi.waitFor(() => expect(client.screen()).toEqual(['Merhaba', 'Merhaba Deniz.']));
    expect(client.of('chats')).toEqual([]);
    expect(chats.list()).toHaveLength(1);
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe('chats and the nap', () => {
  it('changes the chat by touch without waking, and tells the outcome in the chat on the screen', async () => {
    const { ask, call, nap, move, reply, event, client, chats, voice, saved } = await setup({ capabilities: APP });
    await call();
    await ask('Diski ölç');
    event('session.execution.started', 'ses_1');
    const first = chats.activeId;
    await nap(true);
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toMatch(/^Tamam, uyuyorum\./));
    await settle();
    const said = voice.spoken.length;
    await move('chat.new');
    const second = chats.activeId;
    expect(second).not.toBe(first);
    expect(client.last('state').nap).not.toBeNull();
    reply('ses_1', 'Diskte iki yüz gigabayt boş.');
    // As awake: a chat that is not on the screen is not read out, a notice tells of it.
    await vi.waitFor(() => expect(client.last('chat.notice')).toMatchObject({ chatId: first, kind: 'result' }));
    await settle();
    expect(voice.spoken).toHaveLength(said);

    await nap(false);
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe('Diski ölç işi bitti.'));
    await vi.waitFor(() => expect(saved(second)).toEqual(['Diski ölç işi bitti.']));
    expect(voice.spoken).toHaveLength(said + 1);
    expect(saved(first)).toContain('Diskte iki yüz gigabayt boş.');
    expect(saved(first)).not.toContain('Diski ölç işi bitti.');
    expect(client.screen()).toEqual(['Diski ölç işi bitti.']);
  });

  it('keeps a chat command said or written during a nap from doing anything', async () => {
    const { ask, call, nap, client, chats, sent } = await setup({ capabilities: APP });
    await call();
    await ask('Merhaba');
    const first = chats.activeId;
    await nap(true);
    client.say({ type: 'text', text: 'Yeni sohbet aç' });
    client.say({ type: 'utterance', id: 'u1', text: 'Yeni sohbet aç', final: true });
    await settle();
    expect(chats.activeId).toBe(first);
    expect(client.of('transcript').filter(({ text }) => text === 'Yeni sohbet aç')).toMatchObject([{ napping: true }]);
    await nap(false);
    await settle();
    expect(chats.activeId).toBe(first);
    expect(sent).toHaveLength(1);
  });

  it('keeps what was written during a nap from a new brain session', async () => {
    const before = await setup({ capabilities: APP });
    await before.ask('Kedimin adı Pamuk');
    before.reply('ses_1', 'Tamam.');
    await vi.waitFor(() => expect(before.client.screen()).toHaveLength(2));
    await before.nap(true);
    before.client.say({ type: 'text', text: 'Bana gizli bir liste yaz' });
    await vi.waitFor(() => expect(before.client.screen()).toContain('Bana gizli bir liste yaz'));
    await before.nap(false);
    await before.stop();
    const after = await setup({ dir: before.dir, capabilities: APP });
    after.gone.add('ses_1');
    const asked = await after.ask('Kedimin adı ne?');
    expect(asked.prompt).toContain('Pamuk');
    expect(asked.prompt).not.toContain('gizli bir liste');
  });

  it('comes back from a restart with the nap and tells work of another chat that was cut off', async () => {
    const before = await setup({ capabilities: APP });
    await before.call();
    await before.ask('Diski ölç');
    before.event('session.execution.started', 'ses_1');
    await before.move('chat.new');
    await before.nap(true);
    await before.stop();
    const after = await setup({ dir: before.dir, capabilities: APP });
    expect(after.client.last('state').nap).not.toBeNull();
    await after.nap(false);
    await vi.waitFor(() => expect(after.voice.spoken.at(-1)).toBe('Diski ölç işi yarıda kaldı.'), { timeout: 4000 });
  });

  it('does not count old records and answered work as cut off by a restart', async () => {
    const before = await setup({ capabilities: APP });
    await before.call();
    await before.ask('Durum ne');
    before.event('session.execution.started', 'ses_1');
    await before.ask('Detay ver');
    before.event('session.execution.succeeded', 'ses_1');
    // Left open on disk by an earlier version.
    const chatFile = path.join(before.dir, 'chats', `${before.chats.activeId}.jsonl`);
    fs.appendFileSync(chatFile, `${JSON.stringify({ at: new Date().toISOString(), type: 'work', card: { id: 'work-old', title: 'Eski iş', status: 'queued', startedAt: 1, steps: [] } })}\n`);
    await before.nap(true);
    await before.stop();
    const after = await setup({ dir: before.dir, capabilities: APP });
    await after.nap(false);
    await vi.waitFor(() => expect(after.voice.spoken.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(after.voice.spoken.join(' ')).not.toContain('yarıda');
  });

  it('keeps an open approval card through a chat change and a nap, in its own chat', async () => {
    const { ask, call, nap, move, event, askPermission, client, chats, voice, hosts } = await setup({ capabilities: APP });
    await call();
    await ask('Raporu gönder');
    event('session.execution.started', 'ses_1');
    const first = chats.activeId;
    askPermission('ses_1', 'per_1');
    await vi.waitFor(() => expect(client.last('pending').item?.id).toBe('per_1'));
    await move('chat.new');
    expect(client.last('pending').item).toBeNull();
    await nap(true);
    client.say({ type: 'text', text: 'evet' });
    await settle();
    await nap(false);
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toContain('ir işlem onayını bekliyor'));
    // A yes in this chat is no answer to the card of the other.
    client.say({ type: 'text', text: 'evet' });
    await settle();
    expect(hosts.replyPermission).not.toHaveBeenCalled();
    expect(client.last('pending').item).toBeNull();
    await move('chat.open', { id: first });
    expect(client.last('pending').item?.id).toBe('per_1');
    client.say({ type: 'approve', jobId: 'vega', itemId: 'per_1', decision: 'approve' });
    await vi.waitFor(() => expect(hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_1', 'per_1', 'once'));
    expect(hosts.replyPermission).toHaveBeenCalledOnce();
  });

  it('shows a card that comes from another chat during a nap without a word', async () => {
    const { ask, call, nap, move, event, askPermission, client, chats, voice } = await setup({ capabilities: APP });
    await call();
    await ask('Raporu gönder');
    event('session.execution.started', 'ses_1');
    const first = chats.activeId;
    await move('chat.new');
    await nap(true);
    await settle();
    const said = voice.spoken.length;
    askPermission('ses_1', 'per_1');
    await vi.waitFor(() => expect(client.last('chat.notice')).toMatchObject({ chatId: first, kind: 'approval' }));
    await settle();
    expect(voice.spoken).toHaveLength(said);
    expect(client.last('pending').item).toBeNull();
    expect(client.last('chats').chats.find(({ id }) => id === first).state).toBe('waiting');
  });
});

describe('work of a chat that is not on the screen', () => {
  it('says neither its waiting line, its result nor its approval card aloud', async () => {
    const { ask, call, move, event, reply, askPermission, client, voice } = await setup({ capabilities: APP });
    await call();
    await ask('Raporu gönder');
    event('session.execution.started', 'ses_1');
    await move('chat.new');
    await settle();
    const said = voice.spoken.length;
    askPermission('ses_1', 'per_1');
    // Longer than Vega stays silent before it says that it is still at it.
    await new Promise((resolve) => setTimeout(resolve, 4500));
    reply('ses_1', 'Rapor gitti.');
    await vi.waitFor(() => expect(client.last('chat.notice')).toMatchObject({ kind: 'result', text: 'Rapor gitti.' }));
    await settle();
    expect(voice.spoken).toHaveLength(said);
    expect(client.screen()).toEqual([]);
  }, 10_000);

  it('promises the result once, when the user is back in its chat', async () => {
    const { ask, call, move, event, voice, chats } = await setup({ capabilities: APP, talker: handingTalker() });
    await call();
    const first = chats.activeId;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await ask('Raporu gönder');
      event('session.execution.started', 'ses_1');
      event('session.tool.input.started', 'ses_1', { id: 't1', name: 'Bash' });
      event('session.tool.called', 'ses_1', { id: 't1', input: { command: './yedek.sh' } });
      await vi.advanceTimersByTimeAsync(5000);
      await move('chat.new');
      const said = voice.spoken.length;
      await vi.advanceTimersByTimeAsync(80_000);
      expect(voice.spoken).toHaveLength(said);
      await move('chat.open', { id: first });
      await vi.advanceTimersByTimeAsync(65_000);
      expect(voice.spoken.slice(said)).toEqual([expect.toSatisfy((text) => OWN_WORK_PHRASES.long.includes(text))]);
      await move('chat.new');
      await vi.advanceTimersByTimeAsync(5000);
      await move('chat.open', { id: first });
      await vi.advanceTimersByTimeAsync(200_000);
      expect(voice.spoken).toHaveLength(said + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the answer of the phone into the chat that asked for it', async () => {
    const { ask, move, event, broker, client, chats } = await setup({ capabilities: APP });
    await ask('Süt almayı hatırlat');
    event('session.execution.started', 'ses_1');
    const first = chats.activeId;
    const work = broker.phone.execute('reminders.add', { title: 'Süt', requested: true }, { callId: 'c1', sessionId: 'ses_1' });
    await vi.waitFor(() => expect(client.of('phone.call')).toHaveLength(1));
    await move('chat.new');
    client.say({ type: 'phone.result', id: 'c1', ok: true, card: { title: 'Anımsatıcı eklendi', detail: 'Süt', undo: true } });
    expect((await work).status).toBe('done');
    expect(client.of('phone.card')).toEqual([]);
    expect(client.last('phone.cards').cards).toEqual([]);
    expect(chats.log.readHistory({ chatId: chats.activeId }).phone).toEqual([]);
    expect(chats.log.readHistory({ chatId: first }).phone).toMatchObject([{ id: 'c1', state: 'done' }]);
    await move('chat.open', { id: first });
    expect(client.last('phone.cards').cards).toMatchObject([{ id: 'c1', state: 'done', undo: true }]);
  });
});

describe('build 4 of the app', () => {
  it('talks in the active chat, is told of a permission in any chat and wakes Vega with the call button', async () => {
    const { ask, move, nap, event, reply, askPermission, client, connect, chats } = await setup({ capabilities: APP });
    await ask('Diski ölç');
    reply('ses_1', 'Yer var.');
    await vi.waitFor(() => expect(client.screen()).toHaveLength(2));
    await move('chat.reset');
    const old = connect('old', OLD_APP);
    expect(old.last('history').lines.map(({ role }) => role).every((role) => ['user', 'vega', 'narrator'].includes(role))).toBe(true);
    await ask('Raporu gönder');
    event('session.execution.started', 'ses_2');
    await move('chat.new');
    expect(old.last('history').lines).toEqual([]);
    askPermission('ses_2', 'per_1');
    await vi.waitFor(() => expect(old.last('pending').item?.id).toBe('per_1'));
    expect(client.last('pending').item).toBeNull();
    await nap(true);
    old.say({ type: 'wake' });
    await vi.waitFor(() => expect(old.last('state').nap).toBeNull());
    old.say({ type: 'text', text: 'Bugün hava nasıl' });
    await vi.waitFor(() => expect(old.of('transcript').some(({ text }) => text === 'Bugün hava nasıl')).toBe(true));
    expect(chats.list().find(({ id }) => id === chats.activeId).name).toBe('Bugün hava nasıl');
    const unknown = old.messages.map(({ type }) => type).filter((type) => /^(chats?|phone)\b/.test(type));
    expect(unknown).toEqual([]);
  });
});

describe('a line whose first voice fails', () => {
  it('is said once by the next voice, the approval and the waiting line alike', async () => {
    const google = [];
    const tried = [];
    const voiceStages = createVoiceStages({ title: 'Konuşma', stages: () => [{ id: 'elevenlabs', label: 'ElevenLabs' }, { id: 'google', label: 'Google' }], onChange: () => {} });
    const speech = createSpeechOut({
      voiceStages,
      voices: {
        elevenlabs: {
          async *speak(text) {
            tried.push(text);
            throw new VoiceServiceError('ElevenLabs', 'quota_exceeded');
          },
        },
        google: {
          async *speak(text) {
            google.push(text);
            yield Buffer.alloc(960, 2);
          },
        },
      },
      logger: silent,
    });
    const transcriber = Object.assign(new EventEmitter(), { appendPcm16() {}, commit() {}, clear() {}, close() {} });
    const { ask, call, event, askPermission, client } = await setup({
      capabilities: APP,
      createVoice: () => createFallbackVoiceSession({ openTranscriber: async () => transcriber, synthesize: speech.speak, logger: silent }),
    });
    await call();
    await ask('Raporu gönder');
    event('session.execution.started', 'ses_1');
    askPermission('ses_1', 'per_1');
    await vi.waitFor(() => expect(google.some((text) => text.includes('Ekrandan onaylaman gerekiyor'))).toBe(true), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 4500));
    expect(tried.length).toBeGreaterThan(0);
    expect(google.length).toBeGreaterThan(1);
    expect(new Set(google).size).toBe(google.length);
    const shown = client.of('transcript').filter(({ final, text }) => final && text.includes('Ekrandan onaylaman'));
    expect(new Set(shown.map(({ id }) => id)).size).toBe(1);
  }, 12_000);
});
