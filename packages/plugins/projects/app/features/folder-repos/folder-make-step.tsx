/**
 * "MAKE THIS FOLDER A PROJECT?" (setup pages 7 and 8): the page after Where → Next, for a folder that is there already. It asks the daemon ONCE,
 * for the chosen folder only. A repository found in it is shown with the account ferrets will push with (and "Change"); the one bottom button
 * "Make it a project" moves on. The press sends what was SHOWN (folder + account on screen) to the create flow, which registers the folder through
 * the page's own registration (its refusals, notice and list stay right) and then links the account; a failed link keeps the project and offers
 * only the link again.
 */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { useEffect, useState } from 'react';
import type { FolderReposAnswer, ProjectId } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { reasonOf } from '../../lib/client.ts';
import { readFolderRepos } from './folder-repos-api.ts';
import { everyAccount, folderIsProject, planAccount, rowLine, rowState } from './folder-repos-model.ts';

export interface FolderMakeStepProps {
  readonly client: ProjectsClient;
  readonly folder: string;
  readonly progress: StepProgressProps;
  readonly onBack: () => void;
  /** The one press: the flow registers the folder (its own registration and refusals), then links `account` (what was SHOWN). */
  readonly onMake: (account: string | undefined, shown: FolderReposAnswer) => void;
  /** After a failed link the page reads nothing anew: the answer and the account the person pressed with are handed back in. */
  readonly kept: { readonly answer: FolderReposAnswer; readonly account: string | undefined } | undefined;
  /** Only the link again, after a failed link: the project stands and a second one is never made. */
  readonly onRelink: (account: string) => void;
  /** After a failed link the project stands: go on to Repos without a link (never a second registration). */
  readonly onSkipLink: () => void;
  /** The registration or the link is under way. */
  readonly busy: boolean;
  /** The project was made, but linking failed: the sentence. */
  readonly linkProblem: string | undefined;
  readonly onOpenProject: (projectId: ProjectId) => void;
}

type Read = { kind: 'reading' } | { kind: 'answer'; answer: FolderReposAnswer } | { kind: 'failed'; problem: string };
const NONE = '';

