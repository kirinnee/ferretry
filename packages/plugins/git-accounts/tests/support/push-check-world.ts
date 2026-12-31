/**
 * The push check's world: two connected accounts, one project (`/work`, holding the `acme/app` repository), the project key kit
 * a launch there is handed, and a `GitSshCheck` over them whose ferret `mine` works in `/work`. The pure cases are
 * tests/unit/push-check.test.ts; the ones over real git are tests/integration/daemon/push-check-real.test.ts.
 */
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import { GitSshCheck, type GitSshCheckDeps } from '../../daemon/features/push-check/check.ts';
import { fakeCheckouts } from '../unit/fake-checkouts.ts';

export const account: GitAccount = {
  id: 'github-1' as GitAccount['id'],
  provider: 'github',
  host: 'github.com',
  hostUserId: '1',
  login: 'octo',
  scopes: [],
  keys: {},
  createdAt: '2026-11-19T00:00:00.000Z',
};
export const other: GitAccount = { ...account, id: 'github-2' as GitAccount['id'], login: 'right' };
export const project = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'app',
  path: '/work',
  source: 'existing-folder',
  createdAt: account.createdAt,
  accounts: [account.id],
  repos: [{ path: '.', remote: 'https://github.com/acme/app' }],
} as ProjectInfo;
export const kit = {
  socket: '/run/project.sock',
  publicKeyFile: '/run/project.pub',
  knownHosts: '/run/known_hosts',
  auth: true,
  signing: false,
};
export const refused =
  'Refused: acme/other is not a repo of project app. The person can add it: Projects, app, Settings, Repos, Scan again. Every ferret of the project may then push to it.';

/** The check over `projects` (the one project by default): a push is never allowed, and the default branch reads `main`. */
export const gitSshCheck = (projects: readonly ProjectInfo[] = [project], more: Partial<GitSshCheckDeps> = {}) =>
  new GitSshCheck({
    commonDirectory: fakeCheckouts(projects),
    accounts: { list: async () => [account, other] },
    projects: async () => projects,
    workFolder: async id => (id === 'mine' ? '/work' : undefined),
    kit: async () => kit,
    ssh: async () => '/usr/bin/ssh',
    decidePush: async () => ({ allowed: false, sentence: 'no' }),
    audit: async () => {},
    defaultBranch: async () => 'main',
    ...more,
  });
