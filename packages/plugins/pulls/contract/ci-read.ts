/**
 * `ciRuns` (PJ-7): the timing of every check on a pull request's, a branch's or a commit's head, for another plugin.
 * Warden's CI-wait watch asks it whether a check is queued, running or hung, and for how long.
 *
 * One entry per CHECK NAME, as `checksOn` names them (a GitHub Actions job, or a check run of another CI): the newest run
 * of that name that actually ran. A `skipped` or `cancelled` copy never replaces a run that ran; a name with only such
 * copies keeps its newest, so the evidence is still there. PURE: no clock (`nowMs` is an argument), no network.
 *
 * THE NAMES ARE THE CONTRACT: `CiRunsRead` is `read` with `checks`, or `unknown` with `why`; a check's time in the run is
 * `runMs`. They are what Warden's CI-wait watch is built on, so they do not change without that consumer.
 *
 * What it does NOT carry: any history. Pulls keeps no past run durations, so a "usual time" cannot be read here.
 */
import { z } from 'zod';
import { CI_STATUSES, type CiRun, type CiStatus } from './wire.ts';
import { durationMs } from './ci-timing.ts';

const Instant = z.iso.datetime();

/** The most checks one answer carries. A head with more is `unknown`, never a cut list (the port enforces it). */
export const MAX_CI_CHECKS = 512;

/** One check's newest run, with the times a wait watch needs. */
export const CiCheckTimingSchema = z.strictObject({
  /** The check's name as `checksOn` names it: a job's name, or a non-Actions check run's name. */
  name: z.string().min(1).max(500),
  /** The workflow it belongs to; absent for a check run of another CI. */
  workflow: z.string().max(500).optional(),
  runId: z.number().int().nonnegative(),
  /** The job's id (equal to its check run's); absent for a check run of another CI and for a run whose jobs are not created yet. */
  jobId: z.number().int().nonnegative().optional(),
  /** 1 for the first run; a re-run adds one. */
  attempt: z.number().int().positive(),
  status: z.enum(CI_STATUSES),
  /**
   * How many runs of this name the head has, in ANY state and from either list (workflow jobs and check runs): a check re-run on
   * the same head, or one name from two lists, counts more than one. A wait watch judges a name only when this is 1.
   */
  runs: z.number().int().positive(),
  /**
   * When GitHub says the check's run was created. Absent for a check run of another CI that has not started: GitHub gave it no time,
   * and the answer never puts its own clock here.
   */
  createdAt: Instant.optional(),
  start: Instant.optional(),
  end: Instant.optional(),
  /** `true` while the check runs: `runMs` then ends at the instant of the answer. */
  live: z.boolean().optional(),
  /** From the run's creation to this check's start (or to now while it has not started). */
  queuedMs: z.number().int().nonnegative(),
  /** Start to end (or to the answer while running); `0` for a check that never started. */
  runMs: z.number().int().nonnegative(),
  url: z.url().max(500).optional(),
});
export type CiCheckTiming = z.infer<typeof CiCheckTimingSchema>;

/**
 * What a head's checks are, said as what was known. `read`: GitHub's run list and check list were both read and well
 * formed AND complete (nothing cut by a page or a limit, no entry unread); `checks` is the newest run per name (a name
 * not in it did not report), sorted by name; an empty list means a complete, empty answer: nothing has reported.
 * `pull` is there only for a pull request's read, from the same pull request answer that names the head (no extra call):
 * `mergeState` is `dirty` when GitHub says the pull request conflicts with its base (CI does not start for such a head), `clean`
 * when it says it does not, and `unknown` while GitHub has not worked it out or did not say; `base` is the base branch that
 * answer names; `open` is whether that answer says the pull request is open (`false` for closed or merged; absent when it does not say); `repoId` is the GitHub id of its repository (a rename or transfer keeps it); `seen` is whether the head has ANY run in ANY state, from either list and any app (a workflow run, or a check run of GitHub Actions or of another CI, queued included); `false` only when the complete read found none.
 * `unknown`: the read did not answer (paused to stay inside the rate limit, refused, an odd or incomplete body, more runs,
 * checks or jobs than a limit keeps) or the head could not be named; Warden does not judge on it. A miss is `unknown`,
 * NEVER an empty `read`.
 */
export type CiRunsRead =
  | {
      readonly kind: 'read';
      readonly sha: string;
      readonly checks: readonly CiCheckTiming[];
      readonly pull?: {
        readonly mergeState: 'dirty' | 'clean' | 'unknown';
        readonly base?: string;
        readonly open?: boolean;
        readonly repoId?: number;
        readonly seen: boolean;
      };
    }
  | { readonly kind: 'unknown'; readonly why: string };

/** What head to read: a pull request's, a branch's, or one full commit id. */
export type CiRunsTarget = { readonly pr: number } | { readonly branch: string } | { readonly sha: string };

const DID_NOT_RUN: ReadonlySet<CiStatus> = new Set<CiStatus>(['skipped', 'cancelled']);

