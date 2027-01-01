import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { ownersWordsAreApproved } from './rules.upgrade.ts';

/**
 * THE OWNER'S RULES A FERRET KEEPS (the owner, 2026-12-24: "stop asking" said once holds for the whole session, and a later rule on the
 * same subject replaces the older one). A rule is a standing instruction in the owner's own words; it is NOT a work order and NOT a
 * question: those live on tasks, topics and items and are not kept twice. One small file per ferret, `state/asks/rules/<ferret>.json`:
 * no field in ferret.json, no table, no format raise anywhere else.
 *
 * A rule holds as the owner's only after THEIR yes: what a ferret writes down waits, whatever it says and wherever its words stand.
 */

/** A rule is the part of the owner's words that is the rule: a plain line of at most this many characters. */
export const RULE_MAX_CHARACTERS = 2000;

/** The refusal code of words over the limit: the rules panel words that refusal itself, by this code and never by the daemon's sentence. */
export const RULE_TOO_LONG_CODE = 'rule_too_long';

/** The refusal code of a yes to a rule that is no longer there: nothing was approved, and the page shows the list anew. */
export const RULE_MOVED_CODE = 'rule_moved';

/** The most rules at once, those that wait among them; the next is refused until one is replaced or dropped. */
export const RULES_IN_FORCE_MAX = 200;
/** Of the rules that ended (replaced or dropped) this many, the newest, stay. */
export const RULES_ENDED_KEPT = 100;

/** `R1`, `R2`, …: numbered per ferret, never used twice. */
const RuleIdSchema = z.string().regex(/^R[1-9][0-9]{0,5}$/u, 'a rule id looks like R1');

const RuleSchema = z.strictObject({
  id: RuleIdSchema,
  /** The owner's exact words. */
  words: z.string().min(1).max(RULE_MAX_CHARACTERS),
  /** When it was made, by the daemon's clock. */
  at: z.string().min(1).max(40),
  /**
   * Where the words come from, said by the daemon, never by the ferret: `owner-message` when they stand whole in a message the owner sent this
   * ferret (or the owner typed them on their own device), `ferret-note` when they do not, or when the owner's messages could not be read.
   */
  source: z.enum(['owner-message', 'ferret-note']),
  /** Who wrote this version: set by the daemon from the credential, never from the body. A rule a ferret wrote is not the owner's word. */
  writtenBy: z.enum(['ferret', 'owner']),
  /** When the owner said yes to it (or wrote it). Absent: it waits for their yes, and until then it is the ferret's own note. */
  approvedAt: z.string().min(1).max(40).optional(),
  /** On a rule that waits: the rule in force it takes over from with the owner's yes. Until then that one holds. */
  replaces: RuleIdSchema.optional(),
  /** When it ended, and who ended it; with `replacedBy` (the rule that took over) or `dropped`. */
  endedAt: z.string().min(1).max(40).optional(),
  endedBy: z.enum(['owner', 'ferret']).optional(),
  replacedBy: RuleIdSchema.optional(),
  dropped: z.literal(true).optional(),
});
export type Rule = z.infer<typeof RuleSchema>;

const RulesFileSchema = z.strictObject({
  /** The number the last rule got: the next is one more, so an id is never used twice even when its rule is gone from the history. */
  last: z.number().int().nonnegative(),
  rules: z.array(RuleSchema).max(RULES_IN_FORCE_MAX + RULES_ENDED_KEPT),
  /** The one item this ferret chose to show its rules on; absent means none. */
  agendaItem: z
    .string()
    .regex(/^A[1-9][0-9]*$/u)
    .optional(),
});
export type RulesFile = z.infer<typeof RulesFileSchema>;

/**
 * `state/asks/rules/<ferret>.json`. A damaged file reads as no rules and says so; it is never written over (the kernel's
 * preservation rule), so the owner's words are kept for repair.
 */
export const AsksRulesFile = defineState({
  name: 'rules',
  path: 'rules/*.json',
  store: 'json',
  format: 2,
  // Format 1 knew no yes: the owner's words held at once, and go on holding; a ferret's own notes wait. It also kept fewer and shorter rules,
  // which only widens (docs/upgrade-step.md).
  upgrade: { from: 1, run: ownersWordsAreApproved },
  schema: RulesFileSchema,
  mode: 0o600,
  // 200 in force and 100 ended, each at most 2,000 characters of words (3 bytes each at the very most, plus its fields): under this.
  maxBytes: 2 * 1024 * 1024,
  onDamaged: {
    narrower: 'a damaged rules file reads as no rules, is named in the answer, and is never written over',
  },
});

/** What a ferret (or the owner) asks of one ferret's rules, as one action. The actor comes from the credential, never from the body. */
export const RuleActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), words: z.string().max(4_000) }),
  z.strictObject({ action: z.literal('replace'), id: RuleIdSchema, words: z.string().max(4_000) }),
  z.strictObject({ action: z.literal('drop'), id: RuleIdSchema }),
  z.strictObject({ action: z.literal('on'), item: z.string().regex(/^A[1-9][0-9]*$/u) }),
  /** The owner's yes to the rules that were on their screen, by number: a rule's words never change under its number. All of them, or none. */
  z.strictObject({ action: z.literal('approve'), ids: z.array(RuleIdSchema).min(1).max(RULES_IN_FORCE_MAX) }),
]);
export type RuleAction = z.infer<typeof RuleActionSchema>;

/** What `GET …/agenda-rules` answers: the rules in force and those that wait for the owner's yes, oldest first; with `?all=1` the history too. */
export const RulesReadSchema = z.strictObject({
  inForce: z.array(RuleSchema),
  waiting: z.array(RuleSchema),
  /** Only present while the chosen item is open and belongs to this ferret. */
  agendaItem: z.string().optional(),
  ended: z.array(RuleSchema).optional(),
  /** Set when the file is damaged: the sentence. The rules are then read as none. */
  damaged: z.string().optional(),
});
export type RulesRead = z.infer<typeof RulesReadSchema>;

/** What a write answers: the rule it made or changed, and every rule now, apart as in {@link RulesReadSchema}. */
export const RulesDoneSchema = z.strictObject({
  rule: RuleSchema.optional(),
  /** The same words were there already, or every rule was approved before: nothing new was made. */
  same: z.literal(true).optional(),
  inForce: z.array(RuleSchema),
  waiting: z.array(RuleSchema),
  agendaItem: z.string().optional(),
});
export type RulesDone = z.infer<typeof RulesDoneSchema>;
