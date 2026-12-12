/**
 * THE GITHUB BODY (wizard step 4, and a setup section later): who acts for each GitHub owner the project's repos are under.
 *
 * Git accounts proposes it from the SSH nicknames the repos use ("AtomiCloud → @adelphi-liong · from your `github-atomi`
 * key"), and ONE press, "Use these", writes the owner map and links the accounts to the project. Each owner then reads as
 * ready, needing a push key, needing its account connected (as exactly that login), or waiting for a pick.
 *
 * `useGithubSetup` is the state and the one write; `GithubSection` draws it. Nothing here is secret: logins, owner names,
 * account ids, SSH host names, and a public key fingerprint.
 */
import { ConfirmToSee, SelectBox, Spinner } from '@ferretry/app/ui';
import { Check, KeyRound, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectRepo, ProjectsConnectAccount } from '../../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { setProjectAccounts, setUpKeys } from '../../create-project/accounts-api.ts';
import { ConnectCard } from '../../create-project/connect-card.tsx';
import type { GitAccountsState } from '../../create-project/use-git-accounts.ts';
import {
  canUse,
  checkLine,
  choices,
  fallbackRows,
  linkedAfter,
  NO_GITHUB_LINE,
  type OwnerLine,
  ownerLines,
  proposalRepos,
  shareLine,
  SKIP_LINE,
} from '../github-model.ts';
import {
  type OwnerCheck,
  type OwnerRow,
  ownerKey,
  type ProposalFollow,
  proposeOwners,
  readOwnerMap,
  saveOwnerMap,
} from '../owner-map-api.ts';
import { StepWait, type StepWaitProps } from '../step-wait.tsx';

type Proposal =
  | { readonly phase: 'none' }
  | { readonly phase: 'running'; readonly checks: readonly OwnerCheck[] }
  | { readonly phase: 'done'; readonly rows: readonly OwnerRow[] }
  | { readonly phase: 'failed'; readonly message: string; readonly rows: readonly OwnerRow[] };

type Link =
  | { readonly phase: 'idle' }
  | { readonly phase: 'busy' }
  | { readonly phase: 'done'; readonly held: boolean }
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
  /** Tests' polling. */
  readonly follow?: ProposalFollow;
}

