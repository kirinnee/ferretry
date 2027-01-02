/**
 * EVERY STOP NEEDS SOMEBODY WHO TAKES IT OVER (Sam, Dec 24, 3:47 PM: "a stop by warden that no one acknowledges should
 * bubble up to the parent, then to the parent and so on ... get someone intelligent (an agent, or if no agent can ack
 * that, the human to touch it)").
 *
 * This file is the CONTRACT of that: the shapes, the words, the one number, the one door every plugin reports its stops
 * through, the command that answers one, and the two events. The Warden's ladder builds on it; Loops, Usage and Board use
 * the door as an OPTIONAL need (Warden off or absent: their own item stands alone, as today).
 *
 * One OPEN POINT per stop, pause or close. The Warden's OWN stops write it BEFORE the act (so a crash between act and message
 * loses nothing) and settle it as "did not happen" when the act fails; a PLUGIN's stop comes first and is reported after it,
 * through the door below, and the plugin reports it again at its next tick with the same key when that report failed.
 * The parent is ASKED, as a real message that starts a turn (never one that starts an ENDED ferret). Time is counted from the
 * ASKING, never from when the parent could have read: no answer within {@link STOP_STEP_MS} of the asking and the next parent
 * up is asked; at most {@link STOP_MAX_STEPS} steps; and {@link STOP_REACHES_OWNER_WITHIN_MS} after the stop itself is a HARD
 * end, whatever the steps did (a parent in one long turn, or asleep, cannot make it longer).
 *
 * Only the ferret asked, the one above it, or the owner may ack, from the login of the session and never from words. A
 * parent's ack never starts anything by itself. A Warden "No" to a command is NOT a stop and has no ack. A stop of FINISHED
 * work is told once, needs no ack and never climbs to the owner.
 *
 * Every text in here is ONE LINE: a ferret reads a message as numbered lines and commands, and a title with a line break must
 * not be able to write its own "2. ..." or its own answer line. What a PLUGIN reports (a name, a task, a sentence, what can be done)
 * comes from an error message or a card title, so it is NEVER refused: a line break or tab becomes one space, a hidden character
 * is dropped, and it is clipped at a word; a text with nothing left gets a sentence of its own put in its place ("stopped, no
 * reason given"), because a stop that could never be reported would leave nobody told, which is what this is against. Only the
 * keys (`key`, `by`) stay exact and refused. What a FERRET answers (the words of an ack) stays refused with a clear sentence: it
 * reads it and answers again. Words that come from a ferret are put in quotes where they are said.
 *
 * A stop reported LATE (the Warden was off, the computer slept) can be over its hard end before anybody was asked
 * ({@link stopIsLate}): it goes to the owner AT ONCE, and as ONE item for all of them, not one each.
 */
import { defineEvent, definePort, policyRef, visibleControls } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';

/** What the audit log records of an answer: who answered which stop, and how (names and ids, never the words). */
export const WARDEN_STOP_ACKED_AUDIT = policyRef('audit', 'warden.stop-acked');

// ── the one number, and the clock ─────────────────────────────────────────────────────────────────────────────────

/** A step of the ladder: how long one asked ferret has, counted from the ASKING, to ack. */
export const STOP_STEP_MS = 10 * 60_000;
/** At most this many asked ferrets (steps) before the owner, however deep the line of parents is. */
export const STOP_MAX_STEPS = 3;
/** The ONE number every page and sentence says: a stop reaches the owner within this long of the stop itself (30 minutes). */
export const STOP_REACHES_OWNER_WITHIN_MS = STOP_STEP_MS * STOP_MAX_STEPS;
/** Stops for the same parent within this long are ONE message, and one ack may name them all. */
export const STOP_ONE_MESSAGE_WINDOW_MS = 60_000;
/** A plugin's own card (`ownerCard`) must stand after this many looks of the ladder, else the ladder raises a plain item. */
export const STOP_OWNER_CARD_LOOKS = 2;

