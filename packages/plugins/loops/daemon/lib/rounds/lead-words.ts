/**
 * THE WORDS THE LEAD IS SENT. A message typed into Claude's box that is taller than the box (about 8 rows at 80 columns) is typed and
 * never sent: the lead never reads it and the owner is shown a review that "runs for ever" (three of three in the real wishes). So
 * every message to a lead is short, whoever builds its parts: at most {@link LEAD_MESSAGE_MAX} characters INCLUDING the `<task>: `
 * the wake adds. What the lead must not miss stays (which commit, no merge without leave, tell the owner); the long reading moves to
 * `fy round show`.
 */
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';

/** The longest message to a lead, `<task>: ` included. */
export const LEAD_MESSAGE_MAX = 300;

/** A part of a sentence cut at a word, with an ellipsis, so one long reason cannot make the whole message tall. */
export const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  // Always at a space: a word (an address above all) is whole or gone, never cut in the middle.
  const cut = one.slice(0, Math.max(0, max - 1));
  const at = cut.lastIndexOf(' ');
  return `${(at > 0 && one[Math.max(0, max - 1)] !== ' ' ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, '')}…`;
};

/** The last guard, at the send: whatever a builder made, the message that is typed is never longer than the limit. */
export const forLead = (task: string, text: string): string => {
  const whole = `${task}: ${text}`;
  if (whole.length <= LEAD_MESSAGE_MAX) return whole;
  const tail = ` More: ${SHOWN_COMMANDS.roundShow(task)}`;
  return `${clip(whole, LEAD_MESSAGE_MAX - tail.length)}${tail}`;
};

/** "Rounds passed": which commit, whether the task is built, where the pull request is, the merge rule, how many notes wait. */
export const passWords = (input: {
  readonly task: string;
  readonly sha: string;
  readonly moved: boolean;
  readonly reason?: string;
  readonly pr: string | null;
  readonly prLinks: number;
  readonly notes: number;
}): string => {
  const built = input.moved
    ? 'The task is built.'
    : `NOT built (${clip(input.reason ?? 'the Board said no', 50)}): move it yourself.`;
  const rule = "Merge only this commit, with your topic's grant or the owner's yes; else tell the owner.";
  const head = `Rounds passed for ${input.task} on ${input.sha.slice(0, 8)}. ${built}`;
  const notes =
    input.notes === 0
      ? ''
      : ` ${String(input.notes)} small note${input.notes === 1 ? '' : 's'}: ${SHOWN_COMMANDS.roundShow(input.task)}`;
  const room = LEAD_MESSAGE_MAX - (input.task.length + 2);
  const where = (pr: string | null): string =>
    pr !== null
      ? ` PR: ${pr}.`
      : input.prLinks === 0
        ? ' No pull request is linked.'
        : ' Its pull request is unclear: find it.';
  // A pull request address is NEVER cut: the notes sentence goes first when the message is too tall, and an address that still does
  // not fit is replaced by the pointer to the full reading.
  for (const text of [`${head}${where(input.pr)} ${rule}${notes}`, `${head}${where(input.pr)} ${rule}`])
    if (text.length <= room) return text;
  return `${head} Its pull request: ${SHOWN_COMMANDS.roundShow(input.task)}. ${rule}`;
};

/** The helpers that stop with a run: as many names as fit, always how to go on with one. Every name and folder is in the task's note. */
export const helpersWords = (task: string, names: readonly string[]): string => {
  const words = (shown: number): string => {
    const rest = names.length - shown;
    const who =
      shown === 0
        ? String(names.length)
        : `${names.slice(0, shown).join(', ')}${rest === 0 ? '' : ` and ${String(rest)} more`}`;
    return `The loop is over, so the helpers of its workers stop too: ${who}. Their files stay; the folders are in the notes of ${task}. To go on with one: ${SHOWN_COMMANDS.ferretResume()} (a message does not start it).`;
  };
  let shown = names.length;
  while (shown > 0 && words(shown).length > LEAD_MESSAGE_MAX - (task.length + 2)) shown -= 1;
  return words(shown);
};

/** "Rounds stopped": why, what happened to the task, and what the lead does next. */
export const tripWords = (input: {
  readonly task: string;
  readonly when: string;
  readonly text: string;
  readonly stage: string;
  readonly moved: boolean;
  readonly reason?: string;
}): string => {
  const head = `Rounds stopped ${input.when}: ${clip(input.text, 80).replace(/\.$/u, '')}.`;
  if (!input.moved)
    return `${head} ${input.task} was NOT moved to ${input.stage} (${clip(input.reason ?? 'the Board said no', 50)}): move it yourself. Nobody was asked: tell the owner what you need.`;
  if (input.stage === 'stalled')
    return `${head} ${input.task} is now stalled, held for the owner: the owner has one item (More rounds | New spec | Drop it). Do not start rounds until it is answered.`;
  return `${head} ${input.task} is now ${input.stage}: the task failed on its deadline. Nobody was asked and no item was raised: you decide (tell the owner, or write a new spec).`;
};
