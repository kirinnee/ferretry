/**
 * "+ Add skills": what the page says and decides, as pure functions. Copied from today's `add-skills-model.ts`, less the
 * group of skills on this machine (owner decision !A466).
 *
 * The page installs through the existing review and hand-off, so the only decisions made here are the default place
 * (this project when the ferret has a folder a registered project holds, else this account), which skills to list, and
 * the sentence that says where an install landed and whether the running ferret already sees it.
 */

import {
  type RegistryInstall,
  type InstallHarness,
  installHarnessFacts,
  type SharedRegistryManifestEntry,
  unsupportedInstallHarnessSentence,
} from '../../../contract/wire/index.ts';
import { revealHidden } from '../../../contract/wire/shared-registry-review.ts';
import { relativeWords } from '../../shell.ts';
import { harnessChoices, type TargetDraft } from '../registries/registry-install-model.ts';
import type { SharedRegistryView } from '../shared/shared-controller.ts';
import type { CardState } from '../shared/shared-screens-model.ts';

export const ADD_SKILLS_BUTTON = '+ Add skills';
export const ADD_SKILLS_TITLE = 'Add skills';
export const ADD_SKILLS_BACK = 'Back to the ferret';
export const ADD_SKILLS_SEARCH_LABEL = 'Search skills';
export const REGISTRY_FILTER_LABEL = 'Filter by registry';
const ALL_REGISTRIES = 'All registries';
export const REFRESH_BUTTON = 'Refresh';
export const REFRESHING = 'Refreshing…';
export const SUBSCRIBE_WITH_LINK = 'Subscribe with a link…';
export const INSTALL_BUTTON = 'Install';
export const INSTALLED_LABEL = 'Installed';
export const NO_SUBSCRIPTIONS = 'You do not subscribe to any registry yet. Subscribe with a link to find skills.';
export const NO_SKILLS_FOUND = 'No subscribed skill matches that.';
export const READING_SUBSCRIPTIONS = 'Reading your subscriptions…';
export const PICK_A_PLACE = 'You will pick where to install it.';

/** The harness of a ferret whose address NAMED one Registries has no layout for: an install for it is refused, never guessed. */
export const UNKNOWN_HARNESS = 'unknown';

/** What the page knows of the ferret it was opened from. */
export interface SessionPlace {
  /** The ferret's working folder. */
  readonly cwd: string | undefined;
  /**
   * The harness an install target names; `undefined` when the address named none (the page then picks the only harness the
   * machine runs, or asks); {@link UNKNOWN_HARNESS} when it named one a registry cannot install into.
   */
  readonly harness: InstallHarness | typeof UNKNOWN_HARNESS | undefined;
  /** The harness key the address named when {@link UNKNOWN_HARNESS}, for the sentence that refuses it. */
  readonly unsupportedKey?: string;
  /** The runtime's wrapper name, as the skills inventory names it. */
  readonly runtime: string | undefined;
}

/** A registered project, as the default place needs it. */
export interface PlaceProject {
  readonly name: string;
  readonly path: string;
}

/** A runtime as the install target needs it: its id and profile, and the wrapper the inventory knows it by. */
export interface RuntimeChoice {
  readonly id: string;
  readonly wrapper: string;
  readonly profile: string;
  /** The harness the runtime runs, by plugin key (`claude-code`): what the agent picker is offered from. */
  readonly harness: string;
}

/** Where an install goes unless the person picks another place. */
export interface InstallPlan {
  readonly draft: TargetDraft;
  readonly scope: 'project' | 'runtime' | 'none';
  /** The place, in the words the install sheet and the scope line use. */
  readonly sentence: string;
  readonly projectRoot?: string;
  readonly runtimeId?: string;
  /** The harness a project install is for: the one the address named, else the only one the machine runs. */
  readonly harness?: InstallHarness;
  /** Set when the ferret's harness is one a registry cannot install into: nothing is offered, and the sentence says why. */
  readonly refused?: true;
}

const PROJECT_SENTENCE = 'this project (every ferret in this folder)';
export const accountSentence = (runtime: string): string => `this account (every ferret on ${runtime})`;

/** A folder path with no trailing slash, so two spellings of one folder compare equal. */
export const normalizeProjectPath = (path: string): string => (path.length > 1 ? path.replace(/\/+$/u, '') : path);

/** The registered project that holds `cwd`, the longest path winning, so a nested folder finds its own. */
export function projectHolding(cwd: string, projects: readonly PlaceProject[]): PlaceProject | undefined {
  const target = normalizeProjectPath(cwd);
  let best: PlaceProject | undefined;
  let bestLength = -1;
  for (const project of projects) {
    const path = normalizeProjectPath(project.path);
    if ((target === path || target.startsWith(`${path}/`)) && path.length > bestLength) {
      best = project;
      bestLength = path.length;
    }
  }
  return best;
}

