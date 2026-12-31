/**
 * ASK ME: a ferret's `gh` command whose row stands at Ask me goes to the person as one question, and a yes lets exactly that command
 * through, once (docs/secrets.md, "The question at Ask me"). This file says which rows ask, what a run is judged by once it was asked, and
 * what is kept about a ferret's questions. The question itself, the reading of GitHub and the send are the daemon's.
 */
import { z } from 'zod';
import { defineState } from '@ferretry/kernel/contract';
import { GitAccountIdSchema } from './wire.ts';
import { GH_ROWS, START_RULES, type GhRow, type GhRules } from './gh-acts.ts';
import { widenGhAsks } from './gh-asks.upgrade.ts';

/** The rows a question can be asked for. Every other row at Ask me is refused with its sentence, as before. */
export const ASKING_ROWS = [
  'work',
  'draft',
  'branch',
  'label',
  'workflow',
  'release',
  'variable',
  'delete',
] as const satisfies readonly GhRow[];

/** The rows of a command that stand at Ask me and can be asked. While the file is damaged nothing is asked: every row that writes is closed. */
export const askedRows = (rows: readonly GhRow[], rules: GhRules): readonly GhRow[] =>
  rules.damaged
    ? []
    : rows.filter(
        row => (ASKING_ROWS as readonly GhRow[]).includes(row) && (rules.rows[row] ?? GH_ROWS[row].start) === 'ask',
      );

/** The same rules with these rows open, and only where they stand at Ask me: a yes never opens a row that is Off, nor a damaged file. */
export const rulesOnceAsked = (rules: GhRules, asked: readonly GhRow[]): GhRules => {
  const open = askedRows(asked, rules);
  return open.length === 0
    ? rules
    : { ...rules, rows: { ...rules.rows, ...Object.fromEntries(open.map(row => [row, 'on'])) } };
};

/**
 * The start values with these rows open, a row that is Off too: the person let one refused command through and is the one who runs it
 * (docs/bypass.md). Never for a ferret's own run.
 */
export const rulesLetThrough = (rows: readonly GhRow[]): GhRules => ({
  ...START_RULES,
  rows: { ...START_RULES.rows, ...Object.fromEntries(rows.map(row => [row, 'on'])) },
});

/** How long a question stays open, and how long an answer counts from the press. */
export const GH_ASK_HOURS = 24;
export const GH_YES_MINUTES = 30;
/** How many questions one ferret may have open at once. */
export const MAX_OPEN_GH_ASKS = 3;

const Hash = z.string().regex(/^[0-9a-f]{64}$/u);

/** What a long yes ("For 1 hour", "For today") opens: this row, in this repository, while the same people can see it, as this account. */
const GhLeaveSchema = z.strictObject({
  project: z.string().min(1).max(100),
  account: GitAccountIdSchema,
  repo: z.string().min(3).max(200),
  seenBy: z.string().min(1).max(100),
  row: z.enum(ASKING_ROWS),
});
export type GhLeave = z.infer<typeof GhLeaveSchema>;

/** The number of a question, as the agenda writes it. */
export const AskNumberSchema = z.string().regex(/^A[1-9][0-9]*$/u);

/** What the person allowed for a while and still stands, for the page: whose, what, where and until when. Never a command. */
export const GhLeavesSchema = z.strictObject({
  leaves: z.array(
    z.strictObject({
      ask: AskNumberSchema,
      ferret: z.string().min(1).max(160),
      /** Its callsign, while Ferrets knows it. */
      name: z.string().max(160).optional(),
      row: z.enum(ASKING_ROWS),
      repo: z.string().max(200),
      until: z.iso.datetime(),
    }),
  ),
});
export type GhLeaveLine = z.infer<typeof GhLeavesSchema>['leaves'][number];

const GhAsksSchema = z.strictObject({
  format: z.literal(2),
  asks: z
    .array(
      z.strictObject({
        /** The command as the ferret gave it. */
        act: Hash,
        /** Exactly what was shown and a yes lets through: the final command and what GitHub had then. */
        identity: Hash,
        ask: AskNumberSchema,
        at: z.number().int().nonnegative(),
        used: z.boolean(),
        /** The question has the long buttons. It only says where to look: whether a leave stands is read from the person's answer. */
        leave: GhLeaveSchema.optional(),
        /** The long yes stands in the security log. */
        logged: z.boolean().optional(),
      }),
    )
    .max(100),
});
export type GhAsks = z.infer<typeof GhAsksSchema>;

/**
 * One ferret's questions, one file per ferret (its name is the hash of the ferret's id): hashes, the question's number and the row and
 * repository of a long yes, never the command.
 * A yes counts only through this file. A file that cannot be read is no question, so the person is asked anew.
 */
export const GhAsksState = defineState({
  name: 'gh-asks',
  path: 'gh-asks/*.json',
  store: 'json',
  maxBytes: 65_536,
  format: 2,
  upgrade: { from: 1, run: widenGhAsks },
  schema: GhAsksSchema,
  onDamaged: { narrower: 'reads as no question: a yes given before counts for nothing and the person is asked anew' },
});
