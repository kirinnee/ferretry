/**
 * CI WAITS (piece 33): what kind of stuck a ferret is on CI, said to its lead. The rules only; `ci-waits-service.ts` acts.
 *
 * ═══ WHAT IT NAMES ═══
 *
 * The Warden does not fix CI or merge anything. It names a wait, once, with a deadline:
 *
 * - HUNG: a check still running at twice its usual time. The lead is told.
 * - QUEUED: a check waiting for a runner past its usual wait. Waiting in a queue is not stuck: nobody is told, the wait
 *   is noted in the journal and the ferret is left alone.
 * - CONFLICT: the pull request conflicts with its base and no CI run was seen for its head (CI does not run for a conflicting head). The ferret
 *   holding it is told to merge the base; if it is stopped, its lead is told.
 * - BROKEN BASE: one check fails on {@link BROKEN_PULLS} or more open pull requests AND on their base branch. The top lead
 *   is told once, whoever's pull requests they are. Nothing is held back: the base fix goes on.
 *
 * "Usual" is the median of that check's last successful runs on the same repository, kept here from the reads the Warden
 * already makes ({@link recordSamples}): pulls keeps no history. Fewer than {@link MIN_SAMPLES} samples is NO verdict.
 *
 * Every read is of the head commit's newest run per check, skipped and cancelled copies ignored: that is `ciRuns`' own
 * fold, and a check whose status is `skipped` or `cancelled` is never read as failed, hung or queued here either.
 *
 * Pure: no clock, no IO.
 */
import { createHash } from 'node:crypto';
import type { CiCheckTiming, CiRunsRead } from '@ferretry/plugin-pulls/contract';
import { leadOf } from './lead.ts';
import type { WardenSessionView } from './types.ts';

/** The key the samples and the told episodes are kept under in the Warden's state file. */
export const CI_WAITS_REF = 'warden:ci-waits';

/** Samples a check needs before "its usual time" is a fact; fewer is no verdict. */
export const MIN_SAMPLES = 5;
/** The most samples kept per check: the newest. */
export const MAX_SAMPLES = 20;
/** A running check is hung at this many times its usual time, by GitHub's clock. */
const HUNG_FACTOR = 2;
/** Open pull requests that fail one check, on top of the base failing it, before the base is called broken. */
const BROKEN_PULLS = 3;
/**
 * The most episodes the look's cache keeps (those the Mailbox took or already held, and journal-only notes). It is a CACHE: the
 * Mailbox's episode claim is what keeps a notice from doubling, so an evicted entry costs one Mailbox call, never a notice.
 */
export const MAX_TOLD = 400;

/** One past successful run of a check: its id (so a run is counted once), its running time, its wait for a runner, and when it ended. */
export interface Sample {
  readonly id: string;
  readonly run: number;
  readonly queued: number;
  /** When GitHub says it ended (epoch ms): the baseline is the newest by THIS, never the latest the Warden happened to see. */
  readonly ended: number;
}

/** What is kept between looks: past samples per `<repo>` and check, and the episode cache (see {@link MAX_TOLD}). */
export interface CiMemory {
  readonly history: Readonly<Record<string, readonly Sample[]>>;
  readonly told: readonly string[];
}

export const historyKey = (repo: string, check: string): string => `h|${repo}|${check}`;

const finiteMs = (text: string | undefined): number | undefined => {
  const value = Number(text);
  return text !== undefined && text !== '' && Number.isFinite(value) && value >= 0 ? value : undefined;
};

/** The memory as stored; a row that does not read is dropped, so a damaged row costs a sample and never a verdict. */
export function decodeCiMemory(raw: Readonly<Record<string, readonly string[]>>): CiMemory {
  const history: Record<string, Sample[]> = {};
  for (const [key, rows] of Object.entries(raw)) {
    if (!key.startsWith('h|') || !Array.isArray(rows)) continue;
    const samples: Sample[] = [];
    for (const row of rows) {
      const [id, run, queued, ended] = typeof row === 'string' ? row.split('|') : [];
      const runMs = finiteMs(run);
      const queuedMs = finiteMs(queued);
      const endedMs = finiteMs(ended);
      if (id !== undefined && id !== '' && runMs !== undefined && queuedMs !== undefined && endedMs !== undefined)
        samples.push({ id, run: runMs, queued: queuedMs, ended: endedMs });
    }
    history[key] = samples;
  }
  const told = Array.isArray(raw.told) ? raw.told.filter((entry): entry is string => typeof entry === 'string') : [];
  return { history, told };
}

