import { describe, expect, it } from 'vitest';

import { activityKind, activityLabel, jobStep, stepText } from './activity.js';

describe('activityKind', () => {
  it('sorts agent tools into the row kinds', () => {
    expect(['bash', 'Edit', 'read', 'grep', 'webfetch', 'task', 'todowrite'].map(activityKind)).toEqual([
      'command',
      'write',
      'read',
      'search',
      'web',
      'agent',
      'other',
    ]);
  });
});

describe('activityLabel', () => {
  it('masks secrets before it clips the line', () => {
    const label = activityLabel({ hostLabel: 'Pi5', kind: 'command', toolName: 'bash', input: { command: 'psql postgres://admin:Sup3rSecretPw@db/x' } });
    expect(label).not.toContain('Sup3rSecretPw');
  });

  it('shows the host, the kind and the essential detail', () => {
    expect(activityLabel({ hostLabel: 'Pi5', kind: 'command', toolName: 'bash', input: { command: 'journalctl -u gate\n| tail' } })).toBe('Pi5 · komut · journalctl -u gate');
    expect(activityLabel({ hostLabel: 'MacBook-Air', kind: 'read', toolName: 'read', input: { file_path: '/srv/vega/broker.js' } })).toBe('MacBook-Air · okuma · broker.js');
    expect(activityLabel({ hostLabel: 'Mac', kind: 'web', toolName: 'webfetch', input: { url: 'https://example.com/a?b=c' } })).toBe('Mac · web · example.com');
    expect(activityLabel({ hostLabel: 'Mac', kind: 'approval', toolName: 'bash', input: { command: 'npm test' } })).toBe('Mac · onay · npm test');
  });

  it('keeps the line to 80 characters', () => {
    const label = activityLabel({ hostLabel: 'Pi5', kind: 'command', toolName: 'bash', input: { command: 'x'.repeat(200) } });
    expect(label).toHaveLength(80);
    expect(label.endsWith('…')).toBe(true);
  });
});

describe('jobStep', () => {
  const command = (line) => jobStep('bash', { command: line });

  it('names what the tool works on', () => {
    expect(jobStep('Edit', { file_path: '/srv/ops/backup.yaml' })).toEqual({ kind: 'write', detail: 'backup.yaml' });
    expect(jobStep('read', { filePath: '/srv/ops/README.md' })).toEqual({ kind: 'read', detail: 'README.md' });
    expect(jobStep('grep', { pattern: 'retryCount' })).toEqual({ kind: 'search', detail: 'retryCount' });
    expect(jobStep('glob', { pattern: '**/*.yaml' }).kind).toBe('search');
    expect(jobStep('webfetch', { url: 'https://me:pw@example.com/a' })).toEqual({ kind: 'web', detail: 'example.com' });
    expect(jobStep('websearch', { query: 'nginx reload' })).toEqual({ kind: 'search', detail: 'nginx reload' });
    expect(jobStep('mcp__browser__open_page', {})).toEqual({ kind: 'other', detail: 'open_page' });
  });

  it.each([
    ['npm test', 'test'],
    ['cd /srv/app && CI=1 bun run test:ui --watch=false | tail -5', 'test'],
    ['npx --yes vitest run src/a.test.ts', 'test'],
    ['./vendor/bin/pest --filter Login', 'test'],
    ['# all of them\ncd /srv/app\nnpm test', 'test'],
    ['npm install jest', 'command'],
    ['cat jest.config.js', 'command'],
    ['git commit -m "fix; npm test"', 'command'],
    ['grep -rn "vitest" .', 'command'],
  ])('tells a test run from a command that only mentions one: %s', (line, kind) => {
    expect(command(line).kind).toBe(kind);
  });

  it.each([
    ['cd /srv/gate && docker compose up -d', 'docker compose up'],
    ['journalctl -u gate', 'journalctl'],
    ['/usr/bin/python3 scripts/export.py --all', 'python3 export.py'],
    ['npm run build', 'npm run build'],
    ['sudo LANG=C systemctl restart gate', 'systemctl restart'],
    ['for f in *; do wc -l $f; done', 'wc'],
    ['git push origin main', 'git push'],
  ])('shortens %s to its program and subcommand', (line, detail) => {
    expect(command(line)).toEqual({ kind: 'command', detail });
  });

  it.each([
    'curl -u admin:hunter2 https://x',
    'sshpass -p hunter2 ssh a',
    'DB_PASS=hunter2 ./run.sh',
    'export DB_PASS=hunter2 && ls',
    'mysql --password "hunter2 two" db',
    'redis-cli -a hunter2 ping',
    'echo hunter2 | docker login --password-stdin',
    'git push https://hunter2@example.com/r.git',
    "DB_PASS='hunter2 two' psql",
    'vault login hunter2',
    'TOKEN=$(echo hunter2 | base64) deploy',
    'TOKEN=`echo hunter2` deploy',
    'KEYS=(a hunter2 b) deploy',
    'PASS=my\\ hunter2 deploy',
    'cat <<EOF > .env\nhunter2 x\nEOF',
    "# don't\ncurl -u a:'hunter2 x' y",
    '"/opt/my app" hunter2',
    'for p in hunter2 b; do curl "$p"; done',
  ])('never shows a value given to a command: %s', (line) => {
    expect(JSON.stringify(command(line))).not.toContain('hunter2');
  });

  it('is nothing when the call does not say what it works on', () => {
    expect(jobStep('bash', {})).toBeNull();
    expect(jobStep('edit', {})).toBeNull();
    expect(jobStep(undefined, {})).toBeNull();
  });

  it('keeps the detail short', () => {
    expect(jobStep('task', { description: 'x'.repeat(200) }).detail).toHaveLength(48);
  });
});

