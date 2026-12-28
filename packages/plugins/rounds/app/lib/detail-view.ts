import type { WatchRow } from '@ferretry/plugin-loops/contract';

const RUN_TEXT = {
  active: 'running',
  passed: 'passed: the judge said it is ready',
  completed: 'completed outside the rounds: the task was built by another hand and nothing was judged',
  tripped: 'stopped by the breaker: the lead has to choose',
  stopped: 'stopped',
} as const;
export const runText = (state: keyof typeof RUN_TEXT): string => RUN_TEXT[state];

const WINDOW_TEXT = {
  running: 'the window is running',
  'passed-quiet': 'the window ended quiet',
  'passed-with-wakes': 'the window ended, with wakes',
  stopped: 'stopped before the window ended',
} as const;

export const ageLabel = (instant: string | undefined, now: number): string | null => {
  if (instant === undefined) return null;
  const elapsed = Math.max(0, now - Date.parse(instant));
  if (Number.isNaN(elapsed)) return null;
  if (elapsed < 60_000) return 'now';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`;
  return `${Math.floor(elapsed / 86_400_000)}d`;
};

/** Wording moved from Board: the watch remains Loops' own parsed row. */
export const watchFacts = (
  watch: WatchRow,
  now: number,
): readonly { readonly label: string; readonly value: string }[] => {
  const last = ageLabel(watch.stats.lastRunAt, now);
  return [
    {
      label: 'Watch',
      value: watch.approval === 'pending' ? 'waiting for the spec to be approved: no probe has run' : watch.state,
    },
    { label: 'Window', value: WINDOW_TEXT[watch.window.state] },
    { label: 'Proves', value: watch.window.canProve ? 'yes: enough checks ran' : 'not yet' },
    { label: 'Checks', value: `${String(watch.stats.checks)} (${String(watch.stats.wakes)} woke the lead)` },
    { label: 'Quiet run', value: `${String(watch.stats.quietRun)} in a row` },
    { label: 'Last check', value: last === null ? 'none yet' : `${last} ago` },
  ];
};