/**
 * The agent a project install is for: the one the address named, else the ONLY harness the machine runs (a Claude-only
 * machine needs no question), else none, and the person picks from what is installed. `undefined` also for an address that
 * named a harness a registry cannot install into: that is refused before this is asked.
 */
function projectHarness(place: SessionPlace, runtimes: readonly RuntimeChoice[]): InstallHarness | undefined {
  if (place.harness === UNKNOWN_HARNESS) return undefined;
  if (place.harness !== undefined) return place.harness;
  const running = harnessChoices(runtimes);
  const [only] = running;
  return runtimes.length > 0 && running.length === 1 ? only : undefined;
}

/** This project when the ferret sits in one, else this account; neither when neither can be told; refused for a harness a registry cannot install into. */
export function installPlan(
  place: SessionPlace,
  projects: readonly PlaceProject[],
  runtimes: readonly RuntimeChoice[],
): InstallPlan {
  if (place.harness === UNKNOWN_HARNESS)
    return {
      draft: {},
      scope: 'none',
      sentence: `${unsupportedInstallHarnessSentence(place.unsupportedKey ?? UNKNOWN_HARNESS)}.`,
      refused: true,
    };
  const project = place.cwd === undefined || place.cwd === '' ? undefined : projectHolding(place.cwd, projects);
  if (project !== undefined) {
    const harness = projectHarness(place, runtimes);
    return {
      draft: {
        scope: 'project',
        projectRoot: project.path,
        ...(harness === undefined ? {} : { harness }),
      },
      scope: 'project',
      sentence: PROJECT_SENTENCE,
      projectRoot: project.path,
      ...(harness === undefined ? {} : { harness }),
    };
  }
  const runtime =
    place.runtime === undefined ? undefined : runtimes.find(candidate => candidate.wrapper === place.runtime);
  if (runtime !== undefined)
    return {
      draft: { scope: 'runtime', runtime: runtime.id, profile: runtime.profile },
      scope: 'runtime',
      sentence: accountSentence(runtime.wrapper),
      runtimeId: runtime.id,
    };
  return { draft: {}, scope: 'none', sentence: PICK_A_PLACE };
}

/** The line above the list: where Install will put a skill unless the person picks another place. */
export const scopeLine = (plan: InstallPlan): string =>
  plan.refused === true
    ? plan.sentence
    : plan.scope === 'none'
      ? PICK_A_PLACE
      : `Installs into ${plan.sentence}. You can pick another place when you install.`;

/** One subscribed skill, ready to list. */
export interface SkillRow {
  readonly key: string;
  readonly entry: SharedRegistryManifestEntry;
  readonly view: SharedRegistryView;
  readonly name: string;
  readonly summary: string;
  /** Which registry it is in, across publishers: the filter and the group heading use it. */
  readonly publisherId: string;
  readonly registryKey: string;
  readonly registryName: string;
  readonly publisher: string;
  /** "publisher · registry". */
  readonly from: string;
  readonly version: string;
  readonly installed: boolean;
}

/** The key one registry goes by on the page: the publisher's id and the registry's, so two publishers never collide. */
const registryKey = (publisherId: string, registryId: string): string => `${publisherId}/${registryId}`;

/** Every skill a publisher's verified registries list. A registry that did not verify lists nothing. */
export function skillRows(
  state: Extract<CardState, { kind: 'ok' }>,
  publisherId: string,
  publisherLabel: string,
  installed: ReadonlyMap<string, string>,
): readonly SkillRow[] {
  return state.blocks.flatMap(block =>
    block.kind === 'problem'
      ? []
      : block.items
          .filter(item => item.entry.kind === 'skill')
          .map(item => ({
            key: `${publisherId}/${block.registryId}/${item.entry.itemId}`,
            entry: item.entry,
            view: block.view,
            name: revealHidden(item.entry.name),
            summary: item.summary,
            publisherId,
            registryKey: registryKey(publisherId, block.registryId),
            registryName: block.name,
            publisher: publisherLabel,
            from: `${publisherLabel} · ${block.name}`,
            version: `v${String(item.entry.version)}`,
            installed: installed.has(item.entry.itemId),
          })),
  );
}

