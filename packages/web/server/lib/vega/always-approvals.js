import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const typeSchema = z.object({
  kind: z.string().min(1),
  tool: z.string().optional(),
  rule: z.string().optional(),
  irreversible: z.boolean(),
});
const ruleSchema = typeSchema.extend({
  id: z.string().min(1),
  example: z.string(),
  createdAt: z.number(),
  platform: z.string(),
  method: z.enum(['faceid', 'button']),
});
const fileSchema = z.object({ rules: z.array(z.unknown()) });

// Rules that caught something whose content the request does not show (a script, a playbook, inline code, `$CMD`), or
// that the owner marked as critical: the next one of the same rule may do anything, so each one is asked.
// So is every payment, every lock or alarm, every bulk change, every new or newly public repository, and every HTTP DELETE: one URL deletes a label and the next a repository.
// What reaches other people or deletes through a connector is opened for one day at most (today-approvals.js).
const ASK_EACH_TIME = /(^|\+)(opaque-[a-z]+|git-config-override|critical-pattern|payment-tool|security-device|bulk-change|repo-create|repo-public|send-outside|event-invite|share-publish|tool-delete|patch-unreadable|delete-in-code|payment-(script|command)|delete-(http|gh-api)|deploy-(script|ansible|workflow|store))(?=\+|$)/;

/**
 * What one "always approve" covers: a kind of action, and for a tool permission the tool. An irreversible one is also
 * named by every rule that caught it (`delete-rm+git-push-force`) and matches only the same set, so always approving
 * `rm` never lets `rm x && git push --force` through. Null when no "always approve" can be given.
 */
export const approvalTypeOf = ({ kind, tool, irreversible, rule }) => {
  const subject = { kind, tool: tool === undefined ? undefined : String(tool).toLowerCase() };
  if (!irreversible) return { ...subject, irreversible: false };
  if (!rule || ASK_EACH_TIME.test(rule)) return null;
  return { ...subject, rule: rule.split('+').sort().join('+'), irreversible: true };
};

/** An ordinary shell command is named by the programs it runs, so always approving `ls` opens only `ls`. */
export const permissionType = (kind, tool, { tier, rule, programs }) => {
  if (programs === null) return null;
  const type = approvalTypeOf({ kind, tool: tool ?? '', irreversible: tier === 'irreversible', rule });
  return programs ? { ...type, rule: programs.join('+') } : type;
};

const sameType = (rule, type) =>
  rule.kind === type.kind && rule.tool === type.tool && rule.rule === type.rule && rule.irreversible === type.irreversible;

/** Whether every program of an ordinary shell command was always approved, by one rule or by several. */
const programsCovered = (rules, type) => {
  if (type.irreversible || !type.rule) return false;
  const approved = new Set(
    rules.filter((rule) => !rule.irreversible && rule.kind === type.kind && rule.tool === type.tool).flatMap((rule) => rule.rule?.split('+') ?? []),
  );
  return type.rule.split('+').every((program) => approved.has(program));
};

const readRules = (file, logger) => {
  try {
    const { rules } = fileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return rules.flatMap((rule) => ruleSchema.safeParse(rule).data ?? []);
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn('[vega] always-approvals.json ignored:', error.message);
    return [];
  }
};

/**
 * The owner's "always approve" rules (`vega/always-approvals.json`): kept on the server, so every device shares them,
 * until they are removed in Settings. A rule covers its own type only: one given on an ordinary card does not cover the
 * irreversible form of the same action, nor the other way round.
 */
export function createAlwaysApprovals({ file, now = Date.now, logger = console }) {
  let rules = readRules(file, logger);

  const save = (next) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ rules: next }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
    rules = next;
  };

  return {
    list: () => rules,
    covers: (type) => type !== null && (rules.some((rule) => sameType(rule, type)) || programsCovered(rules, type)),
    add(type, { example, platform, method }) {
      const rule = { ...typeSchema.parse(type), id: crypto.randomUUID(), example, createdAt: now(), platform, method };
      save([...rules.filter((existing) => !sameType(existing, type)), rule]);
      return rule;
    },
    remove(id) {
      const removed = rules.find((rule) => rule.id === id);
      if (removed) save(rules.filter((rule) => rule !== removed));
      return removed ?? null;
    },
  };
}
