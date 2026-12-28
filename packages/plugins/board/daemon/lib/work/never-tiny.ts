/**
 * ONLY THESE FOUR: SIGN-IN, MONEY, DELETING, GOING LIVE always get a plan and a second look (docs/board.md "Never tiny"; the owner,
 * 25 Dec: "Yes, only these four"). Everything else stays tiny when its ferret says tiny. A ferret's wish that speaks of one of them is not
 * its to call tiny, low risk or without a loop. The owner's own "no loop" and "just do it" win here too. The words are `never-small.ts`;
 * this module says whose words are read, what a refused ferret reads, and the one sentence the owner reads.
 */
import { formatTaskRef, specSection, type Task, type TriageRecord } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { type NeverTiny, neverTinyBeside, neverTinyIn } from './never-small.ts';
import { isHisAsk } from './triage-first.ts';

type Wish = Pick<Task, 'title' | 'ask' | 'askedBy'> & {
  /** What the owner wrote beside the "Build it" that made this task go (`his-press.ts`): always their own words. */
  readonly beside?: string | undefined;
};

/** What the task speaks of: its title, its ask when the owner said it (a brief one ferret wrote for another names much it does not touch), and their words beside the press. */
export const neverTiny = (task: Wish): ReturnType<typeof neverTinyIn> =>
  neverTinyIn(task.title) ??
  (isHisAsk(task) ? neverTinyIn(task.ask.text) : undefined) ??
  neverTinyBeside(task.beside ?? '');

/** A plan says the sign-in like this too; read in its Risk part alone, a wish may mean a door. */
const WHO_GETS_IN = /\bwho (?:gets|can get) in\b/iu;
/** "Nothing is deleted", "it does not wipe the list": the plan says that it leaves it alone. */
const NOT = "(?<!\\b(?:nothing|none|no|not|never|nobody|without|doesn't|don't|won't)(?: [\\w-]+){0,3} )";
const GONE =
  '(?:deleted|erased|wiped|purged|removed|dropped|emptied|cleaned out|cleared out|thrown (?:away|out)|gone|lost|destroyed)';
/**
 * The deleting, as a plan's Risk part says it: in other words than a wish ("the old one is thrown away for good"), and with what goes
 * standing before the word. A bare "removed" or "dropped" may be a button, so those count with "for good" or with something that is kept.
 */
