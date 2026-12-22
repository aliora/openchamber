import { describe, expect, it } from 'vitest';

import { MSI_DIR, NOW, ashboundForm, fakeOpenChamberHosts } from './fake-openchamber-hosts.js';
import { buildFormAnswer, createOpenChamberTools, pickOption } from './openchamber-tools.js';

const toolsFor = (hosts, options = {}) =>
  createOpenChamberTools({ hosts, classify: () => 'conversation', isOwnSession: (hostId, id) => hostId === 'local' && id === 'mgr-1', now: () => NOW, ...options });

describe('pickOption', () => {
  const field = ashboundForm().fields[0];

  it('picks by number, by label without the recommended mark, and by a phrase the label holds', () => {
    expect(pickOption(field, '2')).toBe('Dalda bekletelim');
    expect(pickOption(field, "master'a al ve push'la")).toBe("Master'a al ve push'la (Önerilen)");
    expect(pickOption(field, 'master a al')).toBe("Master'a al ve push'la (Önerilen)");
    expect(pickOption(field, 'dalda')).toBe('Dalda bekletelim');
  });

  it('does not pick a label the choice only contains: "kaldırma" is not "Kaldır"', () => {
    expect(pickOption(ashboundForm().fields[2], 'kaldırma')).toBeNull();
    expect(pickOption(ashboundForm().fields[2], 'kaldır')).toBe('Kaldır');
    expect(pickOption(field, '9')).toBeNull();
  });
});

describe('buildFormAnswer', () => {
  it('maps every field, keeps a multiselect as a list and passes free text where the field allows it', () => {
    const built = buildFormAnswer(ashboundForm(), [
      { question: '1', choices: ['1'] },
      { question: 'Sıradaki', choices: ['cadı dövüşü', 'önce testleri düzelt'] },
      { question: '3', choices: ['dursun'] },
    ]);
    expect(built.answer).toEqual({ q0: "Master'a al ve push'la (Önerilen)", q1: ['Cadı dövüşü incelemesi', 'önce testleri düzelt'], q2: 'Dursun' });
  });

  it('sends nothing until every required question is answered, and names the missing ones', () => {
    const built = buildFormAnswer(ashboundForm(), [{ question: '1', choices: ['dalda'] }]);
    expect(built.error).toBe('bütün sorular cevaplanmadı');
    expect(built.details.missing.map((field) => field.n)).toEqual([2, 3]);
  });

  it('refuses a choice outside the options of a field without free text', () => {
    const built = buildFormAnswer(ashboundForm(), [
      { question: '1', choices: ['1'] },
      { question: '2', choices: ['1'] },
      { question: '3', choices: ['belki'] },
    ]);
    expect(built).toMatchObject({ error: '"belki" seçeneklerde yok', details: { options: ['Kaldır', 'Dursun'] } });
  });
});

