/** VIEW-MODEL OF ONE LOOP (pure): its facts in words, its budget bars, which actions apply and its latest runs. */
import {
  type EffectiveLimits,
  type Limit,
  type LoopRow,
  type LoopSummary,
  type MachineLoopCeiling,
  type ProjectLoopSettings,
  type RunRow,
  effectiveLimits,
} from '../../contract/index.ts';
import { STATE_TONE, type Tone, money } from './vm-list.ts';
import { formatWhen } from './when.ts';
import { LEVEL_WORDS, STATE_WORDS, stopWords, triggerWords } from './words.ts';

export type LoopAction = 'run' | 'pause' | 'resume' | 'stop' | 'edit';

/** The actions that make sense in each state, in the order they are drawn. A loop that is off is switched on from Edit (it needs your OK). */
const ACTIONS: Readonly<Record<LoopRow['state'], readonly LoopAction[]>> = {
  on: ['run', 'pause', 'stop', 'edit'],
  paused: ['resume', 'stop', 'edit'],
  halted: ['resume', 'stop', 'edit'],
  done: ['resume', 'edit'],
  off: ['edit'],
};

export const ACTION_LABELS: Readonly<Record<LoopAction, string>> = {
  run: 'Run now',
  pause: 'Pause',
  resume: 'Resume',
  stop: 'Stop',
  edit: 'Edit',
};

export const actionsFor = (loop: Pick<LoopRow, 'state'>): readonly LoopAction[] => ACTIONS[loop.state];

export interface BarView {
  readonly label: string;
  /** What is used, in words (`3 of 8 runs`). */
  readonly used: string;
  /** 0..1; `null` when there is nothing to measure (spend unknown). */
  readonly fraction: number | null;
  /** `your project's limit` — which level set the number. */
  readonly setBy: string;
  readonly tone: Tone;
}

const toneOf = (fraction: number | null): Tone =>
  fraction === null ? 'pend' : fraction >= 1 ? 'err' : fraction >= 0.8 ? 'warn' : 'ok';

const bar = (label: string, used: string, value: number, of: number, limit: Limit): BarView => {
  const fraction = Math.min(1, Math.max(0, value / of));
  return { label, used, fraction, setBy: `${LEVEL_WORDS[limit.setBy]} limit`, tone: toneOf(fraction) };
};

export interface LoopView {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly chip: { readonly label: string; readonly tone: Tone };
  readonly trigger: string;
  readonly next: string | null;
  readonly stop: readonly string[];
  readonly bars: readonly BarView[];
  readonly actions: readonly LoopAction[];
  /** Why it is not running, when it is not (a halted loop names its class). */
  readonly note: string | null;
}

export const loopView = (
  loop: LoopRow,
  summary: Pick<LoopSummary, 'runsToday' | 'usdToday'> | undefined,
  limits: EffectiveLimits,
  runs: readonly RunRow[],
  nowMs: number,
  zone: string,
): LoopView => {
  const runsToday = summary?.runsToday ?? 0;
  const usd = summary?.usdToday ?? null;
  const lastTook = runs.find(run => run.startedAt !== null && run.endedAt !== null);
  const minutesUsed =
    lastTook?.startedAt != null && lastTook.endedAt != null
      ? (Date.parse(lastTook.endedAt) - Date.parse(lastTook.startedAt)) / 60_000
      : 0;
  const usdBar: BarView =
    usd === null
      ? {
          label: 'Dollars today',
          used: 'spend unknown',
          fraction: null,
          setBy: `${LEVEL_WORDS[limits.loopUsdPerDay.setBy]} limit`,
          tone: 'pend',
        }
      : bar(
          'Dollars today',
          `${money(usd)} of $${String(limits.loopUsdPerDay.value)}`,
          usd,
          limits.loopUsdPerDay.value,
          limits.loopUsdPerDay,
        );
  const tz = loop.definition.tz;
  return {
    id: loop.id,
    title: loop.title,
    goal: loop.goal,
    chip: { label: STATE_WORDS[loop.state], tone: STATE_TONE[loop.state] },
    trigger: `${triggerWords(loop.definition.on)}${tz !== undefined && tz !== zone ? ` (${tz})` : ''}`,
    next: loop.state === 'on' && loop.nextAt !== null ? `Next run ${formatWhen(loop.nextAt, nowMs, zone, true)}` : null,
    stop: stopWords(loop.definition.stop, nowMs, zone),
    bars: [
      bar(
        'Runs today',
        `${String(runsToday)} of ${String(limits.loopRunsPerDay.value)}`,
        runsToday,
        limits.loopRunsPerDay.value,
        limits.loopRunsPerDay,
      ),
      bar(
        'Time of the last run',
        `${String(Math.round(minutesUsed))} of ${String(limits.runMinutes.value)} min`,
        minutesUsed,
        limits.runMinutes.value,
        limits.runMinutes,
      ),
      usdBar,
    ],
    actions: actionsFor(loop),
    note:
      loop.state === 'halted' && loop.failClass !== null
        ? `Halted after ${String(loop.failStreak)} runs in a row ended with “${loop.failClass}”.`
        : null,
  };
};

/** What binds the loop now: the file in effect of its project and the machine over the defaults (the daemon's own answer, parsed by the client). */
export const limitsOf = (loop: LoopRow, project: ProjectLoopSettings, machine: MachineLoopCeiling): EffectiveLimits =>
  effectiveLimits(loop.definition, project, machine);
