/**
 * One connected account: a letter avatar, the login, which keys Ferretry made for projects on it, and Remove (asked twice,
 * because it deletes those keys on GitHub). The avatar is the login's first letter: the app's Content-Security-Policy
 * lets no image in from GitHub's avatar host, and this screen does not widen it.
 */
import { ExternalLink } from '@ferretry/app/ui';
import { useState } from 'react';
import {
  GITHUB_TOKENS_URL,
  KEY_NO_END_WORDS,
  KEY_RENEWS_WORDS,
  SIGN_IN_REJECTED_WORDS,
  TOKEN_REJECTED_WORDS,
  type GitAccount,
  type GitProjectKeysAnswer,
} from '../../../contract/index.ts';
import type { GitAccountsClient } from '../../shell.tsx';
import { TokenForm } from '../connect/token-form.tsx';
import { BackupControls } from './backup-controls.tsx';
import { ProjectKeyNotes } from './project-key-notes.tsx';
import { SigningControls } from './signing-controls.tsx';

export interface AccountRowProps {
  readonly account: GitAccount;
  readonly busy: boolean;
  readonly onRemove: (account: GitAccount) => void;
  readonly client: GitAccountsClient;
  readonly onChanged: () => void;
  /** What the daemon holds for projects (all accounts; the row picks its own). */
  readonly projectKeys: GitProjectKeysAnswer;
}

function Chip({ on, label }: { readonly on: boolean; readonly label: string }) {
  return (
    <span
      className={`rounded-control px-2 py-0.5 text-meta font-medium ${on ? 'bg-ok-bg text-ok' : 'bg-surface-3 text-muted'}`}
      data-key-chip={label}
      data-on={on ? 'yes' : 'no'}
    >
      {on ? '✓' : '–'} {label}: {on ? 'registered' : 'none'}
    </span>
  );
}

export function AccountRow({ account, busy, onRemove, client, onChanged, projectKeys }: AccountRowProps) {
  const [asking, setAsking] = useState(false);
  const [addingToken, setAddingToken] = useState(false);
  const byToken = account.connectedBy === 'token';
  const made = projectKeys.keys.filter(key => key.accountId === account.id);
  const waiting = projectKeys.pending.filter(entry => entry.accountId === account.id);
  const problems = projectKeys.problems.filter(problem => problem.accountId === account.id);
  return (
    <li className="flex flex-col gap-2 py-3" data-account={account.id}>
      <div className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-ui font-semibold uppercase text-accent"
        >
          {account.login.slice(0, 1)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 break-all text-ui font-semibold text-fg">@{account.login}</p>
          <p className="m-0 break-words text-meta text-faint">
            <span className="whitespace-nowrap">
              {account.name === undefined || account.name === '' ? 'GitHub' : `${account.name} · GitHub`}
            </span>{' '}
            <span className="whitespace-nowrap">· connected {account.createdAt.slice(0, 10)}</span>{' '}
            <span className="whitespace-nowrap" data-connected-by={account.connectedBy ?? 'device'}>
              · {byToken ? 'by token' : 'by sign-in'}
            </span>
          </p>
          {/* Said only where it is known, and never beside a refusal. */}
          {account.keyEnds !== undefined && account.needsReconnect !== true ? (
            <p className="m-0 break-words text-meta text-faint" data-key-ends={account.keyEnds}>
              {account.keyEnds === 'renews' ? KEY_RENEWS_WORDS : KEY_NO_END_WORDS}
            </p>
          ) : null}
        </div>
        {/* Kept in place (invisible) while the question is open, so the row does not reflow. */}
        <button
          type="button"
          className={`kt-btn min-h-[44px] ${asking ? 'invisible' : ''}`}
          data-variant="danger"
          disabled={busy || asking}
          tabIndex={asking ? -1 : 0}
          aria-hidden={asking ? 'true' : undefined}
          {...(asking ? {} : { 'aria-label': `Remove @${account.login}` })}
          onClick={() => setAsking(true)}
        >
          Remove
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <span
          className={`rounded-control px-2 py-0.5 text-meta font-medium ${made.length > 0 ? 'bg-ok-bg text-ok' : 'bg-surface-3 text-muted'}`}
          data-project-keys={String(made.length)}
        >
          {made.length > 0 ? '✓' : '–'} Project keys: {made.length === 0 ? 'none yet' : String(made.length)}
        </span>
        <Chip on={account.keys.signing !== undefined} label="GPG signing key" />
      </div>
      {account.needsReconnect === true ? (
        <div className="flex flex-col gap-2" data-testid="git-needs-reconnect">
          <p role="alert" className="m-0 text-cell text-warn">
            {byToken ? TOKEN_REJECTED_WORDS : SIGN_IN_REJECTED_WORDS}
          </p>
          {byToken && !addingToken ? (
            <div>
              <button type="button" className="kt-btn min-h-[44px]" onClick={() => setAddingToken(true)}>
                Add a new token
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {addingToken ? (
        <TokenForm
          client={client}
          replace
          expectedLogin={account.login}
          onConnected={() => {
            setAddingToken(false);
            onChanged();
          }}
          onClose={() => setAddingToken(false)}
        />
      ) : null}
      <ProjectKeyNotes made={made} waiting={waiting} problems={problems} login={account.login} />
      <SigningControls account={account} client={client} onChanged={onChanged} />
      <BackupControls account={account} client={client} onChanged={onChanged} />
      {asking ? (
        <section className="flex flex-col gap-2 rounded-panel bg-warn-bg p-4" aria-label={`Remove @${account.login}?`}>
          <p className="m-0 text-cell leading-base text-muted">
            This deletes the keys Ferretry registered on @{account.login} at GitHub, then forgets its token on this
            machine.{' '}
            {byToken ? (
              <>
                GitHub keeps the token itself: delete it at{' '}
                <ExternalLink href={GITHUB_TOKENS_URL} className="text-accent underline">
                  github.com/settings/tokens
                </ExternalLink>{' '}
                too.
              </>
            ) : (
              'To fully revoke the app, open github.com/settings/applications afterwards. That signs Ferretry out on EVERY computer you use with this GitHub account, not only this one.'
            )}{' '}
            A backup repository on GitHub is left as it is.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="kt-btn min-h-[44px]"
              data-variant="danger"
              disabled={busy}
              onClick={() => {
                setAsking(false);
                onRemove(account);
              }}
            >
              Remove @{account.login}
            </button>
            <button type="button" className="kt-btn min-h-[44px]" onClick={() => setAsking(false)}>
              Keep it
            </button>
          </div>
        </section>
      ) : null}
    </li>
  );
}
