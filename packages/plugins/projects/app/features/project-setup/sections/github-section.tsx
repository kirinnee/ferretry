/**
 * THE GITHUB BODY (wizard step 4, and a setup section later): which connected GitHub account this project uses.
 *
 * The person picks ONE by hand from the accounts connected on this machine, and ONE press ("Use this account") links it to
 * the project: `PUT /v1/projects/:id/accounts`. Nothing is proposed from SSH nicknames and no machine-wide file is
 * written. No key is asked for here: Ferretry makes the project its own key when it is linked. With no account connected
 * the body shows Git accounts' own connect card.
 *
 * `useGithubSetup` is the state and the one write; `GithubSection` draws it. Nothing here is secret: logins and account ids.
 */
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { ConfirmToSee, ExternalLink } from '@ferretry/app/ui';
import { Check, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectKeyStatus, ProjectRepo, ProjectsConnectAccount } from '../../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { type GitAccountRow, setProjectAccounts } from '../../create-project/accounts-api.ts';
import { ConnectCard } from '../../create-project/connect-card.tsx';
import type { GitAccountsState } from '../../create-project/use-git-accounts.ts';
import {
  accountsAfter,
  CHECK_LINE,
  chosenAccount,
  hasGithubRepos,
  isChange,
  keyNoticeLine,
  NO_GITHUB_LINE,
  pushLine,
  savedAccount,
  SKIP_LINE,
} from '../github-model.ts';
import { StepWait, type StepWaitProps } from '../step-wait.tsx';

type Link =
  | { readonly phase: 'idle' }
  | { readonly phase: 'busy' }
  /** `accountId`: the account the daemon SAVED (the answer's first), whatever the draft shows by now; `accountIds`: every account it was linked to. */
  | { readonly phase: 'done'; readonly accountId: string; readonly accountIds: readonly string[] }
  | { readonly phase: 'failed'; readonly message: string };

export interface GithubSetupInputs {
  /** Git accounts' own read of whether the project's key record is complete (Projects does not depend on it). */
  readonly keyStatus?: ProjectsConnectAccount['projectKeyStatus'];
  /** Tests' key-status polling. */
  readonly keyFollow?: KeyFollow;
  readonly client: ProjectsClient;
  readonly project: { readonly id: string; readonly accounts?: readonly string[] };
  /** What the Repos step found. */
  readonly repos: readonly ProjectRepo[];
  readonly accounts: GitAccountsState;
  readonly onLinked?: (accountIds: readonly string[]) => void;
}

/** How long the setup screen keeps reading the key status: delays grow from `firstMs` to `maxMs`, and it stops after `budgetMs` of waiting. */
export interface KeyFollow {
  readonly firstMs?: number;
  readonly maxMs?: number;
  readonly budgetMs?: number;
  /** Tests' clock: resolves when a delay has passed. Absent, a real timer waits. */
  readonly wait?: (ms: number) => Promise<void>;
}
const KEY_FOLLOW: Pick<Required<KeyFollow>, 'firstMs' | 'maxMs' | 'budgetMs'> = {
  firstMs: 250,
  maxMs: 5_000,
  budgetMs: 120_000,
};

/** The record's own answer, or "the wait ran out": the key may still finish, and Git accounts says when. */
type ProjectKeyView = ProjectKeyStatus | { readonly phase: 'slow' };

