/**
 * THE WORK SETTINGS (`config/board.yaml` `work:`, Work 5.0 wiring E5): how many ferrets may run at once, and how much
 * may be spent in a day.
 *
 *   work:
 *     capacity:
 *       machine: { maxRunning: 12, usdPerDay: 40 }       # usdPerDay is optional
 *       defaultProject: { maxRunning: 6 }                  # every project without an entry gets this
 *       projects:
 *         <board project id>: { maxRunning: 4, usdPerDay: 10 }
 *     minCostUsd: 0.5
 *     dispatch: off                                        # off (the default) | rounds | on
 *     roundsAtOnce: 2                                      # tasks whose rounds the board starts by itself
 *
 * WHY EVERY PROJECT HAS A LIMIT: a project with no entry would otherwise be "no capacity", and its tasks would wait for
 * ever (B13). `defaultProject` is what a project with no entry holds, so the scheduler never meets a project it has no
 * number for.
 *
 * WHY A SPEND LIMIT IS OPTIONAL AND HAS NO DEFAULT NUMBER (owner decision, 16 Dec): nothing is limited until a person says
 * so. An absent `usdPerDay` is "no limit"; it is never filled in. `minCostUsd` is what a task is expected to cost when
 * nothing says otherwise, and it is read ONLY where a limit is set.
 *
 * WHY DISPATCH IS A SWITCH, OFF BY DEFAULT (Work E6, breaker #4): with `dispatch: on` the planning tick STARTS, STOPS and ORDERS real
 * ferrets from its plan; with `off` it plans, reports and runs the deadline sweep and does nothing else. Starting ferrets spends money
 * and runs agents, so turning it on is a loosening, held for the owner (the off value stays in force meanwhile). The known gaps that must be
 * fixed before it defaults on are listed in docs/board.md (E6h).
 *
 * `rounds` IS THE STEP BETWEEN: the board starts the rounds of a make task whose plan has the owner's own yes, as soon as nothing
 * blocks it, and stops those of one that failed. No helper is started and no step is handed over. `roundsAtOnce` counts every task
 * whose rounds run on the machine, the ones started by hand too, and never refuses a start by hand.
 *
 * WHAT THE OWNER MUST CONFIRM (docs/config-files.md): a setting that lets more run, or more be spent, is a loosening and
 * is held until the owner says yes (the tighter value stays in force meanwhile). Setting or lowering a limit is a
 * tightening and applies at once. {@link workLoosenings} says which is which, in words.
 */
import { z } from 'zod';

export const DEFAULT_MACHINE_MAX_RUNNING = 12;
export const DEFAULT_PROJECT_MAX_RUNNING = 6;
export const DEFAULT_MIN_COST_USD = 0.5;
export const DEFAULT_ROUNDS_AT_ONCE = 2;

/**
 * THE ONE BOUND on every money figure of the settings (USD): the most a spend limit or a task's minimum cost may be. The
 * scheduler counts whole USD micros as safe integers, so the bound is owned HERE, once, and both the schema below and the
 * conversion to micros (daemon/lib/work/to-scheduler.ts) read it: a figure the file may hold is a figure the scheduler can
 * hold, and a larger one is refused with a sentence instead of silently stopping every decision. A billion dollars a day is
 * 1e15 micros, a tenth of the largest safe integer, so sums of many figures stay exact too.
 */
export const MAX_USD_FIGURE = 1_000_000_000;

const MaxRunningSchema = z.number().int().nonnegative();
const UsdPerDaySchema = z
  .number()
  .nonnegative()
  .finite()
  .max(MAX_USD_FIGURE, `a money figure may be at most ${MAX_USD_FIGURE.toLocaleString('en-US')} USD`);

export const WorkMachineCapacitySchema = z.strictObject({
  maxRunning: MaxRunningSchema.default(DEFAULT_MACHINE_MAX_RUNNING),
  usdPerDay: UsdPerDaySchema.optional(),
});

export const WorkProjectCapacitySchema = z.strictObject({
  maxRunning: MaxRunningSchema.optional(),
  usdPerDay: UsdPerDaySchema.optional(),
});
export type WorkProjectCapacity = z.infer<typeof WorkProjectCapacitySchema>;

export const WorkCapacitySchema = z.strictObject({
  machine: WorkMachineCapacitySchema.default({ maxRunning: DEFAULT_MACHINE_MAX_RUNNING }),
  defaultProject: z
    .strictObject({ maxRunning: MaxRunningSchema.default(DEFAULT_PROJECT_MAX_RUNNING) })
    .default({ maxRunning: DEFAULT_PROJECT_MAX_RUNNING }),
  projects: z.record(z.string().min(1), WorkProjectCapacitySchema).default({}),
});