const TAKES_AWAY: readonly RegExp[] = [
  new RegExp(`${NOT}\\b${GONE} (?:for ?(?:good|ever)|permanently)\\b`, 'iu'),
  new RegExp(`${NOT}\\bpermanently ${GONE}\\b`, 'iu'),
  new RegExp(
    `${NOT}\\b(?:is|are|be|gets?|being) (?:[\\w-]+ )?(?:deleted|erased|wiped|purged|thrown away|cleaned out|emptied|destroyed)\\b`,
    'iu',
  ),
  new RegExp(
    `${NOT}\\b(?:(?:delet|eras|wip|purg|remov)(?:e|es|ed|ing)|drop(?:s|ped|ping)?|destroy(?:s|ed|ing)?|empt(?:ies|ied|ying|y (?:the|all|out))|(?:throw|clean|clear)(?:s|ed|ing|n)? (?:away|out))(?: [\\w-]+){0,3} (?:entries|rows|records|data|databases?|tables?|backups?|users|accounts?|projects|orders|notes|messages|photos|history|everything|files|folders?)\\b(?! (?:column|button|heading|tab|icon|page|title|field|menu)s?\\b)`,
    'iu',
  ),
  /\bcan(?:not| ?not|'t) (?:be (?:brought|got|put) back|be (?:restored|recovered)|come back)\b/iu,
];

/**
 * The same at the END, for the second look alone (`unseen.ts`): a wish need not name what its ferret then found ("an old code should stop
 * opening the garden"). So the approved plan's own Risk part is read there too, with the same words, where the triage said risk medium or
 * high (a harmless plan is low, and names them to say it leaves them alone). It asks for no plan and no yes at the start. A tag alone is no
 * sign: "security" and "data" reach further than the owner's four.
 */
export const fourAtTheEnd = (task: Wish & Pick<Task, 'work'>): { readonly what: string } | undefined => {
  const { spec, triage } = task.work;
  const wish = neverTiny(task);
  if (wish !== undefined || triage === undefined) return wish;
  if (triage.risk.level === 'low' || spec?.approved === undefined) return undefined;
  const own = specSection(spec.markdown ?? '', 'Risk') ?? '';
  const found = neverTinyIn(own) ?? (WHO_GETS_IN.test(own) ? { what: 'the sign-in' } : undefined);
  return found ?? (TAKES_AWAY.some(each => each.test(own)) ? { what: 'deleting something' } : undefined);
};

const about = (task: Wish & Pick<Task, 'id'>, found: { readonly what: NeverTiny; readonly words: string }): string =>
  `${formatTaskRef(task)} is about ${found.what} ("${found.words}")`;

/** Whether a triage may be refused for one of the four at all. In an emergency the harm is stopped first, and the task made to stop it ("Mitigate: Login is down") is no wish of its own. */
export const heldToTheFour = (task: Pick<Task, 'work'>, record: Pick<TriageRecord, 'kind' | 'emergency'>): boolean =>
  !record.emergency && task.work.origin?.kind !== 'mitigation' && (record.kind === 'make' || record.kind === 'act');

/** The sentence when his words beside "Build it" cannot be read: not knowing them is not "there are none". */
export const besideUnread = (task: Pick<Task, 'id' | 'work' | 'title'>, error: unknown): string =>
  `what the owner wrote beside "Build it" cannot be read right now (${error instanceof Error ? error.message : String(error)}), so ${formatTaskRef(task)} is not started as a tiny task: run the same command again in a moment`;

/** The sentence a refused triage shows, with the command to run; `undefined` when nothing is refused. */
export const neverTinyRefusal = (
  task: Wish & Pick<Task, 'id' | 'work'>,
  record: Pick<TriageRecord, 'kind' | 'size' | 'risk' | 'emergency'>,
  /** Whether loop or no loop is asked at all (Loops is live). */
  loops: boolean,
  /** The title this triage gives the task: a new name neither hides what it asks for nor may ask for more. */
  title?: string,
  /** Everything else the task says of itself, whoever wrote it. Read only for a TINY one, which goes to work with no yes: a word too many costs one short plan. */
  more: readonly string[] = [],
): string | undefined => {
  if (!heldToTheFour(task, record)) return undefined;
  if (record.size !== 'tiny' && record.risk.level !== 'low') return undefined;
  const found =
    neverTiny(task) ??
    (title === undefined ? undefined : neverTinyIn(title)) ??
    (record.size === 'tiny' ? more.map(neverTinyIn).find(each => each !== undefined) : undefined);
  if (found === undefined) return undefined;
  const size = record.size === 'tiny' ? 'small' : record.size;
  const risk = record.risk.level === 'low' ? 'medium' : record.risk.level;
  // Only a make task has rounds, so only there is loop or no loop said.
  const asked = loops && record.kind === 'make';
  const loop = asked ? ' --loop yes --loop-why "<one line>"' : '';
  const named = title === undefined ? '' : ' --title "<your title>"';
  const noLoop = asked ? '"no loop" is `--loop no --loop-said "<those words>"`, ' : '';
  return `${about(task, found)}, which always gets a plan first${asked ? ' and a second look' : ''}: run \`fy task triage ${task.id} --kind ${record.kind} --size ${size} --risk ${risk}${loop}${named}\` and write the plan (ask nothing yourself: the Board asks the owner${record.kind === 'act' ? '' : ' when the plan needs a yes'}). Only the owner's own words change that: ${noLoop}"just do it" is, after this triage, \`fy task stage ${task.id} work --reason 'the owner said: "<those words>"'\`.`;
};

/** Why a ferret's own "no loop" does not count for such a task. */
export const neverTinyNoLoop = (task: Wish & Pick<Task, 'id'>): string | undefined => {
  const found = neverTiny(task);
  return found === undefined
    ? undefined
    : `${about(task, found)}, which always gets a second look: answer loop yes, or bring the owner's own words for no loop (--said on \`fy task loop\`, --loop-said on \`fy task triage\`)`;
};

/** Why a plan that only its merge finishes is not taken for such a task: no round reads it, so nobody would look. */
export const neverTinyByMerge = (task: Wish & Pick<Task, 'id'>): string | undefined => {
  const found = neverTiny(task);
  return found === undefined
    ? undefined
    : `${about(task, found)}, which always gets a second look, and a loop cannot read a plan whose Built check is only "merged green": name a check there that can be run, \`- run: <command> (proves G1)\`, and write the plan again`;
};

/**
 * What the plan item says about the loop, and why the owner sees a plan at all: `lines` as they are for any other task. For one of the four it
 * is ONE plain sentence, and the ferret's own "Loop: yes …" makes way for it; what the owner said stays, so the owner sees what was taken for it.
 * `checked`: another ferret does look at it (rounds build this plan); never promised otherwise.
 */
export const planFirst = (
  task: Wish & Pick<Task, 'work'>,
  loop: LoopDecision | undefined,
  lines: readonly string[],
  checked: boolean,
): readonly string[] => {
  const found = task.work.kind === 'make' || task.work.kind === 'act' ? neverTiny(task) : undefined;
  if (found === undefined) return lines;
  const why = `This is about ${found.what}, so I show you the plan first${checked ? ', and another ferret checks it' : ''}.`;
  return checked && loop?.by === 'ferret' ? [why] : [why, ...lines];
};
