/**
 * EVERY STOP NEEDS SOMEBODY WHO TAKES IT OVER (Kirin, Dec 24, 3:47 PM: "a stop by warden that no one acknowledges should
 * bubble up to the parent, then to the parent and so on ... get someone intelligent (an agent, or if no agent can ack
 * that, the human to touch it)").
 *
 * This file is the CONTRACT of that: the shapes, the words, the one number, the one door every plugin reports its stops
 * through, the command that answers one, and the two events. The Warden's ladder builds on it; Loops, Usage and Board use
 * the door as an OPTIONAL need (Warden off or absent: their own item stands alone, as today).
 *
 * One OPEN POINT per stop, pause or close. The Warden's OWN stops write it BEFORE the act (so a crash between act and message
 * loses nothing) and settle it as "did not happen" when the act fails; a PLUGIN's stop comes first and is reported after it,
 * through the door below, and the plugin reports it again at its next tick with the same key when that report failed. The parent is ASKED, as a real message that starts a turn;
 * no answer within {@link STOP_STEP_MS} after it could have read it: the next parent up; at most {@link STOP_MAX_STEPS}
 * steps, so a stop reaches the owner within {@link STOP_REACHES_OWNER_WITHIN_MS} however deep the line is.
 *
 * Only the ferret asked, the one above it, or the owner may ack, from the login of the session and never from words. A
 * parent's ack never starts anything by itself. A Warden "No" to a command is NOT a stop and has no ack.
 */
import { defineEvent, definePort } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';

// ── the one number ────────────────────────────────────────────────────────────────────────────────────────────────

/** A step of the ladder: how long one asked ferret has, from when it could have read the question, to ack. */
export const STOP_STEP_MS = 10 * 60_000;
/** At most this many asked ferrets (steps) before the owner, however deep the line of parents is. */
export const STOP_MAX_STEPS = 3;
/** The ONE number every page and sentence says: a stop reaches the owner within this long (30 minutes at the longest). */
export const STOP_REACHES_OWNER_WITHIN_MS = STOP_STEP_MS * STOP_MAX_STEPS;
/** Stops for the same parent within this long are ONE message, and one ack may name them all. */
export const STOP_ONE_MESSAGE_WINDOW_MS = 60_000;
/** A plugin's own card (`ownerCard`) must stand after this many looks of the ladder, else the ladder raises a plain item. */
export const STOP_OWNER_CARD_LOOKS = 2;

// ── the shapes ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What was done: a ferret stopped, a run or loop paused, something closed. */
export const StopKindSchema = z.enum(['stopped', 'paused', 'closed']);
export type StopKind = z.infer<typeof StopKindSchema>;

/** The plugin's own stable key for one stop: for money `loops.money:<stop key>`. Reporting twice with it changes nothing. */
export const StopKeySchema = z.string().min(1).max(200);

export const StopFerretSchema = z.strictObject({
  id: FerretIdSchema,
  name: z.string().min(1).max(80),
  task: z.string().max(200).optional(),
  generation: z.number().int().nonnegative().optional(),
});
export type StopFerret = z.infer<typeof StopFerretSchema>;

/**
 * What a plugin reports through the door. The text is masked BY THE PLUGIN (the Warden masks again what it sends).
 * `ferrets` may be empty (a paused loop); then `lead` names whom to ask first, and with neither there is no parent: the
 * owner at once.
 */
export const StopSchema = z.strictObject({
  key: StopKeySchema,
  kind: StopKindSchema,
  /** Which plugin reports it (its id). */
  by: z.string().min(1).max(64),
  at: InstantSchema,
  ferrets: z.array(StopFerretSchema).max(50),
  /** Whom to ask first; absent = the parent of the ferrets, from their records. */
  lead: FerretIdSchema.optional(),
  /** What happened and why: one plain sentence. */
  sentence: z.string().min(1).max(400),
  /** What can be done now: each a short sentence, a command where there is one. */
  canDo: z.array(z.string().min(1).max(200)).max(6),
  /** The ferret finished its work (it was not stuck): its line in the question says "finished". */
  finished: z.boolean().optional(),
  /** Only the owner can lift the cause (the passkey for more money): the parent still acks, but its question says so. */
  ownerOnly: z.boolean().optional(),
  /**
   * The plugin raises ITS OWN card for the owner when it hears `needs-owner` (event {@link WardenStopNeedsOwner}), under
   * THIS stop's `key`. The ladder then raises no joint item for it. If that key is not open after
   * {@link STOP_OWNER_CARD_LOOKS} looks of the ladder, the ladder raises a plain item under the same key, so no stop ends
   * with nobody told; the plugin's card then takes its place, never a second one.
   */
  ownerCard: z.boolean().optional(),
});
export type Stop = z.infer<typeof StopSchema>;

/** The number the Warden gives an open point; the command answers by it. */
export const StopNumberSchema = z.number().int().positive();