export function useGithubSetup({ client, project, repos, accounts, onLinked, follow }: GithubSetupInputs) {
  // Polling is read when a check starts, never a reason to start another.
  const polling = useRef(follow);
  polling.current = follow;
  const asked = useMemo(() => proposalRepos(repos), [repos]);
  const [proposal, setProposal] = useState<Proposal>(
    asked.length === 0 ? { phase: 'none' } : { phase: 'running', checks: [] },
  );
  const [map, setMap] = useState<Readonly<Record<string, string>>>({});
  const [picks, setPicks] = useState<Readonly<Record<string, string>>>({});
  const [link, setLink] = useState<Link>({ phase: 'idle' });
  const [keys, setKeys] = useState<Readonly<Record<string, KeyState>>>({});

  useEffect(() => {
    if (asked.length === 0) {
      setProposal({ phase: 'none' });
      return undefined;
    }
    const stop = new AbortController();
    setProposal({ phase: 'running', checks: [] });
    void proposeOwners(client, asked, {
      ...polling.current,
      signal: stop.signal,
      onProgress: each => !stop.signal.aborted && setProposal({ phase: 'running', checks: each.checks }),
    }).then(
      done => !stop.signal.aborted && setProposal({ phase: 'done', rows: done.rows }),
      (cause: unknown) =>
        !stop.signal.aborted && setProposal({ phase: 'failed', message: reasonOf(cause), rows: fallbackRows(asked) }),
    );
    return () => stop.abort();
  }, [client, asked]);

  // What the map already says only pre-selects an owner; a map that cannot be read changes nothing here (a save reads it again, and says why).
  useEffect(() => {
    let current = true;
    readOwnerMap(client).then(
      view => current && setMap(view.owners),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client]);

  const rows = proposal.phase === 'done' || proposal.phase === 'failed' ? proposal.rows : [];
  const lines = useMemo(
    () => ownerLines({ rows, accounts: accounts.accounts ?? [], picks, map }),
    [rows, accounts.accounts, picks, map],
  );
  const pick = useCallback(
    (owner: string, accountId: string) => setPicks(current => ({ ...current, [ownerKey(owner)]: accountId })),
    [],
  );

  const use = useCallback((): void => {
    if (link.phase === 'busy') return;
    setLink({ phase: 'busy' });
    const { owners, accounts: ids } = choices(lines);
    void (async () => {
      try {
        const write = await saveOwnerMap(client, owners);
        await setProjectAccounts(client, project.id, linkedAfter(project.accounts, ids));
        setLink({ phase: 'done', held: write === 'held' });
        onLinked?.(ids);
      } catch (cause) {
        setLink({ phase: 'failed', message: reasonOf(cause) });
      }
    })();
  }, [client, lines, link.phase, onLinked, project.accounts, project.id]);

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

  const read = accounts.accounts !== null;
  return {
    proposal,
    lines,
    total: asked.length,
    link,
    keys,
    pick,
    use,
    setUpKey,
    /** Every owner has an account, the connected accounts were read, and no check is still running. */
    canUse: read && proposal.phase !== 'running' && proposal.phase !== 'none' && canUse(lines),
    /** The step has nothing to write: no GitHub repos, so Next is just Next. */
    nothingToDo: proposal.phase === 'none',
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

export function GithubSection({ setup, accounts, connectAccount, wait }: GithubSectionProps) {
  const { proposal, lines, link, keys } = setup;
  const connected = accounts.accounts?.length ?? 0;
  const picking = lines.filter(line => line.state.kind === 'pick');
  const connectedTo = (line: OwnerLine) => (accountId: string) => {
    accounts.reload();
    setup.pick(line.owner, accountId);
  };

  if (proposal.phase === 'none')
    return (
      <p className="m-0 text-ui text-muted" data-github="none">
        {NO_GITHUB_LINE}
      </p>
    );

  return (
    <div className="grid min-w-0 gap-md" data-github={proposal.phase}>
      {proposal.phase === 'running' && (
        <div data-github-checking="">
          <StepWait
            active
            label="Checking who your SSH keys sign in as…"
            detail={
              proposal.checks.length === 0 ? undefined : (
                <span className="grid gap-0.5">
                  {proposal.checks.map(check => (
                    <span key={check.alias}>{checkLine(check)}</span>
                  ))}
                </span>
              )
            }
            {...wait}
          />
        </div>
      )}
      {proposal.phase === 'failed' && (
        <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-github-proposal-failed="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          Could not check who your SSH keys sign in as: {proposal.message}. Pick the accounts below.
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
        accounts.accounts === null && (
          <div data-github-reading="">
            <StepWait active label="Reading connected accounts…" {...wait} />
          </div>
        )
      )}
      {proposal.phase !== 'running' && accounts.accounts !== null && (
        <ul className="m-0 grid list-none gap-sm p-0">
          {lines.map(line => (
            <li
              key={line.key}
              className="grid min-w-0 gap-xs rounded-control bg-surface-2 px-sm py-xs"
              data-github-owner={line.owner}
            >
              <p className="m-0 min-w-0 break-words text-ui text-fg">
                <strong>{line.owner}</strong>
                {line.state.kind === 'ready' || line.state.kind === 'needs-key'
                  ? ` → @${line.state.account.login}`
                  : ''}
                {line.state.kind === 'connect' ? ` → @${line.state.login}` : ''}
              </p>
              <p className="m-0 text-meta text-muted">
                {line.via === 'github.com' ? 'github.com' : `from your ${line.via} key`} ·{' '}
                {shareLine(line.repos, setup.total)}
              </p>
              {line.problem !== undefined && (
                <p className="m-0 text-meta text-warn" data-github-problem="">
                  Couldn&apos;t check: {line.problem}
                </p>
              )}
              <LineState
                line={line}
                accounts={accounts}
                connectAccount={connectAccount}
                keyState={line.state.kind === 'needs-key' ? keys[line.state.account.id] : undefined}
                onKey={setup.setUpKey}
                onPick={id => setup.pick(line.owner, id)}
                onConnected={connectedTo(line)}
                connected={connected}
              />
            </li>
          ))}
        </ul>
      )}
      {picking.length > 0 && accounts.accounts !== null && (
        <div data-github-connect-another="">
          <ConnectCard
            provided={connectAccount}
            connected={connected}
            onConnected={id => {
              accounts.reload();
              const first = picking[0];
              if (first !== undefined) setup.pick(first.owner, id);
            }}
          />
        </div>
      )}
      {link.phase === 'done' && (
        <p className="m-0 flex items-start gap-xs text-meta text-ok" role="status" data-github-linked="">
          <Check className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          {link.held
            ? 'Accounts linked. The owner map change is waiting for the owner to confirm it.'
            : 'Accounts linked to this project.'}
        </p>
      )}
      {link.phase !== 'done' && (
        <p className="m-0 text-meta text-faint" data-github-skip-line="">
          {SKIP_LINE}
        </p>
      )}
    </div>
  );
}

interface LineStateProps {
  readonly line: OwnerLine;
  readonly accounts: GitAccountsState;
  readonly connectAccount: ProjectsConnectAccount | undefined;
  readonly keyState: KeyState | undefined;
  readonly connected: number;
  readonly onKey: (accountId: string) => void;
  readonly onPick: (accountId: string) => void;
  readonly onConnected: (accountId: string) => void;
}

function LineState({
  line,
  accounts,
  connectAccount,
  keyState,
  connected,
  onKey,
  onPick,
  onConnected,
}: LineStateProps) {
  const { state } = line;
  if (state.kind === 'ready')
    return (
      <p className="m-0 flex items-center gap-xs text-meta text-ok" data-github-chip="ready">
        <Check size={14} aria-hidden="true" /> ready
      </p>
    );
  if (state.kind === 'needs-key')
    return (
      <div className="grid gap-xs" data-github-chip="needs-key">
        <p className="m-0 text-meta text-muted">no push key</p>
        {keyState?.phase === 'done' ? (
          <p className="m-0 flex items-center gap-xs text-meta text-ok" role="status">
            <Check className="shrink-0" size={14} aria-hidden="true" />
            <span className="shrink-0 whitespace-nowrap">Key added</span>
            <span className="mono min-w-0 break-all text-muted">{keyState.fingerprint}</span>
          </p>
        ) : (
          <div>
            <button
              type="button"
              className="kt-btn min-h-control max-w-full"
              disabled={keyState?.phase === 'working'}
              onClick={() => onKey(state.account.id)}
            >
              {keyState?.phase === 'working' ? <Spinner size={14} wait /> : <KeyRound size={14} aria-hidden="true" />}
              {keyState?.phase === 'working' ? 'Adding the key to GitHub…' : 'Set up push and signing'}
            </button>
          </div>
        )}
        {keyState?.phase === 'refused' && (
          <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            {keyState.message}
          </p>
        )}
      </div>
    );
  if (state.kind === 'connect')
    return (
      <div className="grid gap-xs" data-github-chip="connect">
        <p className="m-0 text-meta text-muted">not connected</p>
        <ConnectCard
          provided={connectAccount}
          connected={connected}
          expectedLogin={state.login}
          onConnected={onConnected}
        />
      </div>
    );
  return (
    <div className="grid max-w-md gap-xs" data-github-chip="pick">
      <p className="m-0 text-meta text-muted">Who acts for {line.owner}?</p>
      <SelectBox
        label={`Account for ${line.owner}`}
        value=""
        placeholder={accounts.accounts?.length === 0 ? 'No account connected yet' : 'Choose an account'}
        options={(accounts.accounts ?? []).map(account => ({ value: account.id, label: `@${account.login}` }))}
        onChange={onPick}
      />
    </div>
  );
}