/** The rows whose name, summary, publisher or registry hold every word typed. */
export function filterRows(rows: readonly SkillRow[], query: string): readonly SkillRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '');
  if (words.length === 0) return rows;
  return rows.filter(row => {
    const text = `${row.name} ${row.summary} ${row.from}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}

/** One registry the page can narrow to: All, then each registry that lists a skill. */
export interface RegistryChip {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

export const ALL_CHIP = 'all';

/**
 * The registry filter: All, then each registry that lists a skill, in the order the publishers listed them. `kept` is
 * the rows the search already kept, so every count says how many skills that chip would show. A registry whose name
 * another shares is named with its publisher.
 */
export function registryChips(all: readonly SkillRow[], kept: readonly SkillRow[]): readonly RegistryChip[] {
  const registries = new Map<string, SkillRow>();
  for (const row of all) if (!registries.has(row.registryKey)) registries.set(row.registryKey, row);
  const named = new Map<string, number>();
  for (const row of registries.values()) named.set(row.registryName, (named.get(row.registryName) ?? 0) + 1);
  const chips = [...registries.values()].map(row => ({
    key: row.registryKey,
    label: (named.get(row.registryName) ?? 0) > 1 ? `${row.registryName} (${row.publisher})` : row.registryName,
    count: kept.filter(candidate => candidate.registryKey === row.registryKey).length,
  }));
  return registries.size < 2 ? [] : [{ key: ALL_CHIP, label: ALL_REGISTRIES, count: kept.length }, ...chips];
}

/** A registry's skills, under the registry's name and who publishes it. */
export interface RegistryGroup {
  readonly key: string;
  readonly name: string;
  readonly publisher: string;
  readonly publisherId: string;
  readonly rows: readonly SkillRow[];
}

/** The rows of the chosen registry (all of them for All), grouped by registry in the order they came. */
export function groupByRegistry(rows: readonly SkillRow[], chip: string): readonly RegistryGroup[] {
  const groups = new Map<string, { name: string; publisher: string; publisherId: string; rows: SkillRow[] }>();
  for (const row of rows) {
    if (chip !== ALL_CHIP && row.registryKey !== chip) continue;
    const group = groups.get(row.registryKey) ?? {
      name: row.registryName,
      publisher: row.publisher,
      publisherId: row.publisherId,
      rows: [],
    };
    group.rows.push(row);
    groups.set(row.registryKey, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}

/** The installs that are new since `before`, newest last as the machine lists them. */
export function newInstalls(
  before: readonly RegistryInstall[],
  after: readonly RegistryInstall[],
): readonly RegistryInstall[] {
  const seen = new Set(before.map(install => install.installId));
  return after.filter(install => !seen.has(install.installId));
}

const sameFolder = (a: string, b: string): boolean => normalizeProjectPath(a) === normalizeProjectPath(b);

/** Whether the ferret reads the place an install went to. */
export function readsPlace(
  install: Pick<RegistryInstall, 'target'>,
  plan: InstallPlan,
  harness: InstallHarness | undefined,
): boolean {
  const { target } = install;
  if (target.scope === 'machine') return false;
  if (target.scope === 'project')
    return (
      plan.projectRoot !== undefined && sameFolder(target.projectRoot, plan.projectRoot) && target.harness === harness
    );
  return plan.runtimeId !== undefined && target.runtime === plan.runtimeId;
}

const placeName = (install: Pick<RegistryInstall, 'target'>): string =>
  install.target.scope === 'machine'
    ? 'this machine'
    : install.target.scope === 'project'
      ? `the project ${install.target.projectRoot}`
      : `the account ${install.target.runtime}`;

/**
 * Whether this install probably made the skills folder it went into: the ferret saw no skill of that kind before. The
 * daemon does not say, so this is a hint, worded as one. `scopes` is where the skills it saw came from.
 */
export function likelyNewFolder(install: Pick<RegistryInstall, 'target'>, scopes: readonly string[]): boolean {
  if (install.target.scope === 'machine') return false;
  const kind = install.target.scope === 'project' ? 'project' : 'user';
  return !scopes.includes(kind);
}

const CLAUDE_LIVE = 'It is active in this ferret now.';
const CLAUDE_RELOAD = 'It may need /reload-skills in this ferret, because its skills folder was probably just created.';
const CODEX_NEXT = 'It is active from the next ferret you start.';
const NOT_HERE = 'This ferret does not read that place, so it is not active here.';

/** Where an install went and whether the running ferret sees it, in two short sentences. */
export function landedSentence(
  install: RegistryInstall,
  plan: InstallPlan,
  scopes: readonly string[],
  harness: InstallHarness | undefined,
): string {
  const name = revealHidden(install.provenance.name);
  if (install.target.scope === 'machine') return `Installed ${name} on this machine.`;
  if (!readsPlace(install, plan, harness)) return `Installed ${name} on ${placeName(install)}. ${NOT_HERE}`;
  const where = install.target.scope === 'project' ? PROJECT_SENTENCE : plan.sentence;
  // A harness this page has no layout for says nothing about when the skill becomes active.
  if (harness === undefined) return `Installed ${name} in ${where}.`;
  const activation = !installHarnessFacts(harness).skillsActiveInRunningFerret
    ? CODEX_NEXT
    : likelyNewFolder(install, scopes)
      ? CLAUDE_RELOAD
      : CLAUDE_LIVE;
  return `Installed ${name} in ${where}. ${activation}`;
}

/** Beside Refresh: when the lists were last read, in words that stay true as the minutes pass. */
export const updatedLine = (at: number, now: number): string =>
  `Updated ${relativeWords(new Date(at).toISOString(), now)}`;

const joinNames = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** Beside Refresh when a publisher did not answer: which, and that the list on screen is the earlier read. */
export const unreachableLine = (names: readonly string[]): string =>
  `Could not reach ${joinNames(names)}, so the list may be out of date.`;
