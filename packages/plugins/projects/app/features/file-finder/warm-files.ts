/**
 * THE FILE LIST IS BUILT WHEN THE PROJECT PAGE OPENS, not when the Files tab is pressed. The first read after a start of the program
 * builds the daemon's list of files (6.8 s for a project of 60 repositories; more on a busy machine), and the card stood empty for all
 * of it. One small read of the top of the list, sent once per project and daemon as the page opens, starts that build; its answer is
 * thrown away and a failure is no one's business here (the tab says it itself when it is opened).
 */
import { useEffect } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import { findFiles } from './finder-api.ts';

const WARMED = new WeakMap<ProjectsClient, Set<string>>();

/** Starts the build for `projectId` once; true when this call sent it. */
export const warmFileList = (client: ProjectsClient, projectId: string): boolean => {
  const done = WARMED.get(client) ?? new Set<string>();
  WARMED.set(client, done);
  if (done.has(projectId)) return false;
  done.add(projectId);
  findFiles(client, projectId, '', 1, undefined, false, true).catch(() => done.delete(projectId));
  return true;
};

/** The longest the warm-up stands back for the reads in front of it. */
const WARM_HOLD_MS = 20_000;

/**
 * `hold`: something the person is looking at is reading right now (the worktree lists of the Ferrets tab): the build of the file list
 * would take the machine's time from it, so it starts after them, or after the hold at the latest. Not held: it starts at once.
 */
export function useWarmFileList(
  client: ProjectsClient,
  projectId: string,
  folderThere: boolean,
  hold = false,
  holdMs = WARM_HOLD_MS,
): void {
  useEffect(() => {
    if (!folderThere) return undefined;
    if (!hold) {
      warmFileList(client, projectId);
      return undefined;
    }
    const timer = setTimeout(() => warmFileList(client, projectId), holdMs);
    return () => clearTimeout(timer);
  }, [client, projectId, folderThere, hold, holdMs]);
}