export function FolderMakeStep({
  client,
  folder,
  progress,
  onBack,
  onMake,
  onRelink,
  onSkipLink,
  busy,
  linkProblem,
  kept,
  onOpenProject,
}: FolderMakeStepProps) {
  // Handed over only when this page is mounted anew after a failed link: it then reads nothing and keeps the account pressed.
  const [heldOver] = useState(kept);
  const [read, setRead] = useState<Read>(
    heldOver === undefined ? { kind: 'reading' } : { kind: 'answer', answer: heldOver.answer },
  );
  const [tick, setTick] = useState({ again: 0, pressed: false });
  const [chosen, setChosen] = useState<string | undefined>(
    heldOver === undefined ? undefined : (heldOver.account ?? NONE),
  );
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    // The project is made and only its link failed: nothing is read again (the folder now IS that project).
    if (heldOver !== undefined) return;
    let current = true;
    setRead({ kind: 'reading' });
    readFolderRepos(client, folder, tick.pressed).then(
      answer => current && setRead({ kind: 'answer', answer }),
      cause => current && setRead({ kind: 'failed', problem: reasonOf(cause) }),
    );
    return () => {
      current = false;
    };
  }, [client, folder, tick, heldOver]);

  const answer = read.kind === 'answer' ? read.answer : undefined;
  const plan = answer === undefined ? undefined : planAccount(answer);
  const all = answer === undefined ? [] : everyAccount(answer);
  const suggested = plan?.kind === 'one' ? plan.id : undefined;
  const account = chosen === NONE ? undefined : (chosen ?? suggested);
  const login = (id: string | undefined): string | undefined =>
    id === undefined
      ? undefined
      : (all.find(each => each.id === id)?.login ?? (plan?.kind === 'one' ? plan.login : undefined));
  const who = login(account);
  // An account that can only read is never said to push: GitHub's own word for it on every repository that counts.
  const pushes =
    answer?.repos.some(repo => repo.accounts?.some(each => each.id === account && each.reach === 'push')) ?? false;
  const existing = answer === undefined || heldOver !== undefined ? undefined : folderIsProject(answer);
  const found = answer?.repos.filter(repo => repo.project === undefined) ?? [];

  const linkFailed = linkProblem !== undefined;
  const press = (): void => {
    if (answer === undefined || busy) return;
    // What was SHOWN is what is sent: the account on screen. A failed link only links again; a second project is never made.
    if (linkProblem !== undefined) {
      if (account !== undefined) onRelink(account);
      else onSkipLink();
    } else if (answer !== undefined) onMake(account, answer);
  };

  const ready = answer !== undefined && existing === undefined && !busy;

  return (
    <StepPageFrame
      title="Make this folder a project?"
      line="Next: ferrets can start here."
      progress={progress}
      {...(linkFailed || busy ? {} : { back: { onClick: onBack } })}
      next={{
        label: linkFailed
          ? account === undefined
            ? 'Go on without an account'
            : 'Try linking again'
          : 'Make it a project',
        disabled: !ready,
        onClick: press,
      }}
    >
      <div className="grid max-w-[660px] gap-md" data-create-step="make">
        {read.kind === 'reading' && (
          <p className="m-0 text-meta text-muted" data-folder-repos="reading">
            Looking in this folder…
          </p>
        )}
        {read.kind === 'failed' && (
          <div className="grid gap-xs" data-folder-repos="failed">
            <p className="m-0 text-ui text-muted">Could not look in this folder: {read.problem}</p>
            <button
              type="button"
              className="kt-btn kt-btn--sm justify-self-start"
              onClick={() => setTick(t => ({ ...t, again: t.again + 1 }))}
            >
              Try again
            </button>
          </div>
        )}

        {answer !== undefined && existing !== undefined && (
          <div className="grid gap-sm" data-folder-repos="already">
            <p className="m-0 text-ui">
              {answer.project?.relation === 'same'
                ? 'This folder is already the project'
                : 'This folder is inside the project'}{' '}
              <strong>{existing.name}</strong>.
            </p>
            <button
              type="button"
              className="kt-btn min-h-control justify-self-start"
              onClick={() => onOpenProject(existing.id as ProjectId)}
            >
              Open {existing.name}
            </button>
          </div>
        )}

        {answer !== undefined && existing === undefined && (
          <section
            className="grid gap-sm rounded-lg border border-line p-md"
            data-folder-repos="found"
            aria-label="This folder"
          >
            <div className="grid gap-0.5">
              <span className="text-meta text-muted">Folder</span>
              <span className="mono break-all text-ui">{answer.folder}</span>
            </div>
            {found.length === 0 ? (
              <p className="m-0 text-ui text-muted" data-folder-repos="none-found">
                No git repository was found in this folder. It can still be a project; you can add a repository later.
              </p>
            ) : (
              <ul className="m-0 grid list-none gap-xs p-0">
                {answer.repos.map(repo => {
                  const elsewhere = repo.project;
                  return (
                    <li key={repo.path} className="grid gap-0.5" data-folder-repo={repo.path}>
                      <span className="text-meta text-muted">
                        {repo.provider === 'github' ? 'On GitHub, found by itself' : 'Repository'}
                      </span>
                      <span className="mono break-all text-ui">{repo.remote ?? repo.name}</span>
                      <span className="text-meta text-muted">
                        {plan?.kind === 'cannot-say-now' ? '' : rowLine(rowState(repo, answer.accountsHidden))}
                      </span>
                      {elsewhere !== undefined && (
                        <button
                          type="button"
                          className="kt-btn kt-btn--sm justify-self-start"
                          onClick={() => onOpenProject(elsewhere.id as ProjectId)}
                        >
                          Open {elsewhere.name}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {answer.truncated && (
              <p className="m-0 text-meta text-faint">
                Ferretry did not see the whole folder, so there may be more repositories.
              </p>
            )}

            {answer.accountsHidden === 'step-up' && (
              <button
                type="button"
                className="kt-btn kt-btn--sm justify-self-start"
                onClick={() => setTick(t => ({ again: t.again + 1, pressed: true }))}
              >
                Unlock to see your GitHub accounts
              </button>
            )}

            {plan?.kind === 'cannot-say-now' && (
              <div className="grid gap-xs" data-folder-account="cannot-say-now">
                <p className="m-0 text-meta text-muted">Ferretry cannot say now which account can reach it.</p>
                <button
                  type="button"
                  className="kt-btn kt-btn--sm justify-self-start"
                  onClick={() => setTick(t => ({ ...t, again: t.again + 1 }))}
                >
                  Try again
                </button>
              </div>
            )}
            {plan?.kind === 'connect' && (
              <p className="m-0 text-meta text-muted" data-folder-account="connect">
                No connected account can reach it. Make the project now and connect one next.
              </p>
            )}

            {(plan?.kind === 'one' || plan?.kind === 'pick' || plan?.kind === 'cannot-say-now') && (
              <div className="grid gap-xs" data-folder-account={account ?? 'none'}>
                {who !== undefined ? (
                  <p className="m-0 text-ui">
                    {pushes ? 'Your ferrets push with ' : 'This account can only read here: ferrets cannot push with '}
                    <strong>@{who}</strong>.{' '}
                    {plan.kind === 'one' && (
                      <button type="button" className="kt-btn kt-btn--sm" onClick={() => setChanging(open => !open)}>
                        Change
                      </button>
                    )}
                  </p>
                ) : (
                  <p className="m-0 text-ui text-muted">
                    {plan.kind === 'pick'
                      ? 'No one account can push to all of them: pick one, or go on without.'
                      : 'No account is linked yet.'}
                  </p>
                )}
                {(changing || plan.kind !== 'one') && (
                  <select
                    className="kt-input min-h-control max-w-xs"
                    aria-label="Account for this project"
                    value={account ?? NONE}
                    onChange={event => setChosen(event.target.value)}
                  >
                    <option value={NONE}>No account for now</option>
                    {(plan.kind === 'one' ? all : plan.options.length > 0 ? plan.options : all).map(option => (
                      <option key={option.id} value={option.id}>
                        @{option.login}
                      </option>
                    ))}
                  </select>
                )}
                {who !== undefined && (
                  <p className="m-0 text-meta text-muted" data-folder-key="">
                    This adds a key to @{who} at GitHub, used by all ferrets of this project.
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        {linkFailed && (
          <p className="m-0 text-meta text-danger" role="alert">
            The project was made, but linking {who === undefined ? 'the account' : `@${who}`} failed: {linkProblem}
          </p>
        )}
      </div>
    </StepPageFrame>
  );
}
