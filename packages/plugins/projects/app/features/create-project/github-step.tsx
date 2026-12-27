/** STEP 4: GITHUB. Which connected account this project uses, picked by hand; the work is the section's, this is its frame and its one primary. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import type { ProjectRegistration, ProjectRepo, ProjectsConnectAccount } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { GithubSection, type KeyFollow, useGithubSetup } from '../project-setup/sections/github-section.tsx';
import { nextLine } from './create-project-model.ts';
import type { GitAccountsState } from './use-git-accounts.ts';

export interface GithubStepProps {
  readonly client: ProjectsClient;
  readonly connectAccount: ProjectsConnectAccount | undefined;
  readonly project: ProjectRegistration;
  /** What the Repos step found: whether any repo is on GitHub. */
  readonly repos: readonly ProjectRepo[];
  readonly progress: StepProgressProps;
  readonly accounts: GitAccountsState;
  /** Linked: the project now holds these accounts. */
  readonly onLinked: (ids: readonly string[]) => void;
  readonly onNext: () => void;
  /** Tests' key-status polling. */
  readonly keyFollow?: KeyFollow;
}

export function GithubStep({
  client,
  connectAccount,
  project,
  repos,
  progress,
  accounts,
  onLinked,
  onNext,
  keyFollow,
}: GithubStepProps) {
  const setup = useGithubSetup({
    keyStatus: connectAccount?.projectKeyStatus,
    client,
    project,
    repos,
    accounts,
    onLinked,
    ...(keyFollow === undefined ? {} : { keyFollow }),
  });
  // Nothing found to link (no GitHub repos, no account yet, or the read of them failed) leaves Next lit: it waits only on accounts that are
  // here and not yet linked. While they are still being read the page says nothing about what is missing.
  const readFailed = accounts.accounts === null && (accounts.error !== null || accounts.stepUp);
  const nothingFound = (accounts.accounts !== null && accounts.accounts.length === 0) || readFailed;
  const reading = accounts.accounts === null && !readFailed;
  // A pick not yet pressed holds Next: it would be dropped silently. With no repo there is nothing that needs an account, so an untouched page just goes on.
  const unpressed = setup.chosen !== undefined && setup.changed && setup.link.phase !== 'done';
  const finished = (setup.nothingToDo && !unpressed) || nothingFound || setup.link.phase === 'done';
  const busy = setup.link.phase === 'busy';
  const listed = accounts.accounts !== null && accounts.accounts.length > 0;
  const done = setup.link.phase === 'done';
  // What is left to do, said under the button it speaks of (as on the MCP page): never over Next, never as a box.
  const todo =
    done || reading || readFailed
      ? null
      : !listed
        ? 'Connect an account, or skip for now.'
        : setup.chosen === undefined
          ? 'Pick an account, or skip for now.'
          : 'Press Use this account, or skip for now.';
  return (
    <StepPageFrame
      title="Which GitHub account?"
      line={nextLine('github', 'folder')}
      progress={progress}
      next={{ label: 'Next', disabled: !finished, onClick: onNext }}
      {...(done ? {} : { quiet: { label: 'Skip for now', disabled: busy, onClick: onNext } })}
      {...(setup.link.phase === 'failed'
        ? {
            note: (
              <span className="flex items-start gap-xs text-meta text-err" role="alert" data-github-refused="">
                <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
                This daemon refused the link: {setup.link.message}
              </span>
            ),
          }
        : {})}
    >
      <div data-create-step="github">
        <GithubSection setup={setup} accounts={accounts} connectAccount={connectAccount} keyNotice="create" />
        {done || !listed ? null : (
          <div className="mt-md">
            <Button
              type="button"
              variant="primary"
              busy={busy}
              busyLabel="Linking account…"
              disabled={!setup.canUse}
              onClick={setup.use}
              data-github-use=""
            >
              Use this account
            </Button>
          </div>
        )}
        {todo === null ? null : (
          <p className="m-0 mt-md text-meta leading-base text-muted" data-github-missing="">
            {todo}
          </p>
        )}
      </div>
    </StepPageFrame>
  );
}
