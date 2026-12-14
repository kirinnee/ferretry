/**
 * THE GITHUB BODY (wizard step 4, and a setup section later): which connected GitHub account this project uses.
 *
 * The person picks ONE by hand from the accounts connected on this machine, and ONE press ("Use this account") links it to
 * the project: `PUT /v1/projects/:id/accounts`. Nothing is proposed from SSH nicknames and the machine-wide owner map is not
 * touched. A picked account that has no push key yet offers "Set up push and signing"; with no account connected the
 * body shows Git accounts' own connect card.
 *
 * `useGithubSetup` is the state and the one write; `GithubSection` draws it. Nothing here is secret: logins, account ids
 * and a public key fingerprint.
 */
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { ConfirmToSee, Spinner } from '@ferretry/app/ui';
import { Check, KeyRound, TriangleAlert } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { ProjectRepo, ProjectsConnectAccount } from '../../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import {
  type GitAccountRow,
  accountHasKeys,
  setProjectAccounts,
  setUpKeys,
} from '../../create-project/accounts-api.ts';
import { ConnectCard } from '../../create-project/connect-card.tsx';
import type { GitAccountsState } from '../../create-project/use-git-accounts.ts';
import {
  accountsAfter,
  CHECK_LINE,
  chosenAccount,
  hasGithubRepos,
  isChange,
  NO_ACCOUNT_LINE,
  NO_GITHUB_LINE,
  pushLine,
  SKIP_LINE,
} from '../github-model.ts';
import { StepWait, type StepWaitProps } from '../step-wait.tsx';

type Link =
  | { readonly phase: 'idle' }
  | { readonly phase: 'busy' }
  | { readonly phase: 'done' }
  | { readonly phase: 'failed'; readonly message: string };

type KeyState =
  | { readonly phase: 'working' }
  | { readonly phase: 'done'; readonly fingerprint: string }
  | { readonly phase: 'refused'; readonly message: string };

export interface GithubSetupInputs {
  readonly client: ProjectsClient;
  readonly project: { readonly id: string; readonly accounts?: readonly string[] };
  /** What the Repos step found. */
  readonly repos: readonly ProjectRepo[];
  readonly accounts: GitAccountsState;
  readonly onLinked?: (accountIds: readonly string[]) => void;
}

export function useGithubSetup({ client, project, repos, accounts, onLinked }: GithubSetupInputs) {
  const [picked, setPicked] = useState<string | null>(null);
  const [link, setLink] = useState<Link>({ phase: 'idle' });
  const [keys, setKeys] = useState<Readonly<Record<string, KeyState>>>({});

  const chosen = chosenAccount(picked, project.accounts, accounts.accounts ?? []);
  const choose = useCallback((accountId: string): void => {
    setPicked(accountId);
    setLink({ phase: 'idle' });
  }, []);

  const use = useCallback((): void => {
    if (link.phase === 'busy' || chosen === undefined) return;
    setLink({ phase: 'busy' });
    const ids = accountsAfter(chosen.id, repos);
    void setProjectAccounts(client, project.id, ids).then(
      () => {
        setLink({ phase: 'done' });
        onLinked?.(ids);
      },
      (cause: unknown) => setLink({ phase: 'failed', message: reasonOf(cause) }),
    );
  }, [chosen, client, link.phase, onLinked, project.id, repos]);

  const setUpKey = useCallback(
    (accountId: string): void => {
      setKeys(current => ({ ...current, [accountId]: { phase: 'working' } }));
      void setUpKeys(client, accountId).then(
        answer => {
          setKeys(current => ({ ...current, [accountId]: { phase: 'done', fingerprint: answer.fingerprint } }));
          accounts.reload();
        },
        (cause: unknown) =>
          setKeys(current => ({ ...current, [accountId]: { phase: 'refused', message: reasonOf(cause) } })),
      );
    },
    [accounts, client],
  );

  return {
    chosen,
    link,
    keys,
    choose,
    use,
    setUpKey,
    /** An account is picked, the connected accounts were read, and no link is in flight. */
    canUse: accounts.accounts !== null && chosen !== undefined && link.phase !== 'busy',
    /** The pick differs from what the project holds now: the settings Save is for this. */
    changed: isChange(chosen, project.accounts),
    /** The step has nothing to write: no GitHub repos, so Next is just Next. */
    nothingToDo: !hasGithubRepos(repos),
  };
}
type GithubSetup = ReturnType<typeof useGithubSetup>;

export interface GithubSectionProps {
  readonly setup: GithubSetup;
  readonly accounts: GitAccountsState;
  /** Git accounts' connect card, when this machine has it. */
  readonly connectAccount: ProjectsConnectAccount | undefined;
  readonly wait?: Pick<StepWaitProps, 'now' | 'tickMs' | 'gate'>;
}

const optionOf = (account: GitAccountRow): ChoiceListOption => ({
  id: account.id,
  title: `@${account.login}`,
  value: account.name === undefined || account.name === '' ? 'GitHub' : `${account.name} · GitHub`,
  // The app's Content-Security-Policy lets no image in from GitHub's avatar host: the avatar is the login's first letter.
  icon: (
    <span
      aria-hidden="true"
      className="flex size-6 items-center justify-center rounded-full bg-accent-soft text-meta font-semibold uppercase text-accent"
    >
      {account.login.slice(0, 1)}
    </span>
  ),
});

