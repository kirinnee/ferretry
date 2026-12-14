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
  readonly step: ActionsStepInput | undefined;
  readonly name: string;
  readonly lines: string[];
  errored: boolean;
}

function finish(buckets: readonly Bucket[], jobFailed: boolean): CiLogStep[] {
  const named = buckets.some(bucket => bucket.step !== undefined && FAILED.has(bucket.step.conclusion ?? ''));
  return buckets
    .filter(bucket => bucket.lines.length > 0)
    .map(bucket => {
      const failed = named ? FAILED.has(bucket.step?.conclusion ?? '') : jobFailed && bucket.errored;
      return {
        ...(bucket.step === undefined ? {} : { number: bucket.step.number }),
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

function byTime(
  lines: readonly Line[],
  timed: readonly { step: ActionsStepInput; start: number }[],
  jobFailed: boolean,
): CiLogStep[] {
  const buckets: Bucket[] = timed.map(({ step }) => ({ step, name: step.name, lines: [], errored: false }));
  let at = 0;
  for (const line of lines) {
    if (line.at !== undefined) {
      // Steps run one after another: move on while the next step has already started by this line's time.
      while (at + 1 < timed.length && (timed[at + 1] as { start: number }).start <= line.at) at += 1;
    }
    const text = shown(line.text);
    const bucket = buckets[at] as Bucket;
    if (text !== undefined) bucket.lines.push(text);
    if (hasError(line.text)) bucket.errored = true;
  }
  return finish(buckets, jobFailed);
}

function byGroup(lines: readonly Line[], jobFailed: boolean): CiLogStep[] {
  const buckets: Bucket[] = [{ step: undefined, name: 'Log', lines: [], errored: false }];
  for (const line of lines) {
    if (line.text.startsWith(GROUP))
      buckets.push({ step: undefined, name: line.text.slice(GROUP.length), lines: [], errored: false });
    const text = shown(line.text);
    const bucket = buckets.at(-1) as Bucket;
    if (text !== undefined) bucket.lines.push(text);
    if (hasError(line.text)) bucket.errored = true;
  }
  return finish(buckets, jobFailed);
}
