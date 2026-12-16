import { ok, type Result } from '@ferretry/std';
import { z } from 'zod';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import {
  CheckOnShaSchema,
  MAX_CHECK_NAME,
  PULLS_CODES,
  type CheckOnSha,
  type CheckStatus,
  type RepoRef,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { nextPagePath } from '../../adapters/github/link.ts';

/** Pages of one list that are followed (100 each); a check beyond them is simply not reported, which never passes. */
const MAX_PAGES = 5;

export interface ChecksScope {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: RepoRef;
}

const CheckRunPayload = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
});
const StatusPayload = z.object({
  id: z.number().int().nonnegative().optional(),
  context: z.string(),
  state: z.string(),
  updated_at: z.string().optional(),
});

/** A reading of one check, from either source, before it is collapsed. */
export interface CheckReading {
  readonly name: string;
  readonly status: CheckStatus;
  /** Which source it came from. */
  readonly source: 'run' | 'status';
  /** Within one source, a higher order is a later result. */
  readonly order: number;
  /** A check run that completed `skipped`: it did not run, so it never replaces a result that did (see {@link collapseChecks}). */
  readonly skipped?: boolean;
}

const RUN_PASSED = new Set(['success', 'neutral', 'skipped']);
const wasSkipped = (status: string, conclusion: string | null | undefined): boolean =>
  status === 'completed' && conclusion === 'skipped';
/** Nothing decided: `stale` (an out-of-date result: pending) and `action_required` (waiting for an approval). */
const RUN_UNDECIDED = new Set(['stale', 'action_required']);

/**
 * A check run as one word. Not completed is pending; success, neutral and skipped pass; `stale` and `action_required`
 * are pending; EVERYTHING else (failure, timed out, cancelled, startup failure, a missing or new conclusion) fails, so an
 * outcome nobody knows is never a pass.
 */
export function statusOfRun(status: string, conclusion: string | null | undefined): CheckStatus {
  if (status !== 'completed') return 'pending';
  const word = conclusion ?? '';
  if (RUN_PASSED.has(word)) return 'pass';
  return RUN_UNDECIDED.has(word) ? 'pending' : 'fail';
}

/** A commit status's state as one word: `success` passes, `pending` waits, `failure`, `error` and anything else fail. */
export const statusOfState = (state: string): CheckStatus =>
  state === 'success' ? 'pass' : state === 'pending' ? 'pending' : 'fail';

const WORSE: Readonly<Record<CheckStatus, number>> = { pass: 0, pending: 1, fail: 2 };

/**
 * One result per name. Within a source the latest RAN result wins (a re-run is a new check run with a higher id), so a
 * re-run replaces what it re-ran. A `skipped` run is not a re-run: it did not run, so it never replaces a result that
 * did (an edited PR re-runs CI and skips every job, which must not turn an earlier failure green); `skipped` counts as a
 * pass only when it is the only kind of result for that name. A name reported by BOTH sources keeps the worse of the
 * two: two live answers for one name that disagree are not green. The answer is sorted by name.
 */
export function collapseChecks(readings: readonly CheckReading[]): ReadonlyMap<string, CheckStatus> {
  const ran = new Map<string, CheckReading>();
  const skipped = new Map<string, CheckReading>();
  for (const reading of readings) {
    const key = `${reading.source}\u0000${reading.name}`;
    const kept = reading.skipped === true ? skipped : ran;
    const held = kept.get(key);
    if (held === undefined || reading.order >= held.order) kept.set(key, reading);
  }
  const latest = new Map([...skipped, ...ran]);
  const byName = new Map<string, CheckStatus>();
  for (const reading of latest.values()) {
    const held = byName.get(reading.name);
    if (held === undefined || WORSE[reading.status] > WORSE[held]) byName.set(reading.name, reading.status);
  }
  return new Map([...byName].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const usable = (name: string): boolean => name.length > 0 && name.length <= MAX_CHECK_NAME;

/** The readings of one list answer: items that do not parse, and names that are empty or too long, are dropped. */
export function readingsOf(body: unknown, key: 'check_runs' | 'statuses'): readonly CheckReading[] {
  const list = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
  if (!Array.isArray(list)) return [];
  const out: CheckReading[] = [];
  for (const raw of list as unknown[]) {
    if (key === 'check_runs') {
      const run = CheckRunPayload.safeParse(raw);
      if (run.success && usable(run.data.name))
        out.push({
          name: run.data.name,
          status: statusOfRun(run.data.status, run.data.conclusion),
          source: 'run',
          order: run.data.id,
          ...(wasSkipped(run.data.status, run.data.conclusion) ? { skipped: true } : {}),
        });
    } else {
      const status = StatusPayload.safeParse(raw);
      if (status.success && usable(status.data.context)) {
        const stamp = Date.parse(status.data.updated_at ?? '');
        out.push({
          name: status.data.context,
          status: statusOfState(status.data.state),
          source: 'status',
          order: Number.isFinite(stamp) ? stamp : (status.data.id ?? 0),
        });
      }
    }
  }
  return out;
}

/** One list read, following `Link` for at most {@link MAX_PAGES} pages; a missing commit (404) has nothing to list. */
async function listAll(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  first: string,
  key: 'check_runs' | 'statuses',
): Promise<Result<readonly CheckReading[], ReadFailure>> {
  const readings: CheckReading[] = [];
  let path: string | undefined = first;
  for (let page = 0; page < MAX_PAGES && path !== undefined; page += 1) {
    const read: Result<{ body: unknown; link?: string }, ReadFailure> = await github.get({
      project: scope.project,
      account: scope.account,
      path,
    });
    if (!read.ok) return read.error.code === PULLS_CODES.notFound ? ok(readings) : read;
    readings.push(...readingsOf(read.value.body, key));
    path = nextPagePath(read.value.link);
  }
  return ok(readings);
}

/**
 * Every check's latest result on `sha`: check runs (GitHub Actions jobs included, by job name) and the legacy commit
 * statuses, collapsed to one result per name. A read that did not answer fails the whole answer rather than leaving a
 * failing check out of it.
 */
export async function readChecksOn(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  sha: string,
): Promise<Result<readonly CheckOnSha[], ReadFailure>> {
  const base = `/repos/${scope.repo.owner}/${scope.repo.name}/commits/${sha}`;
  const [runs, statuses] = await Promise.all([
    listAll(github, scope, `${base}/check-runs?per_page=100`, 'check_runs'),
    listAll(github, scope, `${base}/status?per_page=100`, 'statuses'),
  ]);
  if (!runs.ok) return runs;
  if (!statuses.ok) return statuses;
  const collapsed = collapseChecks([...runs.value, ...statuses.value]);
  return ok([...collapsed].map(([name, status]) => CheckOnShaSchema.parse({ name, sha, status })));
}