export function GithubSection({ setup, accounts, connectAccount, wait }: GithubSectionProps) {
  const { chosen, link, keys } = setup;
  const [more, setMore] = useState(false);
  const list = accounts.accounts;
  /** The project holds this account now: just linked, or it was already its account and the pick did not change. */
  const linked = link.phase === 'done' || (chosen !== undefined && !setup.changed);

  if (setup.nothingToDo)
    return (
      <p className="m-0 text-ui text-muted" data-github="none">
        {NO_GITHUB_LINE}
      </p>
    );

  const connectCard = (onConnected: (accountId: string) => void) => (
    <ConnectCard provided={connectAccount} connected={list?.length ?? 0} onConnected={onConnected} />
  );
  const connected = (accountId: string): void => {
    accounts.reload();
    setup.choose(accountId);
    setMore(false);
  };

  return (
    <div className="grid min-w-0 gap-md" data-github={list === null ? 'reading' : list.length === 0 ? 'empty' : 'pick'}>
      {accounts.stepUp ? (
        <div data-create-accounts-step-up="">
          <ConfirmToSee
            line="This machine wants your passkey before it shows its GitHub accounts."
            onConfirm={accounts.confirm}
          />
        </div>
      ) : accounts.error !== null ? (
        <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-create-accounts-error="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          Could not read the connected accounts: {accounts.error}
        </p>
      ) : (
        list === null && (
          <div data-github-reading="">
            <StepWait active label="Reading connected accounts…" {...wait} />
          </div>
        )
      )}
      {list !== null && list.length === 0 && (
        <div className="grid gap-xs" data-github-connect="">
          <p className="m-0 text-ui text-muted">{NO_ACCOUNT_LINE}</p>
          {connectCard(connected)}
        </div>
      )}
      {list !== null && list.length > 0 && (
        <div className="grid gap-xs" data-github-accounts="">
          <ChoiceList
            mode="one"
            label="GitHub account for this project"
            groups={[{ id: 'accounts', label: 'Connected accounts', options: list.map(optionOf) }]}
            value={chosen?.id ?? null}
            onChange={setup.choose}
            disabled={link.phase === 'busy'}
          />
          {more ? (
            <div data-github-connect-another="">{connectCard(connected)}</div>
          ) : (
            <div>
              <button type="button" className="kt-btn kt-btn--sm" data-github-more="" onClick={() => setMore(true)}>
                Connect another account
              </button>
            </div>
          )}
        </div>
      )}
      {chosen !== undefined && (
        <div className="grid gap-xs" data-github-picked={chosen.login}>
          {linked && <p className="m-0 text-ui text-fg">{pushLine(chosen.login)}</p>}
          <KeyLine account={chosen} keyState={keys[chosen.id]} onKey={setup.setUpKey} />
        </div>
      )}
      {link.phase === 'done' && (
        <p className="m-0 flex items-start gap-xs text-meta text-ok" role="status" data-github-linked="">
          <Check className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          Account linked to this project.
        </p>
      )}
      {linked ? (
        <p className="m-0 text-meta text-faint" data-github-check-line="">
          {CHECK_LINE}
        </p>
      ) : (
        <p className="m-0 text-meta text-faint" data-github-skip-line="">
          {SKIP_LINE}
        </p>
      )}
    </div>
  );
}

interface KeyLineProps {
  readonly account: GitAccountRow;
  readonly keyState: KeyState | undefined;
  readonly onKey: (accountId: string) => void;
}

/** Whether the picked account has a push key: ready, or the one button that adds it. */
function KeyLine({ account, keyState, onKey }: KeyLineProps) {
  if (keyState?.phase === 'done')
    return (
      <p className="m-0 flex items-center gap-xs text-meta text-ok" role="status" data-github-key="done">
        <Check className="shrink-0" size={14} aria-hidden="true" />
        <span className="shrink-0 whitespace-nowrap">Key added</span>
        <span className="mono min-w-0 break-all text-muted">{keyState.fingerprint}</span>
      </p>
    );
  if (accountHasKeys(account))
    return (
      <p className="m-0 flex items-center gap-xs text-meta text-ok" data-github-key="ready">
        <Check size={14} aria-hidden="true" /> push key ready
      </p>
    );
  return (
    <div className="grid gap-xs" data-github-key="missing">
      <p className="m-0 text-meta text-muted">no push key</p>
      <div>
        <button
          type="button"
          className="kt-btn min-h-control max-w-full"
          disabled={keyState?.phase === 'working'}
          onClick={() => onKey(account.id)}
        >
          {keyState?.phase === 'working' ? <Spinner size={14} wait /> : <KeyRound size={14} aria-hidden="true" />}
          {keyState?.phase === 'working' ? 'Adding the key to GitHub…' : 'Set up push and signing'}
        </button>
      </div>
      {keyState?.phase === 'refused' && (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {keyState.message}
        </p>
      )}
    </div>
  );
}