/** The hard end of an open point: {@link STOP_REACHES_OWNER_WITHIN_MS} after the stop (`at`), whatever the steps did. */
export const stopHardEndMs = (stopAtMs: number): number => stopAtMs + STOP_REACHES_OWNER_WITHIN_MS;

/**
 * Whether a stop is already over its hard end when it is first looked at (the Warden was off, the computer slept): nobody is asked,
 * it goes to the owner AT ONCE, and all such stops are ONE item for the owner, not one each.
 */
export const stopIsLate = (stopAtMs: number, nowMs: number): boolean => nowMs >= stopHardEndMs(stopAtMs);

/** Whether the parent asked at `askedAtMs` has run out of its step: counted from the ASKING. */
export const stopStepIsOver = (askedAtMs: number, nowMs: number): boolean => nowMs - askedAtMs >= STOP_STEP_MS;

/**
 * Whether the owner is due: the hard end has come, or {@link STOP_MAX_STEPS} parents were asked and the last one's step is over.
 * `askedAtMs` is when each parent was asked, in order. Nobody to ask (every parent passed over) is the owner at once and is
 * decided by the caller, not here.
 */
export function stopOwnerDue(stopAtMs: number, askedAtMs: readonly number[], nowMs: number): boolean {
  if (stopIsLate(stopAtMs, nowMs)) return true;
  const last = askedAtMs.at(-1);
  return askedAtMs.length >= STOP_MAX_STEPS && last !== undefined && stopStepIsOver(last, nowMs);
}

/**
 * What a parent is, to the ladder. Only a `ready` one is asked; every other is passed over AT ONCE (no 10 minutes spent on it),
 * and the message NEVER starts an ended or stopped ferret (that costs money and may undo the very stop).
 */
export const StopParentStateSchema = z.enum([
  'ready',
  'ended',
  'at-its-limit',
  'waiting-for-an-answer',
  'stopped',
  'in-this-stop',
]);
export type StopParentState = z.infer<typeof StopParentStateSchema>;
export const parentCanBeAsked = (state: StopParentState): boolean => state === 'ready';

// ── one-line text ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a text is one visible line: no line break, tab or hidden character (the kernel's one rule, `visibleControls`). */
export const isOneLine = (text: string): boolean => visibleControls(text) === text && !/[\n\r\t]/u.test(text);

/** Cut a text at a word so that it is at most `max` characters, with an ellipsis; a text that fits is returned as it was. */
export function clipAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const LINE_BREAKS = /[\n\r\t\u2028\u2029]+/gu;

/** A text made ONE line: line breaks and tabs become one space, hidden characters are dropped, runs of spaces become one. */
export function foldLine(text: string): string {
  let out = '';
  for (const char of text.slice(0, 5000).replace(LINE_BREAKS, ' ')) out += visibleControls(char) === char ? char : '';
  return out.replace(/ {2,}/gu, ' ').trim();
}

/**
 * A name or sentence a stop carries: made ONE line ({@link foldLine}), CLIPPED at a word if long, and NEVER refused for what it
 * holds; a text with nothing left becomes `fallback`.
 */
const folded = (max: number, fallback = 'no words given') =>
  z.string().transform(text => clipAtWord(foldLine(text) || fallback, max));
/** A key or an id: one line, never clipped (a clipped key would name another thing). */
const exactLine = (max: number) =>
  z.string().min(1).max(max).refine(isOneLine, { message: 'one line, no line break and no hidden character' });

/**
 * One line of what can be done. A line that begins with a command (`fy ...`) and is too long is NOT cut (half a command is worse than
 * none): it becomes "see the ferret".
 */
const canDoLine = z.string().transform(text => {
  const one = foldLine(text);
  return one.startsWith('fy ') && one.length > STOP_CAN_DO_LENGTH
    ? 'see the ferret'
    : clipAtWord(one, STOP_CAN_DO_LENGTH);
});
const STOP_CAN_DO_LENGTH = 200;

