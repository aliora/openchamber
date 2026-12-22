import { describe, expect, it } from 'vitest';

import { maskSecrets as logMask } from './conversation-log.js';
import { excerptLines } from './read-tools.js';
import { maskSecrets } from './secret-mask.js';

describe('maskSecrets', () => {
  it('hides the password of a URL and keeps the user and host', () => {
    expect(maskSecrets('DATABASE_URL=postgres://admin:SuperSecret123@db:5432/prod')).not.toContain('SuperSecret123');
    expect(maskSecrets('git clone https://user:ghp_12345@git.example.com/r.git')).toBe('git clone https://user:***@git.example.com/r.git');
    expect(maskSecrets('redis://:hunter2@cache:6379')).toBe('redis://:***@cache:6379');
    expect(maskSecrets('see http://localhost:8080/path@v2')).toBe('see http://localhost:8080/path@v2');
  });

  it('is the one the conversation log and the read tools use', () => {
    expect(logMask).toBe(maskSecrets);
    expect(excerptLines(Buffer.from('DB=mysql://root:toor@db/app\n'), { lines: 5 }).text).toBe('DB=mysql://root:***@db/app');
  });
});
