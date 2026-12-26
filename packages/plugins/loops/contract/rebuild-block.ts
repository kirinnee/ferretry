/**
 * THE REBUILD BLOCK in the two settings files: `build:` in `config/loops.yaml` and in `config/loop-projects/<id>.yaml`, beside
 * the keys they had. It lives in its own file because `limits.ts` is not ours to edit; the two schemas here are the old ones plus
 * the block, so a file without it reads exactly as before.
 *
 * What loosens: a number going DOWN tightens (fewer rounds, fewer minutes, fewer sends back, thinking earlier). Everything else
 * is held for the owner: more of any number, how many makers and areas (more review costs more, fewer checks less), and every
 * command list (a command runs as the lead, so a list is one value and never quoted).
 *
 * The two files are judged differently. The machine file is compared with the defaults a missing block means. A project's block
 * REPLACES the machine's values key by key, and the project's own file cannot see the machine's, so a default is no yardstick
 * for it: every key of the project's block that is new or changed is held, except a number that goes down from the number this
 * same file had.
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

type Meant = Omit<RebuildWritten, 'engine' | 'loop'>;

/** The numbers and words a block that says nothing stands for, so a machine file is judged against what held before it. */
const { rounds, makers, areas, thinkAfter, sentBack, minutes, quickFix } = DEFAULT_REBUILD;
const STANDING: Required<Meant> = {
  rounds,
  makers,
  areas,
  thinkAfter,
  sentBack,
  minutes: { ...minutes },
  quickFix: [...quickFix],
};

/** Without the two keys that mean nothing any more: writing, changing or dropping them loosens nothing. */
const meant = (block: RebuildWritten | undefined): Meant | undefined => {
  if (block === undefined) return undefined;
  const { engine: _engine, loop: _loop, ...rest } = block;
  return rest;
};

/** The document with every key of the block named: the written ones over what holds when nothing is written. */
const withStanding = <Doc extends { readonly build?: RebuildWritten | undefined }>(doc: Doc | undefined): unknown => ({
  ...doc,
  build: { ...STANDING, ...meant(doc?.build), minutes: { ...STANDING.minutes, ...doc?.build?.minutes } },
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

/** The value at a path that starts with `build` ("build.minutes.builder"), read inside the block itself. */
const valueAt = (block: unknown, path: string): unknown =>
  path
    .split('.')
    .slice(1)
    .reduce<unknown>(
      (at, key) => (typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined),
      block,
    );

/**
 * A project file's block, judged on that file alone: a key that is new, changed or dropped is held; only a number that goes down
 * from this file's own number applies at once. A key that was absent has no number of this file to go down from, so it is held
 * even when it is a number (it would replace the machine's, which may be lower).
 */
export const projectBuildLoosens = (
  before: { readonly build?: RebuildWritten | undefined } | undefined,
  after: { readonly build?: RebuildWritten | undefined } | undefined,
): readonly string[] => {
  const was = { build: meant(before?.build) };
  const now = { build: meant(after?.build) };
  const added = REBUILD_RULES.lower
    .filter(path => valueAt(was.build, path) === undefined && valueAt(now.build, path) !== undefined)
    .map(path => `${path} was added`);
  return [...loosenings(was, now, REBUILD_RULES), ...added].sort();
};

/** What the rebuild loop uses: the project's value, else the machine's, else the default. */
export const readRebuild = (
  machine: { readonly build?: RebuildWritten | undefined } | undefined,
  project: { readonly build?: RebuildWritten | undefined } | undefined,
): RebuildSettings => resolveRebuild(machine?.build, project?.build);

const withoutBlock = <Doc extends { readonly build?: unknown }>(
  doc: Doc | undefined,
): Omit<Doc, 'build'> | undefined => {
  if (doc === undefined) return undefined;
  const { build: _block, ...rest } = doc;
  return rest;
};

/** A settings file: the old keys by the old rule, the block by its own, so one never reads the other's paths as "changed". */
export const settingsFileLoosens =
  (rules: LooseningRules, defaults: unknown, block: typeof rebuildLoosens) =>
  (
    before: { readonly build?: RebuildWritten | undefined } | undefined,
    after: { readonly build?: RebuildWritten | undefined } | undefined,
  ): readonly string[] => [
    ...settingsLoosens(rules, defaults)(withoutBlock(before), withoutBlock(after)),
    ...block(before, after),
  ];
