/**
 * AN ACT ON AN ITEM (owner, 28 Dec 2026: "embed the approve button"). A part of the program asks for a yes with a question of its own, as ever: its own
 * raise key, version, answer and feed. New is only WHERE it stands: on the open item of the ferret that shows the same thing. There it is no row
 * of its own in any list, and the item draws its button.
 *
 * THE PROGRAM SAYS WHAT IT IS, NEVER A FERRET: the thing is read from the raiser AND its raise key. A ferret only shows a thing on its item
 * (`from-work: spec, task: F12`); it can neither write such a key nor say where a question stands.
 */
import { z } from 'zod';
import { InstantSchema } from '@ferretry/std';
import { AskIdSchema } from './ids.ts';

/** `setting`, `merge` and `command` have their names already, so that a page draws them the day their raisers hang them. */
export const HUNG_KINDS = ['spec', 'design', 'setting', 'merge', 'command'] as const;
export type HungKind = (typeof HUNG_KINDS)[number];

export interface HungThing {
  readonly kind: HungKind;
  /** `F12`. */
  readonly thing: string;
  /** Which version of it the yes is for. */
  readonly version: number;
}

/** What the raise key of each says. Its raiser is part of it: the same key from anybody else is no act. */
const KEYS: readonly { readonly raiser: string; readonly key: RegExp; readonly kind: HungKind }[] = [
  { raiser: 'board', key: /^board\.spec:([A-Za-z0-9]+):v([1-9][0-9]*)(?::after-A[0-9]+)?$/u, kind: 'spec' },
  { raiser: 'board', key: /^board\.design:([A-Za-z0-9]+):v([1-9][0-9]*)(?::after-A[0-9]+)?$/u, kind: 'design' },
];

/** The thing a question is the yes to, or `undefined`: it is no act and never stands on an item. */
export function hungThingOf(question: {
  readonly raiser: string;
  readonly raiseKey: string | null | undefined;
}): HungThing | undefined {
  for (const { raiser, key, kind } of KEYS) {
    const found = raiser === question.raiser ? key.exec(question.raiseKey ?? '') : null;
    if (found?.[1] !== undefined) return { kind, thing: found[1], version: Number(found[2]) };
  }
  return undefined;
}

/** One act on an item, as a read of the item answers it: the ones that wait and the ones that are over. */
export const HungActSchema = z.strictObject({
  /** The question itself: a press answers it, by its own route and with the `version` below it. */
  id: AskIdSchema,
  kind: z.enum(HUNG_KINDS),
  thing: z.string(),
  /** The version of the thing. */
  version: z.number().int().positive(),
  /** The version of the QUESTION as it was read: a press names it, and it counts only while it is still that one. */
  asked: z.number().int().positive(),
  title: z.string(),
  /** `resting`: the person wrote to the item, and its ferret reads that first. */
  state: z.enum(['open', 'resting', 'ended']),
  ended: z
    .strictObject({
      said: z.enum(['yes', 'no', 'other']),
      /** The label that was pressed, and what was typed beside it. Empty: it ended without an answer. */
      words: z.string(),
      at: InstantSchema,
      by: z.string().optional(),
    })
    .optional(),
});
export type HungAct = z.infer<typeof HungActSchema>;

/** At most this many come with an item, the open ones first; `hungMore` says that there are more. */
export const HUNG_ACTS_READ = 40;

/** How the machine's own line under the person's words begins: written and taken off by this one sentence. */
const NOTHING_PRESSED = 'Ferretry: these words pressed no button.';

/** How that line ends. The second end is what it said before: a chat keeps such lines. */
const ENDS = [
  'Until then the owner cannot press it.',
  'After a day without a word from you it stands on the agenda by itself.',
] as const;

/** What the ferret is told under the person's words: they are no yes, and only its next word brings the button back. */
export const nothingPressed = (waiting: number, end: string = ENDS[0]): string =>
  `${NOTHING_PRESSED} ${waiting === 1 ? 'One yes still waits' : `${waiting} yeses still wait`} on this item, and rests until you write the item again: say there whether it still counts ("Please press Approve"), or take that tab off. ${end}`;

/**
 * What the ferret is told, under his words, when they ask something back: the item stays as it is, and the answer goes ON it. The machine's own last line,
 * like the one above, so every reader that cuts that line off cuts this one too.
 */
export const questionBackLine = (ref: string): string =>
  `Ferretry: this is a question back, so the item stays open. To answer on it: fy agenda reply ${ref} "<your answer>" (its question and options stay as they are). If their words settle it, finish the item as you would: fy agenda done ${ref}.`;

/** Whether a WHOLE line is what `nothingPressed` or `questionBackLine` writes: the same words begun and gone on otherwise are the person's. */
const isQuestionBackLine = (line: string): boolean => {
  const back =
    /^Ferretry: this is a question back, so the item stays open\. To answer on it: fy agenda reply (\S+) /u.exec(line);
  return back !== null && line === questionBackLine(back[1] as string);
};

export const isNothingPressedLine = (line: string): boolean => {
  if (isQuestionBackLine(line)) return true;
  const found =
    /^Ferretry: these words pressed no button\. (?:One yes still waits|([1-9][0-9]*) yeses still wait)/u.exec(line);
  if (found === null) return false;
  return ENDS.some(end => line === nothingPressed(found[1] === undefined ? 1 : Number(found[1]), end));
};

/** The last line of a reply (of a burst: of each reply) when it is that line: it goes, and nothing else. The same words typed inside the owner's own are theirs. */
const LAST_LINE = /\n([^\n]*)(?=$|\n\nThe owner [a-z ]+ [\^!@]A[1-9])/gu;

/** A told text without that line (of a burst: without each): what the owner said, and what stands under it of the item. */
export const withoutNothingPressed = (text: string): string =>
  text.replace(LAST_LINE, (whole, line: string) => (isNothingPressedLine(line) ? '' : whole));

/**
 * A told text without the question-back line (of a burst: without each) and nothing else: for a ferret that is told what the owner asked another ferret,
 * and so must not be told to answer it.
 */
export const withoutQuestionBackLine = (text: string): string =>
  text.replace(LAST_LINE, (whole, line: string) => (isQuestionBackLine(line) ? '' : whole));

/** What a ferret hears in the answer of the command that closed its item, when a yes waited there and no other item shows it now. */
export const shownNoMore = (act: Pick<HungAct, 'kind' | 'thing'>): string =>
  `the ${act.kind} of &${act.thing} still waits for the owner's yes, and no open item of yours shows it now. Put ${act.thing} into the links of the item it belongs to (fy agenda put), or raise one for it (fy agenda add): the text and Approve then stand on it by themselves.`;

export const WORDS_FIRST = 'You wrote something. Your ferret reads it first. Show the button to press it now.';
export const PRESS_FIRST = 'A question still waits on this item: say yes or no to it first, or write what you want.';
