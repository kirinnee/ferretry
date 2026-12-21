/**
 * THE TABS OF A PROJECT'S PAGE (Projects design, "Project page"): Board, PRs, Ferrets, Files, Runs, More. The selected
 * one is the address's `?tab=`, so Back, Forward and a reload keep it. A tab whose plugin is not offered on this daemon
 * (or whose provider is missing) is not drawn at all, and an address naming one falls to the first tab that is.
 */
import { seedQuery } from '../file-finder/finder-model.ts';

export const PROJECT_TABS = ['board', 'prs', 'ferrets', 'files', 'runs', 'more'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

export const TAB_LABEL: Readonly<Record<ProjectTab, string>> = {
  board: 'Board',
  prs: 'PRs',
  ferrets: 'Ferrets',
  files: 'Files',
  runs: 'Runs',
  more: 'More',
};

/** Which tabs this daemon can serve. Ferrets, Files and More are Projects' own and always there. */
export interface TabOffers {
  readonly board: boolean;
  readonly prs: boolean;
  readonly runs: boolean;
}

export const visibleTabs = (offers: TabOffers): readonly ProjectTab[] =>
  PROJECT_TABS.filter(tab =>
    tab === 'board' ? offers.board : tab === 'prs' ? offers.prs : tab === 'runs' ? offers.runs : true,
  );

const isTab = (value: string | null): value is ProjectTab => PROJECT_TABS.some(tab => tab === value);

/**
 * The tab the address names, when this daemon draws it; else the first tab drawn. An address with a file search (`?find=`) and
 * no tab is a Files link (an older "Go to file" link, or one a person copied): it opens Files, where the search is read.
 */
export const selectedTab = (search: string, visible: readonly ProjectTab[]): ProjectTab => {
  const named = new URLSearchParams(search).get('tab');
  if (isTab(named) && visible.includes(named)) return named;
  if (named === null && seedQuery(search) !== '') return 'files';
  return visible[0] ?? 'more';
};

/** The project's Files tab with its finder seeded (how "Go to file" arrives): the tab and the search, both in the address. */
export const filesHref = (projectHref: string, find: string): string =>
  `${tabHref(projectHref, 'files')}&find=${encodeURIComponent(find)}`;

/** The project's address with one tab named. */
export const tabHref = (projectHref: string, tab: ProjectTab): string => `${projectHref}?tab=${tab}`;
