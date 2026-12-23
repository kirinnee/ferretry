/**
 * ONE QUESTION TO EVERY MACHINE. Analytics live on each daemon, so a fleet-wide figure is read from
 * every paired machine through its own pairing and merged in the browser.
 *
 * A machine that does not answer is not a zero: every read settles on its own, its outcome is reported
 * beside the figures ("2 of 3 machines answered — Mac mini: timed out"), and nothing it would have
 * contributed is assumed. Outcomes arrive one at a time, so a page can show the machines that answered
 * while a slow one — waiting for its unlock, say — is still out.
 *
 * AND EVERY MACHINE IS BOUNDED ON ITS OWN. A machine that never answers — asleep behind a relay that
 * still holds the socket, parked behind an unlock nobody will give — used to keep the merged answer, and
 * so the whole Query page, on "querying" forever. Past {@link MACHINE_READ_DEADLINE_MS} its read is a
 * failure like any other ("did not answer within 20s") and the machines that answered are shown.
 *
 * Nothing here knows a transport: the caller hands in the function that reads one machine.
 */

import { AnalyticsMergeError, type AnalyticsResponse, mergeAnalyticsResponses } from '../../../contract/index.ts';

import {
  type DeadlineSchedule,
  MACHINE_READ_DEADLINE_MS,
  realSchedule,
  withDeadline,
} from '../../lib/machine-deadline.ts';
import type { DaemonConnection, DaemonId } from '../../shell.ts';
import type { AnalyticsAsk, AnalyticsRequest } from './analytics-custom-query.tsx';
import { analyticsErrorMessage } from './analytics-response-view.tsx';

/** A paired machine, with the name the app shows for it. */
export interface AnalyticsMachine {
  readonly connection: DaemonConnection;
  readonly name: string;
}

export type MachineOutcome<T> =
  | { readonly machine: AnalyticsMachine; readonly status: 'answered'; readonly value: T }
  | { readonly machine: AnalyticsMachine; readonly status: 'failed'; readonly error: string };

/** How long each machine may take, and the timer that says so; injected only by tests. */
export interface MachineDeadline {
  readonly deadlineMs?: number;
  readonly schedule?: DeadlineSchedule;
}

/**
 * Reads every machine at once. `onOutcome` hears each machine as it settles; the promise resolves with
 * every outcome, in the machines' order, once the last one has — and the last one settles by its
 * deadline at the latest, so no machine can hold the others' answer hostage.
 */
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

/** "2 of 3 machines" — or nothing at all when there is only one machine to ask. */
export const machinesSummary = (outcomes: readonly MachineOutcome<unknown>[], expected: number): string | null => {
  if (expected <= 1) return null;
  const answered = outcomes.filter(outcome => outcome.status === 'answered').length;
  return answered === expected ? `all ${expected} machines` : `${answered} of ${expected} machines`;
};

/** A machine that did not answer, or answered in a form the others' answers cannot be merged with. */
export type MachineFailure = Extract<MachineOutcome<unknown>, { readonly status: 'failed' }>;

/** A reason as a sentence: machines' reasons are read one after another, so each must end. */
export const asSentence = (reason: string): string => (/[.!?…]$/u.test(reason) ? reason : `${reason}.`);

/**
 * A query NO machine answered, with EVERY machine's own reason.
 *
 * Keeping only the first machine's reason is how the owner was shown a bare "the daemon failed to
 * handle this request" from an older machine while the current one had said exactly what was wrong
 * ("more than 100 groups; add a matcher"). With one machine the message is its reason alone; with more,
 * each reason is prefixed with the machine that gave it, and `failed` lets a page list them.
 */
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
  /** The machine a session row of the response came from, by session id. */
  readonly daemonOf: (sessionId: string) => DaemonId | undefined;
  /**
   * When the running ferrets were asked for: the machines that answered without them (an older daemon, asked the old way), and how
   * many machines answered at all. Absent when they were not asked for.
   */
  readonly running?: { readonly without: readonly string[]; readonly machines: number };
}

/** What decides whether two answers merge: their kind, aggregation, metric and grouping. */
const answerShape = (response: AnalyticsResponse): string =>
  JSON.stringify([
    response.kind,
    response.kind === 'aggregate' ? response.aggregation : null,
    response.parsed.metric ?? null,
    response.parsed.groupBy,
  ]);

/**
 * The answers in the order they merge: the MOST COMMON shape first (the earliest machine breaking a
 * tie), the rest after it. Seeding from whichever machine happens to come first would let one machine on
 * an older build turn every other machine into "cannot be merged".
 */
const mergeOrder = <T extends { readonly value: AnalyticsResponse }>(answers: readonly T[]): readonly T[] => {
  const counts = new Map<string, number>();
  for (const answer of answers) counts.set(answerShape(answer.value), (counts.get(answerShape(answer.value)) ?? 0) + 1);
  const common = answers.reduce<string | undefined>((best, answer) => {
    const shape = answerShape(answer.value);
    return best === undefined || counts.get(shape)! > counts.get(best)! ? shape : best;
  }, undefined);
  return [
    ...answers.filter(answer => answerShape(answer.value) === common),
    ...answers.filter(answer => answerShape(answer.value) !== common),
  ];
};

/**
 * Asks EVERY machine one query and merges the answers with the protocol's `mergeAnalyticsResponses`.
 *
 * The answers merge ONE AT A TIME, from the most common shape (`mergeOrder`), so an answer that cannot
 * be merged with the rest (a machine on an older build answering a different shape) becomes that
 * machine's failure rather than discarding every machine's answer. Each machine's own `machine` value is kept as it answered: it is the value a
 * `{machine=…}` matcher is compared with on that machine, so what is shown can be typed back.
 * Fails only when no machine answered, with every machine's reason ({@link AnalyticsFleetError}).
 */
export const askEveryMachine = async (
  machines: readonly AnalyticsMachine[],
  request: AnalyticsRequest,
  query: string | undefined,
  deadline: MachineDeadline = {},
  ask?: AnalyticsAsk,
): Promise<FleetAnswer> => {
  const outcomes = await readEveryMachine(
    machines,
    async connection => await request(connection, query, ask),
    () => {},
    deadline,
  );
  const failed: MachineFailure[] = outcomes.flatMap(outcome => (outcome.status === 'failed' ? [outcome] : []));
  const origin = new Map<string, DaemonId>();
  let merged: AnalyticsResponse | undefined;
  const answered = outcomes.flatMap(outcome => (outcome.status === 'answered' ? [outcome] : []));
  for (const outcome of mergeOrder(answered)) {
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
  return {
    response: merged,
    failed,
    daemonOf: sessionId => origin.get(sessionId),
    ...(ask?.running === true
      ? {
          running: {
            without: answered
              .filter(outcome => outcome.value.running === undefined)
              .map(outcome => outcome.machine.name),
            machines: answered.length,
          },
        }
      : {}),
  };
};
