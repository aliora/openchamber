import fs from 'node:fs';
import path from 'node:path';
import { maskSecrets as maskLogSecrets } from './conversation-log.js';

const MAX_LOG_BYTES = 5 * 1024 * 1024;
// The shared mask lacks URL credentials (`postgres://user:pass@host`) for now; kept here until it has them.
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^:@\s/]*:)[^@\s]+@/gi;

export const maskSecrets = (text) => maskLogSecrets(String(text ?? '')).replace(URL_CREDENTIALS, '$1***@');

/**
 * The permission audit log (`vega/auto-approvals.jsonl`): grants, revokes, automatic approvals and blocked
 * irreversible requests, one JSON line each. Owner-only, rotated at 5 MB with one old file kept.
 */
export function createApprovalAudit({ logPath, now = Date.now, logger = console }) {
  const rotate = () => {
    try {
      if (fs.statSync(logPath).size >= MAX_LOG_BYTES) fs.renameSync(logPath, `${logPath}.1`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  };

  return (entry) => {
    if (!logPath) return;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      rotate();
      fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date(now()).toISOString(), ...entry })}\n`, { mode: 0o600 });
    } catch (error) {
      logger.warn('[vega] approval audit write failed:', error.message);
    }
  };
}
