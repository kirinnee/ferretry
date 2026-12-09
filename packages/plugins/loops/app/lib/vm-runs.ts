/** VIEW-MODEL OF A LOOP'S RUNS (pure): one run as a row, and a report folded to a few lines. */
import type { RunRow } from '../../contract/index.ts';
import type { Tone } from './vm-list.ts';
import { money } from './vm-list.ts';
import { formatSpan, formatWhen } from './when.ts';
import { OUTCOME_WORDS, REASON_WORDS, RUN_STATE_WORDS } from './words.ts';

export interface RunRowView {
  readonly runId: string;
  /** `Round 2 · pr:2871`: what triggered it. */
  readonly what: string;
  readonly state: { readonly label: string; readonly tone: Tone };
  /** The outcome in words, or why it did not do its work. */
  readonly outcome: string;
  /** `9:00 AM · 12 min`, or `Not started`. */
  readonly when: string;
  readonly spend: string;
}

const STATE_TONES: Readonly<Record<RunRow['state'], Tone>> = {
  queued: 'pend',
  starting: 'accent',
  running: 'accent',
  done: 'ok',
  failed: 'err',
  skipped: 'warn',
  stopped: 'warn',
};

export const runRowView = (run: RunRow, nowMs: number, zone: string): RunRowView => ({
  runId: run.runId,
  what: `Round ${String(run.round)} · ${run.triggerKey}`,
  state: { label: RUN_STATE_WORDS[run.state], tone: STATE_TONES[run.state] },
  outcome:
    run.outcome !== null
      ? OUTCOME_WORDS[run.outcome]
      : run.reasonClass !== null
        ? `It ${REASON_WORDS[run.reasonClass]}`
        : 'No outcome yet',
  when:
    run.startedAt === null
      ? 'Not started'
      : run.endedAt === null
        ? `${formatWhen(run.startedAt, nowMs, zone)} · running`
        : `${formatWhen(run.startedAt, nowMs, zone)} · ${formatSpan(run.startedAt, run.endedAt)}`,
  spend: money(run.usd),
});

/** A report's first `lines` lines and whether the rest was left out. */
export const foldReport = (report: string, lines = 6): { readonly text: string; readonly folded: boolean } => {
  const all = report.split('\n');
  return all.length <= lines ? { text: report, folded: false } : { text: all.slice(0, lines).join('\n'), folded: true };
};

/** Today's runs and spend from a loop's newest runs (the loop page has no list summary): runs STARTED since `dayStartMs`. */
export const todayOf = (
  runs: readonly RunRow[],
  dayStartMs: number,
): { readonly runsToday: number; readonly usdToday: number | null } => {
  const today = runs.filter(run => run.startedAt !== null && Date.parse(run.startedAt) >= dayStartMs);
  const known = today.filter(run => run.usd !== null);
  return {
    runsToday: today.length,
    usdToday: known.length === 0 ? null : known.reduce((sum, run) => sum + (run.usd ?? 0), 0),
  };
};
