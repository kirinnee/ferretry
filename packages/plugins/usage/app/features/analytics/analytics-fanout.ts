/** One question to every paired machine, merged in the browser. A machine that does not answer is never a zero. */
import { AnalyticsMergeError, type AnalyticsResponse, mergeAnalyticsResponses } from '../../../contract/index.ts';
import {
  type DeadlineSchedule,
  MACHINE_READ_DEADLINE_MS,
  realSchedule,
  withDeadline,
} from '../../lib/machine-deadline.ts';
import type { DaemonConnection, DaemonId } from '../../shell.ts';
import type { AnalyticsRequest } from './analytics-custom-query.tsx';
import { analyticsErrorMessage } from './analytics-response-view.tsx';

/** A paired machine, with the name the app shows for it. */
export interface AnalyticsMachine {
  readonly connection: DaemonConnection;
  readonly name: string;
}

export type MachineOutcome<T> =
  | { readonly machine: AnalyticsMachine; readonly status: 'answered'; readonly value: T }
  | { readonly machine: AnalyticsMachine; readonly status: 'failed'; readonly error: string };
export type MachineFailure = Extract<MachineOutcome<unknown>, { readonly status: 'failed' }>;

/** How long each machine may take, and the timer that says so; injected only by tests. */
export interface MachineDeadline {
  readonly deadlineMs?: number;
  readonly schedule?: DeadlineSchedule;
}

/** Reads every machine at once, each bounded by its own deadline so a silent one cannot hold the rest hostage. */
export const readEveryMachine = async <T>(
  machines: readonly AnalyticsMachine[],
  read: (connection: DaemonConnection) => Promise<T>,
  onOutcome: (outcome: MachineOutcome<T>) => void = () => {},
  { deadlineMs = MACHINE_READ_DEADLINE_MS, schedule = realSchedule }: MachineDeadline = {},
): Promise<readonly MachineOutcome<T>[]> =>
  await Promise.all(
    machines.map(async (machine): Promise<MachineOutcome<T>> => {
      const outcome: MachineOutcome<T> = await withDeadline(read(machine.connection), deadlineMs, schedule).then(
        value => ({ machine, status: 'answered', value }),
        (reason: unknown) => ({ machine, status: 'failed', error: analyticsErrorMessage(reason) }),
      );
      onOutcome(outcome);
      return outcome;
    }),
  );

/** "2 of 3 machines", or nothing when there is only one to ask. */
export const machinesSummary = (outcomes: readonly MachineOutcome<unknown>[], expected: number): string | null => {
  if (expected <= 1) return null;
  const answered = outcomes.filter(outcome => outcome.status === 'answered').length;
  return answered === expected ? `all ${expected} machines` : `${answered} of ${expected} machines`;
};

/** A reason as a sentence: reasons are read one after another, so each must end. */
export const asSentence = (reason: string): string => (/[.!?…]$/u.test(reason) ? reason : `${reason}.`);

/** No machine answered; every machine's own reason is kept, because the first one's alone can hide the real fault. */
export class AnalyticsFleetError extends Error {
  readonly failed: readonly MachineFailure[];

  constructor(failed: readonly MachineFailure[]) {
    super(
      failed.length === 1 && failed[0] !== undefined
        ? failed[0].error
        : failed.map(outcome => `${outcome.machine.name}: ${asSentence(outcome.error)}`).join(' '),
    );
    this.name = 'AnalyticsFleetError';
    this.failed = failed;
  }
}

/** One query's answer from every machine: the merged response, who is missing from it, and where each session lives. */
export interface FleetAnswer {
  readonly response: AnalyticsResponse;
  readonly failed: readonly MachineFailure[];
  readonly daemonOf: (sessionId: string) => DaemonId | undefined;
}

/** What decides whether two answers merge: their kind, aggregation, metric and grouping. */
const shapeOf = (response: AnalyticsResponse): string =>
  JSON.stringify([
    response.kind,
    response.kind === 'aggregate' ? response.aggregation : null,
    response.parsed.metric ?? null,
    response.parsed.groupBy,
  ]);

/** Merges one machine at a time, most common shape first, so one older build cannot make every other answer unmergeable. */
export const askEveryMachine = async (
  machines: readonly AnalyticsMachine[],
  request: AnalyticsRequest,
  query: string | undefined,
  deadline: MachineDeadline = {},
): Promise<FleetAnswer> => {
  const outcomes = await readEveryMachine(machines, connection => request(connection, query), undefined, deadline);
  const failed: MachineFailure[] = outcomes.flatMap(outcome => (outcome.status === 'failed' ? [outcome] : []));
  const answered = outcomes.flatMap(outcome => (outcome.status === 'answered' ? [outcome] : []));
  const shapes = answered.map(outcome => shapeOf(outcome.value));
  const count = (shape: string): number => shapes.filter(other => other === shape).length;
  const common = shapes.reduce((best, shape) => (count(shape) > count(best) ? shape : best), shapes[0] ?? '');
  const origin = new Map<string, DaemonId>();
  let merged: AnalyticsResponse | undefined;
  for (const outcome of [...answered].sort(
    (a, b) => Number(shapeOf(a.value) !== common) - Number(shapeOf(b.value) !== common),
  )) {
    try {
      merged = mergeAnalyticsResponses(merged === undefined ? [outcome.value] : [merged, outcome.value]);
    } catch (reason) {
      if (!(reason instanceof AnalyticsMergeError)) throw reason;
      failed.push({
        machine: outcome.machine,
        status: 'failed',
        error: `its answer cannot be merged with the others (${reason.message}).`,
      });
      continue;
    }
    if (outcome.value.kind === 'raw')
      for (const row of outcome.value.results) origin.set(row.id, outcome.machine.connection.daemonId);
  }
  if (merged === undefined) {
    if (failed.length === 0) throw new Error('there is no machine to ask');
    throw new AnalyticsFleetError(failed);
  }
  return { response: merged, failed, daemonOf: sessionId => origin.get(sessionId) };
};
