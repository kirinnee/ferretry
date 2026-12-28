/**
 * ONE LIST FOR A JOB, the pure half: its steps, each with the part of the log that is its own. GitHub cannot tell apart the lines of steps
 * that started in the same instant, so such steps share one part: every one of them has its row, and the log opens under the last of them.
 * A part that belongs to no step the job lists (a log cut by its own groups) has a row of its own, behind the steps.
 */
import type { CiLogStep } from '../../../contract/job-log.ts';
import type { CiStep } from '../../../contract/wire.ts';

/** One part of the log, and whose it is. */
export interface LogPart {
  readonly log: CiLogStep;
  /** The steps it belongs to, in the order of the list; empty for a part of its own. */
  readonly steps: readonly CiStep[];
}

export interface JobRow {
  readonly key: string;
  /** Absent for a part of the log that is no step's: it has a name and no bar. */
  readonly step?: CiStep;
  readonly part?: LogPart;
  /** The part's log opens under this row. */
  readonly holds: boolean;
}

const numbersOf = (log: CiLogStep): readonly number[] => log.numbers ?? (log.number === undefined ? [] : [log.number]);

/** The rows of a job, and the parts of its log in the order they stand in that list (which is the order a search goes through them). */
export function jobRows(
  steps: readonly CiStep[],
  log: readonly CiLogStep[],
): { readonly rows: readonly JobRow[]; readonly parts: readonly LogPart[] } {
  const owner = new Map<number, CiLogStep>();
  for (const each of log) for (const number of numbersOf(each)) if (!owner.has(number)) owner.set(number, each);
  const members = new Map<CiLogStep, CiStep[]>();
  for (const step of steps) {
    const own = owner.get(step.number);
    if (own !== undefined) members.set(own, [...(members.get(own) ?? []), step]);
  }
  const made = new Map([...members].map(([own, of]): [CiLogStep, LogPart] => [own, { log: own, steps: of }]));
  const parts: LogPart[] = [];
  const rows = steps.map((step): JobRow => {
    const own = owner.get(step.number);
    const part = own === undefined ? undefined : made.get(own);
    const holds = part?.steps.at(-1) === step && part !== undefined;
    if (part !== undefined && holds) parts.push(part);
    return { key: `step-${String(step.number)}`, step, holds, ...(part === undefined ? {} : { part }) };
  });
  const rest = log.flatMap((each, at): JobRow[] =>
    made.has(each) ? [] : [{ key: `part-${String(at)}`, holds: true, part: { log: each, steps: [] } }],
  );
  return { rows: [...rows, ...rest], parts: [...parts, ...rest.flatMap(row => row.part ?? [])] };
}

/** Which part is open before anybody touched one: every failed one; with none, the last that says anything. */
export function opensByItself(parts: readonly LogPart[]): ReadonlySet<CiLogStep> {
  const failed = parts.filter(part => part.log.failed);
  if (failed.length > 0) return new Set(failed.map(part => part.log));
  const last = parts.findLast(part => part.log.text !== '');
  return new Set(last === undefined ? [] : [last.log]);
}

const MOST_NAMED = 5;

/** What stands above a log that is not one step's alone; nothing above one that is. */
export function sharedNote({ log, steps }: LogPart): string | undefined {
  if (steps.length > 1) {
    const names = steps.slice(0, MOST_NAMED).map(step => step.name);
    const more = steps.length - names.length;
    return `One log for these ${String(steps.length)} steps: ${names.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
  }
  // A daemon from before `numbers` names all the steps in the part's name and tells the number of one.
  const [step] = steps;
  return step !== undefined && log.numbers === undefined && log.name !== step.name && log.name.includes(' + ')
    ? `One log for these steps: ${log.name.split(' + ').join(', ')}`
    : undefined;
}
