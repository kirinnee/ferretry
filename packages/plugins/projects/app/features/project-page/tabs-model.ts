/**
 * THE TABS OF A PROJECT'S PAGE (Projects design, "Project page"): Overview, PRs, CI, Board, Files, Ferrets, Issues, Releases, and
 * Settings behind the gear in the head (`?tab=settings`). The selected one is the address's `?tab=`, so Back, Forward and a reload
 * keep it. A tab whose plugin is not offered on this daemon (or whose provider is missing) is not drawn at all, and an address naming
 * one falls to the first tab that is. Older addresses keep arriving: see {@link selectedTab}.
 */
import { seedQuery } from '../file-finder/finder-model.ts';

/** The row, in order. Settings is not in it: the gear opens it. */
export const PROJECT_TABS = ['overview', 'prs', 'ci', 'board', 'files', 'ferrets', 'issues', 'releases'] as const;
export const SETTINGS_TAB = 'settings' as const;
export type ProjectTab = (typeof PROJECT_TABS)[number] | typeof SETTINGS_TAB;

export const TAB_LABEL: Readonly<Record<ProjectTab, string>> = {
  overview: 'Overview',
  prs: 'PRs',
  ci: 'CI',
  board: 'Board',
  files: 'Files',
  ferrets: 'Ferrets',
  issues: 'Issues',
  releases: 'Releases',
  settings: 'Settings',
};

/** Which tabs this daemon can serve. Overview, Files, Ferrets and Settings are Projects' own and always there. */
export interface TabOffers {
  readonly board: boolean;
  readonly prs: boolean;
  readonly ci: boolean;
  readonly issues: boolean;
  readonly releases: boolean;
}

export const visibleTabs = (offers: TabOffers): readonly ProjectTab[] =>
  PROJECT_TABS.filter(tab =>
    tab === 'board'
      ? offers.board
      : tab === 'prs'
        ? offers.prs
        : tab === 'ci'
          ? offers.ci
          : tab === 'issues'
            ? offers.issues
            : tab === 'releases'
              ? offers.releases
              : true,
  );

const isTab = (value: string | null): value is ProjectTab =>
  value === SETTINGS_TAB || PROJECT_TABS.some(tab => tab === value);

/** Older addresses: `?tab=runs` is CI, `?tab=more` is Settings, `?tab=prs&section=releases|issues` are their own tabs. */
const tabOfOlderAddress = (named: string | null, section: string | null): ProjectTab | undefined => {
  if (named === 'runs') return 'ci';
  if (named === 'more') return SETTINGS_TAB;
  if (named === 'prs' && (section === 'releases' || section === 'issues')) return section;
  return undefined;
};

/**
 * The tab the address names, when this daemon draws it; else the first tab drawn. An address with a file search (`?find=`) and
 * no tab is a Files link (an older "Go to file" link, or one a person copied): it opens Files, where the search is read.
 * No tab at all is the Overview. Settings is always drawn (it is Projects' own), so an address naming it always arrives.
 */
export const selectedTab = (search: string, visible: readonly ProjectTab[]): ProjectTab => {
  const params = new URLSearchParams(search);
  const named = params.get('tab');
  const wanted = tabOfOlderAddress(named, params.get('section')) ?? (isTab(named) ? named : undefined);
  if (wanted !== undefined && (wanted === SETTINGS_TAB || visible.includes(wanted))) return wanted;
  if (named === null && seedQuery(search) !== '') return 'files';
  return visible[0] ?? SETTINGS_TAB;
};

/** The project's Files tab with its finder seeded (how "Go to file" arrives): the tab and the search, both in the address. */
export const filesHref = (projectHref: string, find: string): string =>
  `${tabHref(projectHref, 'files')}&find=${encodeURIComponent(find)}`;

/** The project's address with one tab named. */
export const tabHref = (projectHref: string, tab: ProjectTab): string => `${projectHref}?tab=${tab}`;

/** Settings with one card open at once (`?tab=settings&card=repositories`): where "Paste a link" goes. */
export const settingsCardHref = (projectHref: string, card: string): string =>
  `${tabHref(projectHref, 'settings')}&card=${card}`;

/** The number at PRs: whole up to 99, then "99+". Zero says nothing. */
export const prCountWord = (count: number, more = false): string | undefined =>
  count <= 0 ? undefined : count > 99 ? '99+' : more ? `${count}+` : String(count);
