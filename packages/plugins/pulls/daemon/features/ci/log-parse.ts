import type { ActionsStepInput } from '../../../contract/ci-timing.ts';
import type { CiLogStep } from '../../../contract/job-log.ts';

/**
 * Turns a GitHub Actions job log into plain steps. Pure: text in, steps out.
 *
 * GitHub's raw log is one stream: every line starts with a UTC timestamp, steps have no marker of their own, and
 * `##[group]` / `##[endgroup]` bracket the folded parts inside a step. So a line goes to the step whose start time (as
 * the job's own step list gives it, at the precision it has) is the latest one at or before the line's time. GitHub gives a
 * start in WHOLE seconds and a line in fractions of one, so the lines of the second a step starts in may still be the
 * step's before it (`linesOfTheStepBefore`). A skipped step writes nothing and takes no line. Steps whose start times are EQUAL cannot be told apart by the log, so they share ONE part. A log that cannot be placed that way (no
 * step times) falls back to its `##[group]` sections.
 */

// ANSI: CSI sequences (colours, cursor), OSC strings (titles, links) and lone escapes. Built from a string so the
// escape character is not a literal control character in this source.
const ESC = String.fromCharCode(27);
const CSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'gu');
const OSC = new RegExp(`${ESC}\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)`, 'gu');
const LONE = new RegExp(`${ESC}[@-Z\\\\-_]`, 'gu');
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z ?/u;
const GROUP = '##[group]';
const END_GROUP = '##[endgroup]';

/** `text` without terminal escapes (colours, cursor moves, titles). */
export function stripAnsi(text: string): string {
  return text.replace(OSC, '').replace(CSI, '').replace(LONE, '');
}

interface Line {
  /** Milliseconds since the epoch (the stamp's own fraction kept), or `undefined` for a line with no stamp. */
  readonly at: number | undefined;
  readonly text: string;
}

function readLines(raw: string): Line[] {
  const clean = stripAnsi(raw.replace(/^﻿/u, '')).replace(/\r\n/gu, '\n');
  const lines = clean.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map(whole => {
    // A progress bar redraws a line with `\r`: the last redraw is what the person would have seen.
    const line = whole.includes('\r')
      ? (whole
          .split('\r')
          .filter(part => part !== '')
          .at(-1) ?? '')
      : whole;
    const stamp = STAMP.exec(line);
    if (stamp === null) return { at: undefined, text: line };
    const fraction = Number((stamp[2] ?? '').slice(0, 3).padEnd(3, '0'));
    return { at: Date.parse(`${stamp[1]}Z`) + fraction, text: line.slice(stamp[0].length) };
  });
}

/** A group's own line reads as a heading; its end is dropped. `##[error]` and `##[warning]` stay, the screen can mark them. */
function shown(text: string): string | undefined {
  if (text.startsWith(END_GROUP)) return undefined;
  if (text.startsWith(GROUP)) return `▸ ${text.slice(GROUP.length)}`;
  return text;
}

const hasError = (text: string): boolean => text.startsWith('##[error]');
const FAILED = new Set(['failure', 'timed_out']);
/** What GitHub itself writes first when a step begins: a run or an action, an action of the repository, a clean-up, the job's end. */
const BEGINS = ['##[group]Run ', 'Prepare all required actions', 'Post job cleanup.', 'Cleaning up orphan processes'];
const begins = (text: string): boolean => BEGINS.some(first => text.startsWith(first));

interface Bucket {
  /** The job's steps this part of the log belongs to: one, or several when the log cannot tell them apart. */
  readonly members: readonly ActionsStepInput[];
  readonly name: string;
  readonly lines: string[];
  errored: boolean;
}

/** One answer holds at most this many steps (the wire's own bound is one more, for the folded rest). */
const MAX_STEPS = 1000;
const MAX_NAMES = 3;

const isFailed = (step: ActionsStepInput): boolean => FAILED.has(step.conclusion ?? '');

const bucketOf = (members: readonly ActionsStepInput[], name: string): Bucket => ({
  members,
  name,
  lines: [],
  errored: false,
});

/** The names of steps the log could not tell apart: the failed ones first, so the one that matters is never cut off. */
function joinedName(members: readonly ActionsStepInput[]): string {
  const ordered = [...members.filter(isFailed), ...members.filter(step => !isFailed(step))];
  const shown = ordered.slice(0, MAX_NAMES).map(step => step.name);
  return ordered.length > MAX_NAMES ? `${shown.join(' + ')} + ${ordered.length - MAX_NAMES} more` : shown.join(' + ');
}

/** More parts than the wire allows: the rest is folded into one last part (its lines stay, a failure in it stays marked). */
function folded(buckets: readonly Bucket[]): Bucket[] {
  if (buckets.length <= MAX_STEPS) return [...buckets];
  const rest = buckets.slice(MAX_STEPS);
  const last = bucketOf(
    rest.flatMap(bucket => bucket.members),
    `The rest of the log (${rest.length} more parts)`,
  );
  // One push at a time: a part can hold more lines than a call can take as arguments.
  for (const bucket of rest) {
    last.lines.push(`▸ ${bucket.name}`);
    for (const line of bucket.lines) last.lines.push(line);
    last.errored ||= bucket.errored;
  }
  return [...buckets.slice(0, MAX_STEPS), last];
}