/** Whether the planning tick acts on its plan: `off` plans and reports only, `rounds` starts approved rounds only, `on` does everything. */
export const WorkDispatchModeSchema = z.enum(['off', 'rounds', 'on']);
export type WorkDispatchMode = z.infer<typeof WorkDispatchModeSchema>;

/** What each step of the switch lets the board do that the one before did not, in words the owner confirms. */
const DISPATCH_STEPS: readonly WorkDispatchMode[] = ['off', 'rounds', 'on'];
const DISPATCH_WORDS: Readonly<Record<WorkDispatchMode, string>> = {
  off: 'the board starts nothing on its own',
  rounds: 'the board will start the rounds of tasks you approved on its own',
  on: 'the board will start and stop ferrets on its own',
};

export const WorkConfigSchema = z.strictObject({
  capacity: WorkCapacitySchema.default({
    machine: { maxRunning: DEFAULT_MACHINE_MAX_RUNNING },
    defaultProject: { maxRunning: DEFAULT_PROJECT_MAX_RUNNING },
    projects: {},
  }),
  minCostUsd: UsdPerDaySchema.default(DEFAULT_MIN_COST_USD),
  dispatch: WorkDispatchModeSchema.default('off'),
  roundsAtOnce: z.number().int().min(1).default(DEFAULT_ROUNDS_AT_ONCE),
});
export type WorkConfig = z.infer<typeof WorkConfigSchema>;

/** The settings of a machine whose file says nothing about Work. */
export const DEFAULT_WORK_CONFIG: WorkConfig = WorkConfigSchema.parse({});

/** The most ferrets a project may run: its own entry, else the default every project holds. */
export const projectMaxRunning = (work: WorkConfig, project: string): number =>
  (Object.hasOwn(work.capacity.projects, project) ? work.capacity.projects[project]?.maxRunning : undefined) ??
  work.capacity.defaultProject.maxRunning;

/** A project's spend limit in USD per day, or `undefined` when it has none. */
export const projectUsdPerDay = (work: WorkConfig, project: string): number | undefined =>
  Object.hasOwn(work.capacity.projects, project) ? work.capacity.projects[project]?.usdPerDay : undefined;

const money = (usd: number): string => `$${usd.toFixed(2)}`;

/** A count that went up is a loosening. */
const raised = (path: string, was: number, now: number): readonly string[] =>
  now > was ? [`${path} goes up from ${String(was)} to ${String(now)}`] : [];

/**
 * A spend limit that was set and is now higher or gone is a loosening; one that was absent and is now set, or is lower,
 * only tightens.
 */
const spendLoosened = (path: string, was: number | undefined, now: number | undefined): readonly string[] => {
  if (was === undefined) return [];
  if (now === undefined) return [`${path} (${money(was)}) is removed: there would be no limit`];
  return now > was ? [`${path} goes up from ${money(was)} to ${money(now)}`] : [];
};

/**
 * The sentences for what an edit of the Work settings loosens, none when it only tightens. Pure and total over two parsed
 * settings; `before` is `undefined` for a first file, which is judged against the defaults in force without one.
 * A lower `minCostUsd` also loosens: it reserves less of a limit for each task.
 */
export const workLoosenings = (before: WorkConfig | undefined, after: WorkConfig): readonly string[] => {
  const was = before ?? DEFAULT_WORK_CONFIG;
  const ids = [...new Set([...Object.keys(was.capacity.projects), ...Object.keys(after.capacity.projects)])].sort();
  return [
    ...raised('work.capacity.machine.maxRunning', was.capacity.machine.maxRunning, after.capacity.machine.maxRunning),
    ...spendLoosened(
      'work.capacity.machine.usdPerDay',
      was.capacity.machine.usdPerDay,
      after.capacity.machine.usdPerDay,
    ),
    ...raised(
      'work.capacity.defaultProject.maxRunning',
      was.capacity.defaultProject.maxRunning,
      after.capacity.defaultProject.maxRunning,
    ),
    ...ids.flatMap(id => [
      ...raised(`work.capacity.projects.${id}.maxRunning`, projectMaxRunning(was, id), projectMaxRunning(after, id)),
      ...spendLoosened(
        `work.capacity.projects.${id}.usdPerDay`,
        projectUsdPerDay(was, id),
        projectUsdPerDay(after, id),
      ),
    ]),
    ...(DISPATCH_STEPS.indexOf(after.dispatch) > DISPATCH_STEPS.indexOf(was.dispatch)
      ? [`work.dispatch goes from ${was.dispatch} to ${after.dispatch}: ${DISPATCH_WORDS[after.dispatch]}`]
      : []),
    ...raised('work.roundsAtOnce', was.roundsAtOnce, after.roundsAtOnce),
    ...(after.minCostUsd < was.minCostUsd
      ? [`work.minCostUsd goes down from ${money(was.minCostUsd)} to ${money(after.minCostUsd)}`]
      : []),
  ];
};
