/** STEP 4: GITHUB. Which connected account this project uses, picked by hand; the work is the section's, this is its frame and its one primary. */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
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
  // here and not yet linked.
  const readFailed = accounts.accounts === null && (accounts.error !== null || accounts.stepUp);
  const nothingFound = (accounts.accounts !== null && accounts.accounts.length === 0) || readFailed;
  // ONE press: Next itself links the picked account, then goes on; a refusal keeps the page and says why. Skip for now adds none.
  const unpressed = setup.chosen !== undefined && setup.changed && setup.link.phase !== 'done';
  const finished = setup.nothingToDo || nothingFound || setup.chosen !== undefined || setup.link.phase === 'done';
  const busy = setup.link.phase === 'busy';
  const listed = accounts.accounts !== null && accounts.accounts.length > 0;
  const press = (): void => {
    if (unpressed) void setup.use().then(saved => (saved ? onNext() : undefined));
    else onNext();
  };
  return (
    <StepPageFrame
      title="Which GitHub account?"
      line={nextLine('github', 'folder')}
      progress={progress}
      next={{
        label: busy ? 'Linking account…' : 'Next',
        disabled: !finished,
        busy,
        // With no account the one strong button is Connect: Next is an ordinary button then.
        ...(listed ? {} : { plain: true }),
        onClick: press,
      }}
      quiet={{ label: 'Skip for now', disabled: busy, onClick: onNext }}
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
      </div>
    </StepPageFrame>
  );
}
