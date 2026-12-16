import { err, ok, type Result } from '@ferretry/std';
import type { GitAccountId } from '@ferretry/plugin-git-accounts/contract';
import {
  CheckOnShaSchema,
  MAX_CHECK_NAME,
  PULLS_CODES,
  type CheckStatus,
  type ChecksRead,
  type RepoRef,
} from '../../../contract/index.ts';
import type { GithubClient, ReadFailure } from '../../adapters/github/client.ts';
import { nextPagePath } from '../../adapters/github/link.ts';

/** Pages of one list that are followed (100 each); a list still linking another page after them is incomplete (`unknown`). */
export const MAX_PAGES = 5;

export interface ChecksScope {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: RepoRef;
}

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
const wasSkipped = (status: unknown, conclusion: unknown): boolean =>
  status === 'completed' && conclusion === 'skipped';
/** Nothing decided: `stale` (an out-of-date result: pending) and `action_required` (waiting for an approval). */
const RUN_UNDECIDED = new Set(['stale', 'action_required']);

/**
 * A check run as one word. Not completed is pending; success, neutral and skipped pass; `stale` and `action_required`
 * are pending; a result that CANNOT BE READ (a status or conclusion that is not text, or a completed run with no
 * conclusion) is pending, never a pass; every other word (failure, timed out, cancelled, startup failure, a new one) fails.
 */
export function statusOfRun(status: unknown, conclusion: unknown): CheckStatus {
  if (typeof status !== 'string') return 'pending';
  if (status !== 'completed') return 'pending';
  if (typeof conclusion !== 'string') return 'pending';
  if (RUN_PASSED.has(conclusion)) return 'pass';
  return RUN_UNDECIDED.has(conclusion) ? 'pending' : 'fail';
}

/** A commit status's state as one word: `success` passes, `pending` (or a state that is not text) waits, anything else fails. */
export const statusOfState = (state: unknown): CheckStatus =>
  typeof state !== 'string' || state === 'pending' ? 'pending' : state === 'success' ? 'pass' : 'fail';

const WORSE: Readonly<Record<CheckStatus, number>> = { pass: 0, pending: 1, fail: 2 };

/**
 * One result per name. Within a source the latest RAN result wins (a re-run is a new check run with a higher id), so a
 * re-run replaces what it re-ran. A `skipped` run is not a re-run: it did not run, so it never replaces a result that
 * did (an edited PR re-runs CI and skips every job, which must not turn an earlier failure green). A name whose only
 * results are `skipped` is a pass ONLY when `settled` (every check suite on the commit has completed): while a real run
 * may still be coming (its job's check run is not created yet) the no-op skipped run is not the check reporting, so the
 * name is `pending`. A name reported by BOTH sources keeps the worse of the two: two live answers for one name that
 * disagree are not green. The answer is sorted by name.
 */
