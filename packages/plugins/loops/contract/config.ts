/**
 * THE THREE LOOP CONFIG DEFS (PLAN §5, §14b). Files are the source of truth (`docs/config-files.md`); the kernel's config
 * writer applies a tightening at once and HOLDS a loosening for the owner, and the judgement is `loosens.ts` (default-deny).
 *
 *  - `config/loops/<slug>.yaml`          one loop
 *  - `config/loop-projects/<project>.yaml` one project's loop settings (absent: the defaults in `limits.ts`)
 *  - `config/loops.yaml`                 the machine safety ceiling (absent: the defaults in `limits.ts`)
 */
import { defineConfig, type ConfigNote, notInEffectYet } from '@ferretry/kernel/contract';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  type MachineLoopCeiling,
  MachineLoopCeilingSchema,
  type ProjectLoopSettings,
  ProjectLoopSettingsSchema,
} from './limits.ts';
import { type LoopFile, LoopFileSchema } from './loop-file.ts';
import { loopFileLoosens, MACHINE_CEILING_RULES, PROJECT_SETTINGS_RULES, settingsLoosens } from './loosens.ts';

/** The file name of a loop under `config/loops/`, without `.yaml`: also the `slug` of its row. */
export const LOOP_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/** A project's file name: the board's own project id (a uuid) or `unfiled`. */
export const LOOP_PROJECT_NAME_PATTERN = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|unfiled)$/u;

export const LOOPS_CONFIG = defineConfig({
  collection: 'loops',
  name: LOOP_SLUG_PATTERN,
  schema: LoopFileSchema,
  axis: 'configure',
  loosens: (before: LoopFile | undefined, after: LoopFile | undefined) => loopFileLoosens(before, after),
});

/** One value at a dotted path of a written file, or `undefined`. */
const at = (written: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined,
      written,
    );

/** The settings of a file that are named and differ from the default (a value that is not named, or that equals it, promises nothing). */
const named = (written: unknown, defaults: unknown, words: Readonly<Record<string, string>>): readonly string[] =>
  Object.entries(words)
    .filter(([path]) => at(written, path) !== undefined && at(written, path) !== at(defaults, path))
    .map(([, said]) => said);

/**
 * The machine ceiling's numbers that NOTHING reads yet: only `concurrentRuns` limits anything (task rounds, `rounds/adapters.ts`).
 * The loosening sentences name the same numbers, so a yes to a raise would otherwise promise a limit that rules nothing.
 */
const CEILING_NOT_READ: Readonly<Record<string, string>> = {
  usdPerDay: 'the dollars a day across every project (usdPerDay)',
  runsPerDay: 'the runs a day across every project (runsPerDay)',
  startsPerMinute: 'the ferret starts a minute (startsPerMinute)',
  queueMax: 'the queued runs a loop may hold (queueMax)',
};

/** A project's settings that nothing reads yet: only `concurrentRuns` and `run.minutes` are read (task rounds). */
const PROJECT_NOT_READ: Readonly<Record<string, string>> = {
  'run.usd': 'what one run may spend (run.usd)',
  'perLoop.usdPerDay': 'what one loop may spend a day (perLoop.usdPerDay)',
  'perLoop.runsPerDay': 'the runs one loop may make a day (perLoop.runsPerDay)',
  'perLoop.maxRuns': 'the rounds per trigger key (perLoop.maxRuns)',
  'perLoop.concurrent': 'the runs of one loop alive at once (perLoop.concurrent)',
  haltAfter: 'how many equal failures in a row halt a loop (haltAfter)',
  selfHalt: 'how many loops halting together pause the project (selfHalt)',
  usdPerDay: 'the whole project’s spend a day (usdPerDay)',
  runsPerDay: 'the whole project’s runs a day (runsPerDay)',
};

const INSTEAD =
  'Task rounds do run: only the number of runs alive at once (concurrentRuns) and a run’s minutes (run.minutes) hold them.';

export const LOOP_PROJECTS_CONFIG = defineConfig({
  collection: 'loop-projects',
  name: LOOP_PROJECT_NAME_PATTERN,
  schema: ProjectLoopSettingsSchema,
  axis: 'configure',
  loosens: (before: ProjectLoopSettings | undefined, after: ProjectLoopSettings | undefined) =>
    settingsLoosens(PROJECT_SETTINGS_RULES, DEFAULT_PROJECT_LOOP_SETTINGS)(before, after),
  // Nothing reads these dollar caps yet, so a value that is not the default promises a limit that is not there (the rounds run without it).
  notes: (written): readonly ConfigNote[] =>
    notInEffectYet(named(written, DEFAULT_PROJECT_LOOP_SETTINGS, PROJECT_NOT_READ), INSTEAD),
});

export const LOOP_CEILING_CONFIG = defineConfig({
  file: 'loops.yaml',
  schema: MachineLoopCeilingSchema,
  axis: 'configure',
  loosens: (before: MachineLoopCeiling | undefined, after: MachineLoopCeiling | undefined) =>
    settingsLoosens(MACHINE_CEILING_RULES, DEFAULT_MACHINE_LOOP_CEILING)(before, after),
  // Only `concurrentRuns` is read: the other four limit nothing yet.
  notes: (written): readonly ConfigNote[] =>
    notInEffectYet(named(written, DEFAULT_MACHINE_LOOP_CEILING, CEILING_NOT_READ), INSTEAD),
});
