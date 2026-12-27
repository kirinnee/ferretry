/**
 * THE SETTINGS SCREEN AS DATA (B5-19 S11; no React, no calls): which sections the screen has and in what order, what a name
 * must be to be saved, the one line each section says about itself when a phone folds it, and whether a project still
 * needs its setup finished. The screen draws these; each rule has one owner and one test.
 */
import type { ProjectSettings } from '../../../contract/index.ts';

/** The sections Projects draws itself, top to bottom (a section another plugin adds comes after them). */
export const SETTINGS_SECTIONS = [
  'name',
  'repos',
  'github',
  'defaults',
  'browser',
  'merging',
  'copy',
  'archive',
  'remove',
] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export const SECTION_TITLES: Readonly<Record<SettingsSectionId, string>> = {
  name: 'Name',
  repos: 'Repos',
  github: 'GitHub',
  defaults: 'Defaults',
  browser: 'Browser',
  merging: 'Merging',
  copy: 'Copy settings',
  archive: 'Archive',
  remove: 'Remove project',
};

/** What the name field holds against the name the project has now: whether Save may be pressed, and why not when it is wrong. */
export interface NameVerdict {
  readonly name: string;
  /** The name differs from the project's own (compared as typed, trimmed). */
  readonly changed: boolean;
  /** A sentence for a name that cannot be saved; `null` for one that can, and for one that is simply unchanged. */
  readonly problem: string | null;
}

export const nameVerdict = (typed: string, current: string): NameVerdict => {
  const name = typed.trim();
  if (name === '') return { name, changed: current !== '', problem: 'A project needs a name.' };
  return { name, changed: name !== current, problem: null };
};

/** Said under the name field: what a rename does and does not touch. */
export const RENAME_NOTE =
  'The project keeps its board, its history and its folder. New worktrees go to a folder named after the new name; the ones already made stay where they are.';

/** "4 repos" / "No repos found yet": what the record already knows, so folding a section reads nothing. */
export const reposLine = (count: number | undefined): string =>
  count === undefined || count === 0 ? 'No repos found yet' : `${count} repo${count === 1 ? '' : 's'}`;

/** "2 accounts linked" / "No account linked": the project's own link list. */
export const githubSummary = (accounts: number | undefined): string =>
  accounts === undefined || accounts === 0
    ? 'No account linked'
    : `${accounts} account${accounts === 1 ? '' : 's'} linked`;

/** The runtime the project's file names, or the machine's; `undefined` is "not read yet", which says nothing about either. */
export const defaultsSummary = (runtime: string | undefined): string =>
  runtime === undefined ? 'Runtime and worktrees' : runtime === '' ? 'Runtime: machine default' : `Runtime: ${runtime}`;

/** A project whose settings file does not say the setup was finished still has steps to go through. */
export const needsSetup = (settings: ProjectSettings): boolean => settings.setup?.completedAt === undefined;

/** The banner on a project that has not been through the steps. */
export const bannerLine = (name: string): string => `Finish setting up ${name}`;

/** The same line on a phone, where the name is already in the title bar. */
export const bannerLinePhone = 'Setup is not finished';
