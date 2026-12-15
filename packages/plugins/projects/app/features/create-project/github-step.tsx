/** STEP 4: GITHUB. Who acts for each GitHub owner here; the work is the section's, this is its frame and its one primary. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { TriangleAlert } from 'lucide-react';
import type { ProjectRegistration, ProjectRepo, ProjectsConnectAccount } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { GithubSection, type KeyFollow, useGithubSetup } from '../project-setup/sections/github-section.tsx';
import type { ProposalFollow } from '../project-setup/owner-map-api.ts';
import { nextLine } from './create-project-model.ts';
import type { GitAccountsState } from './use-git-accounts.ts';

export interface GithubStepProps {
  readonly client: ProjectsClient;
  readonly connectAccount: ProjectsConnectAccount | undefined;
  readonly project: ProjectRegistration;
  /** What the Repos step found: the owners come from these. */
  readonly repos: readonly ProjectRepo[];
  readonly progress: StepProgressProps;
  readonly accounts: GitAccountsState;
  /** Linked: the project now holds these accounts. */
  readonly onLinked: (ids: readonly string[]) => void;
  readonly onNext: () => void;
  /** Tests' polling. */
  readonly follow?: ProposalFollow;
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
  follow,
  keyFollow,
}: GithubStepProps) {
  const setup = useGithubSetup({
    keyStatus: connectAccount?.projectKeyStatus,
    client,
    project,
    repos,
    accounts,
    onLinked,
    ...(follow === undefined ? {} : { follow }),
    ...(keyFollow === undefined ? {} : { keyFollow }),
  });
  const finished = setup.nothingToDo || setup.link.phase === 'done';
  const busy = setup.link.phase === 'busy';
  return (
    <StepPageFrame
      title="Which GitHub account?"
      line={nextLine('github', 'folder')}
      progress={progress}
      next={
        finished
          ? { label: 'Next', onClick: onNext }
          : {
              label: busy ? 'Linking accounts…' : 'Use these',
              disabled: !setup.canUse,
              busy,
              onClick: setup.use,
            }
      }
      {...(finished ? {} : { quiet: { label: 'Skip for now', disabled: busy, onClick: onNext } })}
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
        <GithubSection setup={setup} accounts={accounts} connectAccount={connectAccount} />
      </div>
    </StepPageFrame>
  );
}
