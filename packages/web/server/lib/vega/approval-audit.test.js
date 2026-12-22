import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createApprovalAudit, maskSecrets } from './approval-audit.js';

describe('approval audit', () => {
  it('masks values after token=, password=, secret=, key=, Authorization: and Bearer, and URL passwords', () => {
    expect(maskSecrets('curl -H "Authorization: Bearer abc" https://u:pw@x.dev?api_key=k1&token=t1 PASSWORD=p1 secret=s1')).toBe(
      'curl -H "Authorization: Bearer ***" https://u:***@x.dev?api_key=***&token=*** PASSWORD=*** secret=***',
    );
  });

  it('masks key formats, glued passwords and connection strings like the conversation log does', () => {
    expect(maskSecrets('curl -H "x-goog-api-key: AIzaSyD1234567890123456789012345678901" https://x')).toBe('curl -H "x-goog-api-key: ***" https://x');
    expect(maskSecrets('mysql -u root -pMySecretPass mydb')).toBe('mysql -u root -p*** mydb');
    expect(maskSecrets('GH=ghp_123456789012345678901234 sk-abcdefghijklmnopqrstuvwx')).toBe('GH=*** ***');
    expect(maskSecrets('DATABASE_URL=postgres://admin:SuperSecret123@db:5432/prod')).toBe('DATABASE_URL=postgres://admin:***@db:5432/prod');
  });

  it('rotates at 5 MB and keeps one old file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-audit-'));
    const logPath = path.join(dir, 'auto-approvals.jsonl');
    fs.writeFileSync(logPath, 'x'.repeat(5 * 1024 * 1024));
    const write = createApprovalAudit({ logPath });

    write({ event: 'grant' });

    expect(fs.statSync(`${logPath}.1`).size).toBe(5 * 1024 * 1024);
    expect(JSON.parse(fs.readFileSync(logPath, 'utf8'))).toMatchObject({ event: 'grant' });
  });

  it('warns instead of throwing when the log cannot be written', () => {
    const logger = { warn: vi.fn() };
    const write = createApprovalAudit({ logPath: '/dev/null/vega/audit.jsonl', logger });
    expect(() => write({ event: 'grant' })).not.toThrow();
    expect(logger.warn).toHaveBeenCalled();
  });
});