/** At most this many ferrets and what-can-be-done lines are kept in a stop; the rest are counted ("and N more"), never refused. */
export const STOP_MAX_FERRETS = 50;
export const STOP_MAX_CAN_DO = 6;

/** What can be done: empty lines dropped; more than {@link STOP_MAX_CAN_DO}: the first ones and "and N more". */
function keepCanDo(lines: readonly string[]): string[] {
  const kept = lines.filter(line => line !== '');
  if (kept.length <= STOP_MAX_CAN_DO) return kept;
  return [...kept.slice(0, STOP_MAX_CAN_DO - 1), `and ${String(kept.length - (STOP_MAX_CAN_DO - 1))} more`];
}

/** Words that came from a ferret, in quotes, so they cannot pass for the contract's own sentence. */
export const quoted = (words: string): string => `"${words.replaceAll('"', "'")}"`;

// ── the shapes ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What was done: a ferret stopped, a run or loop paused, something closed. */
export const StopKindSchema = z.enum(['stopped', 'paused', 'closed']);
export type StopKind = z.infer<typeof StopKindSchema>;

/**
 * The plugin's own stable key for one stop: for money `loops.money:<stop key>`. Reporting twice with it changes nothing, and a
 * key that is already ACKED or SETTLED stays so: a plugin that reports again after every restart never reopens it.
 */
export const StopKeySchema = exactLine(200);

export const StopFerretSchema = z.strictObject({
  id: FerretIdSchema,
  name: folded(80, 'unnamed ferret'),
  task: folded(200, 'untitled').optional(),
  generation: z.number().int().nonnegative().optional(),
});
export type StopFerret = z.infer<typeof StopFerretSchema>;

/**
 * What a plugin reports through the door. The text is masked BY THE PLUGIN (the Warden masks again what it sends). `ferrets`
 * may be empty (a paused loop); then `lead` names whom to ask first, and with neither there is no parent: the owner at once.
 * A sentence that is too long is CLIPPED at a word, never refused: a report must not fail for ever over its length.
 */
const StopShape = z.strictObject({
  key: StopKeySchema,
  kind: StopKindSchema,
  /** Which plugin reports it (its id). */
  by: exactLine(64),
  at: InstantSchema,
  ferrets: z.array(StopFerretSchema),
  /** How many ferrets were left out of `ferrets` (the first 50 are kept, see STOP_MAX_FERRETS); the question says "and N more". */
  moreFerrets: z.number().int().positive().optional(),
  /** What it is about when no ferret is named (a loop's task, a run): one line. */
  subject: folded(120, 'something').optional(),
  /** Whom to ask first; absent = the parent of the ferrets, from their records. */
  lead: FerretIdSchema.optional(),
  /** What happened and why: one plain line. */
  sentence: folded(400, 'stopped, no reason given'),
  /** What can be done now: each a short line, a command where there is one. */
  canDo: z.array(canDoLine).transform(keepCanDo),
  /**
   * The work was FINISHED (the ferret was not stuck): the stop is told once, needs no ack, and NEVER climbs to the owner, so no
   * item is raised for a closed helper.
   */
  finished: z.boolean().optional(),
  /**
   * Only the owner can lift the cause (the passkey for more money). The parent still acks (what happens to the task meanwhile),
   * and its question says so; but `handled` on such a stop settles the LADDER only: the plugin's own card for the owner stays open.
   */
  ownerOnly: z.boolean().optional(),
  /**
   * The raise key of the plugin's OWN card for the owner, raised by the plugin when it hears `needs-owner` (event
   * {@link WardenStopNeedsOwner}); several stops may name the same card, and the ladder looks for THAT key. The ladder then
   * raises no joint item for the stop. If that key is not open after {@link STOP_OWNER_CARD_LOOKS} looks of the ladder, the ladder
   * raises a plain item under the same key, so no stop ends with nobody told; the plugin's card then takes its place, never a
   * second one. Today only money has one, so a stop with an `ownerCard` is "about money" for the words of its question.
   */
  ownerCard: exactLine(200).optional(),
  /**
   * No login has room for this ferret: ONE ferret above hears ONE line, "for your information, no answer needed": the first ferret above that
   * a person drives, else the nearest lead still there, else nobody, and never the one that is asked first (it has the question). The value names
   * the EPISODE (the login and its reset or sign-in): stops of one episode share it, so ten ferrets of one login are one line for the
   * hearer, and it is never sent again for the same hearer and episode.
   */
  tellLeads: exactLine(200).optional(),
  /** The owner already has an item of their own for this (Logins' "needs signing in again"): the ladder climbs but raises no second item. */
  ownerHasItem: z.boolean().optional(),
});