function finish(buckets: readonly Bucket[], jobFailed: boolean): CiLogStep[] {
  const named = buckets.some(bucket => bucket.members.some(isFailed));
  return folded(buckets.filter(bucket => bucket.lines.length > 0)).map(bucket => {
    const failed = named ? bucket.members.some(isFailed) : jobFailed && bucket.errored;
    const lead = bucket.members.find(isFailed) ?? bucket.members[0];
    return {
      ...(lead === undefined ? {} : { number: lead.number }),
      ...(bucket.members.length > 1 ? { numbers: bucket.members.map(step => step.number) } : {}),
      // Whole: it is cut after it was masked (`masked.ts`).
      name: bucket.name,
      failed,
      text: bucket.lines.join('\n'),
    };
  });
}

/** A step's start, in milliseconds (a start given to the second is a whole second). */
const startOf = (instant: string | null): number | undefined => {
  const ms = instant === null ? Number.NaN : Date.parse(instant);
  return Number.isFinite(ms) ? ms : undefined;
};

/** The job's log as steps. `jobFailed`: the job did not pass, so an `##[error]` line may mark a step when none is named. */
export function splitJobLog(raw: string, steps: readonly ActionsStepInput[], jobFailed: boolean): CiLogStep[] {
  const lines = readLines(raw);
  const timed = steps
    .flatMap(step => {
      const start = step.conclusion === 'skipped' ? undefined : startOf(step.startedAt);
      return start === undefined ? [] : [{ step, start }];
    })
    .sort((a, b) => a.start - b.start || a.step.number - b.step.number);
  return timed.length > 0 ? byTime(lines, timed, jobFailed) : byGroup(lines, jobFailed);
}

/** The steps that started at the same instant, in order, with the lines of that stretch of the log. */
interface Run {
  readonly start: number;
  readonly steps: ActionsStepInput[];
  readonly lines: Line[];
}

function byTime(
  lines: readonly Line[],
  timed: readonly { step: ActionsStepInput; start: number }[],
  jobFailed: boolean,
): CiLogStep[] {
  const runs: Run[] = [];
  for (const { step, start } of timed) {
    const last = runs.at(-1);
    if (last !== undefined && last.start === start) last.steps.push(step);
    else runs.push({ start, steps: [step], lines: [] });
  }
  let at = 0;
  for (const line of lines) {
    if (line.at !== undefined) {
      // Steps run one after another: move on while the next run had already started by this line's time.
      while (at + 1 < runs.length && (runs[at + 1] as Run).start <= line.at) at += 1;
    }
    (runs[at] as Run).lines.push(line);
  }
  for (const [index, run] of runs.entries()) {
    const before = runs[index - 1];
    // One at a time: a second can hold more lines than a call can take as arguments.
    if (before !== undefined)
      for (const line of run.lines.splice(0, linesOfTheStepBefore(before, run))) before.lines.push(line);
  }
  return finish(
    runs.flatMap(run => bucketsOf(run)),
    jobFailed,
  );
}

/**
 * How many of the first lines of `run` are still the last ones of the steps `before` it: a start given to the second says only that the
 * step began somewhere in it. They end where a step begins, and after the error of a step that failed: that error is the reason a person
 * opens the log for. With no such line to go by only a failed step's errors are moved.
 *
 * Limit: an action made of several runs writes "##[group]Run" inside itself. In the second it ends in, its lines from there on still go
 * to the next step, unless it failed and the error stands behind them.
 */
function linesOfTheStepBefore(before: Run, run: Run): number {
  if (run.start % 1000 !== 0) return 0;
  const later = run.lines.findIndex(line => line.at !== undefined && line.at >= run.start + 1000);
  const second = later < 0 ? run.lines : run.lines.slice(0, later);
  const error = before.steps.some(isFailed) ? second.findIndex(line => hasError(line.text)) : -1;
  // One line past the second too: nothing in it began a step, and the next line does.
  const next = run.lines.slice(0, second.length + 1).findIndex((line, index) => index > error && begins(line.text));
  if (next >= 0) return next;
  return error < 0 ? 0 : second.findLastIndex(line => hasError(line.text)) + 1;
}

/**
 * One run's lines, as buckets. A single step takes them all. Steps that started at the same instant share a stretch of
 * log that has no marker of its own (the number of `##[group]` sections says nothing about where one step ends), so the
 * stretch is ONE part named for all of its steps, failed if any of them failed.
 */
function bucketsOf(run: Run): Bucket[] {
  const bucket = bucketOf(run.steps, joinedName(run.steps));
  for (const line of run.lines) {
    const text = shown(line.text);
    if (text !== undefined) bucket.lines.push(text);
    if (hasError(line.text)) bucket.errored = true;
  }
  return [bucket];
}

function byGroup(lines: readonly Line[], jobFailed: boolean): CiLogStep[] {
  const buckets: Bucket[] = [bucketOf([], 'Log')];
  for (const line of lines) {
    if (line.text.startsWith(GROUP)) buckets.push(bucketOf([], line.text.slice(GROUP.length)));
    const text = shown(line.text);
    const bucket = buckets.at(-1) as Bucket;
    if (text !== undefined) bucket.lines.push(text);
    if (hasError(line.text)) bucket.errored = true;
  }
  return finish(buckets, jobFailed);
}
