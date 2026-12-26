/**
 * THE OWNER'S OWN "JUST DO IT, NO PLAN" (docs/board.md "The owner says: no plan") counts as his yes to begin. The ferret records it with his
 * exact words in the move's reason (`fy task stage <id> work --reason 'the owner said: "just do it, no plan"'`), and the program looks:
 * the words have to stand in a message the OWNER wrote to this ferret about this task, and HIS WHOLE SENTENCE has to say so, not the piece
 * the ferret picked: his own rule "nothing starts without a plan" holds the same words. Not found, or in doubt, is not a yes.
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
const JUST_DO_IT = /\bjust (?:do|build|make|fix|change|write|ship) (?:it|this|that|them)\b/iu;
const GO: readonly RegExp[] = [
  /\bno (?:spec|plan)(?:ning)? (?:needed|necessary|required)\b/iu,
  /\b(?:no|without|skip|forget|no need for|(?:(?:i|we|you) )?(?:don['’]?t|do not) (?:need|write|make)) (?:a |the |any )?(?:spec|plan)(?:ning)?\b/iu,
  JUST_DO_IT,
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
/** What is left of a sentence once the words that give leave are out. */
const besides = (sentence: string): string =>
  GO.reduce((left, pattern) => left.replaceAll(new RegExp(pattern.source, 'giu'), ' '), sentence);
/** Beside the words that give leave, any of these may turn them round ("nothing starts without a plan", "plan first, then just build it"). */
const TURNS =
  /\b(?:not|never|nothing|nobody|none|no|cannot|cant|dont|wont|isnt|arent|doesnt|didnt|shouldnt|wouldnt|couldnt|mustnt|without|unless|until|till|if|once|when|only|first|before|after|write|writing|ask|asks|asked|asking|need|needs|needed|approve|approves|approved|approval|wait|waits|stop|should|why|but|except|show|look|see|again|always|every|plan|plans|planning|spec|specs)\b|n['’]t\b/iu;
/** "You have no plan", "I see no plan", "there is no plan": what is missing, no wish. */
const MISSING =
  /\b(?:have|has|had|got|see|find|is|was|are|were|there['’]s|it['’]s|that['’]s)(?: still| yet| currently)? no (?:plan|spec)/iu;
/**
 * What may stand beside the words that give leave: nothing but these. The same words are a complaint as often ("work without a plan gets
 * thrown away", "they just do it"), and no list of what turns a sentence round is ever complete.
 */
const FILLER =
  /\b(?:(?:you|we) (?:can|may)|can you|go ahead|right away|ok|okay|yes|yeah|yep|sure|fine|please|pls|thanks|and|go|now|then|so|for|this|it|one|small|tiny|little|thing|do|build|make|fix|start|begin|directly|quickly)\b/giu;
const onlyFiller = (rest: string): boolean => letters(rest.replace(FILLER, ' ')) === '';
const QUESTION = /\?\s*$/u;
/** In another sentence of the same message: he asks for the plan, or takes his word back. */
const ASKS_FOR_IT =
  /\b(?:plan|plans|planning|spec|specs|approve|approves|approved|approval|ask me|my (?:yes|ok|okay|word)|write (?:it|one|that|this)|wait|stop|not yet|never mind)\b|^\W*(?:no|nope)\W*$/iu;

/**
 * Whether a sentence that holds the words is no leave after all. "No plan" needs the whole sentence to say nothing else; "just do it" says
 * what he wants, so only its own part of the sentence does ("the button is broken, just fix it").
 */
const turnsRound = (sentence: string): boolean => {
  if (QUESTION.test(sentence) || MISSING.test(sentence) || TURNS.test(besides(sentence))) return true;
  const judged = JUST_DO_IT.test(sentence) ? sentence.split(/[,;:]/u).filter(saysGo) : [sentence];
  return !judged.every(part => onlyFiller(besides(part)));
};

/**
 * The whole of what he said, when it gives leave, and `undefined` when it does not: every sentence `quote` stands in, judged WHOLE and never
 * by the piece a ferret picked, and what the rest of the message says about a plan. IN DOUBT IT IS NO LEAVE: the price is a plan he did not
 * need, the other way it is work he did not want.
 */
export const leaveIn = (quote: string, message: string): string | undefined => {
  if (messageWith(quote, [message]) === undefined) return undefined;
  const sentences = [...message.matchAll(SENTENCE)].map(found => found[0].trim()).filter(each => letters(each) !== '');
  const others = (from: number, to: number): readonly string[] => sentences.filter((_, at) => at < from || at > to);
  for (let length = 1; length <= sentences.length; length += 1) {
    for (let from = 0; from + length <= sentences.length; from += 1) {
      const held = sentences.slice(from, from + length);
      const whole = held.join(' ');
      if (messageWith(quote, [whole]) === undefined || held.some(turnsRound)) continue;
      const against = others(from, from + length - 1).some(
        each => ASKS_FOR_IT.test(besides(each)) || (saysGo(each) && !QUESTION.test(each) && turnsRound(each)),
      );
      if (!against) return whole;
    }
  }
  return undefined;
};

const BEFORE_WORK: ReadonlySet<string> = new Set(['triage', 'discovery', 'spec']);

/** The words a move to work claims as his leave to begin without a plan; `undefined` when it claims none, or needs none. */
export const claimedGo = (task: Task, stage: string, reason: string | undefined): string | undefined =>
  stage === 'work' &&
  task.dropped === null &&
  (task.work.kind === 'make' || task.work.kind === 'act') &&
  BEFORE_WORK.has(task.work.stage) &&
  task.work.spec?.approved === undefined
    ? quotesIn(reason ?? '').find(saysGo)
    : undefined;

/** The refusal when the words are not his. */
export const notHisWords = (task: Task, quote: string): string =>
  `"${quote}" is not his leave to begin ${formatTaskRef(task)} without a plan: it stands in no message the owner wrote to you about it, or his whole sentence does not say so. Write the plan: fy task stage ${task.id} spec --reason "…"`;

/** How much of his sentence the history shows. */
const MAX_LEAVE = 1_000;
/** The line in the task's history once it has begun on his word: his sentence as he wrote it, so he sees what was taken for his leave. */
export const leaveNote = (leave: string): string =>
  `the owner's own words, taken as his leave to begin without a plan: "${leave.slice(0, MAX_LEAVE)}"`;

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
