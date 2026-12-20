/**
 * The reads a project's page and Settings screen make beyond the registry, answered with FAKE data, so a scene that
 * mounts those screens draws every section whole (Merging, Remove, Board, Branches and worktrees) instead of a
 * "could not read" line in each. One place, shared by the settings, repos and switch scenes.
 */
import { LIST, listAnswer } from '../../../unit/app/support/worktree-fixtures.ts';

const MERGE_CONSENT = 'GET /v1/git-accounts/merge-consent/:project';
const REMOVAL = 'GET /v1/projects/:id/removal';
const BOARD_SWITCH = 'GET /v1/board/projects/:projectId/switch';
const WORKTREES = 'GET /v1/worktrees';

/** Answers by route key. A function answer is called with the call, a plain one is returned as it is. */
export const projectPageRoutes = (project: {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}): Readonly<Record<string, unknown>> => ({
  [MERGE_CONSENT]: { setting: 'ask', repos: [{ repo: 'fake-org/site', standing: null }] },
  [REMOVAL]: {
    project: { id: project.id, name: project.name },
    folder: project.path,
    worktrees: [],
    unreadable: [],
    truncated: false,
  },
  [BOARD_SWITCH]: { projectId: project.id, on: false, setBy: 'default', setAt: null },
  [WORKTREES]: { worktrees: [], managedRoot: '/home/fake/.ferretry-worktrees' },
  [LIST]: (call: { readonly query?: Readonly<Record<string, string>> }) => listAnswer(call.query?.commonDir ?? '', []),
});
