/**
 * THE OWNER'S OWN "JUST DO IT, NO PLAN" (docs/board.md "The owner says: no plan") counts as his yes to begin. The ferret records it with his
 * exact words in the move's reason (`fy task stage <id> work --reason 'the owner said: "just do it, no plan"'`), and the program looks:
 * the words have to say so, and they have to stand in a message the OWNER wrote to this ferret about this task. Not found is not a yes.
 *
 * It replaces the plan and its yes, never the look of somebody else: the task stands at work with no plan, so no round can run and the
 * review gate asks the owner at the end (`no-review-service.ts`). Pure: the messages are handed in.
 */
import { type BoardResult, boardErr, formatTaskRef, type Task, type WorkSpec } from '../../../contract/index.ts';
import type { Waiting } from './dependencies.ts';
import type { Holds } from './holds.ts';
import { stagedWork, type StageChange, type WorkRefusal } from './stage-rules.ts';

/** The quotes in a reason: what stands between double quotes, straight or curly. */
export const quotesIn = (reason: string): readonly string[] =>
  [...reason.matchAll(/"([^"]+)"|“([^”]+)”/gu)].map(found => (found[1] ?? found[2] ?? '').trim()).filter(Boolean);

/** Words that say "begin without a plan". Anything else he said is no leave to skip it, so the ordinary way stays. */
const GO: readonly RegExp[] = [
  /\b(?:no|without|skip|forget|no need for|don['’]?t (?:need|write|make)) (?:a |the |any )?(?:spec|plan)(?:ning)?\b/iu,
  /\bjust (?:do|build|make|fix|change|write|ship) (?:it|this|that|them)\b/iu,
];
export const saysGo = (quote: string): boolean => GO.some(pattern => pattern.test(quote));

/** Letters and digits alone, case ignored: a changed dash or a joined line is still his sentence, another word is not. */
const letters = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const NEGATED = /(?:\bnot|\bnever|\bdon ?t|\bdo not)(?: \w+)?$/u;

/**
 * The message of his that `quote` stands in, word for word as he wrote it (however short), and not as the end of a "do not …";
 * `undefined` when it stands in none. What the quote has to SAY is the caller's to decide ({@link saysGo}).
 */
export const messageWith = (quote: string, messages: readonly string[]): string | undefined => {
  const said = letters(quote);
  return messages.find(message => {
    const words = ` ${letters(message)} `;
    const at = words.indexOf(` ${said} `);
    return said !== '' && at >= 0 && !NEGATED.test(words.slice(0, at));
  });
};

const SENTENCE = /[^.!?\n]+[.!?]*/gu;
/** A question, or a word about a plan that is missing ("there is no plan yet"). */
const NO_WISH =
  /\?\s*$|\bwhy\b|\b(?:there|it|this|that)(?:['’]s| is| was| has| had| are| were)(?: still| yet)? no (?:plan|spec)\b/iu;

/** Whether `message` says the quote as a wish. A quote longer than one sentence is taken as it stands. */
export const meansGo = (quote: string, message: string): boolean => {
  const holding = [...message.matchAll(SENTENCE)]
    .map(found => found[0])
    .filter(sentence => messageWith(quote, [sentence]) !== undefined);
  return holding.length === 0 || holding.some(sentence => !NO_WISH.test(sentence));
};

const BEFORE_WORK: ReadonlySet<string> = new Set(['triage', 'discovery', 'spec']);

/** The words a move to work claims as his leave to begin without a plan; `undefined` when it claims none, or needs none. */
export const claimedGo = (task: Task, stage: string, reason: string | undefined): string | undefined =>
  stage === 'work' &&
  task.dropped === null &&
  task.work.kind === 'make' &&
  BEFORE_WORK.has(task.work.stage) &&
  task.work.spec?.approved === undefined
    ? quotesIn(reason ?? '').find(saysGo)
    : undefined;

/** The refusal when the words are not his. */
export const notHisWords = (task: Task, quote: string): string =>
  `"${quote}" stands in no message the owner wrote to you about ${formatTaskRef(task)}, so it is not his yes. Quote his own words exactly, or write the plan: fy task stage ${task.id} spec --reason "…"`;

/** The move to work on his word: every other rule of a move into `spec` and out of it still holds (discovery, waits, holds). */
export const startedOnHisWord = (
  task: Task,
  reason: string | undefined,
  now: string,
  waiting: readonly Waiting[],
  holds: Holds,
): BoardResult<StageChange, WorkRefusal> => {
  const from = task.work.stage;
  let at = task;
  if (from !== 'spec') {
    const planned = stagedWork(task, { stage: 'spec', reason }, now, waiting, holds);
    if (!planned.ok) return boardErr(planned.error);
    at = { ...task, work: planned.value.work };
  }
  const { spec: written, ...unwritten } = at.work;
  const yes: WorkSpec = { version: 1, bytes: 0, approved: { via: 'owner', at: now, by: 'owner' } };
  const begun = stagedWork(
    { ...at, work: { ...unwritten, spec: yes } },
    { stage: 'work', reason },
    now,
    waiting,
    holds,
  );
  if (!begun.ok) return begun;
  const { spec: _yes, ...work } = begun.value.work;
  return {
    ok: true,
    value: { ...begun.value, from, work: written === undefined ? work : { ...work, spec: written } },
  };
};
