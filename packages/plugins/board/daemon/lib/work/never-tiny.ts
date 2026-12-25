/**
 * ONLY THESE FOUR: SIGN-IN, MONEY, DELETING, GOING LIVE always get a plan and a second look (docs/board.md "Never tiny"; the owner,
 * 25 Dec: "Yes, only these four"). Everything else stays tiny when its ferret says tiny. A ferret's wish that speaks of one of them is not
 * its to call tiny, low risk or without a loop. The owner's own "no loop" and "just do it" win here too. The words are `never-small.ts`;
 * this module says whose words are read, what a refused ferret reads, and the one sentence the owner reads.
 */
import { formatTaskRef, type RiskTag, specSection, type Task, type TriageRecord } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { type NeverTiny, neverTinyIn } from './never-small.ts';
import { isHisAsk } from './triage-first.ts';

type Wish = Pick<Task, 'title' | 'ask' | 'askedBy'>;

/** What the task speaks of: its title, and its ask when the owner said it (a brief one ferret wrote for another names much it does not touch). */
export const neverTiny = (task: Wish): ReturnType<typeof neverTinyIn> =>
  neverTinyIn(task.title) ?? (isHisAsk(task) ? neverTinyIn(task.ask.text) : undefined);

/** A plan says the sign-in like this too; read in its Risk part alone, a wish may mean a door. */
const WHO_GETS_IN = /\bwho (?:gets|can get) in\b/iu;

/** The risk tags that say it by themselves, in the words the owner reads. */
const TAGGED = [
  ['security', 'sign-in or security'],
  ['money', 'money'],
  ['data', 'stored data'],
  ['prod', 'what runs live'],
] as const satisfies readonly (readonly [RiskTag, string])[];

/**
 * The same at the END, for the second look alone (`unseen.ts`): a wish need not name what its ferret then found ("an old code should stop
 * opening the garden"). So two more signs count there: a tag of the triage, and the approved plan's own Risk part, read with the same words
 * where the triage said risk medium or high (a harmless plan is low, and names them to say it leaves them alone). Neither asks for a plan
 * or a yes at the start.
 */
export const fourAtTheEnd = (task: Wish & Pick<Task, 'work'>): { readonly what: string } | undefined => {
  const { spec, triage } = task.work;
  const wish = neverTiny(task);
  if (wish !== undefined || triage === undefined) return wish;
  const tagged = TAGGED.find(([tag]) => triage.risk.tags.includes(tag));
  if (tagged !== undefined) return { what: tagged[1] };
  if (triage.risk.level === 'low' || spec?.approved === undefined) return undefined;
  const own = specSection(spec.markdown, 'Risk') ?? '';
  return neverTinyIn(own) ?? (WHO_GETS_IN.test(own) ? { what: 'the sign-in' } : undefined);
};

const about = (task: Wish & Pick<Task, 'id'>, found: { readonly what: NeverTiny; readonly words: string }): string =>
  `${formatTaskRef(task)} is about ${found.what} ("${found.words}")`;

/** The sentence a refused triage shows, with the command to run; `undefined` when nothing is refused. */
export const neverTinyRefusal = (
  task: Wish & Pick<Task, 'id' | 'work'>,
  record: Pick<TriageRecord, 'kind' | 'size' | 'risk' | 'emergency'>,
  /** Whether loop or no loop is asked at all (Loops is live). */
  loops: boolean,
  /** The title this triage gives the task: a new name neither hides what it asks for nor may ask for more. */
  title?: string,
): string | undefined => {
  // In an emergency the harm is stopped first, and the task made to stop it ("Mitigate: Login is down") is no wish of its own.
  if (record.emergency || task.work.origin?.kind === 'mitigation') return undefined;
  if (record.kind !== 'make' && record.kind !== 'act') return undefined;
  if (record.size !== 'tiny' && record.risk.level !== 'low') return undefined;
  const found = neverTiny(task) ?? (title === undefined ? undefined : neverTinyIn(title));
  if (found === undefined) return undefined;
  const size = record.size === 'tiny' ? 'small' : record.size;
  const risk = record.risk.level === 'low' ? 'medium' : record.risk.level;
  // Only a make task has rounds, so only there is loop or no loop said.
  const asked = loops && record.kind === 'make';
  const loop = asked ? ' --loop yes --loop-why "<one line>"' : '';
  const named = title === undefined ? '' : ' --title "<your title>"';
  const noLoop = asked ? '"no loop" is `--loop no --loop-said "<those words>"`, ' : '';
  return `${about(task, found)}, which always gets a plan first${asked ? ' and a second look' : ''}: run \`fy task triage ${task.id} --kind ${record.kind} --size ${size} --risk ${risk}${loop}${named}\` and write the plan (raise no item yourself: the Board asks the owner${record.kind === 'act' ? '' : ' when the plan needs a yes'}). Only the owner's own words change that: ${noLoop}"just do it" is, after this triage, \`fy task stage ${task.id} work --reason 'the owner said: "<those words>"'\`.`;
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
