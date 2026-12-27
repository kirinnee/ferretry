/**
 * "MAKE THIS FOLDER A PROJECT?" (setup pages 7 and 8): the page after Where → Next, for a folder that is there already. It asks the daemon ONCE,
 * for the chosen folder only. A repository found in it is shown with the account ferrets will push with (and "Change"); the one bottom button
 * "Make it a project" moves on. The press sends what was SHOWN (folder + account on screen) to the create flow, which registers the folder through
 * the page's own registration (its refusals, notice and list stay right) and then links the account; a failed link keeps the project and offers
 * only the link again.
 */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { type ReactNode, useEffect, useState } from 'react';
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
  const home = (path: string): string => path.replace(/^\/(?:home|Users)\/[^/]+/u, '~');
  const noRepo = found.length === 0;
  const shownRepos = answer?.repos ?? [];
  const accountChoices =
    plan?.kind === 'one'
      ? all
      : plan !== undefined && 'options' in plan && plan.options.length > 0
        ? plan.options
        : all;
  const askingWhich = plan?.kind === 'cannot-say-now' && who === undefined;

  if (linkFailed)
    return (
      <StepPageFrame
        title="The project is made"
        progress={progress}
        next={{ label: 'Try again', disabled: !ready && busy, onClick: press }}
      >
        <div className="grid max-w-[660px] gap-md" data-create-step="make" data-link-failed="">
          <p className="m-0 text-ui text-danger" role="alert">
            {who === undefined ? 'The account' : `@${who}`} could not be linked: {linkProblem}
          </p>
          <button type="button" className={QUIET_ACT} disabled={busy} onClick={onSkipLink}>
            Go on without
          </button>
        </div>
      </StepPageFrame>
    );

  return (
    <StepPageFrame
      title="Make this folder a project?"
      progress={progress}
      {...(busy ? {} : { back: { onClick: onBack } })}
      next={{ label: 'Make it a project', disabled: !ready, onClick: press }}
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
            <button type="button" className={QUIET_ACT} onClick={() => setTick(t => ({ ...t, again: t.again + 1 }))}>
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
            <button type="button" className={QUIET_ACT} onClick={() => onOpenProject(existing.id as ProjectId)}>
              Open {existing.name}
            </button>
          </div>
        )}

        {answer !== undefined && existing === undefined && (
          <>
            <ul className="kt-groupcard m-0 list-none p-0" data-folder-repos="found" aria-label="This folder">
              <CardRow sign={<FolderSign />} title={home(answer.folder)} quiet="on this computer" first />
              {noRepo && (
                <CardRow
                  sign={<BranchSign />}
                  title="No repository yet"
                  quiet="It can still be a project; you can add a repository later."
                  data-folder-repos="none-found"
                />
              )}
              {shownRepos.map(repo => {
                const elsewhere = repo.project;
                const state = plan?.kind === 'cannot-say-now' ? undefined : rowState(repo, answer.accountsHidden);
                const special =
                  elsewhere !== undefined
                    ? `already in ${elsewhere.name}`
                    : state?.kind === 'hidden' ||
                        state?.kind === 'none' ||
                        state?.kind === 'cannot-say' ||
                        state?.kind === 'read-only'
                      ? rowLine(state)
                      : repo.provider === 'github'
                        ? shownRepos.length === 1
                          ? 'on GitHub, found by itself'
                          : 'on GitHub'
                        : 'not on GitHub';
                return (
                  <CardRow
                    key={repo.path}
                    sign={<BranchSign />}
                    title={repo.remote === undefined ? repo.name : repo.remote.replace(/^[^/]+\//u, '')}
                    quiet={special}
                    data-folder-repo={repo.path}
                    act={
                      elsewhere === undefined ? undefined : (
                        <button
                          type="button"
                          className={QUIET_ACT}
                          onClick={() => onOpenProject(elsewhere.id as ProjectId)}
                        >
                          Open
                        </button>
                      )
                    }
                  />
                );
              })}
              {answer.accountsHidden === 'step-up' && (
                <CardRow
                  sign={<LetterSign letter="?" />}
                  title="Your GitHub accounts"
                  quiet="Unlock this device to see which can reach it."
                  act={
                    <button
                      type="button"
                      className={QUIET_ACT}
                      onClick={() => setTick(t => ({ again: t.again + 1, pressed: true }))}
                    >
                      Unlock
                    </button>
                  }
                />
              )}
              {plan?.kind === 'connect' && (
                <CardRow
                  sign={<LetterSign letter="?" />}
                  title="No connected account can reach it"
                  quiet="Make the project now and connect one next."
                  data-folder-account="connect"
                />
              )}
              {(plan?.kind === 'one' || plan?.kind === 'pick' || plan?.kind === 'cannot-say-now') && (
                <>
                  {who !== undefined ? (
                    <CardRow
                      sign={<LetterSign letter={who.charAt(0).toUpperCase()} />}
                      title={`@${who}`}
                      quiet={pushes ? 'your ferrets push with it' : 'can only read here, ferrets cannot push with it'}
                      data-folder-account={account ?? 'none'}
                      act={
                        plan.kind === 'one' && (
                          <button type="button" className={QUIET_ACT} onClick={() => setChanging(open => !open)}>
                            Change
                          </button>
                        )
                      }
                    />
                  ) : plan.kind === 'cannot-say-now' ? (
                    <CardRow
                      sign={<LetterSign letter="?" />}
                      title="Which account can push here?"
                      quiet="GitHub did not answer."
                      data-folder-account="cannot-say-now"
                      act={
                        <button
                          type="button"
                          className={QUIET_ACT}
                          onClick={() => setTick(t => ({ ...t, again: t.again + 1 }))}
                        >
                          Try again
                        </button>
                      }
                    />
                  ) : (
                    <CardRow
                      sign={<LetterSign letter="?" />}
                      title="Which account?"
                      quiet="No one account can push to all of them."
                      data-folder-account="pick"
                    />
                  )}
                  {(changing || plan.kind === 'pick' || (askingWhich && accountChoices.length > 0)) &&
                    accountChoices.length > 0 && (
                      <li className="px-panel py-2" style={ROW_LINE}>
                        <select
                          className="kt-input min-h-[44px] max-w-xs"
                          aria-label="Account for this project"
                          value={account ?? NONE}
                          onChange={event => setChosen(event.target.value)}
                        >
                          <option value={NONE}>Go on without an account</option>
                          {accountChoices.map(option => (
                            <option key={option.id} value={option.id}>
                              @{option.login}
                            </option>
                          ))}
                        </select>
                      </li>
                    )}
                </>
              )}
            </ul>
            {who !== undefined && (
              <p className="m-0 px-1 text-meta text-muted" data-folder-key="">
                This adds a key to @{who} at GitHub, used by all ferrets of this project.
              </p>
            )}
            {answer.truncated && (
              <p className="m-0 px-1 text-meta text-faint">
                Ferretry did not see the whole folder, so there may be more repositories.
              </p>
            )}
          </>
        )}
      </div>
    </StepPageFrame>
  );
}