export function encodeCiMemory(memory: CiMemory): Readonly<Record<string, readonly string[]>> {
  const rows = Object.entries(memory.history).map(
    ([key, samples]) =>
      [key, samples.map(sample => `${sample.id}|${sample.run}|${sample.queued}|${sample.ended}`)] as const,
  );
  return { ...Object.fromEntries(rows), told: memory.told };
}

/** The median of at least one value, rounded down. */
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((x, y) => x - y);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : Math.floor(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
};

/** The usual of one measure, or `undefined` while there are too few samples to say. */
export function usualOf(samples: readonly Sample[] | undefined, measure: 'run' | 'queued'): number | undefined {
  if (samples === undefined || samples.length < MIN_SAMPLES) return undefined;
  return median(samples.map(sample => sample[measure]));
}

/**
 * The samples after a read: every check that PASSED and has ended is added once (by its job or run id and attempt). A check
 * that failed, was cancelled or skipped, or still runs says nothing of how long a good run takes. The newest
 * {@link MAX_SAMPLES} by the time they ENDED are kept (sorted, then cut), so the order the Warden saw them in changes nothing.
 */
export function recordSamples(
  history: CiMemory['history'],
  repo: string,
  checks: readonly CiCheckTiming[],
): CiMemory['history'] {
  const next: Record<string, readonly Sample[]> = { ...history };
  for (const check of checks) {
    const ended = check.end === undefined ? Number.NaN : Date.parse(check.end);
    const key = historyKey(repo, check.name);
    const held = next[key] ?? [];
    const id = `${check.jobId ?? check.runId}.${check.attempt}`;
    if (check.status !== 'passed' || check.live === true || !Number.isFinite(ended)) {
      // A run kept as a pass that GitHub now reports otherwise (an updated check run) is no sample any more.
      if (held.some(each => each.id === id)) next[key] = held.filter(each => each.id !== id);
      continue;
    }
    const sample = { id, run: check.runMs, queued: check.queuedMs, ended };
    const known = held.find(each => each.id === id);
    if (
      known !== undefined &&
      known.run === sample.run &&
      known.queued === sample.queued &&
      known.ended === sample.ended
    )
      continue;
    // A run GitHub reports again with other times (an updated check run) replaces what was kept of it.
    next[key] = [...held.filter(each => each.id !== id), sample].sort((a, b) => a.ended - b.ended).slice(-MAX_SAMPLES);
  }
  return next;
}

/** One check that waits in a way worth a word: `key` is its episode (this head, this check). */
export interface CiWait {
  readonly kind: 'hung' | 'queued';
  readonly check: string;
  readonly key: string;
  readonly runMs: number;
  readonly usualMs: number;
}

/**
 * What time it is, by GitHub's own clock, as far as one read says: the newest GitHub timestamp in it (a creation, a start, or
 * the end of a check that is no longer running; a running check's `end` is the daemon's clock and is never read). `undefined`
 * when the read holds none: with no GitHub time there is no verdict. It never runs ahead of GitHub, so it can be late but never early.
 */
export function githubNow(checks: readonly CiCheckTiming[]): number | undefined {
  const times = checks.flatMap(check => [check.createdAt, check.start, check.live === true ? undefined : check.end]);
  const parsed = times.flatMap(text => (text === undefined ? [] : [Date.parse(text)])).filter(Number.isFinite);
  return parsed.length === 0 ? undefined : Math.max(...parsed);
}

/**
 * How an episode names a repository: ONLY by the GitHub id its pull request answer gives (a rename or a transfer keeps it), so one
 * fact has one key, ever. An answer that does not give it names no episode: that pull request is not judged (a missed notice).
 */
export const episodeRepo = (answer: Extract<CiRunsRead, { kind: 'read' }>): string | undefined =>
  answer.pull?.repoId === undefined ? undefined : `id:${answer.pull.repoId}`;

/**
 * The checks of one head that are hung or queued past their usual, each with its episode key. `repo` names the samples;
 * `keyRepo` names the repository in the key ({@link episodeRepo}).
 */