const keepFirstFerrets = <
  T extends { readonly ferrets: readonly unknown[]; readonly moreFerrets?: number | undefined },
>(
  stop: T,
) => ({
  ...stop,
  ferrets: stop.ferrets.slice(0, STOP_MAX_FERRETS),
  ...(stop.ferrets.length > STOP_MAX_FERRETS || stop.moreFerrets !== undefined
    ? { moreFerrets: Math.max(0, stop.ferrets.length - STOP_MAX_FERRETS) + (stop.moreFerrets ?? 0) }
    : {}),
});

export const StopSchema = StopShape.transform(keepFirstFerrets);
/**
 * A stop as it is STORED in `stops.json`: every field but the two chain facts (`tellLeads`, `ownerHasItem`), which are kept in their
 * own small file (`stop-chains.json`) so that `stops.json` keeps exactly the shape the build before reads.
 */
export const StoredStopSchema = StopShape.omit({ tellLeads: true, ownerHasItem: true }).transform(keepFirstFerrets);
export type Stop = z.infer<typeof StopSchema>;
/** What a plugin hands to `report`: its own words as they are; the Warden makes them one line and keeps the first ones. */
export type StopInput = z.input<typeof StopSchema>;

/**
 * The number the Warden gives an open point; the command answers by it. Numbers are never used again, also not after a
 * restart.
 */
export const StopNumberSchema = z.number().int().positive();

/**
 * Why the owner is the one asked: the parent said so, nobody up the line acked, no parent could be asked (each passed over),
 * or there is no parent at all.
 */
export const NeedsOwnerWhySchema = z.discriminatedUnion('by', [
  z.strictObject({
    by: z.literal('asked'),
    ferret: FerretIdSchema,
    name: folded(80),
    words: folded(500),
    /** What the ferret ASKS for (never a set amount): every page says "asks for". */
    amountUsd: z.number().positive().finite().optional(),
  }),
  z.strictObject({ by: z.literal('nobody-acked'), asked: z.array(folded(80)).max(STOP_MAX_STEPS) }),
  z.strictObject({
    by: z.literal('nobody-can'),
    passedOver: z.array(z.strictObject({ name: folded(80), state: StopParentStateSchema.exclude(['ready']) })).max(10),
  }),
  z.strictObject({ by: z.literal('no-parent') }),
]);
export type NeedsOwnerWhy = z.infer<typeof NeedsOwnerWhySchema>;

/** The answer of an ack: it is handled, or the owner is needed (with how much it asks for, for money). */
export const StopOutcomeSchema = z.enum(['handled', 'needs-owner']);
export type StopOutcome = z.infer<typeof StopOutcomeSchema>;

/** Who took it over: the ferret asked (its id) or the owner. */
export const StopTakerSchema = z.union([FerretIdSchema, z.literal('owner')]);

/**
 * `open`: asked, nobody has answered yet. `needs-owner`: nobody TOOK it; it WAITS FOR THE OWNER (a parent said so, nobody up
 * the line acked, nobody could be asked, or there is no parent): it ends when the owner answers it (`acked`, by the owner) or the
 * plugin settles it. `acked`: somebody took it over. `settled`: over.
 */
