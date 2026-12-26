import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNarrator, clusterForTool } from './narrator.js';
import { BANNED_PATTERNS, OWN_WORK_PHRASES, PHRASES, formatPermission } from './narrator-phrases.js';

const setup = ({ quiet = () => true } = {}) => {
  const spoken = [];
  const narrator = createNarrator({
    now: () => Date.now(),
    setTimeout,
    clearTimeout,
    say: (text, { kind }) => spoken.push({ text, kind, at: Date.now() }),
    isQuiet: quiet,
    random: () => 0,
  });
  return { narrator, spoken, kinds: () => spoken.map((line) => line.kind) };
};

const LOG_READ = { type: 'tool', toolName: 'bash', input: { command: 'tail -n 50 /var/log/gate.log' } };

describe('narrator phrases', () => {
  it('contain no banned honesty patterns', () => {
    for (const line of [PHRASES, OWN_WORK_PHRASES].flatMap((phrases) => Object.values(phrases).flat())) {
      for (const pattern of BANNED_PATTERNS) {
        expect(line).not.toMatch(pattern);
      }
    }
  });

  it('keep the long-job line free of time estimates', () => {
    for (const line of [...PHRASES.long, ...OWN_WORK_PHRASES.long]) {
      expect(line).not.toMatch(/\d|saniye|dakika/i);
    }
  });
});

describe('clusterForTool', () => {
  it.each([
    ['bash', { command: 'journalctl -u gate -n 100' }, 'logs'],
    ['bash', { command: 'docker logs gate' }, 'logs'],
    ['read', { filePath: '/srv/app/storage/laravel.log' }, 'logs'],
    ['bash', { command: 'ssh pi5 uptime' }, 'remote'],
    ['read', { filePath: '/srv/app/LoginController.php' }, 'files'],
    ['grep', { pattern: 'catalog' }, 'files'],
    ['bash', { command: 'open dialog --login' }, 'generic'],
    ['bash', { command: 'touch logs/voice-ok.txt' }, 'generic'],
    ['bash', { command: 'mkdir -p logs/screen-ok' }, 'generic'],
    ['edit', { filePath: 'a.ts' }, 'generic'],
  ])('%s %j -> %s', (tool, input, cluster) => {
    expect(clusterForTool(tool, input)).toBe(cluster);
  });
});

