/**
 * THE THREE LOOP CONFIG DEFS (PLAN §5, §14b). Files are the source of truth (`docs/config-files.md`); the kernel's config
 * writer applies a tightening at once and HOLDS a loosening for the owner, and the judgement is `loosens.ts` (default-deny).
 *
 *  - `config/loops/<slug>.yaml`          one loop
 *  - `config/loop-projects/<project>.yaml` one project's loop settings (absent: the defaults in `limits.ts`)
 *  - `config/loops.yaml`                 the machine safety ceiling (absent: the defaults in `limits.ts`)
 */
import { defineConfig } from '@ferretry/kernel/contract';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  DEFAULT_RUN_MINUTES,
  type MachineLoopCeiling,
  MachineLoopCeilingSchema,
  type ProjectLoopSettings,
  ProjectLoopSettingsSchema,
} from './limits.ts';
import { type LoopFile, LoopFileSchema } from './loop-file.ts';
import { loopFileNotes, machineCeilingNotes, projectSettingsNotes } from './not-in-effect.ts';
import { roundsLoosenings } from './rounds-settings.ts';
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
  notes: loopFileNotes,
});

/**
 * Naming `run.minutes` where none stood is a tightening for the rounds (a role keeps its own clock under it), but a REPEATING loop reads an
 * unnamed one as {@link DEFAULT_RUN_MINUTES}: a number above that gives every repeating loop of the project more time, so it waits for the owner.
 */
const repeatingLoopRaise = (
  before: ProjectLoopSettings | undefined,
  after: ProjectLoopSettings | undefined,
): readonly string[] => {
  const now = after?.run.minutes;
  return before?.run.minutes === undefined && now !== undefined && now > DEFAULT_RUN_MINUTES
    ? [`run.minutes: a repeating loop may then run ${String(now)} minutes, not ${String(DEFAULT_RUN_MINUTES)}`]
    : [];
};

/** The settings without the `rounds` block, which `roundsLoosenings` judges (default-deny would hold every change of it). */
const withoutRounds = <T extends { readonly rounds?: unknown }>(
  settings: T | undefined,
): Omit<T, 'rounds'> | undefined => {
  if (settings === undefined) return undefined;
  const { rounds: _judgedElsewhere, ...rest } = settings;
  return rest;
};

export const LOOP_PROJECTS_CONFIG = defineConfig({
  collection: 'loop-projects',
  name: LOOP_PROJECT_NAME_PATTERN,
  schema: ProjectLoopSettingsSchema,
  axis: 'configure',
  loosens: (before: ProjectLoopSettings | undefined, after: ProjectLoopSettings | undefined) => [
    ...settingsLoosens(PROJECT_SETTINGS_RULES, withoutRounds(DEFAULT_PROJECT_LOOP_SETTINGS))(
      withoutRounds(before),
      withoutRounds(after),
    ),
    ...repeatingLoopRaise(before, after),
    // a project's own number replaces the computer's, up or down: judged against what stood, else the built-in default
    ...roundsLoosenings({ project: before?.rounds }, { project: after?.rounds }),
  ],
  notes: projectSettingsNotes,
});

export const LOOP_CEILING_CONFIG = defineConfig({
  file: 'loops.yaml',
  schema: MachineLoopCeilingSchema,
  axis: 'configure',
  loosens: (before: MachineLoopCeiling | undefined, after: MachineLoopCeiling | undefined) => [
    ...settingsLoosens(MACHINE_CEILING_RULES, withoutRounds(DEFAULT_MACHINE_LOOP_CEILING))(
      withoutRounds(before),
      withoutRounds(after),
    ),
    ...roundsLoosenings({ machine: before?.rounds }, { machine: after?.rounds }),
  ],
  notes: machineCeilingNotes,
});
