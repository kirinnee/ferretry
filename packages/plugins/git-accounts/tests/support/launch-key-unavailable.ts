/**
 * A ferret's launch in a project whose SSH key cannot be served (the kit throws, as it does when the agent did not start): what the
 * pane is told and the git it runs with. One rig for the pure cases (tests/unit/launch.test.ts) and for the cases that need a real
 * git and ssh to read that environment (tests/integration/daemon/launch-environment-real.test.ts).
 */
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../contract/index.ts';
import type { AccountKit } from '../../daemon/features/launch/environment.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';
import type { GpgKit } from '../../daemon/features/gpg-keys/signer.ts';
import { fakeCheckouts } from '../unit/fake-checkouts.ts';

export const account = (id: number, login: string, extra: Partial<GitAccount> = {}): GitAccount => ({
  id: `github-${String(id)}` as GitAccount['id'],
  provider: 'github',
  host: 'github.com',
  hostUserId: String(id),
  login,
  scopes: [],
  keys: {},
  createdAt: '2026-11-19T00:00:00.000Z',
  ...extra,
});
export const project = (path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({
    id: `00000000-0000-4000-8000-${String(path.length).padStart(12, '0')}`,
    name: path,
    path,
    source: 'existing-folder',
    createdAt: '2026-11-19T00:00:00.000Z',
    ...extra,
  }) as ProjectInfo;

/** The launch parts of a ferret in `/work/app` (linked to `github-1`) as `who`, with whatever `kit` and `gpg` answer. */
export const launchWithKit = (
  who: GitAccount,
  kit: () => Promise<AccountKit>,
  gpg?: () => Promise<GpgKit | undefined>,
  harness = 'claude-code',
) =>
  accountLaunchParts({
    commonDirectory: fakeCheckouts([project('/work/app')]),
    projects: async () => [project('/work/app', { accounts: ['github-1'] })],
    accounts: async () => [who],
    kit,
    ...(gpg === undefined ? {} : { gpg }),
  }).parts({ folder: '/work/app', harness } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>);

/** A key that cannot be served, as when its agent did not start. */
export const unavailableKit = async (): Promise<AccountKit> => {
  throw new Error('ssh-agent did not start');
};

/** The environment the one `pane-env` part of a launch hands over. */
export const paneEnvOf = (parts: readonly LaunchPart[]): Record<string, string> =>
  parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0] ?? {};
