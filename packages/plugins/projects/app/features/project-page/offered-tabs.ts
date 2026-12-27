import { useAppHook, usePluginOffered } from '@ferretry/app';
import {
  isProjectsInsights,
  isProjectsNeedsSource,
  type ProjectsInsights,
  type ProjectsNeedsSource,
  PROJECTS_BOARD_HOOK,
  PROJECTS_INSIGHTS_HOOK,
  PROJECTS_ISSUES_HOOK,
  PROJECTS_PHONE_NEWS_HOOK,
  PROJECTS_PR_COUNT_HOOK,
  PROJECTS_RELEASES_HOOK,
  PROJECTS_RUNS_HOOK,
} from '../../../contract/index.ts';
import { type ProjectTab, selectedTab, visibleTabs } from './tabs-model.ts';

/** What the page draws: the tabs this daemon can serve, the one the address names, and the panel of each other plugin's tab. */
export interface OfferedTabs {
  readonly tabs: readonly ProjectTab[];
  readonly selected: ProjectTab;
  readonly boardOffered: boolean;
  readonly board: ProjectsInsights | undefined;
  readonly prs: ProjectsInsights | undefined;
  /** The CI tab (hook `projects.runs`; the address word `runs` still arrives here). */
  readonly ci: ProjectsInsights | undefined;
  readonly issues: ProjectsInsights | undefined;
  readonly releases: ProjectsInsights | undefined;
  /** The body of Settings' "News on your phone" card. */
  readonly phoneNews: ProjectsInsights | undefined;
  /** The source of the number beside PRs. */
  readonly prCount: ProjectsNeedsSource | undefined;
}

/**
 * WHICH TABS A DAEMON OFFERS. Board, PRs, CI, Issues and Releases are other plugins' panels, given through Projects' hooks: a
 * tab is drawn only when its plugin is offered on this daemon AND provides its panel, so a daemon without Board or Pulls shows no
 * trace of them. The selected tab is the address's `?tab=` (Back, Forward and a reload keep it; the router re-renders the
 * page on every entry); an address naming a tab this daemon does not draw falls to the first one it does.
 */
export const useOfferedTabs = (daemon: string): OfferedTabs => {
  const boardOffered = usePluginOffered(daemon, 'board');
  const pullsOffered = usePluginOffered(daemon, 'pulls');
  const insights = (name: string, value: unknown, offered: boolean): ProjectsInsights | undefined =>
    offered && isProjectsInsights(value) ? value : undefined;
  const prs = insights('prs', useAppHook(daemon, PROJECTS_INSIGHTS_HOOK), pullsOffered);
  const board = insights('board', useAppHook(daemon, PROJECTS_BOARD_HOOK), boardOffered);
  const ci = insights('ci', useAppHook(daemon, PROJECTS_RUNS_HOOK), pullsOffered);
  const issues = insights('issues', useAppHook(daemon, PROJECTS_ISSUES_HOOK), pullsOffered);
  const releases = insights('releases', useAppHook(daemon, PROJECTS_RELEASES_HOOK), pullsOffered);
  const phoneNews = insights('phone', useAppHook(daemon, PROJECTS_PHONE_NEWS_HOOK), pullsOffered);
  const count = useAppHook(daemon, PROJECTS_PR_COUNT_HOOK);
  const prCount = pullsOffered && isProjectsNeedsSource(count) ? count : undefined;
  const tabs = visibleTabs({
    board: board !== undefined,
    prs: prs !== undefined,
    ci: ci !== undefined,
    issues: issues !== undefined,
    releases: releases !== undefined,
  });
  return {
    tabs,
    selected: selectedTab(globalThis.location?.search ?? '', tabs),
    boardOffered,
    board,
    prs,
    ci,
    issues,
    releases,
    phoneNews,
    prCount,
  };
};