const ROW_LINE = { borderTop: 'var(--divider-width, 1px) solid var(--border)' } as const;
/** "Change", "Open", "Try again": plain words in the accent colour, 44 px high to press, no box. */
const QUIET_ACT = 'min-h-[44px] cursor-pointer border-0 bg-transparent px-1 text-ui text-accent disabled:opacity-50';

function CardRow({
  sign,
  title,
  quiet,
  act,
  first,
  ...rest
}: {
  readonly sign: ReactNode;
  readonly title: string;
  readonly quiet: string;
  readonly act?: ReactNode;
  readonly first?: boolean;
  readonly [data: `data-${string}`]: string | undefined;
}) {
  return (
    <li
      className="flex min-h-[52px] items-center gap-3 px-panel py-2"
      style={first === true ? undefined : ROW_LINE}
      {...rest}
    >
      <span className="flex size-5 shrink-0 items-center justify-center text-muted" aria-hidden="true">
        {sign}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="break-words text-ui font-semibold text-fg">{title}</span>
        <span className="text-meta leading-tight text-muted">{quiet}</span>
      </span>
      {act}
    </li>
  );
}

const svgProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
} as const;
function FolderSign() {
  return (
    <svg {...svgProps}>
      <title>Folder</title>
      <path d="M2.5 5.5h5l1.5 2h8.5v8h-15z" strokeLinejoin="round" />
    </svg>
  );
}
function BranchSign() {
  return (
    <svg {...svgProps}>
      <title>Repository</title>
      <circle cx="6" cy="4.5" r="1.8" />
      <circle cx="6" cy="15.5" r="1.8" />
      <circle cx="14" cy="8" r="1.8" />
      <path d="M6 6.3v7.4M14 9.8c0 3-8 1.5-8 4" />
    </svg>
  );
}
function LetterSign({ letter }: { readonly letter: string }) {
  return <span className="text-meta font-semibold">{letter}</span>;
}