describe('createNarrator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays quiet about progress while the job waits for the user, then still says the outcome', () => {
    const { narrator, kinds } = setup();
    narrator.requestStarted('r1');
    vi.advanceTimersByTime(1000);
    narrator.observe('r1', { type: 'form', title: 'Hangi şerit?' });
    vi.advanceTimersByTime(60000);
    narrator.requestFinished('r1', {});

    expect(kinds()).toEqual(['start', 'question', 'done']);
  });

  it('says one start line right away and nothing else when the job ends within a second', () => {
    const { narrator, spoken, kinds } = setup();
    narrator.requestStarted('r1');
    vi.advanceTimersByTime(800);
    narrator.requestFinished('r1', {});
    vi.advanceTimersByTime(60000);

    expect(kinds()).toEqual(['start', 'done']);
    expect(PHRASES.start).toContain(spoken[0].text);
    expect(PHRASES.done).toContain(spoken[1].text);
  });

  it('narrates the observed log read at 3.5 s, and a generic line when nothing was observed', () => {
    const withLogs = setup();
    withLogs.narrator.requestStarted('r1');
    withLogs.narrator.observe('r1', LOG_READ);
    vi.advanceTimersByTime(3499);
    expect(withLogs.kinds()).toEqual(['start']);
    vi.advanceTimersByTime(1);
    expect(withLogs.spoken[1]).toMatchObject({ kind: 'progress' });
    expect(PHRASES.logs).toContain(withLogs.spoken[1].text);

    const quietJob = setup();
    quietJob.narrator.requestStarted('r2');
    vi.advanceTimersByTime(3500);
    expect(PHRASES.generic).toContain(quietJob.spoken[1].text);
  });

  it('holds the generic filler while the manager decides and drops it when the manager spoke for the job', () => {
    const spokeForIt = setup();
    spokeForIt.narrator.requestStarted('r1', { awaitingManager: true });
    vi.advanceTimersByTime(5000);
    spokeForIt.narrator.managerAnswered('r1', { spoke: true });
    vi.advanceTimersByTime(5000);
    expect(spokeForIt.kinds()).toEqual(['start']);

    const silentManager = setup();
    silentManager.narrator.requestStarted('r2', { awaitingManager: true });
    vi.advanceTimersByTime(5000);
    expect(silentManager.kinds()).toEqual(['start']);
    silentManager.narrator.managerAnswered('r2', { spoke: false });
    expect(silentManager.kinds()).toEqual(['start', 'progress']);
    expect(PHRASES.generic).toContain(silentManager.spoken[1].text);
  });

  it('still narrates an observed log read after the manager spoke', () => {
    const { narrator, spoken } = setup();
    narrator.requestStarted('r1', { awaitingManager: true });
    narrator.managerAnswered('r1', { spoke: true });
    narrator.observe('r1', LOG_READ);
    vi.advanceTimersByTime(3500);
    expect(PHRASES.logs).toContain(spoken[1].text);
  });

  it('says exactly one long-job line at 15 s and caps early progress at two lines', () => {
    const { narrator, spoken, kinds } = setup();
    narrator.requestStarted('r1');
    narrator.observe('r1', LOG_READ);
    vi.advanceTimersByTime(5000);
    narrator.observe('r1', { type: 'tool', toolName: 'read', input: { filePath: 'a.ts' } });
    vi.advanceTimersByTime(1000);
    narrator.observe('r1', { type: 'tool', toolName: 'bash', input: { command: 'ssh pi5 ls' } });
    vi.advanceTimersByTime(10000);

    expect(kinds()).toEqual(['start', 'progress', 'progress', 'long']);
    expect(PHRASES.files).toContain(spoken[2].text);
    expect(spoken.filter((line) => line.kind === 'long')).toHaveLength(1);
  });

  it('after 15 s speaks only step or error milestones, at least 30 s apart', () => {
    const { narrator, spoken, kinds } = setup();
    narrator.requestStarted('r1');
    narrator.observe('r1', { type: 'step' });
    vi.advanceTimersByTime(16000);
    narrator.observe('r1', { type: 'tool', toolName: 'read', input: {} });
    narrator.observe('r1', { type: 'step' });
    vi.advanceTimersByTime(20000);
    narrator.observe('r1', { type: 'step' });
    vi.advanceTimersByTime(10000);
    narrator.observe('r1', { type: 'step' });
    vi.advanceTimersByTime(14000);

    expect(kinds()).toEqual(['start', 'progress', 'long', 'milestone']);
    const milestone = spoken.find((line) => line.kind === 'milestone');
    expect(PHRASES.nextStep).toContain(milestone.text);
    expect(milestone.at - spoken.find((line) => line.kind === 'long').at).toBeGreaterThanOrEqual(30000);
  });

  it('never repeats a line within five minutes and stays silent when a cluster runs out', () => {
    const { narrator, spoken } = setup();
    for (let i = 0; i < PHRASES.start.length + 2; i += 1) {
      narrator.requestStarted(`r${i}`);
      narrator.cancel(`r${i}`);
    }
    const starts = spoken.filter((line) => line.kind === 'start').map((line) => line.text);
    expect(starts).toHaveLength(PHRASES.start.length);
    expect(new Set(starts).size).toBe(PHRASES.start.length);

    vi.advanceTimersByTime(300001);
    narrator.requestStarted('again');
    expect(spoken.at(-1).kind).toBe('start');
  });

  it('reads questions and permissions immediately, before any threshold', () => {
    const { narrator, spoken } = setup({ quiet: () => false });
    narrator.requestStarted('r1');
    narrator.observe('r1', { type: 'form', title: 'Hangi ortam?' });
    narrator.observe('r1', {
      type: 'permission',
      title: 'bash: ls -la',
      hostLabel: 'Pi5',
      action: 'bash',
      input: { command: 'ls -la /srv/gate/storage/logs', workdir: '/home/pi5/gate' },
    });

    expect(spoken.slice(1)).toEqual([
      expect.objectContaining({ kind: 'question', text: 'Bir sorusu var: Hangi ortam? Ne diyeyim?' }),
      expect.objectContaining({ kind: 'permission', text: 'Pi5 üzerinde, gate klasöründe bir komut çalıştırmak için izin istiyor. Onaylıyor musun?' }),
    ]);
  });

  it('says only the kind of action and where for a permission, never the command or path', () => {
    expect(formatPermission({ hostLabel: 'MacBook-Air', action: 'edit', input: { filePath: '/Users/p/zone/app/Models/User.php' } })).toBe(
      'MacBook-Air üzerinde, Models klasöründe dosya yazmak için izin istiyor. Onaylıyor musun?',
    );
    expect(formatPermission({ hostLabel: 'Pi5', action: 'bash', input: { command: 'rm -rf /tmp/build --force' } })).toBe(
      'Pi5 üzerinde silme işlemi yapmak için izin istiyor. Onaylıyor musun?',
    );
    expect(formatPermission({ action: 'webfetch', input: { url: 'https://example.com/a?b=c' } })).toBe(
      'internette arama yapmak için izin istiyor. Onaylıyor musun?',
    );
    expect(formatPermission({ hostLabel: 'MSI', action: 'mystery' })).toBe('MSI üzerinde bir işlem yapmak için izin istiyor. Onaylıyor musun?');
  });

  it('drops a progress line when the conversation stays busy for 10 s', () => {
    let quiet = false;
    const { narrator, kinds } = setup({ quiet: () => quiet });
    narrator.requestStarted('r1');
    vi.advanceTimersByTime(3500 + 10000);
    quiet = true;
    vi.advanceTimersByTime(1000);

    expect(kinds()).toEqual(['start']);
  });

  it('waits for a pause shorter than 10 s and then speaks', () => {
    let quiet = false;
    const { narrator, kinds } = setup({ quiet: () => quiet });
    narrator.requestStarted('r1');
    vi.advanceTimersByTime(3500 + 4000);
    quiet = true;
    vi.advanceTimersByTime(500);

    expect(kinds()).toEqual(['start', 'progress']);
  });

  it('reports a stopped job as stopped and a failed job as an error, never as done', () => {
    const { narrator, spoken } = setup();
    narrator.requestStarted('stopped');
    narrator.requestFinished('stopped', { aborted: true });
    narrator.requestStarted('failed');
    narrator.requestFinished('failed', { failed: true });

    expect(spoken.map((line) => line.kind)).toEqual(['start', 'stopped', 'start', 'error']);
    expect(PHRASES.stopped).toContain(spoken[1].text);
    expect(PHRASES.error).toContain(spoken[3].text);
    expect(spoken.some((line) => PHRASES.done.includes(line.text))).toBe(false);
  });

  it('ignores events for unknown or finished requests', () => {
    const { narrator, kinds } = setup();
    narrator.observe('nope', LOG_READ);
    narrator.requestStarted('r1');
    narrator.requestFinished('r1', {});
    narrator.requestFinished('r1', {});
    narrator.observe('r1', { type: 'form', title: 'x' });

    expect(kinds()).toEqual(['start', 'done']);
  });

  describe('for work of Vega herself', () => {
    const FILE_READ = { type: 'tool', toolName: 'Read', input: { file_path: '/w/a.js' } };
    const start = (options) => {
      const env = setup(options);
      env.narrator.requestStarted('r1', { acknowledged: true, ownWork: true });
      return { ...env, since: Date.now() };
    };

    it('says once that it goes on and never how long it has taken', () => {
      const { narrator, spoken, since } = start();
      for (let second = 0; second < 600; second += 5) {
        narrator.observe('r1', { type: 'step' });
        narrator.observe('r1', { type: 'tool', toolName: 'Bash', input: { command: 'ls' } });
        vi.advanceTimersByTime(5000);
      }
      expect(spoken).toEqual([{ text: OWN_WORK_PHRASES.long[0], kind: 'long', at: since + 25000 }]);
    });

    it('says a real step once early and later only when it changes', () => {
      const { narrator, spoken, since } = start();
      for (let second = 0; second < 120; second += 2) {
        narrator.observe('r1', second < 70 ? FILE_READ : LOG_READ);
        vi.advanceTimersByTime(2000);
      }
      expect(spoken.map(({ kind, at }) => [kind, (at - since) / 1000])).toEqual([['progress', 10], ['long', 25], ['milestone', 70]]);
      expect(OWN_WORK_PHRASES.files).toContain(spoken[0].text);
      expect(OWN_WORK_PHRASES.logs).toContain(spoken[2].text);
    });

    it('does not promise the result again when the user comes back to the same work', () => {
      const { narrator, kinds } = setup();
      const startedAt = Date.now();
      narrator.requestStarted('r1', { acknowledged: true, ownWork: true, workId: 'work-1' });
      vi.advanceTimersByTime(30000);
      narrator.cancel('r1');
      narrator.requestStarted('r2', { acknowledged: true, ownWork: true, workId: 'work-1', startedAt });
      vi.advanceTimersByTime(300000);
      expect(kinds()).toEqual(['long']);
      narrator.requestStarted('r3', { acknowledged: true, ownWork: true, workId: 'work-2' });
      vi.advanceTimersByTime(300000);
      expect(kinds()).toEqual(['long', 'long']);
    });

    it('promises the result after the user came back when that was not said before', () => {
      const { narrator, spoken } = setup();
      const startedAt = Date.now();
      vi.advanceTimersByTime(3600000);
      const since = Date.now();
      narrator.requestStarted('r1', { acknowledged: true, ownWork: true, startedAt });
      vi.advanceTimersByTime(600000);
      expect(spoken).toEqual([{ text: OWN_WORK_PHRASES.long[0], kind: 'long', at: since + 30000 }]);
    });

    it('still promises the result when a changed step was said first', () => {
      let quiet = false;
      const { narrator, kinds } = start({ quiet: () => quiet });
      vi.advanceTimersByTime(26200);
      narrator.observe('r1', FILE_READ);
      vi.advanceTimersByTime(100);
      quiet = true;
      narrator.observe('r1', FILE_READ);
      expect(kinds()).toEqual(['milestone']);
      vi.advanceTimersByTime(600000);
      expect(kinds()).toEqual(['milestone', 'long']);
    });

    it('names a first real step that comes late', () => {
      const { narrator, spoken } = start();
      vi.advanceTimersByTime(15000);
      narrator.observe('r1', FILE_READ);
      expect(OWN_WORK_PHRASES.files).toContain(spoken[0]?.text);
    });

    it('says one line, not two, when both waited for quiet', () => {
      let quiet = false;
      const { spoken } = start({ quiet: () => quiet });
      vi.advanceTimersByTime(60000);
      quiet = true;
      vi.advanceTimersByTime(30000);
      expect(spoken).toHaveLength(1);
    });

    it('keeps the line for long work until it is quiet, and forgets it when the work ends', () => {
      let quiet = false;
      const { narrator, kinds } = start({ quiet: () => quiet });
      vi.advanceTimersByTime(60000);
      expect(kinds()).toEqual([]);
      quiet = true;
      vi.advanceTimersByTime(500);
      expect(kinds()).toEqual(['long']);
      quiet = false;
      narrator.cancel('r1');
      narrator.requestStarted('r2', { acknowledged: true, ownWork: true });
      vi.advanceTimersByTime(60000);
      narrator.cancel('r2');
      quiet = true;
      vi.advanceTimersByTime(60000);
      expect(kinds()).toEqual(['long']);
    });
  });
});