export function useGithubSetup({
  client,
  project,
  repos,
  accounts,
  onLinked,
  keyStatus,
  keyFollow,
}: GithubSetupInputs) {
  const keyPolling = useRef(keyFollow);
  keyPolling.current = keyFollow;
  const [picked, setPicked] = useState<string | null>(null);
  const [link, setLink] = useState<Link>({ phase: 'idle' });
  const [projectKey, setProjectKey] = useState<ProjectKeyView>({ phase: 'waiting' });

  const chosen = chosenAccount(picked, project.accounts, accounts.accounts ?? []);
  // A save in flight is not the draft's to cancel: a pick made meanwhile (a connection finishing) leaves it running.
  const choose = useCallback((accountId: string): void => {
    setPicked(accountId);
    setLink(current => (current.phase === 'busy' ? current : { phase: 'idle' }));
  }, []);

  /** The one write. Resolves true when the daemon saved the link (a caller that goes on afterwards waits for it), false when it refused or there was nothing to do. */
  const use = useCallback((): Promise<boolean> => {
    if (link.phase === 'busy' || chosen === undefined) return Promise.resolve(false);
    setLink({ phase: 'busy' });
    const ids = accountsAfter(chosen.id, repos);
    return setProjectAccounts(client, project.id, ids).then(
      saved => {
        setLink({ phase: 'done', accountId: saved.accounts?.[0] ?? ids[0] ?? chosen.id, accountIds: ids });
        onLinked?.(ids);
        return true;
      },
      (cause: unknown) => {
        setLink({ phase: 'failed', message: reasonOf(cause) });
        return false;
      },
    );
  }, [chosen, client, link.phase, onLinked, project.id, repos]);

  // The link says the account was saved, not that GitHub took the key: the key words wait for the key record.
  const linkedIds = link.phase === 'done' ? link.accountIds : undefined;
  useEffect(() => {
    if (linkedIds === undefined) return undefined;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { firstMs, maxMs, budgetMs, wait } = { ...KEY_FOLLOW, ...keyPolling.current };
    let delay = firstMs;
    let waited = 0;
    const check = async () => {
      try {
        const status: ProjectKeyStatus =
          keyStatus === undefined
            ? { phase: 'failed', message: 'Could not check the project key. Open Git accounts to check its status.' }
            : await keyStatus(project.id, linkedIds);
        if (!current) return;
        setProjectKey(status);
        if (status.phase !== 'waiting') return;
        // Backoff, bounded: a GitHub request can take 15 s and reconcile can queue behind others, so the screen keeps reading
        // until the record is ready or failed, and only then (budget spent) says it is still working.
        if (waited + delay > budgetMs) {
          setProjectKey({ phase: 'slow' });
          return;
        }
        const next = delay;
        waited += next;
        delay = Math.min(delay * 2, maxMs);
        if (wait === undefined) timer = setTimeout(() => void check(), next);
        else void wait(next).then(() => (current ? check() : undefined));
      } catch (cause) {
        if (current) setProjectKey({ phase: 'failed', message: `Could not check the project key: ${reasonOf(cause)}` });
      }
    };
    void check();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [keyStatus, project.id, linkedIds]);

  // What the project holds now: what the last save wrote, else what the registry says. The draft never changes it.
  const saved = savedAccount(link.phase === 'done' ? link.accountId : project.accounts?.[0], accounts.accounts ?? []);
  return {
    chosen,
    saved,
    link,
    projectKey,
    choose,
    use,
    /** An account is picked, the connected accounts were read, and no link is in flight. */
    canUse: accounts.accounts !== null && chosen !== undefined && link.phase !== 'busy',
    /** The pick differs from what the project holds now: the settings Save is for this. */
    changed: isChange(chosen, saved === undefined ? undefined : [saved.id]),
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
  /** Said before the press: linking adds a key to the account. `create` (New project) adds that skipping adds none; `settings` has no "skip". */
  readonly keyNotice?: 'create' | 'settings';
}

export const accountOption = (account: GitAccountRow): ChoiceListOption => ({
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

export function GithubSection({ setup, accounts, connectAccount, wait, keyNotice }: GithubSectionProps) {
  const { chosen, link, saved, projectKey } = setup;
  const [more, setMore] = useState(false);
  const list = accounts.accounts;

  const connectCard = (onConnected: (accountId: string) => void) => (
    <ConnectCard provided={connectAccount} connected={list?.length ?? 0} onConnected={onConnected} />
  );
  // Always offered, even when the list cannot be read (the passkey is wanted first, or the read failed): connecting is its own act.
  const unreadable = list === null && (accounts.stepUp || accounts.error !== null);
  const noticeShown = keyNotice !== undefined && chosen !== undefined && setup.changed && link.phase !== 'done';
  const connected = (accountId: string): void => {
    accounts.reload();
    setup.choose(accountId);
    setMore(false);
  };

  return (
    <div className="grid min-w-0 gap-md" data-github={list === null ? 'reading' : list.length === 0 ? 'empty' : 'pick'}>
      {setup.nothingToDo && list !== null && list.length > 0 && (
        <p className="m-0 text-ui text-muted" data-github-no-repos="">
          {NO_GITHUB_LINE}
        </p>
      )}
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
      {unreadable && (
        <div className="grid gap-xs" data-github-connect="">
          {connectCard(connected)}
        </div>
      )}
      {list !== null && list.length === 0 && (
        <div className="grid gap-xs" data-github-connect="">
          {connectCard(connected)}
        </div>
      )}
      {list !== null && list.length > 0 && (
        <div className="grid gap-xs" data-github-accounts="">
          <ChoiceList
            mode="one"
            label="GitHub account for this project"
            groups={[{ id: 'accounts', label: 'Connected accounts', options: list.map(accountOption) }]}
            value={chosen?.id ?? null}
            onChange={setup.choose}
            disabled={link.phase === 'busy'}
          />
          {more ? (
            <div data-github-connect-another="">{connectCard(connected)}</div>
          ) : (
            <div className="my-3">
              <button type="button" className="kt-btn kt-btn--sm" data-github-more="" onClick={() => setMore(true)}>
                Connect another account
              </button>
            </div>
          )}
        </div>
      )}
      {noticeShown && chosen !== undefined && (
        <p className="m-0 text-meta text-muted" data-github-key-notice="">
          {keyNoticeLine(chosen.login, keyNotice === 'create')}
        </p>
      )}
      {saved !== undefined && (
        <p className="m-0 text-ui text-fg" data-github-saved={saved.login}>
          {pushLine(saved.login)}
        </p>
      )}
      {link.phase === 'done' && (
        <p className="m-0 flex items-start gap-xs text-meta text-ok" role="status" data-github-linked="">
          <Check className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          Account linked to this project.
        </p>
      )}
      {link.phase === 'done' && saved !== undefined && projectKey.phase === 'ready' && (
        <p className="m-0 text-meta text-muted" data-github-key-sentence="">
          Ferretry made a key for this project on @{saved.login}. On SAML-SSO orgs, authorise it once:{' '}
          <ExternalLink href="https://github.com/settings/keys" className="text-accent underline">
            github.com/settings/keys
          </ExternalLink>
          .
        </p>
      )}
      {link.phase === 'done' && projectKey.phase !== 'ready' && (
        <p className="m-0 text-meta text-warn" role="status" data-github-key-status="">
          {projectKey.phase === 'failed'
            ? projectKey.message
            : projectKey.phase === 'slow'
              ? 'The project key is still working — check the account screen.'
              : 'The project key is being made…'}
        </p>
      )}
      {saved !== undefined ? (
        <p className="m-0 text-meta text-faint" data-github-check-line="">
          {CHECK_LINE}
        </p>
      ) : noticeShown ? null : (
        <p className="m-0 text-meta text-faint" data-github-skip-line="">
          {SKIP_LINE}
        </p>
      )}
    </div>
  );
}
