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
  const cut = one.slice(0, Math.max(0, max - 1));
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, '')}…`;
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
  const built = input.moved ? 'The task is built.' : `NOT built (${clip(input.reason ?? 'the Board said no', 50)}): move it yourself.`;
  const where =
    input.pr !== null
      ? ` PR: ${clip(input.pr, 70)}.`
      : input.prLinks === 0
        ? ' No pull request is linked.'
        : ' Its pull request is unclear: find it.';
  const notes = input.notes === 0 ? '' : ` ${String(input.notes)} small note${input.notes === 1 ? '' : 's'}: ${SHOWN_COMMANDS.roundShow(input.task)}`;
  return `Rounds passed for ${input.task} on ${input.sha.slice(0, 8)}. ${built}${where} Merge only this commit, with your topic's grant or the owner's yes; else tell the owner.${notes}`;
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
  const head = `Rounds stopped ${input.when}: ${clip(input.text, 90)}.`;
  if (!input.moved)
    return `${head} NOT moved to ${input.stage} (${clip(input.reason ?? 'the Board said no', 40)}): move it yourself, and tell the owner what you need.`;
  if (input.stage === 'stalled')
    return `${head} ${input.task} is stalled for the owner: he has one item (More rounds | New spec | Drop it). Do not start rounds until he answers.`;
  return `${head} ${input.task} is ${input.stage}: its deadline failed. No item was raised: you decide (tell the owner, or write a new spec).`;
};