describe('stepText', () => {
  const hosts = [{ id: 'garden', label: 'Bahçe' }, { id: 'local', label: 'Mac' }];
  const command = (line) => stepText('Bash', { command: line }, hosts);

  it.each([
    ['ssh garden "journalctl -u lamp | tail"', 'Bahçe makinesine bağlanıyor'],
    ['ssh -o ConnectTimeout=5 -p 22 me@garden uptime', 'Bahçe makinesine bağlanıyor'],
    ['ssh me@192.0.2.7 uptime', 'Başka bir makineye bağlanıyor'],
    ['cd /srv && npx vitest run a.test.js', 'Testleri çalıştırıyor'],
    ['git -C /srv/app status --short', 'Değişikliklere bakıyor'],
    ['git log --oneline -5', 'Değişikliklere bakıyor'],
    ['git push origin main', 'Değişiklikleri gönderiyor'],
    ['df -h / && du -sh /srv', 'Disk alanına bakıyor'],
    ['sudo journalctl -u lamp -n 50', 'Kayıtlara bakıyor'],
    ['systemctl status lamp', 'Servislere bakıyor'],
    ['systemctl restart lamp', 'Servisi yeniden başlatıyor'],
    ['curl -s https://example.com/?token=abc', 'Bağlantıyı deniyor'],
    ['ls -la /srv', 'Dosyalara bakıyor'],
    ['npm run build', 'Derliyor'],
    ['npm install left-pad', 'Paketleri kuruyor'],
    ['sshpass -p hunter2 whatever', 'Komut çalıştırıyor'],
    ['', 'Komut çalıştırıyor'],
  ])('says what %s does without its arguments', (line, text) => {
    expect(command(line)).toBe(text);
  });

  it('names the file, the site and the helper, masked', () => {
    expect(stepText('Read', { file_path: '/srv/app/lamp.js' }, hosts)).toBe('lamp.js dosyasını okuyor');
    expect(stepText('Edit', { file_path: 'C:\\srv\\lamp.js' }, hosts)).toBe('lamp.js dosyasını düzenliyor');
    expect(stepText('Grep', { pattern: 'password=hunter2' }, hosts)).toBe('Dosyalarda arıyor');
    expect(stepText('WebSearch', { query: 'hava' }, hosts)).toBe("Web'de arıyor");
    expect(stepText('WebFetch', { url: 'https://example.com/a?token=x' }, hosts)).toBe('example.com sayfasına bakıyor');
    expect(stepText('Agent', { description: 'token=abcdefghijkl say' }, hosts)).not.toContain('abcdefghijkl');
  });

  it('names what Vega does with OpenChamber and leaves housekeeping out', () => {
    expect(stepText('mcp__openchamber__openchamber', { action: 'session.create' }, hosts)).toBe('Alt oturum açıyor');
    expect(stepText('mcp__openchamber__openchamber', { action: 'session.messages' }, hosts)).toBe('Oturumlara bakıyor');
    expect(stepText('mcp__openchamber__openchamber_render', {}, hosts)).toBe('Sayfa çiziyor');
    expect(stepText('mcp__other__thing', {}, hosts)).toBe('Araç kullanıyor');
    expect(stepText('ToolSearch', { query: 'x' }, hosts)).toBeNull();
    expect(stepText('TodoWrite', {}, hosts)).toBeNull();
    expect(stepText('AskUserQuestion', { questions: [] }, hosts)).toBeNull();
  });
});
