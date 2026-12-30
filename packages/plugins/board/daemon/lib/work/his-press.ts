/**
 * "BUILD IT" IS THE YES TO A SMALL PLAN (docs/board.md "His press is the yes"). A ferret answered the owner's question and showed what
 * it would build; he pressed "Build it". The plan of exactly that needs no second yes. This module is the pure half: which press can be
 * the yes to which plan. The daemon reads the presses from what Asks stored (`adapters/owner-answers.ts`), never from a ferret's words.
 *
 * WHENEVER IN DOUBT, HE IS ASKED: a press that could be about something else, more than one press, an item that showed him nothing, a plan
 * that is bigger or risky, or decides something new about money, sign-in, stored data, going live or what is hard to undo.
 *
 * A small detail the ferret settled on the way ("(new)" in the plan) is told, not asked: every honest plan has one. The line in the
 * history and the item he pressed name it in words, and he can write "change it" there. What no program can see is whether the plan stays
 * within what the item showed: the ferret is told to put anything the wish did not ask for to him as a question, never as a "(new)".
 */
import { effectiveAssignee } from '../board/index.ts';
import {
  formatTaskRef,
  MAX_TASK_NOTE_LENGTH,
  newDecisionsIn,
  specSection,
  type Task,
} from '../../../contract/index.ts';
import { clip } from '../board/signal-done.ts';
import { lineNeverSmall, neverTinyBeside, pathNeverSmall, speaksOfMoney } from './never-small.ts';
import { finished } from './no-rounds.ts';
import { sinceStepBack } from './step-back.ts';
import { isOnNamedTopic, putOnTopicAt } from './threads.ts';
import { isStandingTopic } from './topic-word-rule.ts';

/** A press of the owner's that said "build it", with what the item showed him then. */
export interface HisPress {
  /** The item (`A2`), the topic it lies on, and the tasks it names. */
  readonly item: string;
  readonly topic: string;
  readonly names: readonly string[];
  readonly raisedAt: string;
  /** His words: the label he pressed, or what he typed. */
  readonly words: string;
  /** What he wrote BESIDE the press, whole: part of the order, never a condition that needs a second yes. */
  readonly beside?: string;
  readonly at: string;
  /** What stood there about the work when he pressed: the text of that option, and the item's own body while nobody rewrote it since. */
  readonly shown: string;
  /** The text of that option alone, for the history: the item may say something else by then. */
  readonly option: string;
  /** Whether the item still stands as he answered it. A ferret may rewrite it afterwards, the tasks it names included. */
  readonly unchanged: boolean;
  /** The item names no task and something is joined into its topic (or that cannot be read): what he pressed may have been about the other topic's work. */
  readonly joinedInto?: boolean;
}

/** What he wrote beside a "build it", with where and when: all the brake needs ({@link besideWarning}). */
export interface SaidBeside extends Pick<HisPress, 'item' | 'names' | 'at'> {
  /** Who raised the item. */
  readonly ferret: string;
  readonly beside: string;
}

const plain = (words: string): string =>
  words
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/**
 * A label that says it: "Build it", "Yes, build it". The whole label, so "Build it later" and "Do not build it" are none, and it has to say
 * BUILD: "Go ahead" may answer "May I delete the old branch?" on the same task.
 */
export const saysBuild = (label: string): boolean =>
  /^(?:yes )?(?:please )?build (?:it|this|that)(?: please)?$/u.test(plain(label));
/** What he may type instead of pressing, on an item that offers {@link saysBuild}. A bare "Yes" is none. */
export const agreesToBuild = (typed: string): boolean =>
  saysBuild(typed) ||
  /^(?:yes )?(?:please )?(?:go ahead|(?:do|make|add|fix) (?:it|this|that))(?: please)?$/u.test(plain(typed));

