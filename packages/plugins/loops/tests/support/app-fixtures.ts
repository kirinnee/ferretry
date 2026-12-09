/** Rows and a scripted client for the Loops screens' tests: real schemas parse every fixture, so a fixture cannot drift from the wire. */
import {
  type LoopListAnswer,
  LoopListAnswerSchema,
  type LoopRow,
  LoopRowSchema,
  type LoopSummary,
  LoopSummarySchema,
  type RunRow,
  RunRowSchema,
} from '../../contract/index.ts';

const PROJECT = 'unfiled';

export const loopRow = (over: Record<string, unknown> = {}, def: Record<string, unknown> = {}): LoopRow =>
  LoopRowSchema.parse({
    id: 'L1',
    slug: 'rounds',
    title: 'Review rounds',
    state: 'on',
    nextAt: '2026-12-09T17:00:00.000Z',
    failClass: null,
    failStreak: 0,
    creator: 'owner',
    project: PROJECT,
    configEtag: 'e1',
    goal: 'Each PR reaches READY',
    definition: {
      project: PROJECT,
      title: 'Review rounds',
      goal: 'Each PR reaches READY',
      on: { every: '0 9 * * 1-5' },
      tz: 'America/Los_Angeles',
      runtime: 'claude-sonnet',
      brief: 'Review the PR.',
      budget: { minutes: 30, runsPerDay: 8 },
      stop: { maxRuns: 5, haltAfter: 2 },
      enabled: true,
      ...def,
    },
    ...over,
  });

export const summary = (over: Record<string, unknown> = {}): LoopSummary =>
  LoopSummarySchema.parse({
    runsToday: 3,
    usdToday: 1.2,
    runsCap: 8,
    usdCap: 5,
    last: { state: 'done', outcome: 'changed', reasonClass: null, endedAt: '2026-12-09T16:00:00.000Z' },
    ...over,
  });

export const runRow = (over: Record<string, unknown> = {}): RunRow =>
  RunRowSchema.parse({
    runId: 'L1:r1',
    loopId: 'L1',
    triggerKey: 'pr:2871',
    round: 1,
    attempt: 1,
    sourceEvent: null,
    state: 'done',
    ferret: null,
    startedAt: '2026-12-09T17:00:00.000Z',
    deadlineAt: null,
    endedAt: '2026-12-09T17:12:00.000Z',
    outcome: 'changed',
    reasonClass: null,
    usd: 0.4,
    report: null,
    ...over,
  });

export const listAnswer = (over: Partial<LoopListAnswer> = {}): LoopListAnswer =>
  LoopListAnswerSchema.parse({
    rows: [loopRow()],
    nextCursor: null,
    summaries: { L1: summary() },
    halted: null,
    ...over,
  });

interface Call {
  readonly route: string;
  readonly init: Record<string, unknown> | undefined;
}

/** A client whose answers a test scripts per route: a value answers, an Error throws as a refusal `{ status, message }`. */
export const scriptedClient = (
  answers: Record<string, unknown | ((init: Record<string, unknown> | undefined) => unknown)>,
) => {
  const calls: Call[] = [];
  const call = async (route: string, init?: Record<string, unknown>) => {
    calls.push({ route, init });
    const answer = answers[route];
    const value =
      typeof answer === 'function' ? (answer as (i: Record<string, unknown> | undefined) => unknown)(init) : answer;
    if (value instanceof Error) throw value;
    return value;
  };
  return { client: { call } as never, calls };
};

export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

type Init = Record<string, unknown> | undefined;
const section = (init: Init, key: string): Record<string, unknown> =>
  ((init === undefined ? undefined : init[key]) ?? {}) as Record<string, unknown>;

/** What a scripted call was given, read without optional chaining on a cast. */
export const queryOf = (init: Init): { readonly cursor?: string } => section(init, 'query');
export const paramsOf = (init: Init): Record<string, string> => section(init, 'params') as Record<string, string>;
export const bodyOf = (init: Init): { readonly action?: string } => section(init, 'body');
export const headerOf = (init: Init): string =>
  (section(init, 'headers')['x-fy-request-id'] as string | undefined) ?? '';
