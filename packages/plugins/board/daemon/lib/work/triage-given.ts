/**
 * WHAT A TYPED TRIAGE COMES TO (docs/board.md "Everything goes through triage"). The answers are judged HERE, on the task, and never in the schema:
 * `TriageRecordSchema` also reads every stored task, and a refusal there would take old tasks off the board.
 *
 * - Something unknown blocks a Make, an Act or a Watch: it is a Discovery first, and the answer makes the next tasks. An emergency is let by: the harm is
 *   stopped before anything is asked.
 * - A Discovery is not asked to name what it does not know twice: its question is its blocking unknown, and the inquiry is filled in.
 *
 * Pure and total.
 */
import {
  boardErr,
  boardOk,
  type BoardResult,
  clarityBucket,
  formatTaskRef,
  type GivenTriage,
  MAX_ASSUMPTION_TEXT,
  type Task,
  type TriageRecord,
  TriageRecordSchema,
} from '../../../contract/index.ts';
import type { WorkRefusal } from './stage-rules.ts';

/** Whether the answers say that something unknown stops the work. */
const hasUnknown = (given: GivenTriage): boolean =>
  !given.clarity.answers.noBlockingUnknowns ||
  given.clarity.goalUnclear ||
  given.assumptions.some(assumption => assumption.blocking) ||
  given.discovery !== null;

const unknownFirst = (task: Pick<Task, 'id'>, given: GivenTriage): string =>
  `${formatTaskRef(task)} has something unknown that blocks it, so it is a Discovery first: run \`fy task triage ${task.id} --kind discovery --size ${given.size} --risk ${given.risk.level}${given.risk.tags.map(tag => ` --tag ${tag}`).join('')}\`, find the answer, then \`fy task answer ${task.id} --text "<the answer>" --next "<kind> | <title> | <what it changes>"\` ends it and makes the next tasks.`;

/** The same for a tiny task at work: it changes something already, so it stays what it is, and what nobody knows goes before the owner in its plan. */
const unknownAtWork = (task: Pick<Task, 'id' | 'work'>, { risk }: GivenTriage, loops: boolean): string =>
  `${formatTaskRef(task)} is at work as a tiny task and changed something already, so it does not become a Discovery. With something unknown in it, it is not tiny: run \`fy task triage ${task.id} --kind ${task.work.kind} --size small --risk ${risk.level}${risk.tags.map(tag => ` --tag ${tag}`).join('')}${loops && task.work.kind === 'make' ? ' --loop <yes|no> --loop-why "<one line>"' : ''}\` and write what you do not know into its plan`;

/** The record with what the answers leave open filled in, so that it tells one story: the question is the blocking unknown, and an inquiry is named. */
const filled = (task: Pick<Task, 'title'>, given: GivenTriage): GivenTriage => {
  const { clarity } = given;
  const raised = given.assumptions.some(assumption => assumption.blocking);
  const open = raised || !clarity.answers.noBlockingUnknowns || clarity.goalUnclear;
  const answers = { ...clarity.answers, noBlockingUnknowns: !open };
  const bucket = clarityBucket({ ...clarity, answers });
  const inquiries = given.discovery ?? [bucket === 'vague' ? 'scoping' : 'investigation'];
  return {
    ...given,
    clarity: { ...clarity, answers },
    assumptions:
      open && !raised
        ? [...given.assumptions, { text: task.title.slice(0, MAX_ASSUMPTION_TEXT), blocking: true }]
        : given.assumptions,
    discovery:
      bucket === 'clear'
        ? null
        : bucket === 'vague' && !inquiries.includes('scoping')
          ? ['scoping', ...inquiries]
          : inquiries,
  };
};

/** The record to write for `task`, or why there is none. */
export const recordOf = (
  task: Pick<Task, 'id' | 'title' | 'work'>,
  given: GivenTriage,
  /** It is at work because its triage called it tiny (`outgrown.ts`); `loops`: loop or no loop is asked at a triage here. */
  tinyAtWork?: { readonly loops: boolean },
): BoardResult<TriageRecord, WorkRefusal> => {
  const route = task.work.origin?.kind;
  const discovery = given.kind === 'find-out' || route === 'scoping';
  const harmFirst = given.emergency || route === 'mitigation';
  if (tinyAtWork !== undefined && !harmFirst && (discovery || hasUnknown(given)))
    return boardErr({ code: 'invalid', message: unknownAtWork(task, given, tinyAtWork.loops) });
  if (!discovery && !harmFirst && hasUnknown(given))
    return boardErr({ code: 'invalid', message: unknownFirst(task, given) });
  const parsed = TriageRecordSchema.safeParse(discovery || harmFirst ? filled(task, given) : given);
  return parsed.success
    ? boardOk(parsed.data)
    : boardErr({ code: 'invalid', message: parsed.error.issues[0]?.message ?? 'the triage does not tell one story' });
};

const LEVELS = ['low', 'medium', 'high'] as const;

/**
 * What the triage of the wish said of the risk, that this triage of a task it led to leaves out; `undefined`: nothing. Else a large, risky Make would become
 * a Discovery and come back tiny.
 */
export const lessThanTheWish = (task: Pick<Task, 'work'>, record: TriageRecord): string | undefined => {
  const { origin } = task.work;
  if (origin?.kind !== 'discovery' || origin.risk === undefined) return undefined;
  const { level, tags } = origin.risk;
  const less = [
    ...(LEVELS.indexOf(record.risk.level) < LEVELS.indexOf(level) ? [`risk ${level}`] : []),
    ...tags.filter(tag => !record.risk.tags.includes(tag)).map(tag => `risk tag ${tag}`),
  ];
  return less.length === 0 ? undefined : less.join(', ');
};