describe('OpenChamber reads', () => {
  it('lists every machine\'s sessions, sessions other sessions opened included, waiting first, and counts what waits', async () => {
    const hosts = fakeOpenChamberHosts();
    const result = await toolsFor(hosts).read('list_sessions', {}, null);
    expect(result).toMatchObject({ ok: true, count: 3, waiting: 1, unreachable: [] });
    expect(result.sessions[0]).toEqual({ host: 'MSI', id: 'ash-0680', title: 'Ashbound Görev Listesi', state: 'soru bekliyor', project: null, updated: '2 dk önce' });
    expect(result.sessions[1]).toMatchObject({ host: 'Mac', state: 'çalışıyor', title: 'Gece raporu' });
    expect(result.sessions[2]).toMatchObject({ host: 'Mac', state: 'çalışıyor', project: 'Obsidian' });
    expect(result.by_host).toEqual([
      { host: 'Mac', total: 3, running: 2, waiting: 0 },
      { host: 'MSI', total: 2, running: 0, waiting: 1 },
      { host: 'Pi5', total: 0, running: 0, waiting: 0 },
    ]);
  });

  it('filters by state and host, and names a machine it could not reach', async () => {
    const hosts = fakeOpenChamberHosts();
    hosts.getJson.mockImplementationOnce(async () => {
      throw new Error('Mac is unreachable');
    });
    const waiting = await toolsFor(hosts).read('list_sessions', { state: 'waiting' }, null);
    expect(waiting.sessions.map((session) => session.title)).toEqual(['Ashbound Görev Listesi']);
    expect(waiting.unreachable).toEqual(['Mac']);
    const msiAll = await toolsFor(hosts).read('list_sessions', { state: 'all' }, 'msi');
    expect(msiAll.count).toBe(2);
    expect(await toolsFor(hosts).read('list_sessions', {}, 'nas')).toMatchObject({ ok: false, reason: 'böyle bir makine yok' });
  });

  it('gives a session\'s pending question with its options and a masked last message', async () => {
    const hosts = fakeOpenChamberHosts();
    const detail = await toolsFor(hosts).read('session_detail', { session: 'Ashbound görev' }, null);
    expect(detail).toMatchObject({ ok: true, host: 'MSI', title: 'Ashbound Görev Listesi', state: 'soru bekliyor', permission: null });
    expect(detail.last_message).toContain('token=***');
    expect(detail.last_message).not.toContain('abc123');
    expect(detail.question.fields).toHaveLength(3);
    expect(detail.question.fields[1]).toMatchObject({ n: 2, title: 'Sıradaki', multiple: true, free_text: true });
    expect(hosts.getJson).toHaveBeenCalledWith('msi', `/api/form?directory=${encodeURIComponent(MSI_DIR)}`);
  });

  it('asks which one when a title fits several sessions that are all idle, and prefers the live one otherwise', async () => {
    const hosts = fakeOpenChamberHosts();
    const live = await toolsFor(hosts).read('session_detail', { session: 'Ashbound' }, null);
    expect(live.title).toBe('Ashbound Görev Listesi');
    hosts.summaries.msi.sessions[0].state = 'idle';
    const unsure = await toolsFor(hosts).read('session_detail', { session: 'Ashbound' }, null);
    expect(unsure).toMatchObject({ ok: false, reason: 'birden çok oturum uyuyor, hangisi?' });
    expect(unsure.candidates).toHaveLength(2);
  });

  it('lists scheduled tasks across projects with their last and next run', async () => {
    const result = await toolsFor(fakeOpenChamberHosts()).read('list_scheduled', {}, 'local');
    expect(result).toMatchObject({ ok: true, count: 2, enabled: 1 });
    expect(result.tasks[0]).toMatchObject({ name: 'Günlük özet', enabled: true, last_run: '2 saat önce', next_run: '1 saat sonra', last_status: 'success', project: 'Obsidian' });
  });

  it('reads settings by query on this machine and marks the ones voice may not change', async () => {
    const result = await toolsFor(fakeOpenChamberHosts()).read('read_settings', { query: 'tunnel theme' }, null);
    expect(result.settings).toEqual([
      { key: 'themeId', value: '"dark"', voice_change: true },
      { key: 'managedRemoteTunnelMode', value: '"off"', voice_change: false },
    ]);
  });
});