/** How many sentences about the work an item has to show; fewer is an empty "Shall I?". */
const MIN_SENTENCES = 2;
const sentencesIn = (text: string): number =>
  text.split(/[.!?…]+(?=\s|$)|\n+/u).filter(part => (part.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3).length;

/** The rules that ask the owner only because the wish was his. Any other rule that fired is a question he has not seen. */
const ONLY_HIS_WISH: ReadonlySet<string> = new Set([
  'owner-idea',
  'topic-asks',
  'topic-said-ask',
  'tiny-with-loop',
]);

/** Whether the triage is one a press can stand for: tiny or small, low risk with no tag, nothing open that blocks. */
export const smallAndSafe = (task: Pick<Task, 'work'>): boolean => {
  const { kind, triage } = task.work;
  return (
    kind === 'make' &&
    triage !== undefined &&
    (triage.size === 'tiny' || triage.size === 'small') &&
    triage.risk.level === 'low' &&
    triage.risk.tags.length === 0 &&
    !triage.emergency &&
    !triage.clarity.goalUnclear &&
    triage.clarity.answers.noBlockingUnknowns
  );
};

/** Going live, money, stored data and no way back as a sentence says them; the words for files and lines of code are in `never-small.ts`. */
const IN_PROSE =
  /\b(?:go(?:es|ing)? live|(?:put|puts|putting|bring|brings|get|gets|make|makes) (?:it|this|that|them|everything|all) live|online|production|publish(?:es|ed|ing)?|releas(?:e|es|ed|ing)|charg(?:e|es|ed|ing)|dollars?|euros?|delet(?:e|es|ed|ing)|eras(?:e|es|ed|ing)|wip(?:e|es|ed|ing)|irreversibl[ey]|permanently|hard to undo|no way back|(?:cannot|can['’]t) be (?:undone|reversed))\b/iu;
/**
 * More words for a decision he has not seen, besides the ones that hold for the whole plan: money, what is kept or written over, going
 * live, who may do what, the code of others, and what is sent out or watched. No list catches all; risk and size are the other guards.
 */
const IN_NEW: readonly RegExp[] = [
  /\b(?:pric(?:e|es|ing)|costs?|fees?|paid|subscriptions?|payments?|invoices?|refunds?)\b|[$€£]\s*\d/iu,
  /\b(?:sav(?:e|es|ed|ing)|stor(?:es|ed|ing)|remember(?:s|ed|ing)?|overwrit(?:e|es|ing|ten)|purg(?:e|es|ed|ing))\b/iu,
  /\b(?:deploy(?:s|ed|ing|ments?)?|public|domains?|(?:push|merg)[a-z]* (?:\w+ ){0,3}(?:in)?to (?:main|master))\b/iu,
  /\b(?:admins?|access|permissions?|roles?)\b/iu,
  /\b(?:dependenc(?:y|ies)|packages?|librar(?:y|ies)|install(?:s|ed|ing)?)\b/iu,
  /\b(?:upload(?:s|ed|ing)?|e-?mails?|sen(?:d|ds|t|ding)|third[- ]part(?:y|ies)|(?:outside|external) services?|track(?:s|ed|ing)?|analytics)\b/iu,
];
/** Taking away asks only when it takes something that is kept: "Remove the spaces at the end" is a detail, "Drop the old table" is not. */
const TAKES_AWAY =
  /\b(?:remov(?:e|es|ed|ing)|drop(?:s|ped|ping)?|clear(?:s|ed|ing)?|reset(?:s|ting)?|truncat(?:e|es|ed|ing))\b/iu;
const KEPT = /\b(?:entr(?:y|ies)|rows?|records?|tables?|data|lists?|logs?|files?|users?|accounts?|counters?)\b/iu;
/** "No new dependency" takes nothing in, and many an honest plan says it. */
const TAKES_NOTHING_IN =
  /\b(?:no|without) (?:(?:a|an|any|new|extra|other|more) ){0,3}(?:dependenc(?:y|ies)|packages?|librar(?:y|ies))\b/giu;
/** What looks like a file in a text: a path, or a name with an ending. Bounded, so one very long word costs no time. */
const FILES = /[\w@.-]{0,200}(?:\/[\w@.-]+)+|\b[\w-]+\.[a-z][a-z0-9]{0,5}\b/giu;

/**
 * Whether the plan, or what he pressed, speaks of sign-in, money, stored data or going live, whatever risk its ferret wrote down. The one
 * list of words is `never-small.ts`. A sentence is held against its words for paths too: prose says "price" where a line of code
 * does not, and a word too many costs him one more yes. MONEY is looked for in the WHOLE plan: a price may stand only under Approach.
 * A plan that is not there to read speaks of all of it.
 */
const touchesNeverSmall = (task: Pick<Task, 'work'>, press: Pick<HisPress, 'option' | 'beside'>): boolean => {
  const plan = task.work.spec?.markdown;
  if (plan === undefined) return true;
  // The whole of Decisions, whatever a row is marked: a mark is the ferret's word.
  const said = [press.option, ...['Goal', 'Done when', 'Decisions'].map(name => specSection(plan, name) ?? '')]
    .join('\n')
    .split('\n');
  // The files are looked at on their own: a sentence that names a test is no test, and says what it says.
  const speaks = (line: string): boolean =>
    lineNeverSmall(line) || pathNeverSmall(`${line.replace(FILES, ' ')} `) || IN_PROSE.test(line);
  // His own words beside the press get a closer look: "and drop the old table" makes a small plan a big one.
  const beside = (press.beside ?? '').split('\n');
  return (
    neverTinyBeside(press.beside ?? '') !== undefined ||
    beside.some(line => speaks(line) || speaksOfMoney(line) || (TAKES_AWAY.test(line) && KEPT.test(line))) ||
    said.some(speaks) ||
    plan.split('\n').some(speaksOfMoney) ||
    [...plan.matchAll(FILES)].some(([file]) => pathNeverSmall(file))
  );
};

/** Whether one new decision speaks of something he has to be asked about, or says nothing he could be told. */
const needsHim = (decided: string): boolean => {
  const words = decided.replace(FILES, ' ').replace(TAKES_NOTHING_IN, ' ');
  return (
    !/[\p{L}\p{N}]/u.test(decided) ||
    IN_NEW.some(kind => kind.test(words)) ||
    (TAKES_AWAY.test(words) && KEPT.test(words))
  );
};

/** What the plan of `task` decided on the way, in words: he is told of it where he pressed. */
export const decidedOnTheWay = (task: Pick<Task, 'work'>): readonly string[] =>
  newDecisionsIn(task.work.spec?.markdown ?? '');

/**
 * Whether THIS plan may take `press` for its yes: the first version, of a small and safe task of its own, asked about for no other reason.
 * `reasons` are why he would be asked if the plan held NO new decision: a new decision hides every softer reason (`whoApproves` names
 * only what fires first), so a plan that touches his pinned suggestion would else need his yes without such a line and none with one.
 */
export const takesHisPress = (
  task: Task,
  version: number,
  reasons: readonly { readonly code: string }[],
  press: Pick<HisPress, 'option' | 'beside'>,
): boolean =>
  version === 1 &&
  task.parent === null &&
  smallAndSafe(task) &&
  !touchesNeverSmall(task, press) &&
  !decidedOnTheWay(task).some(needsHim) &&
  reasons.length > 0 &&
  reasons.every(reason => ONLY_HIS_WISH.has(reason.code));

/** Whether another task of the same ferret could be the one he meant: any `make` task that did not end before the item was raised. */
const couldBeMeant = (other: Task, press: HisPress, ferret: string): boolean =>
  other.work.kind === 'make' &&
  (other.owner === ferret || effectiveAssignee(other) === ferret) &&
  !(
    (other.dropped !== null || finished(other)) &&
    Date.parse(other.history.at(-1)?.at ?? '') < Date.parse(press.raisedAt)
  );

const YES = "the owner's yes to this plan: ";
/** Whether the plan of `other` was approved by a press on this item already: one item serves one plan. */
const usedBy = (other: Task, item: string): boolean =>
  other.history.some(
    event => event.type === 'note' && event.text.startsWith(YES) && event.text.includes(` on ^${item},`),
  );

const isAbout = (press: HisPress, task: Task, others: readonly Task[], ferret: string): boolean => {
  if (press.names.some(name => name !== task.id) || others.some(other => usedBy(other, press.item))) return false;
  // A join moved the item onto this topic: with no task named, his press is about the work of either topic, so he is asked.
  if (press.names.length === 0 && press.joinedInto === true) return false;
  // The item named this task when he answered it.
  if (press.names.length > 0 && press.unchanged) return true;
  if (others.some(other => couldBeMeant(other, press, ferret))) return false;
  const own = task.work.topic;
  // On a topic he named only an item that names the task is about it: the others there are another ferret's work.
  if (isOnNamedTopic(task)) return false;
  // What he pressed on a topic the task was put on later was about something else.
  if (own !== undefined && !isStandingTopic(own))
    return press.topic === own.id && Date.parse(press.at) >= Date.parse(putOnTopicAt(task) ?? press.at);
  // The task lies on no topic of its own: the item's must not be another task's.
  return !others.some(other => other.work.topic?.id === press.topic);
};

/**
 * The ONE press that is his yes to the plan of `task`, or `undefined`: none, or more than one that could be meant. `cards` is the whole
 * board. One item serves one plan: only a first version takes a press, a second task it could be about rules it out for both, and the
 * line it leaves in a task's history ({@link pressNote}, written with the approval) rules it out for every other.
 */
export const hisPressFor = (
  task: Task,
  presses: readonly HisPress[],
  cards: readonly Task[],
  ferret: string,
): HisPress | undefined => {
  const others = cards.filter(card => card.id !== task.id);
  const [press, ...more] = presses.filter(
    each =>
      Date.parse(each.raisedAt) >= Date.parse(task.createdAt) &&
      sinceStepBack(task, each.at) &&
      isAbout(each, task, others, ferret),
  );
  if (press === undefined || more.length > 0) return undefined;
  // At least one of them on what he pressed: the words around it may be about anything.
  return sentencesIn(press.option) >= 1 && sentencesIn(press.shown) >= MIN_SENTENCES ? press : undefined;
};

/**
 * What he wrote beside his presses that may be about `task`, to be CAREFUL with; `undefined` when there is nothing. The opposite of
 * {@link hisPressFor}: that one is a yes, so in doubt there is none; this one only brakes, so IN DOUBT THE WORDS COUNT. Left out is only
 * what is clearly about another task: its item names others and not this one, or it was the yes to another's plan, or he pressed before
 * this task was made and that ferret made another one in between. `since`: only what he pressed from then on.
 */
export const besideWarning = (
  task: Pick<Task, 'id' | 'createdAt'>,
  said: readonly SaidBeside[],
  cards: readonly Task[],
  since?: string,
): string | undefined => {
  const others = cards.filter(card => card.id !== task.id);
  const made = Date.parse(task.createdAt);
  const mine = said.filter(({ item, names, at, ferret }) => {
    const pressed = Date.parse(at);
    if (since !== undefined && pressed < Date.parse(since)) return false;
    if (names.length > 0) return names.includes(task.id);
    if (others.some(other => usedBy(other, item))) return false;
    return !others.some(
      other =>
        (other.owner === ferret || effectiveAssignee(other) === ferret) &&
        Date.parse(other.createdAt) > pressed &&
        Date.parse(other.createdAt) <= made,
    );
  });
  // Each press is a sentence of its own, never one that runs on into the next.
  return mine.length === 0 ? undefined : mine.map(each => each.beside).join('\n- ');
};

/** How much of his words beside the press a line holds; all of them stand in the plan ({@link missingFrom}). */
const BESIDE_IN_A_LINE = 1200;
const inALine = (words: string): string => `"${clip(words.replace(/\s+/gu, ' ').trim(), BESIDE_IN_A_LINE)}"`;

/** What he wrote beside his press, for a sentence about it; nothing when he only pressed. */
export const wroteBeside = (press: Pick<HisPress, 'beside'>): string | undefined =>
  press.beside === undefined ? undefined : inALine(press.beside);

/**
 * The sentence a ferret reads when its plan leaves out what he wrote beside the press, or `undefined` when the plan holds it. The plan is
 * the one text every builder reads, whoever asked him: his words have to stand in it, whole, in any order of marks and spaces around them.
 */
export const missingFrom = (plan: string, press: Pick<HisPress, 'item' | 'words' | 'beside'>): string | undefined => {
  const words = plain(press.beside ?? '');
  if (words === '' || ` ${plain(plan)} `.includes(` ${words} `)) return undefined;
  const cut = (press.beside ?? '').length > BESIDE_IN_A_LINE ? ` (all of it: \`fy agenda show ${press.item}\`)` : '';
  return `the owner pressed "${press.words}" on ^${press.item} and wrote beside it: ${inALine(press.beside ?? '')}${cut}. That is part of the order: put his words whole into the plan, as a line under Decisions that ends in (owner), make the plan do what they say, and write it again. If they go against the plan, or you are not sure what they mean, ask him on ^${press.item} and do not guess`;
};

const onTheWay = (decided: readonly string[]): string =>
  decided.length === 0 ? '' : ` Decided on the way: ${decided.join('; ')}.`;

/** The line in the task's history: whose yes it is, where he gave it, and what was decided since. Whose yes comes first: {@link usedBy} reads it. */
export const pressNote = (press: HisPress, decided: readonly string[] = []): string =>
  clip(
    `${YES}"${press.words}" on ^${press.item}, so he is not asked a second time${press.beside === undefined ? '' : `. He wrote beside it: ${inALine(press.beside)}`}${decided.length === 0 ? '' : `.${onTheWay(decided).slice(0, -1)}`}${press.option === '' ? '' : `. What he pressed: ${press.option}`}`,
    MAX_TASK_NOTE_LENGTH,
  );

/** What the ferret does next, in the answer to its `fy task spec`: the item he pressed shows him the plan, and says what was decided on the way. */
export const pressReason = (
  task: Pick<Task, 'id'>,
  press: HisPress,
  decided: readonly string[] = [],
): { readonly code: string; readonly text: string } => {
  const file = `/tmp/item-${press.item}.yaml`;
  // Quoted when it says more: a colon in a bare YAML value breaks the file.
  const where = decided.length === 0 ? 'Being built.' : JSON.stringify(`Being built.${onTheWay(decided)}`);
  return {
    code: 'his-press',
    text: `the owner said "${press.words}" on ^${press.item}${press.beside === undefined ? '' : ` and wrote beside it: ${inALine(press.beside)} (part of the order)`}. Show him the plan there: \`fy agenda show ${press.item} --yaml > ${file}\`, set \`type: got-it\`, \`where: ${where}\` and \`tabs: [{id: plan, from-work: spec, task: ${task.id}}]\`, take out options, recommended and why, then \`fy agenda put ${press.item} --file ${file}\`. Then go on with ${formatTaskRef(task)}`,
  };
};