export function waitsOf(
  repo: string,
  number: number,
  sha: string,
  checks: readonly CiCheckTiming[],
  history: CiMemory['history'],
  keyRepo: string,
): readonly CiWait[] {
  const waits: CiWait[] = [];
  const now = githubNow(checks);
  if (now === undefined) return waits;
  for (const check of checks) {
    const samples = history[historyKey(repo, check.name)];
    const key = (kind: string): string => `${kind}|${keyRepo}#${number}|${sha}|${check.name}`;
    if (check.status === 'running') {
      // Hung is said only of the ONLY run of its name on the head (any state, either list): with a re-run or another copy there
      // is no telling which one this is, and no verdict is late, never early. No GitHub start, no verdict either.
      if (check.runs !== 1 || check.start === undefined) continue;
      const usual = usualOf(samples, 'run');
      const ran = now - Date.parse(check.start);
      if (usual !== undefined && usual > 0 && ran >= HUNG_FACTOR * usual)
        waits.push({
          kind: 'hung',
          check: check.name,
          key: key('hung'),
          runMs: ran,
          usualMs: usual,
        });
    } else if (check.status === 'queued') {
      // A queued check GitHub gave no creation time has no wait to measure.
      if (check.createdAt === undefined) continue;
      const usual = usualOf(samples, 'queued');
      const waited = now - Date.parse(check.createdAt);
      if (usual !== undefined && waited > usual)
        waits.push({ kind: 'queued', check: check.name, key: key('queued'), runMs: waited, usualMs: usual });
    }
  }
  return waits;
}

/**
 * Whether a read says the head of a pull request conflicts with its base and has no CI run at all. Pulls says both: mergeability
 * is dirty (a clean or unknown one is not a conflict), and the complete read found no run in ANY state on the head (a queued one is seen).
 */
const conflicting = (answer: Extract<CiRunsRead, { kind: 'read' }>): boolean =>
  answer.pull?.mergeState === 'dirty' && !answer.pull.seen;

/**
 * The episode of a pull request whose head conflicts with its base while no CI run has been seen for it; `undefined` when it does
 * not, or when the answer names no repository id ({@link episodeRepo}).
 */
export function conflictKey(number: number, answer: Extract<CiRunsRead, { kind: 'read' }>): string | undefined {
  const repo = episodeRepo(answer);
  return conflicting(answer) && repo !== undefined ? `conflict|${repo}#${number}|${answer.sha}` : undefined;
}

/**
 * What the ferret holding a conflicting pull request is typed. It states NO fact that can go stale (no base branch, no head): a
 * notice can be typed late, after the base was retargeted or the builder already fixed it, and a copy that names a base would
 * send the builder to merge the wrong one. So it says what to do with what the pull request says NOW: read its current base,
 * and merge that only if it still conflicts. Nothing here comes from GitHub but the pull request's own address.
 */
export const conflictNotice = (url: string): string =>
  `Warden notice: your pull request ${url} may conflict with its base branch, and no CI run has been seen for its head. ` +
  `First read the pull request as it is now: gh pr view ${url} --json baseRefName,mergeable,mergeStateStatus. ` +
  'Only if it still conflicts, merge the base branch it names there into your branch, resolve the conflicts and push; ' +
  'CI starts once you do. If it no longer conflicts, do nothing. No reply is needed.';

/** The id a Warden message is stored under for one episode: a restart or a retry finds the same one, never a second. */
export const ciSendId = (key: string): string => `warden-ci-${createHash('sha256').update(key).digest('hex')}`;

/**
 * The Mailbox EPISODE of one CI episode key: the Mailbox commits at most one message under it, to any ferret, ever. The key is
 * the episode's stable identity (pull request and head, or base and base head, and the check), never a median or a recipient.
 */
export const ciEpisode = (key: string): string => `warden-ci:${key}`;

/**
 * The names of the checks that failed: skipped, cancelled, queued and running ones are never a failure, and neither is a name
 * with more than one run on the head (an Actions job and an external check, a re-run): Pulls' pick of one of them is not proof the
 * name's latest result failed, and a broken-base report on it would stop a ferret on a guess. Refused, like the hang rule.
 */
export const failedNames = (checks: readonly CiCheckTiming[]): ReadonlySet<string> =>
  new Set(checks.filter(check => check.status === 'failed' && check.runs === 1).map(check => check.name));

/** The checks that fail on at least {@link BROKEN_PULLS} of the pull requests (each a set of failing names). */
export function widelyFailing(failing: readonly ReadonlySet<string>[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const names of failing) for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].filter(([, count]) => count >= BROKEN_PULLS).map(([name]) => name);
}

/**
 * The lead at the top of a ferret's line: the live autonomous ferret that has no live autonomous lead of its own, and
 * `below`, the ferret under it on this line (its message is typed to `top`). `undefined` when the ferret has no lead at all.
 */
export function topLeadOf(
  sessionId: string,
  byId: ReadonlyMap<string, WardenSessionView>,
): { readonly top: string; readonly below: string } | undefined {
  let below = sessionId;
  let found: { readonly top: string; readonly below: string } | undefined;
  for (let generation = 0; generation < 16; generation += 1) {
    const lead = leadOf(below, byId);
    if (lead === undefined) return found;
    found = { top: lead, below };
    below = lead;
  }
  return found;
}
