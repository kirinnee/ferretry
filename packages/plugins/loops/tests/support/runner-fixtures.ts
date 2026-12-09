import { ferretId } from '@ferretry/core-ferrets/contract/testing';
/** Literal snapshots for `next()` (PLAN §5): a loop, a run, a state, with every default the real shell would compute. */
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  effectiveLimits,
  type LoopFile,
  LoopFileSchema,
  type MachineLoopCeiling,
  type ProjectLoopSettings,
} from '../../contract/index.ts';
import { NO_USAGE, type Usage } from '../../daemon/runner/admit.ts';
import type { LiveRun, LoopView, RunnerState, RunView } from '../../daemon/runner/state.ts';

export const NOW = Date.parse('2026-12-09T17:00:00Z');
export const MINUTE = 60_000;

export const loopFile = (overrides: Record<string, unknown> = {}): LoopFile =>
  LoopFileSchema.parse({
    project: 'unfiled',
    title: 'Rounds',
    goal: 'Each PR reaches READY',
    runtime: 'claude-sonnet',
    brief: 'Review the PR named in the trigger.',
    on: { event: 'pr.opened' },
    enabled: true,
    ...overrides,
  });

export const limitsOf = (
  file: LoopFile,
  project: Partial<ProjectLoopSettings> = {},
  machine: Partial<MachineLoopCeiling> = {},
) =>
  effectiveLimits(
    file,
    { ...DEFAULT_PROJECT_LOOP_SETTINGS, ...project },
    { ...DEFAULT_MACHINE_LOOP_CEILING, ...machine },
  );

export const runView = (overrides: Partial<RunView> = {}): RunView => ({
  runId: 'L1:r1',
  seq: 1,
  loopId: 'L1',
  project: 'unfiled',
  triggerKey: 'pr:2871',
  round: 1,
  attempt: 1,
  state: 'queued',
  ferret: null,
  startedAt: null,
  deadlineAt: null,
  endedAt: null,
  outcome: null,
  reasonClass: null,
  mark: null,
  ...overrides,
});

export const liveRun = (overrides: Partial<LiveRun> = {}): LiveRun => ({
  ...runView({
    state: 'running',
    ferret: ferretId('fy-run1'),
    startedAt: NOW - 10 * MINUTE,
    deadlineAt: NOW + 20 * MINUTE,
  }),
  ferretEnded: false,
  ...overrides,
});

export interface LoopOptions {
  readonly id?: string;
  readonly file?: Record<string, unknown>;
  readonly project?: Partial<ProjectLoopSettings>;
  readonly machine?: Partial<MachineLoopCeiling>;
  readonly view?: Partial<LoopView>;
}

export const loopView = (options: LoopOptions = {}): LoopView => {
  const file = loopFile(options.file ?? {});
  const id = options.id ?? 'L1';
  return {
    id,
    slug: `loop-${id.toLowerCase()}`,
    project: file.project,
    state: 'on',
    nextAt: null,
    file,
    zone: 'America/Los_Angeles',
    limits: limitsOf(file, options.project, options.machine),
    gate: { open: true },
    parkedUntil: null,
    usage: NO_USAGE,
    queued: [],
    live: [],
    heads: [],
    deadHeads: [],
    deadStreak: 0,
    lastReasonKey: null,
    ...options.view,
  };
};

export const runnerState = (loops: readonly LoopView[], overrides: Partial<RunnerState> = {}): RunnerState => ({
  now: NOW,
  loops,
  projects: new Map(),
  machine: NO_USAGE satisfies Usage,
  startsLastMinute: 0,
  usageUp: true,
  lastMachineReasonKey: null,
  holdUntil: 0,
  ...overrides,
});