/** Why the owner is the one asked: the parent said so, nobody up the line acked, or there is no parent at all. */
export const NeedsOwnerWhySchema = z.discriminatedUnion('by', [
  z.strictObject({
    by: z.literal('asked'),
    ferret: FerretIdSchema,
    name: z.string().min(1).max(80),
    words: z.string().min(1).max(500),
    amountUsd: z.number().positive().finite().optional(),
  }),
  z.strictObject({ by: z.literal('nobody-acked'), asked: z.array(z.string().min(1).max(80)).max(STOP_MAX_STEPS) }),
  z.strictObject({ by: z.literal('no-parent') }),
]);
export type NeedsOwnerWhy = z.infer<typeof NeedsOwnerWhySchema>;

/** The answer of an ack: it is handled, or the owner is needed (with how much, for money). */
export const StopOutcomeSchema = z.enum(['handled', 'needs-owner']);
export type StopOutcome = z.infer<typeof StopOutcomeSchema>;

/** Who took it over: the ferret asked (its id) or the owner. */
export const StopTakerSchema = z.union([FerretIdSchema, z.literal('owner')]);

export const StopStateSchema = z.enum(['open', 'acked', 'settled']);
export type StopState = z.infer<typeof StopStateSchema>;

/** What `read` says about one key. Unknown keys are simply absent from the answer. */
export const StopReadSchema = z.strictObject({
  key: StopKeySchema,
  /** The number its ack names. */
  id: StopNumberSchema,
  state: StopStateSchema,
  /** When the open point was opened. */
  openedAt: InstantSchema,
  /** The names asked so far, in order ("asked: A, B"). */
  asked: z.array(z.string().min(1).max(80)).max(STOP_MAX_STEPS),
  /** Who took it over, with which words and when (state `acked`). */
  by: StopTakerSchema.optional(),
  /** The name of who took it over, for the page ("taken over by <name>: <words>"). */
  byName: z.string().min(1).max(80).optional(),
  words: z.string().min(1).max(500).optional(),
  /** When it was acked (state `acked`), or when the owner was found to be needed. */
  at: InstantSchema.optional(),
  outcome: StopOutcomeSchema.optional(),
  amountUsd: z.number().positive().finite().optional(),
  /** Why the owner is needed, once it is. */
  needsOwner: NeedsOwnerWhySchema.optional(),
  /** How a settled point ended: by the plugin, or "did not happen". */
  settled: z.string().min(1).max(200).optional(),
});
export type StopRead = z.infer<typeof StopReadSchema>;

// ── the command: fy warden ack ────────────────────────────────────────────────────────────────────────────────────

/**
 * `fy warden ack <number>... "<what happens now>"` takes the stop over: no item for the owner.
 * `fy warden ack <number>... --needs-owner "<why, how much>" [--usd <amount>]` gives the owner the item at once.
 * Without words it is not taken. One ack may name every stop of one message.
 */
export const WardenAckBodySchema = z
  .strictObject({
    numbers: z.array(StopNumberSchema).min(1).max(50),
    outcome: StopOutcomeSchema,
    /** What happens now (handled) or why and how much (needs-owner). */
    words: z.string().trim().min(1).max(500),
    amountUsd: z.number().positive().finite().optional(),
  })
  .refine(ack => ack.amountUsd === undefined || ack.outcome === 'needs-owner', {
    message: 'an amount belongs to --needs-owner',
    path: ['amountUsd'],
  });
export type WardenAckBody = z.infer<typeof WardenAckBodySchema>;

/** What the ack answers: which numbers it took, and which it did not (not asked of this ferret, unknown, already taken). */
export const WardenAckAnswerSchema = z.strictObject({
  taken: z.array(StopNumberSchema),
  refused: z.array(z.strictObject({ id: StopNumberSchema, why: z.string().min(1).max(200) })),
});
export type WardenAckAnswer = z.infer<typeof WardenAckAnswerSchema>;

export const STOP_ACK_COMMAND = 'fy warden ack';

/** The one line that answers: what the question ends with. */
export function ackLine(numbers: readonly number[]): string {
  return `${STOP_ACK_COMMAND} ${numbers.join(' ')} "<what happens now>"`;
}

/**
 * The line that gives the owner the item at once. `--usd <amount>` belongs to an item about MONEY (a plugin's own card,
 * `ownerCard`) and nothing else, or a ferret writes an amount where none belongs.
 */
export function needsOwnerLine(numbers: readonly number[], aboutMoney = false): string {
  return aboutMoney
    ? `${STOP_ACK_COMMAND} ${numbers.join(' ')} --needs-owner "<why, how much>" --usd <amount>`
    : `${STOP_ACK_COMMAND} ${numbers.join(' ')} --needs-owner "<why>"`;
}

// ── the words ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `10 minutes`, `30 minutes`: the one number as the pages and the question say it. */
export function stopMinutes(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return `${String(minutes)} minute${minutes === 1 ? '' : 's'}`;
}

/** What one stop of the question says; the Warden fills it from its open point. */
export interface StopQuestionItem {
  readonly id: number;
  readonly kind: StopKind;
  readonly sentence: string;
  readonly canDo: readonly string[];
  /** The ferret was finished (not stuck): its line says "finished" and asks for nothing urgent. */
  readonly finished?: boolean;
  readonly ownerOnly?: boolean;
  /** The stop is about money (it has an `ownerCard`): the owner line then asks for `--usd`. */
  readonly aboutMoney?: boolean;
}

