/**
 * THE WORDS OF LOOPS' OWNER ITEMS (pure). An item is a PICTURE of a waiting watch or a stopped loop: the card the app draws reads the
 * live state, and these words are what an app without the card (or with Loops blocked) shows. They say what is asked and the commands
 * to type; the title goes on a lock screen, so it never holds a command or any text a ferret wrote.
 */
import { stoppedWhen } from '../rounds/breaker.ts';

export interface WatchItemFacts {
  readonly task: string;
  readonly digest: string;
  readonly lead: string;
}

export const watchItemTitle = (task: string): string => `${task}: a watch waits for your approval`;

export const watchItemWhy = (facts: WatchItemFacts): string =>
  `A ferret asks to run a check on this machine as ${facts.lead}. Nothing runs until you approve it. Use the buttons on the item. Without them, type \`fy watch show ${facts.task}\`, read the command, then \`fy watch approve ${facts.task} --digest ${facts.digest}\`; or \`fy watch stop ${facts.task}\` to refuse.`;

export interface HeldItemFacts {
  readonly task: string;
  readonly round: number;
  /** The Board hold's own words (the trip's reasons). */
  readonly words: string;
}

export const heldItemTitle = (facts: HeldItemFacts): string => `${facts.task} stopped ${stoppedWhen(facts.round)}`;

export const heldItemWhy = (facts: HeldItemFacts): string =>
  `${facts.words} The loop does not go on by itself: it needs your choice. Use the buttons on the item: More rounds, New spec or Drop it. Without them, type \`fy task stage ${facts.task} work\` for more rounds, or \`fy task drop ${facts.task} --reason "<why>"\` to drop it. Read the rounds with \`fy round show ${facts.task}\`.`;

/** What a lead is told when its watch's item closes, by how it ended. */
export const watchClosedWords = (task: string, how: 'approved' | 'withdrawn' | 'superseded'): string =>
  how === 'approved'
    ? `${task}: the owner approved your watch; it runs now.`
    : how === 'withdrawn'
      ? `${task}: your watch is stopped (the owner rejected it, or it ended); nothing runs.`
      : `${task}: your watch changed (another command, lead or folder, or a new start) and needs a new approval; the owner is asked again.`;

/** His words in the reason a hold answer wrote (`more rounds: <words>`, `new spec`, `drop: <words>`); a typed drop keeps its whole reason. */
const wordsOf = (reason: string | undefined, stage: string | undefined): string | undefined => {
  if (reason === undefined) return undefined;
  const labelled = /^(?:more rounds|new spec|drop)(?:: ([\s\S]*))?$/u.exec(reason);
  if (labelled !== null) return labelled[1];
  return stage === 'dropped' ? reason : undefined;
};

const hisWords = (words: string | undefined): string =>
  words === undefined ? 'He wrote no words.' : `His words: “${words}”.`;

/** What a lead is told when the item of its stopped loop closes, by where the task stands now; `undefined` says nothing. */
export const heldClosedWords = (task: string, stage: string | undefined, reason?: string): string | undefined => {
  const his = hisWords(wordsOf(reason, stage));
  if (stage === 'work')
    return `${task}: the owner chose More rounds; the task is back at work. ${his} Run \`fy round start ${task}\` when you are ready.`;
  if (stage === 'parked')
    return `${task}: the owner chose New spec; the task is parked. ${his} Write the new spec with \`fy task supersede ${task}\`.`;
  if (stage === 'dropped') return `${task}: the owner dropped the task. ${his}`;
  return undefined;
};

/** Said to the owner when something answers an item through the generic path: the item stays, and what he typed is kept in the sentence. */
export const refusedAnswerWords = (typed: string | undefined, sentTo: string | undefined): string =>
  `${typed === undefined ? '' : `Your words${sentTo === undefined ? '' : ` were sent to ${sentTo}`}: “${typed}”. `}This item is answered with its own buttons, or with the commands it names; nothing was approved or changed.`;