export const StopStateSchema = z.enum(['open', 'needs-owner', 'acked', 'settled']);
export type StopState = z.infer<typeof StopStateSchema>;

/** What `read` says about one key. Unknown keys are simply absent from the answer. */
export const StopReadSchema = z.strictObject({
  key: StopKeySchema,
  /** The number its ack names. */
  id: StopNumberSchema,
  state: StopStateSchema,
  /** When the open point was opened (the page draws it in the reader's own time). */
  openedAt: InstantSchema,
  /** The names asked so far, in order ("asked: A, B"). */
  asked: z.array(folded(80)).max(STOP_MAX_STEPS),
  /** Who took it over, with which words and when (state `acked`). */
  by: StopTakerSchema.optional(),
  /** The name of who took it over, for the page ("taken over by <name>: <words>"). */
  byName: folded(80).optional(),
  words: folded(500).optional(),
  /** When it was acked (state `acked`), or when the owner was found to be needed (state `needs-owner`). */
  at: InstantSchema.optional(),
  outcome: StopOutcomeSchema.optional(),
  /** What the ferret asked for (never a set amount). */
  amountUsd: z.number().positive().finite().optional(),
  /** Why the owner is needed, once it is. */
  needsOwner: NeedsOwnerWhySchema.optional(),
  /** The stop is `ownerOnly`: a `handled` ack on it settles the ladder only, see {@link ownerStillNeeded}. */
  ownerOnly: z.literal(true).optional(),
  /** How a settled point ended: by the plugin, or "did not happen". */
  settled: folded(200).optional(),
});
export type StopRead = z.infer<typeof StopReadSchema>;

/**
 * Whether the owner still has something to lift after this read: an `ownerOnly` stop acked `handled` is taken over by the
 * parent, but only the owner can lift the cause, so the plugin's own card for the owner stays open.
 */
export const ownerStillNeeded = (read: StopRead): boolean =>
  read.state === 'needs-owner' || (read.state === 'acked' && read.ownerOnly === true && read.by !== 'owner');

// ── the command: fy warden ack ────────────────────────────────────────────────────────────────────────────────────

/**
 * `fy warden ack <number>... "<what happens now>"` takes the stop over: no item for the owner.
 * `fy warden ack <number>... --needs-owner "<why>"` passes it UP to the next one above, and the owner gets the item (raised by the
 * program) when nobody is left; for a stop about money the why says how much is asked. Without words it is not taken. One ack may name every stop of one message. For an
 * `ownerOnly` stop `handled` settles the ladder only (the plugin's own card for the owner stays open).
 */
export const WardenAckBodySchema = z
  .strictObject({
    numbers: z.array(StopNumberSchema).min(1).max(50),
    outcome: StopOutcomeSchema,
    /** What happens now (handled) or why (needs-owner), ONE line. */
    words: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine(isOneLine, { message: 'say it in ONE line: no line break and no hidden character, then answer again' }),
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
  /** The numbers of `taken` that were only passed UP (`--needs-owner`): nobody took them over yet. */
  passedUp: z.array(StopNumberSchema).optional(),
  refused: z.array(z.strictObject({ id: StopNumberSchema, why: folded(200) })),
});
export type WardenAckAnswer = z.infer<typeof WardenAckAnswerSchema>;

export const STOP_ACK_COMMAND = 'fy warden ack';

/** The one line that answers: what the question ends with. */
export function ackLine(numbers: readonly number[]): string {
  return `${STOP_ACK_COMMAND} ${numbers.join(' ')} "<what happens now>"`;
}

/**
 * The line that passes the stop up. For a stop about MONEY (a plugin's own card, `ownerCard`) the why says how much is asked: there is
 * no other flag to type.
 */