/**
 * The question a parent gets, ONE message for every stop within {@link STOP_ONE_MESSAGE_WINDOW_MS}: what was stopped and why,
 * what can be done, and the line that answers. It says how long the parent has and what happens after.
 */
export function stopQuestion(items: readonly StopQuestionItem[], parentName: string): string {
  const numbers = items.map(item => item.id);
  const lines = [
    items.length === 1
      ? `${parentName}: the Warden ${verbOf(items[0]?.kind ?? 'stopped')} something that needs somebody to take it over.`
      : `${parentName}: the Warden made ${String(items.length)} stops that need somebody to take them over.`,
  ];
  for (const item of items) {
    lines.push(
      `${String(item.id)}. ${item.finished === true ? '(finished) ' : ''}${item.sentence}`,
      ...item.canDo.map(line => `   - ${line}`),
      ...(item.ownerOnly === true ? ['   Only the owner can lift the cause of this one.'] : []),
    );
  }
  lines.push(
    `Answer within ${stopMinutes(STOP_STEP_MS)}, or it goes to the next one up (the owner within ${stopMinutes(STOP_REACHES_OWNER_WITHIN_MS)}):`,
    ackLine(numbers),
    `If only the owner can handle it: ${needsOwnerLine(numbers, items.some(item => item.aboutMoney === true))}`,
    'An ack starts nothing by itself: say what happens now.',
  );
  return lines.join('\n');
}

function verbOf(kind: StopKind): string {
  return kind === 'stopped' ? 'stopped' : kind === 'paused' ? 'paused' : 'closed';
}

/** Why the owner has the item, as a page or a card says it. */
export function needsOwnerWords(why: NeedsOwnerWhy): string {
  if (why.by === 'asked')
    return `${why.name} asked for you: ${why.words}${why.amountUsd === undefined ? '' : ` (about $${String(why.amountUsd)})`}`;
  if (why.by === 'nobody-acked')
    return `nobody took it over (asked ${why.asked.join(', ')}; ${stopMinutes(STOP_REACHES_OWNER_WITHIN_MS)} at most)`;
  return 'it has no parent to ask';
}

/** The line of a stop on a page: taken over by whom with which words, or open since when and whom it asked. */
export function stopReadWords(read: StopRead): string {
  if (read.state === 'settled') return `settled: ${read.settled ?? 'it is over'}`;
  if (read.state === 'acked')
    return `taken over by ${read.by === 'owner' ? 'you' : (read.byName ?? 'its parent')}: ${read.words ?? ''}`;
  // The time is left to the page (it says it in the owner's own zone); no sentence here carries an ISO or UTC time.
  return `open, asked: ${read.asked.length === 0 ? 'nobody yet' : read.asked.join(', ')}`;
}

// ── the one door for every plugin ─────────────────────────────────────────────────────────────────────────────────

/**
 * What a plugin uses to report its stops (Loops, Usage, Board; an OPTIONAL need). The stop comes first, `report` after it,
 * and a failed report never holds a stop up: the plugin reports again at its next tick, with the same key.
 */
export interface WardenOpenStopsApi {
  /** Idempotent by `stop.key`: reporting twice changes nothing and answers the same id. */
  report(stop: Stop): Promise<{ readonly id: number }>;
  /** The plugin says it is over by itself (all runs settled, the limit raised). Unknown or settled keys: nothing. */
  settle(key: string, why: string): Promise<void>;
  /** The state of each key; a key never reported is absent. */
  read(keys: readonly string[]): Promise<readonly StopRead[]>;
}
export const WardenOpenStopsPort = definePort<WardenOpenStopsApi>('warden.open-stops');

// ── the two events ────────────────────────────────────────────────────────────────────────────────────────────────

/** Somebody took a stop over (a ferret, or the owner). The truth is {@link WardenOpenStopsApi.read}. */
export const WardenStopAcked = defineEvent(
  'warden.stop-acked',
  z.strictObject({
    key: StopKeySchema,
    by: StopTakerSchema,
    words: z.string().min(1).max(500),
    at: InstantSchema,
    outcome: StopOutcomeSchema,
  }),
);

/**
 * The owner is needed for this stop: the parent said `--needs-owner`, nobody up the line acked within
 * {@link STOP_REACHES_OWNER_WITHIN_MS}, or there is no parent. A plugin whose stop says `ownerCard: true` raises ITS card
 * for it under the stop's key (for money with the amount and the passkey); any other stop gets the Warden's one joint item.
 */
export const WardenStopNeedsOwner = defineEvent(
  'warden.stop-needs-owner',
  z.strictObject({
    key: StopKeySchema,
    at: InstantSchema,
    /** The parent's words, or the sentence of `why` when nobody gave any. */
    words: z.string().min(1).max(500),
    why: NeedsOwnerWhySchema,
    amountUsd: z.number().positive().finite().optional(),
  }),
);
