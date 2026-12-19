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
import { nextPage } from '../../adapters/github/link.ts';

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
  /** Within one source, a higher order is a later result (a run's id; a status's timestamp). */
  readonly order: number;
  /** Breaks a tie in `order` (a status's id); a later result has the higher one. */
  readonly tie?: number;
  /** A check run that completed `skipped`: it did not run, so it never counts as a result (see {@link collapseChecks}). */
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
const later = (a: CheckReading, b: CheckReading): boolean =>
  a.order !== b.order ? a.order > b.order : (a.tie ?? 0) >= (b.tie ?? 0);

/**
 * One result per name. Within a source the latest RAN result wins (a re-run is a new check run with a higher id; of two
 * statuses for one context, the later timestamp, then the higher id). A `skipped` run never counts as a result: it did
 * not run, so it never replaces a result that did, and a name whose only results are `skipped` is `pending`, never a
 * pass (a no-op run can stand where a real one is cancelled or still to come). A name reported by BOTH sources keeps the
 * worse of the two: two live answers for one name that disagree are not green. The answer is sorted by name.
 */
export function collapseChecks(readings: readonly CheckReading[]): ReadonlyMap<string, CheckStatus> {
  const ran = new Map<string, CheckReading>();
  const skipped = new Map<string, CheckReading>();
  for (const reading of readings) {
    const key = `${reading.source}\u0000${reading.name}`;
    const kept = reading.skipped === true ? skipped : ran;
    const held = kept.get(key);
    if (held === undefined || later(reading, held)) kept.set(key, reading);
  }
  const latest = new Map<string, CheckReading>();
  for (const [key, reading] of skipped) latest.set(key, { ...reading, status: 'pending' });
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

/** One entry of a list: its id (the identity across pages) and what it reads as, when its name is usable. */
interface Entry<T> {
  readonly id: number;
  readonly item?: T;
}
/** One page of a list, parsed: every entry it listed, and the list's own total. */
interface Page<T> {
  readonly entries: readonly Entry<T>[];
  readonly total: number;
}
const noPage = (): undefined => undefined;

/** `true` when a returned commit id is the one asked for (case aside). */
const sameSha = (found: unknown, sha: string): boolean =>
  typeof found === 'string' && found.toLowerCase() === sha.toLowerCase();

/**
 * A page of check runs (`key` `check_runs`) or commit statuses (`statuses`) of commit `sha`. `undefined` when the body
 * is not a list this reader can fully attribute: no array, no numeric `total_count`, an entry that is not an object or has
 * no usable id, a check run of another commit (its `head_sha`, when it has one), a status without a valid timestamp, or
 * a body naming another commit. A list with an entry nobody can read could hide a failing check, so it is never read as a
 * shorter list. A name that is empty or longer than {@link MAX_CHECK_NAME} is dropped (no required check can carry it); a
 * result that cannot be read is `pending` for its name.
 */
export function readingsPage(
  body: unknown,
  key: 'check_runs' | 'statuses',
  sha: string,
): Page<CheckReading> | undefined {
  if (!isRecord(body)) return noPage();
  const list = body[key];
  if (!Array.isArray(list) || !isCount(body.total_count)) return noPage();
  if (key === 'statuses' && body.sha !== undefined && !sameSha(body.sha, sha)) return noPage();
  const entries: Entry<CheckReading>[] = [];
  for (const raw of list as unknown[]) {
    if (!isRecord(raw) || !isCount(raw.id)) return noPage();
    const { id } = raw;
    if (key === 'check_runs') {
      const { name, status, conclusion, head_sha: head } = raw;
      if (typeof name !== 'string') return noPage();
      if (head !== undefined && head !== null && !sameSha(head, sha)) return noPage();
      entries.push({
        id,
        ...(usable(name)
          ? {
              item: {
                name,
                status: statusOfRun(status, conclusion),
                source: 'run' as const,
                order: id,
                ...(wasSkipped(status, conclusion) ? { skipped: true } : {}),
              },
            }
          : {}),
      });
    } else {
      const { context, state, updated_at: updated } = raw;
      if (typeof context !== 'string') return noPage();
      const stamp = typeof updated === 'string' ? Date.parse(updated) : Number.NaN;
      if (!Number.isFinite(stamp)) return noPage();
      entries.push({
        id,
        ...(usable(context)
          ? { item: { name: context, status: statusOfState(state), source: 'status' as const, order: stamp, tie: id } }
          : {}),
      });
    }
  }
  return { entries, total: body.total_count };
}

/**
 * One list read to its END, following `Link` for at most {@link MAX_PAGES} pages. Entries are counted once by id across
 * pages (a page that repeats an entry does not make the list longer). It answers an error sentence (never a partial list)
 * when a page failed (a 404 included: the list was there for the first page and gone for the next, or the commit is not
 * there at all), a page is malformed, a next link cannot be followed, the list's own `total_count` is more than the
 * distinct entries listed, or a next page is still linked at the bound.
 */
async function listAll<T>(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  first: string,
  parse: (body: unknown) => Page<T> | undefined,
  what: string,
): Promise<Result<readonly T[], string>> {
  const items: T[] = [];
  const seen = new Set<number>();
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
    for (const entry of parsed.entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      if (entry.item !== undefined) items.push(entry.item);
    }
    total = Math.max(total, parsed.total);
    const next = nextPage(read.value.link);
    if (next.kind === 'bad') return err(`the ${what} list links a next page that cannot be followed`);
    path = next.kind === 'next' ? next.path : undefined;
  }
  if (seen.size < total) return err(`the ${what} list is shorter than the total GitHub reports`);
  return ok(items);
}

/**
 * Every check's latest result on `sha`: check runs (GitHub Actions jobs included, by job name) and the legacy commit
 * statuses, collapsed to one result per name. PASS IS CERTIFIED ONLY ON COMPLETE EVIDENCE: a list that failed, was
 * malformed, was cut, or spoke of another commit makes the WHOLE answer `unknown`, and a name whose only results are
 * skipped is `pending` (see {@link collapseChecks}). A requirement must therefore name a check that runs on every head.
 */
export async function readChecksOn(
  github: Pick<GithubClient, 'get'>,
  scope: ChecksScope,
  sha: string,
): Promise<ChecksRead> {
  const base = `/repos/${scope.repo.owner}/${scope.repo.name}/commits/${sha}`;
  const [runs, statuses] = await Promise.all([
    listAll(
      github,
      scope,
      `${base}/check-runs?per_page=100`,
      body => readingsPage(body, 'check_runs', sha),
      'check run',
    ),
    listAll(github, scope, `${base}/status?per_page=100`, body => readingsPage(body, 'statuses', sha), 'commit status'),
  ]);
  if (!runs.ok) return { kind: 'unknown', why: runs.error };
  if (!statuses.ok) return { kind: 'unknown', why: statuses.error };
  const collapsed = collapseChecks([...runs.value, ...statuses.value]);
  return {
    kind: 'read',
    checks: [...collapsed].map(([name, status]) => CheckOnShaSchema.parse({ name, sha, status })),
  };
}