export function needsOwnerLine(numbers: readonly number[], aboutMoney = false): string {
  return aboutMoney
    ? `${STOP_ACK_COMMAND} ${numbers.join(' ')} --needs-owner "<why, how much>"`
    : `${STOP_ACK_COMMAND} ${numbers.join(' ')} --needs-owner "<why>"`;
}

// ── the words ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `10 minutes`, `30 minutes`: the one number as the pages and the question say it. */
export function stopMinutes(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return `${String(minutes)} minute${minutes === 1 ? '' : 's'}`;
}

/** What one stop of the question says; the Warden fills it from its open point. Names only, no id anywhere. */
export interface StopQuestionItem {
  readonly id: number;
  readonly kind: StopKind;
  /** Who stopped it (the plugin, or the Warden). */
  readonly by: string;
  /** The names of the ferrets it is about; none for a paused loop. */
  readonly ferrets: readonly string[];
  /** How many more ferrets there were than the names say. */
  readonly moreFerrets?: number;
  /** What it is about when no ferret is named (a loop's task). */
  readonly subject?: string;
  readonly sentence: string;
  readonly canDo: readonly string[];
  /** Finished work: told once, no answer needed. */
  readonly finished?: boolean;
  readonly ownerOnly?: boolean;
  /** The one asked before passed it UP and said why: the next one sees it. */
  readonly passedUp?: { readonly name: string; readonly words: string };
  /** The stop has an `ownerCard` (money): the line that passes it up asks for how much. */
  readonly aboutMoney?: boolean;
}

