import { useAppHook, usePluginOffered } from '@ferretry/app';
import {
  isProjectsInsights,
  type ProjectsInsights,
  PROJECTS_BOARD_HOOK,
  PROJECTS_INSIGHTS_HOOK,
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
  readonly runs: ProjectsInsights | undefined;
}

/**
 * WHICH TABS A DAEMON OFFERS. Board, PRs and Runs are other plugins' panels, given through Projects' hooks: a tab is
 * drawn only when its plugin is offered on this daemon AND provides its panel, so a daemon without Board or Pulls shows no
 * trace of them. The selected tab is the address's `?tab=` (Back, Forward and a reload keep it; the router re-renders the
 * page on every entry); an address naming a tab this daemon does not draw falls to the first one it does.
 */
export const useOfferedTabs = (daemon: string): OfferedTabs => {
  const boardOffered = usePluginOffered(daemon, 'board');
  const pullsOffered = usePluginOffered(daemon, 'pulls');
  const providedPrs = useAppHook(daemon, PROJECTS_INSIGHTS_HOOK);
  const providedBoard = useAppHook(daemon, PROJECTS_BOARD_HOOK);
  const providedRuns = useAppHook(daemon, PROJECTS_RUNS_HOOK);
  const prs = pullsOffered && isProjectsInsights(providedPrs) ? providedPrs : undefined;
  const board = boardOffered && isProjectsInsights(providedBoard) ? providedBoard : undefined;
  const runs = pullsOffered && isProjectsInsights(providedRuns) ? providedRuns : undefined;
  const tabs = visibleTabs({ board: board !== undefined, prs: prs !== undefined, runs: runs !== undefined });
  return { tabs, selected: selectedTab(globalThis.location?.search ?? '', tabs), boardOffered, board, prs, runs };
};
