/**
 * THE GITHUB SECTION OF THE SETTINGS SCREEN (B5-19 S11): the wizard's own body (`GithubSection`, with its one state hook
 * `useGithubSetup`) in a panel with its own button. "Use these" writes the owner map and links the accounts to this project in
 * one press, so it is this section's Save: busy "Linking accounts…", a refusal in the daemon's sentence. A project with no
 * GitHub repos has nothing to write, and the body says so.
 */
import { useMemo } from 'react';
import type { ProjectInfo, ProjectRepo, ProjectsConnectAccount } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { useGitAccounts } from '../create-project/use-git-accounts.ts';
import type { SaveState } from './section-panel.tsx';
import { SaveBar } from './section-panel.tsx';
import { GithubSection, useGithubSetup } from './sections/github-section.tsx';

export interface GithubPanelProps {
  readonly client: ProjectsClient;
  readonly project: ProjectInfo;
  readonly connectAccount: ProjectsConnectAccount | undefined;
  /** The accounts were linked: the registry is read again. */
  readonly onLinked: () => void;
}

export function GithubPanel({ client, project, connectAccount, onLinked }: GithubPanelProps) {
  const accounts = useGitAccounts(client);
  // The repos as a value: the proposal restarts when it is asked about a new array, and the registry hands a new one at every read
  // (after a rename, after a link), so the list is rebuilt only when what it says changes.
  const repoKey = JSON.stringify(project.repos ?? []);
  const repos = useMemo<readonly ProjectRepo[]>(() => JSON.parse(repoKey) as ProjectRepo[], [repoKey]);
  const setup = useGithubSetup({
    keyStatus: connectAccount?.projectKeyStatus,
    client,
    project,
    repos,
    accounts,
    onLinked: () => onLinked(),
  });
  const state: SaveState =
    setup.link.phase === 'busy'
      ? { phase: 'saving' }
      : setup.link.phase === 'failed'
        ? { phase: 'failed', message: setup.link.message }
        : setup.link.phase === 'done'
          ? { phase: 'saved' }
          : { phase: 'idle' };
  return (
    <>
      <GithubSection setup={setup} accounts={accounts} connectAccount={connectAccount} />
      {setup.nothingToDo ? null : (
        <SaveBar
          section="github"
          label="Use these"
          busyLabel="Linking accounts…"
          state={state}
          changed={setup.canUse && setup.link.phase !== 'done'}
          onSave={setup.use}
        />
      )}
    </>
  );
}