/** A plugin id as a person reads it: `loops` is "Loops", `claude-code` is "Claude code". */
export const pluginName = (id: string): string => {
  const words = id.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const WAS: Readonly<Record<StopKind, string>> = { stopped: 'was stopped', paused: 'was paused', closed: 'was closed' };

/**
 * The question a parent gets, ONE message for every stop within {@link STOP_ONE_MESSAGE_WINDOW_MS}: who stopped what and why,
 * what can be done, how long there is, and the lines that answer. A message of finished work only says that no answer is needed.
 */
export function stopQuestion(items: readonly StopQuestionItem[], parentName: string): string {
  const open = items.filter(item => item.finished !== true);
  const lines = [
    open.length === 0
      ? `${parentName}: ${items.length === 1 ? 'a finished ferret was' : `${String(items.length)} finished ferrets were`} stopped. Nothing to do.`
      : `${parentName}: ${open.length === 1 ? 'a stop needs' : `${String(open.length)} stops need`} your answer.`,
  ];
  for (const item of items) {
    const more = item.moreFerrets === undefined ? '' : ` and ${String(item.moreFerrets)} more`;
    const subject = item.ferrets.length === 0 ? (item.subject ?? 'Something') : `${item.ferrets.join(', ')}${more}`;
    // The Warden's own stops say it all in their sentence ("bob was stuck, so the Warden stopped it: ..."): no prefix that says it twice.
    const head =
      item.by === 'warden'
        ? item.sentence
        : `${subject} ${WAS[item.kind]} by ${pluginName(item.by)}${item.finished === true ? ' (finished work)' : ''}: ${item.sentence}`;
    lines.push(
      `${String(item.id)}. ${head}`,
      ...(item.passedUp === undefined ? [] : [`   ${item.passedUp.name} passed it up: ${quoted(item.passedUp.words)}`]),
      ...item.canDo.map(line => `   - ${line}`),
      ...(item.ownerOnly === true
        ? [
            '   Only the owner can lift the cause of this one: say what happens to the task meanwhile; "handled" does not take it from the owner.',
          ]
        : []),
    );
  }
  if (open.length === 0) {
    lines.push('Finished work, told once: no answer is needed.');
  } else {
    const numbers = open.map(item => item.id);
    lines.push(
      `Answer within ${stopMinutes(STOP_STEP_MS)} of this message, or it goes to the next one up (the owner within ${stopMinutes(STOP_REACHES_OWNER_WITHIN_MS)} of the stop):`,
      ackLine(numbers),
      `If you cannot decide it: ${needsOwnerLine(
        numbers,
        open.some(item => item.aboutMoney === true),
      )} (it goes to the next one up, and to the owner when nobody is left)`,
      'Your answer starts nothing by itself: say what happens now.',
    );
  }
  return lines.join('\n');
}

/** Why the owner has the item, as a page or a card says it. Words that came from a ferret are quoted; amounts are what it ASKS for. */
export function needsOwnerWords(why: NeedsOwnerWhy): string {
  if (why.by === 'asked')
    return why.amountUsd === undefined
      ? `${why.name} asked for you: ${quoted(why.words)}`
      : `${why.name} asks for $${why.amountUsd.toFixed(2)} more: ${quoted(why.words)}`;
  if (why.by === 'nobody-acked')
    return why.asked.length === 0
      ? 'nobody took it over in time'
      : `nobody took it over (asked ${why.asked.join(', ')}: no answer)`;
  if (why.by === 'nobody-can')
    return `nobody could be asked (${why.passedOver
      .map(
        each =>
          `${each.name}: ${
            each.state === 'in-this-stop'
              ? 'stopped too'
              : each.state === 'waiting-for-an-answer'
                ? 'could not be reached'
                : each.state.replaceAll('-', ' ')
          }`,
      )
      .join('; ')})`;
  return 'it has no parent to ask';
}

/**
 * The line of a stop on a page: taken over by whom with which words, open and whom it asked, or WAITING FOR THE OWNER and why (never
 * "taken over": nobody did). It carries NO time: the page draws `openedAt` and `at` in the reader's own zone.
 */
export function stopReadWords(read: StopRead): string {
  if (read.state === 'settled') return `settled: ${read.settled ?? 'it is over'}`;
  if (read.state === 'needs-owner')
    return `waits for you: ${read.needsOwner === undefined ? 'it needs you' : needsOwnerWords(read.needsOwner)}; it ends when you answer it or the one that reported it settles it`;
  if (read.state === 'acked')
    return `taken over by ${read.by === 'owner' ? 'you' : (read.byName ?? 'its parent')}: ${quoted(read.words ?? '')}`;
  return `open, asked: ${read.asked.length === 0 ? 'nobody yet' : read.asked.join(', ')}`;
}

// ── the one door for every plugin ─────────────────────────────────────────────────────────────────────────────────

/**
 * What a plugin uses to report its stops (Loops, Usage, Board; an OPTIONAL need). The stop comes first, `report` after it, and a
 * failed report never holds a stop up: the plugin reports again at its next tick, with the same key.
 */
export interface WardenOpenStopsApi {
  /**
   * Idempotent by `stop.key`: reporting twice changes nothing and answers the same id. A key that is already ACKED or SETTLED
   * stays so (a plugin reports again after every restart): no second event, never reopened.
   */
  report(stop: StopInput): Promise<{ readonly id: number }>;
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
    words: folded(500),
    at: InstantSchema,
    outcome: StopOutcomeSchema,
  }),
);

/**
 * The owner is needed for this stop: the parent said `--needs-owner`, nobody up the line acked within
 * {@link STOP_REACHES_OWNER_WITHIN_MS}, no parent could be asked, or there is none. A plugin whose stop names an `ownerCard` raises
 * ITS card for it under that key (for money with the amount and the passkey); any other stop gets the Warden's one joint item.
 */
export const WardenStopNeedsOwner = defineEvent(
  'warden.stop-needs-owner',
  z.strictObject({
    key: StopKeySchema,
    at: InstantSchema,
    /** The parent's words, or a sentence of `why` when nobody gave any. */
    words: folded(500),
    why: NeedsOwnerWhySchema,
    /** What the ferret ASKS for, never a set amount. */
    amountUsd: z.number().positive().finite().optional(),
    /** The stop's own card key, when it named one. */
    ownerCard: exactLine(200).optional(),
  }),
);
