/**
 * THE REBUILD BLOCK in the two settings files: `build:` in `config/loops.yaml` and in `config/loop-projects/<id>.yaml`, beside
 * the keys they had. It lives in its own file because `limits.ts` is not ours to edit; the two schemas here are the old ones plus
 * the block, so a file without it reads exactly as before.
 *
 * What loosens: a number going DOWN tightens (fewer rounds, fewer minutes, fewer sends back, thinking earlier). Everything else
 * is held for the owner: more of any number, how many makers and areas (more review costs more, fewer checks less), the loop
 * used, which loop, and every command list (a command runs as the lead, so a list is one value and never quoted).
 */
import { MachineLoopCeilingSchema, ProjectLoopSettingsSchema } from './limits.ts';
import { type LooseningRules, loosenings, settingsLoosens } from './loosens.ts';
import {
  DEFAULT_REBUILD,
  RebuildWrittenSchema,
  type RebuildSettings,
  type RebuildWritten,
  resolveRebuild,
} from './rebuild/settings.ts';

export const MachineSettingsFileSchema = MachineLoopCeilingSchema.extend({ build: RebuildWrittenSchema.optional() });
export const ProjectSettingsFileSchema = ProjectLoopSettingsSchema.extend({ build: RebuildWrittenSchema.optional() });
export type MachineSettingsFile = ReturnType<typeof MachineSettingsFileSchema.parse>;
export type ProjectSettingsFile = ReturnType<typeof ProjectSettingsFileSchema.parse>;

export const REBUILD_RULES: LooseningRules = {
  lower: [
    'build.rounds',
    'build.thinkAfter',
    'build.sentBack',
    'build.minutes.builder',
    'build.minutes.reviewer',
    'build.minutes.other',
  ],
};

/** The numbers and words a block that says nothing stands for, so a first file is judged against what held before it. */
const { engine, loop, rounds, makers, areas, thinkAfter, sentBack, minutes, quickFix, checks } = DEFAULT_REBUILD;
const STANDING: Required<RebuildWritten> = {
  engine,
  loop,
  rounds,
  makers,
  areas,
  thinkAfter,
  sentBack,
  minutes: { ...minutes },
  quickFix: [...quickFix],
  checks: [...checks],
};

/** The document with every key of the block named: the written ones over what holds when nothing is written. */
const withStanding = <Doc extends { readonly build?: RebuildWritten | undefined }>(doc: Doc | undefined): unknown => ({
  ...doc,
  build: { ...STANDING, ...doc?.build, minutes: { ...STANDING.minutes, ...doc?.build?.minutes } },
});

/** The block's own loosenings, judged on the two documents as they stand (either may be absent: then the standing values). */
export const rebuildLoosens = (
  before: { readonly build?: RebuildWritten | undefined } | undefined,
  after: { readonly build?: RebuildWritten | undefined } | undefined,
): readonly string[] => {
  const was = (withStanding(before) as { build: unknown }).build;
  const now = (withStanding(after) as { build: unknown }).build;
  return loosenings({ build: was }, { build: now }, REBUILD_RULES);
};

/** What the rebuild loop uses: the project's value, else the machine's, else the default. */
export const readRebuild = (
  machine: { readonly build?: RebuildWritten | undefined } | undefined,
  project: { readonly build?: RebuildWritten | undefined } | undefined,
): RebuildSettings => resolveRebuild(machine?.build, project?.build);

const withoutBlock = <Doc extends { readonly build?: unknown }>(doc: Doc | undefined): Omit<Doc, 'build'> | undefined => {
  if (doc === undefined) return undefined;
  const { build: _block, ...rest } = doc;
  return rest;
};

/** A settings file: the old keys by the old rule, the block by its own, so one never reads the other's paths as "changed". */
export const settingsFileLoosens =
  (rules: LooseningRules, defaults: unknown) =>
  (
    before: { readonly build?: RebuildWritten | undefined } | undefined,
    after: { readonly build?: RebuildWritten | undefined } | undefined,
  ): readonly string[] => [
    ...settingsLoosens(rules, defaults)(withoutBlock(before), withoutBlock(after)),
    ...rebuildLoosens(before, after),
  ];