export function collapseChecks(readings: readonly CheckReading[], settled: boolean): ReadonlyMap<string, CheckStatus> {
  const ran = new Map<string, CheckReading>();
  const skipped = new Map<string, CheckReading>();
  for (const reading of readings) {
    const key = `${reading.source}\u0000${reading.name}`;
    const kept = reading.skipped === true ? skipped : ran;
    const held = kept.get(key);
    if (held === undefined || reading.order >= held.order) kept.set(key, reading);
  }
  const latest = new Map<string, CheckReading>();
  for (const [key, reading] of skipped) latest.set(key, settled ? reading : { ...reading, status: 'pending' });
  for (const [key, reading] of ran) latest.set(key, reading);
  const byName = new Map<string, CheckStatus>();
  for (const reading of latest.values()) {
    const held = byName.get(reading.name);
    if (held === undefined || WORSE[reading.status] > WORSE[held]) byName.set(reading.name, reading.status);
  }
  return new Map([...byName].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const usable = (name: string): boolean => name.length > 0 && name.length <= MAX_CHECK_NAME;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** One page of a list, parsed: what it holds, how many entries it listed, and the list's own total when it gave one. */
interface Page<T> {
  readonly items: readonly T[];
  readonly listed: number;
  readonly total?: number;
}
const noPage = (): undefined => undefined;

/**
 * A page of check runs (`key` `check_runs`) or commit statuses (`statuses`). `undefined` when the body is not a list of
 * entries this reader can attribute (no array, an entry that is not an object, or one without a usable id and name):
 * a list with an entry nobody can read could hide a failing check, so it is never read as a shorter list. A name that is
 * empty or longer than {@link MAX_CHECK_NAME} is dropped (no required check can carry it); a result that cannot be read
 * is `pending` for its name.
 */
export function readingsPage(body: unknown, key: 'check_runs' | 'statuses'): Page<CheckReading> | undefined {
  if (!isRecord(body)) return noPage();
  const list = body[key];
  if (!Array.isArray(list)) return noPage();
  const items: CheckReading[] = [];
  for (const raw of list as unknown[]) {
    if (!isRecord(raw)) return noPage();
    if (key === 'check_runs') {
      const { id, name, status, conclusion } = raw;
      if (!isCount(id) || typeof name !== 'string') return noPage();
      if (usable(name))
        items.push({
          name,
          status: statusOfRun(status, conclusion),
          source: 'run',
          order: id,
          ...(wasSkipped(status, conclusion) ? { skipped: true } : {}),
        });
    } else {
      const { id, context, state, updated_at: updated } = raw;
      if (typeof context !== 'string') return noPage();
      if (usable(context)) {
        const stamp = typeof updated === 'string' ? Date.parse(updated) : Number.NaN;
        items.push({
          name: context,
          status: statusOfState(state),
          source: 'status',
          order: Number.isFinite(stamp) ? stamp : isCount(id) ? id : 0,
        });
      }
    }
  }
  return { items, listed: list.length, ...(isCount(body.total_count) ? { total: body.total_count } : {}) };
}

/** A page of check suites: each is `true` when it has completed. A suite whose status cannot be read has not. */
function suitesPage(body: unknown): Page<boolean> | undefined {
  if (!isRecord(body)) return noPage();
  const list = body.check_suites;
  if (!Array.isArray(list)) return noPage();
  const items: boolean[] = [];
  for (const raw of list as unknown[]) {
    if (!isRecord(raw) || !isCount(raw.id)) return noPage();
    items.push(raw.status === 'completed');
  }
  return { items, listed: list.length, ...(isCount(body.total_count) ? { total: body.total_count } : {}) };
}

/**
 * One list read to its END, following `Link` for at most {@link MAX_PAGES} pages. It answers an error sentence (never a
 * partial list) when a page failed (a 404 included: the list was there for the first page and gone for the next, or the
 * commit is not there at all), a page is malformed, the list's own `total_count` is more than was listed, or a next page
 * is still linked at the bound.
 */
async function listAll<T>(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  first: string,
  parse: (body: unknown) => Page<T> | undefined,
  what: string,
): Promise<Result<readonly T[], string>> {
  const items: T[] = [];
  let listed = 0;
  let total = 0;
  let path: string | undefined = first;
  for (let page = 0; path !== undefined; page += 1) {
    if (page === MAX_PAGES) return err(`the ${what} list is longer than ${MAX_PAGES} pages`);
    const read: Result<{ body: unknown; link?: string }, ReadFailure> = await github.get({
      project: scope.project,
      account: scope.account,
      path,
    });
    if (!read.ok) {
      return err(
        read.error.code === PULLS_CODES.notFound
          ? `GitHub has no ${what} list for that commit`
          : `GitHub did not answer the ${what} list`,
      );
    }
    const parsed = parse(read.value.body);
    if (parsed === undefined) return err(`GitHub answered the ${what} list in a shape that is not understood`);
    items.push(...parsed.items);
    listed += parsed.listed;
    total = Math.max(total, parsed.total ?? 0);
    path = nextPagePath(read.value.link);
  }
  if (listed < total) return err(`the ${what} list is shorter than the total GitHub reports`);
  return ok(items);
}

/**
 * Every check's latest result on `sha`: check runs (GitHub Actions jobs included, by job name), the legacy commit
 * statuses and the commit's check suites, collapsed to one result per name. PASS IS CERTIFIED ONLY ON COMPLETE EVIDENCE:
 * a list that failed, was malformed or was cut makes the WHOLE answer `unknown`, and skipped-only names pass only when
 * every suite has completed (see {@link collapseChecks}).
 */
export async function readChecksOn(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  sha: string,
): Promise<ChecksRead> {
  const base = `/repos/${scope.repo.owner}/${scope.repo.name}/commits/${sha}`;
  const [runs, statuses, suites] = await Promise.all([
    listAll(github, scope, `${base}/check-runs?per_page=100`, body => readingsPage(body, 'check_runs'), 'check run'),
    listAll(github, scope, `${base}/status?per_page=100`, body => readingsPage(body, 'statuses'), 'commit status'),
    listAll(github, scope, `${base}/check-suites?per_page=100`, suitesPage, 'check suite'),
  ]);
  if (!runs.ok) return { kind: 'unknown', why: runs.error };
  if (!statuses.ok) return { kind: 'unknown', why: statuses.error };
  if (!suites.ok) return { kind: 'unknown', why: suites.error };
  const collapsed = collapseChecks([...runs.value, ...statuses.value], suites.value.every(Boolean));
  return {
    kind: 'read',
    checks: [...collapsed].map(([name, status]) => CheckOnShaSchema.parse({ name, sha, status })),
  };
}