interface Candidate {
  readonly timing: Omit<CiCheckTiming, 'runs'>;
  /** Which list the run came from: ids are only comparable inside one list. */
  readonly list: 'job' | 'check' | 'run';
}

/** What an item's times are in this answer: a queued item has none and runs 0; a running one ends at the answer's own clock. */
function timed(
  item: { readonly start?: string; readonly end?: string; readonly live?: boolean },
  status: CiStatus,
  nowMs: number,
): { readonly start?: string; readonly end?: string; readonly runMs: number } {
  if (status === 'queued' || item.start === undefined) return { runMs: 0 };
  const begun = Date.parse(item.start);
  if (item.live === true && status === 'running' && Number.isFinite(begun)) {
    const end = new Date(Math.max(nowMs, begun)).toISOString();
    return { start: item.start, end, runMs: durationMs({ start: item.start, end }, nowMs) };
  }
  return {
    start: item.start,
    ...(item.end === undefined ? {} : { end: item.end }),
    runMs: durationMs(item, nowMs),
  };
}

const times = (made: ReturnType<typeof timed>) => ({
  ...(made.start === undefined ? {} : { start: made.start }),
  ...(made.end === undefined ? {} : { end: made.end }),
});

function fromRun(run: CiRun, nowMs: number): readonly Candidate[] {
  // A check run of another CI with no start has no creation time of its own: the run's `createdAt` is then this answer's clock.
  const madeAt =
    run.jobs.length === 0 && run.trigger === 'check' && run.start === undefined ? {} : { createdAt: run.createdAt };
  const tail = { attempt: run.attempt, ...madeAt, ...(run.url === undefined ? {} : { url: run.url }) };
  // A run with no jobs is one bar: a non-Actions check run, or a workflow run whose jobs are not created yet.
  if (run.jobs.length === 0) {
    const made = timed(run, run.status, nowMs);
    return [
      {
        list: run.trigger === 'check' ? 'check' : 'run',
        timing: {
          name: run.name,
          runId: run.id,
          status: run.status,
          ...tail,
          ...times(made),
          ...(run.live === true ? { live: true } : {}),
          queuedMs: run.queuedMs,
          runMs: made.runMs,
        },
      },
    ];
  }
  return run.jobs.map(job => {
    const made = timed(job, job.status, nowMs);
    return {
      list: 'job' as const,
      timing: {
        name: job.name,
        workflow: run.name,
        runId: run.id,
        jobId: job.id,
        status: job.status,
        ...tail,
        ...(job.url === undefined ? {} : { url: job.url }),
        ...times(made),
        ...(job.live === true ? { live: true } : {}),
        queuedMs: job.queuedMs,
        runMs: made.runMs,
      },
    };
  });
}

const LIST_RANK = { job: 2, check: 1, run: 0 } as const;

/**
 * `true` when `a` should replace `b` as a name's result: a run that ran beats one that did not, then (inside one list) the
 * higher id, which GitHub gives a job or a check run when it is created, so no time says which is newer. Ids of two lists are
 * never compared: a job stands over a check run, and that over a workflow run with no jobs yet. A name with more than one run
 * says so in its `runs`, and is not judged on this pick.
 */
function beats(a: Candidate, b: Candidate): boolean {
  const aRan = !DID_NOT_RUN.has(a.timing.status);
  const bRan = !DID_NOT_RUN.has(b.timing.status);
  if (aRan !== bRan) return aRan;
  if (a.list !== b.list) return LIST_RANK[a.list] > LIST_RANK[b.list];
  return (a.timing.jobId ?? a.timing.runId) > (b.timing.jobId ?? b.timing.runId);
}

/**
 * The newest run of every check name on one commit, from the runs `CiReader.runs` read. A check run of another CI whose
 * id is a job's id IS that job (GitHub lists an Actions job as a check run too) and is dropped, so a job is not counted
 * twice. Sorted by name, ALL of them: the caller says what a count above {@link MAX_CI_CHECKS} means (the port: `unknown`).
 * A queued check has no start and runs 0 ms; a running one ends, and counts its `runMs`, at `nowMs` (this answer's own
 * clock), not at the instant the runs were read.
 */
export function newestPerCheck(runs: readonly CiRun[], nowMs: number): readonly CiCheckTiming[] {
  const jobIds = new Set(runs.flatMap(run => run.jobs.map(job => job.id)));
  const newest = new Map<string, Candidate>();
  const counts = new Map<string, number>();
  for (const run of runs) {
    if (run.jobs.length === 0 && run.trigger === 'check' && jobIds.has(run.id)) continue;
    for (const candidate of fromRun(run, nowMs)) {
      const name = candidate.timing.name;
      counts.set(name, (counts.get(name) ?? 0) + 1);
      const held = newest.get(name);
      if (held === undefined || beats(candidate, held)) newest.set(name, candidate);
    }
  }
  return [...newest.values()]
    .map(candidate => ({ ...candidate.timing, runs: counts.get(candidate.timing.name) ?? 1 }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