describe('OpenChamber writes are prepared, not run', () => {
  it('prepares the Ashbound answer with a card and a confirm line, and writes nothing yet', async () => {
    const hosts = fakeOpenChamberHosts();
    const prepared = await toolsFor(hosts).prepare(
      'answer_question',
      { session: 'Ashbound', answers: [{ question: '1', choices: ['dalda'] }, { question: '2', choices: ['2'] }, { question: '3', choices: ['kaldır'] }] },
      'msi',
    );
    expect(prepared.ok).toBe(true);
    expect(prepared.action).toMatchObject({ kind: 'answer_question', hostId: 'msi', sessionId: 'ash-0680019f' });
    expect(prepared.action.confirm).toBe("Ashbound Görev Listesi oturumuna 'Dalda bekletelim; L2 görsel 2. tur; Kaldır' diyorum.");
    expect(prepared.action.card.detail).toContain('Hangilerine sırayla oturum açayım?: L2 görsel 2. tur');
    expect(hosts.replyForm).not.toHaveBeenCalled();
    await prepared.action.run();
    expect(hosts.replyForm).toHaveBeenCalledWith('msi', 'ash-0680019f', 'form-1', { q0: 'Dalda bekletelim', q1: ['L2 görsel 2. tur'], q2: 'Kaldır' });
  });

  it('refuses an answer for a session with no question and a message to Vega\'s own session', async () => {
    const tools = toolsFor(fakeOpenChamberHosts());
    expect(await tools.prepare('answer_question', { session: 'Vega G11', answers: [] }, null)).toMatchObject({ ok: false, reason: 'bu oturumda bekleyen soru yok' });
    expect(await tools.prepare('send_to_session', { session: 'Vega Yönetici', message: 'merhaba' }, null)).toMatchObject({ ok: false });
  });

  it('marks approving an irreversible permission of another session so it asks every time', async () => {
    const hosts = fakeOpenChamberHosts({
      permissions: { msi: [{ id: 'perm-1', sessionID: 'ash-0680019f', action: 'bash', resources: ['git push origin master'], metadata: { input: { command: 'git push origin master' } } }] },
    });
    const tools = toolsFor(hosts, { classify: ({ input }) => (input.command.includes('push') ? { tier: 'irreversible', rule: 'git-push-main' } : { tier: 'conversation', rule: null }) });
    const approve = await tools.prepare('reply_permission', { session: 'Ashbound Görev', decision: 'approve' }, null);
    expect(approve.action.irreversible).toBe(true);
    const deny = await tools.prepare('reply_permission', { session: 'Ashbound Görev', decision: 'deny' }, null);
    expect(deny.action.irreversible).toBe(false);
    await deny.action.run();
    expect(hosts.replyPermission).toHaveBeenCalledWith('msi', 'ash-0680019f', 'perm-1', 'reject');
  });

  it('asks Face ID every time for a message or answer that deletes, pushes, deploys or pays, or for a session that does not ask', async () => {
    const hosts = fakeOpenChamberHosts({ modes: { 'ash-22222222': 'bypassPermissions', 'ash-0680019f': null } });
    const tools = toolsFor(hosts);
    const send = async (session, message) => (await tools.prepare('send_to_session', { session, message }, null)).action.irreversible;
    expect(await send('Vega G11', 'testleri koş ve sonucu yaz')).toBe(false);
    for (const message of ['eski logları sil', "master'a push et", "prod'a deploy et", 'canlıya al', 'delete the build folder', 'ödemeyi yap', 'satın al']) {
      expect(await send('Vega G11', message)).toBe(true);
    }
    expect(await send('Ashbound boss', 'testleri koş')).toBe(true);
    expect(await send('Ashbound Görev', 'testleri koş')).toBe(true);
  });

  it('sends a message meant for a worker session to its main session and shows workers under it', async () => {
    const hosts = fakeOpenChamberHosts();
    hosts.summaries.local.sessions.push({ id: 'sub-2', title: 'Gece raporu işçisi', directory: '/Users/p/Obsidian', state: 'running', parentID: 'sub-1', updatedAt: NOW });
    const tools = toolsFor(hosts);
    const prepared = await tools.prepare('send_to_session', { session: 'sub-2', message: 'durum ne?' }, 'local');
    expect(prepared.action).toMatchObject({ sessionId: 'mac-11111111', confirm: expect.stringMatching(/^Gece raporu işçisi bir alt oturum; /) });
    const listed = await tools.read('list_sessions', { state: 'all' }, 'local');
    expect(listed.sessions.find((session) => session.id === 'sub-2')).toMatchObject({ under: 'Vega G11 · OpenChamber yönetimi' });
    hosts.summaries.local.sessions.push({ id: 'orphan-1', title: 'Yetim işçi', directory: '/Users/p/Obsidian', state: 'running', parentID: 'gone-1', updatedAt: NOW });
    expect(await tools.prepare('send_to_session', { session: 'orphan-1', message: 'durum ne?' }, 'local')).toMatchObject({ ok: false });
  });

  it('marks an answer that pushes or deletes as asking every time', async () => {
    const tools = toolsFor(fakeOpenChamberHosts());
    const answer = async (first, third) =>
      (await tools.prepare('answer_question', { session: 'Ashbound Görev', answers: [{ question: '1', choices: [first] }, { question: '2', choices: ['2'] }, { question: '3', choices: [third] }] }, null)).action.irreversible;
    expect(await answer('dalda', 'dursun')).toBe(false);
    expect(await answer('1', 'dursun')).toBe(true);
    expect(await answer('dalda', 'kaldır')).toBe(true);
  });

  it('asks Face ID every time to run or switch on a task that runs without asking, accepts every permission, or has a risky prompt', async () => {
    const task = (id, execution, enabled = true) => ({ id, name: id, enabled, schedule: { kind: 'cron', cron: '0 9 * * *' }, execution, state: {} });
    const tasks = {
      local: [
        task('safe', { providerID: 'anthropic', permissionMode: 'manual', prompt: 'Dünkü işleri özetle' }),
        task('bypass', { providerID: 'anthropic', permissionMode: 'bypassPermissions', prompt: 'özetle' }),
        task('auto-default', { providerID: 'anthropic', prompt: 'özetle' }),
        task('dont-ask', { providerID: 'anthropic', permissionMode: 'dontAsk', prompt: 'özetle' }),
        task('auto-accept', { providerID: 'anthropic', permissionMode: 'manual', permissionAutoAccept: true, prompt: 'özetle' }),
        task('cleanup', { providerID: 'anthropic', permissionMode: 'manual', prompt: 'Eski logları sil ve diski temizle' }),
        task('shell', { providerID: 'anthropic', permissionMode: 'manual', prompt: 'git push origin master' }),
        task('unknown-engine', { providerID: 'mystery', permissionMode: 'manual', prompt: 'özetle' }),
        task('off-bypass', { providerID: 'anthropic', permissionMode: 'bypassPermissions', prompt: 'özetle' }, false),
        { ...task('into-bypass', { providerID: 'anthropic', permissionMode: 'manual', prompt: 'özetle' }), targetSessionId: 'ash-22222222' },
        { ...task('into-unreadable', { providerID: 'anthropic', permissionMode: 'manual', prompt: 'özetle' }), targetSessionId: 'sub-1' },
        { ...task('into-asking', { providerID: 'anthropic', permissionMode: 'bypassPermissions', prompt: 'özetle' }), targetSessionId: 'ash-0680019f' },
      ],
    };
    const tools = toolsFor(fakeOpenChamberHosts({ tasks, modes: { 'ash-22222222': 'bypassPermissions', 'sub-1': null } }), { classify: ({ input }) => (/git push origin master/.test(input?.command ?? '') ? { tier: 'irreversible', rule: 'git-push-main' } : { tier: 'conversation', rule: null }) });
    const run = async (name) => (await tools.prepare('run_scheduled', { task: name }, 'local')).action;
    expect((await run('safe')).irreversible).toBe(false);
    for (const name of ['bypass', 'auto-default', 'dont-ask', 'auto-accept', 'cleanup', 'shell', 'unknown-engine', 'into-bypass', 'into-unreadable']) expect((await run(name)).irreversible, name).toBe(true);
    expect((await run('into-asking')).irreversible).toBe(false);
    expect((await run('cleanup')).card.detail).toContain('Eski logları sil');
    const on = (await tools.prepare('toggle_scheduled', { task: 'off-bypass', enabled: true }, 'local')).action;
    expect(on.irreversible).toBe(true);
    const off = (await tools.prepare('toggle_scheduled', { task: 'bypass', enabled: false }, 'local')).action;
    expect(off.irreversible).toBe(false);
  });

  it('reads the question itself for intent: "Evet" to deleting the live database asks Face ID, and the card shows what it answers', async () => {
    const dbForm = {
      id: 'form-db',
      sessionID: 'ash-0680019f',
      title: 'Canlı veritabanını sileyim mi?',
      fields: [{ key: 'q0', title: 'Onay', description: 'Canlı üretim veritabanındaki tüm tabloları sileyim mi?', type: 'string', required: true, custom: false, options: [{ value: 'Evet', label: 'Evet' }, { value: 'Hayır', label: 'Hayır' }] }],
    };
    const tools = toolsFor(fakeOpenChamberHosts({ forms: { msi: [dbForm] } }));
    const answer = async (choice) => (await tools.prepare('answer_question', { session: 'Ashbound Görev', answers: [{ question: '1', choices: [choice] }] }, null)).action;
    const yes = await answer('evet');
    expect(yes.irreversible).toBe(true);
    expect(yes.card.detail).toBe('Canlı veritabanını sileyim mi?\nCanlı üretim veritabanındaki tüm tabloları sileyim mi?: Evet');
    expect((await answer('hayır')).irreversible).toBe(false);
  });

  it('hides every value whose key names a secret and searches key names only', async () => {
    const settings = { themeId: 'dark', customWebhookSecret: 'hunter2', githubTokenExpiry: 'x9', vertexApiKey: 'k-1', desktopUiPassword: 'p', oauthState: 'o', notes: 'hunter2 burada' };
    const tools = toolsFor(fakeOpenChamberHosts({ settings }));
    expect(await tools.read('read_settings', { query: 'hunter2' }, null)).toMatchObject({ ok: true, count: 0 });
    const found = await tools.read('read_settings', { query: 'secret token key password auth' }, null);
    expect(found.settings.map(({ key, value }) => [key, value])).toEqual([
      ['customWebhookSecret', '***'],
      ['githubTokenExpiry', '***'],
      ['vertexApiKey', '***'],
      ['desktopUiPassword', '***'],
      ['oauthState', '***'],
    ]);
    expect((await tools.read('read_settings', { query: 'theme' }, null)).settings).toEqual([{ key: 'themeId', value: '"dark"', voice_change: true }]);
  });

  it('lists Vega\'s own jobs apart from the other sessions and leaves out the Vega group sessions', async () => {
    const hosts = fakeOpenChamberHosts();
    hosts.summaries.local.sessions.push(
      { id: 'home-1', title: 'Vega', directory: '/Users/p/Obsidian', state: 'idle', updatedAt: NOW },
      { id: 'job-1', title: 'Gate logları', directory: '/Users/p/Obsidian', state: 'running', parentID: 'home-1', updatedAt: NOW },
    );
    const tools = toolsFor(hosts, { isVegaHome: (hostId, id) => hostId === 'local' && id === 'home-1' });
    const result = await tools.read('list_sessions', { state: 'all' }, 'local');
    expect(result.vega_jobs.map((session) => session.title)).toEqual(['Gate logları']);
    expect(result.sessions.map((session) => session.title)).not.toContain('Gate logları');
    expect(result.sessions.map((session) => session.title)).not.toContain('Vega');
    expect(await tools.prepare('send_to_session', { session: 'home-1' }, 'local')).toMatchObject({ ok: false });
  });

  it('prepares a scheduled run and toggle, and says nothing changes when the task is already so', async () => {
    const hosts = fakeOpenChamberHosts();
    const tools = toolsFor(hosts);
    expect(await tools.prepare('toggle_scheduled', { task: 'günlük özet', enabled: true }, null)).toEqual({ ok: true, unchanged: true, enabled: true });
    const toggle = await tools.prepare('toggle_scheduled', { task: 'bist', enabled: true }, null);
    await toggle.action.run();
    expect(hosts.execute).toHaveBeenCalledWith('local', 'schedule.toggle', { projectId: 'p-vault', taskId: 'loop:project:bist-rapor', disabled: false });
    const run = await tools.prepare('run_scheduled', { task: 'daily-digest' }, null);
    expect(run.action.confirm).toBe('Günlük özet görevini çalıştırıyorum.');
  });

  it('changes an ordinary setting with its type and never a guard or credential', async () => {
    const hosts = fakeOpenChamberHosts();
    const tools = toolsFor(hosts);
    const toggle = await tools.prepare('change_setting', { key: 'nativeNotificationsEnabled', value: 'kapalı' }, null);
    await toggle.action.run();
    expect(hosts.putSettings).toHaveBeenCalledWith('local', { nativeNotificationsEnabled: false });
    expect(await tools.prepare('change_setting', { key: 'vegaSilenceTimeoutSec', value: 'uzun' }, null)).toMatchObject({ ok: false, reason: 'bu ayar sayı olur' });
    const keys = ['vegaCriticalPatterns', 'managedRemoteTunnelMode', 'desktopUiPassword', 'vegaVertexProject', 'terminalShell', 'opencodeBinary', 'responseStyleCustomInstructions', 'showDeletionDialog'];
    for (const key of keys) {
      expect(await tools.prepare('change_setting', { key, value: 'x' }, null)).toMatchObject({ ok: false, reason: 'bu ayarı sesle değiştirmem; ekrandan değiştir' });
    }
    expect(await tools.prepare('change_setting', { key: 'themeNope', value: '1' }, null)).toMatchObject({ ok: false, reason: 'böyle bir ayar yok' });
    expect(hosts.putSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps the Settings › Vega connection entries out of voice and masks them when read', async () => {
    const settings = {
      vegaEnabled: true,
      vegaGeminiEndpoint: 'vertex',
      vegaVertexProject: '1234',
      vegaVertexRegion: 'us-central1',
      vegaModel: 'gemini-3.8-live',
      vegaVoiceEngine: 'auto',
      vegaFallbackVoice: 'Yelda',
      vegaDefaultHostId: 'local',
      vegaVaultDir: '/vault',
      vegaCriticalPatterns: [],
      vegaVoiceApprovable: [],
      vegaGeminiKey: 'AIzaFAKE-voice-key-00000000000000000000',
      vegaHosts: [{ id: 'pi5', url: 'http://pi5.test', token: 'fake-host-token-00000000' }],
    };
    const hosts = fakeOpenChamberHosts({ settings });
    const tools = toolsFor(hosts);
    for (const key of Object.keys(settings)) {
      expect(await tools.prepare('change_setting', { key, value: 'x' }, null)).toMatchObject({ ok: false, reason: 'bu ayarı sesle değiştirmem; ekrandan değiştir' });
    }
    expect(hosts.putSettings).not.toHaveBeenCalled();

    const read = await tools.read('read_settings', { query: 'vega' }, null);
    expect(read.settings.every((entry) => entry.voice_change === false)).toBe(true);
    const text = JSON.stringify(read);
    expect(text).not.toContain('AIzaFAKE');
    expect(text).not.toContain('fake-host-token');
    expect(read.settings.find((entry) => entry.key === 'vegaGeminiKey').value).toBe('***');
  });
});
