import { describe, expect, it } from 'vitest';

import { activityKind, activityLabel } from './activity.js';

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
