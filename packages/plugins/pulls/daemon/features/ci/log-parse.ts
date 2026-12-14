import type { ActionsStepInput } from '../../../contract/ci-timing.ts';
import type { CiLogStep } from '../../../contract/job-log.ts';

/**
 * Turns a GitHub Actions job log into plain steps. Pure: text in, steps out.
 *
 * GitHub's raw log is one stream: every line starts with a UTC timestamp, steps have no marker of their own, and
 * `##[group]` / `##[endgroup]` bracket the folded parts inside a step. So a line goes to the step whose start time (as
 * the job's own step list gives it, to the second) is the latest one at or before the line's time. A log that cannot be
 * placed that way (no step times) falls back to its `##[group]` sections.
 */

// ANSI: CSI sequences (colours, cursor), OSC strings (titles, links) and lone escapes. Built from a string so the
// escape character is not a literal control character in this source.
const ESC = String.fromCharCode(27);
const CSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'gu');
const OSC = new RegExp(`${ESC}\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)`, 'gu');
const LONE = new RegExp(`${ESC}[@-Z\\\\-_]`, 'gu');
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z ?/u;
const GROUP = '##[group]';
const END_GROUP = '##[endgroup]';

/** `text` without terminal escapes (colours, cursor moves, titles). */
export function stripAnsi(text: string): string {
  return text.replace(OSC, '').replace(CSI, '').replace(LONE, '');
}

interface Line {
  /** Whole seconds since the epoch, or `undefined` for a line with no stamp (a continuation of the one before). */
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
    return { at: Math.floor(Date.parse(`${stamp[1]}Z`) / 1000), text: line.slice(stamp[0].length) };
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
  for (const bucket of rest) {
    last.lines.push(`▸ ${bucket.name}`, ...bucket.lines);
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
      name: bucket.name.slice(0, 500),
      failed,
      text: bucket.lines.join('\n'),
    };
  });
}

const seconds = (instant: string | null): number | undefined => {
  const ms = instant === null ? Number.NaN : Date.parse(instant);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
};

/** The job's log as steps. `jobFailed`: the job did not pass, so an `##[error]` line may mark a step when none is named. */
export function splitJobLog(raw: string, steps: readonly ActionsStepInput[], jobFailed: boolean): CiLogStep[] {
  const lines = readLines(raw);
  const timed = steps
    .flatMap(step => {
      const start = seconds(step.startedAt);
      return start === undefined ? [] : [{ step, start }];
    })
    .sort((a, b) => a.start - b.start || a.step.number - b.step.number);
  return timed.length > 0 ? byTime(lines, timed, jobFailed) : byGroup(lines, jobFailed);
}

/** The steps that started in the same second, in order, with the lines of that stretch of the log. */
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
      // Steps run one after another: move on while the next run has already started by this line's time.
      while (at + 1 < runs.length && (runs[at + 1] as Run).start <= line.at) at += 1;
    }
    (runs[at] as Run).lines.push(line);
  }
  return finish(
    runs.flatMap(run => bucketsOf(run)),
    jobFailed,
  );
}

/**
 * One run's lines, as one bucket per step. A single step takes them all. Steps that started in the same second share a
 * stretch of log that has no marker of its own: when the number of top-level `##[group]` sections is exactly the number
 * of steps, each step takes one (the lines before the first go to the first step). Otherwise the boundary is
 * ambiguous, and the stretch stays ONE part named for all of its steps, failed if any of them failed.
 */
function bucketsOf(run: Run): Bucket[] {
  const fill = (bucket: Bucket, line: Line): void => {
    const text = shown(line.text);
    if (text !== undefined) bucket.lines.push(text);
    if (hasError(line.text)) bucket.errored = true;
  };
  if (run.steps.length === 1) {
    const only = bucketOf(run.steps, (run.steps[0] as ActionsStepInput).name);
    for (const line of run.lines) fill(only, line);
    return [only];
  }
  const opens: number[] = [];
  let depth = 0;
  run.lines.forEach((line, index) => {
    if (line.text.startsWith(GROUP)) {
      if (depth === 0) opens.push(index);
      depth += 1;
    } else if (line.text.startsWith(END_GROUP)) depth = Math.max(0, depth - 1);
  });
  if (opens.length === run.steps.length) {
    const buckets = run.steps.map(step => bucketOf([step], step.name));
    let current = 0;
    run.lines.forEach((line, index) => {
      if (opens.includes(index)) current = opens.indexOf(index);
      fill(buckets[current] as Bucket, line);
    });
    return buckets;
  }
  const together = bucketOf(run.steps, joinedName(run.steps));
  for (const line of run.lines) fill(together, line);
  return [together];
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
