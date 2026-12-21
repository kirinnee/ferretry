/**
 * THE GIT ACCOUNTS ON THE ACCOUNTS LIST (W4-5): a connected GitHub account drawn beside the saved sign-ins as a read-only
 * item. It shows what Git accounts already answers: the token's status and scopes, each project's SSH key (public line and
 * fingerprint) and the signing key. Reconnect, remove, backup and signing are Git accounts' own actions, reached by one link;
 * nothing here changes anything, and no value is drawn because none is on the wire.
 */
import { daemonSettingsHref } from '@ferretry/app';
import type { ReactNode } from 'react';
import type { GitViewAccount } from '../../../contract/git-view.ts';
import {
  daemonOf,
  GIT_ACCOUNTS_PLUGIN,
  GIT_ACCOUNTS_TAB,
  GIT_ARCHIVE_WORDS,
  GIT_SWITCH_DETAIL,
  GIT_SWITCH_WORDS,
  gitLine,
  gitTitle,
  signingWords,
  tokenWords,
} from '../../lib/git-accounts.ts';
import { ChevronRight, Github } from '../../shell.tsx';

/** Git accounts' own screen: the one place its reconnect, remove, backup and signing actions live. */
function manageHref(browser: Window = window): string {
  const daemon = daemonOf(browser.location.pathname);
  return daemon === null ? '#git-accounts' : daemonSettingsHref(daemon, GIT_ACCOUNTS_PLUGIN, GIT_ACCOUNTS_TAB);
}

/** One Git account: a hairline row that opens it, like a saved account's. */
export function GitAccountRow({
  account,
  onOpen,
}: {
  readonly account: GitViewAccount;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <li className="min-w-0" data-accounts-git-row={account.id}>
      <button
        aria-label={`Open ${gitTitle(account)}`}
        className="flex min-h-[52px] w-full min-w-0 items-center gap-2 border-0 bg-transparent py-1 pl-panel pr-3 text-left text-fg"
        onClick={onOpen}
        type="button"
      >
        <span className="inline-flex shrink-0 text-muted" role="img" aria-label="Git account">
          <Github aria-hidden="true" size={16} />
        </span>
        <span className="min-w-0 flex-1 py-1">
          <span className="flex min-w-0 items-center gap-1 break-words text-ui font-medium">
            {gitTitle(account)}
            <span className="kt-badge">Git</span>
            {account.needsReconnect === true ? <span className="kt-badge">Reconnect</span> : null}
          </span>
          <span className="block break-words text-meta text-muted">{gitLine(account)}</span>
        </span>
        <ChevronRight aria-hidden="true" className="shrink-0 text-faint" size={16} />
      </button>
    </li>
  );
}

const SECTION = 'kt-panel p-panel flex min-w-0 flex-col gap-1';

/** The detail of one Git account: token status, project keys, signing key, who may use it, and the way to its actions. */
export function GitAccountDetail({ account }: { readonly account: GitViewAccount }): ReactNode {
  return (
    <div className="flex min-w-0 max-w-[48rem] flex-col gap-3" data-accounts-git-detail={account.id}>
      <header className="flex min-w-0 flex-col gap-1">
        <h3 className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
          <Github aria-hidden="true" size={16} /> {gitTitle(account)} <span className="kt-badge">Git</span>
        </h3>
        <p className="m-0 text-meta text-muted">
          {account.host} · connected {account.connectedAt.slice(0, 10)}
          {account.connectedBy === 'token'
            ? ' with a token you typed'
            : account.connectedBy === 'device'
              ? ' with a code'
              : ''}
        </p>
      </header>
      <section aria-label="Token" className={SECTION} data-accounts-git-token="">
        <h4 className="m-0 text-ui font-medium text-fg">Token</h4>
        <p className="m-0 text-meta text-muted">
          {tokenWords(account)}. It is sealed on this machine and is never shown.
        </p>
      </section>
      <section aria-label="Project keys" className={SECTION} data-accounts-git-keys="">
        <h4 className="m-0 text-ui font-medium text-fg">Project SSH keys</h4>
        {account.projectKeys.length === 0 ? (
          <p className="m-0 text-meta text-muted">No project uses this account yet, so it has made no key.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {account.projectKeys.map(key => (
              <li className="min-w-0 text-meta" data-accounts-git-key={key.projectId} key={key.projectId}>
                <span className="font-medium text-fg">{key.projectName}</span>
                {key.state === 'incomplete' ? <span className="kt-badge ml-1">Being repaired</span> : null}
                <span className="block break-all font-mono text-muted">{key.fingerprint}</span>
                <span className="block break-all font-mono text-faint">{key.publicKey}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Signing key" className={SECTION} data-accounts-git-signing="">
        <h4 className="m-0 text-ui font-medium text-fg">Signing key</h4>
        <p className="m-0 text-meta text-muted">{signingWords(account)}</p>
        {account.signing?.fingerprint === undefined ? null : (
          <span className="block break-all font-mono text-meta text-faint">{account.signing.fingerprint}</span>
        )}
      </section>
      <section aria-label="Who may use it" className={SECTION} data-accounts-git-switch="">
        <h4 className="m-0 text-ui font-medium text-fg">{GIT_SWITCH_WORDS}</h4>
        <p className="m-0 text-meta text-muted">{GIT_SWITCH_DETAIL}</p>
      </section>
      <div className="flex flex-wrap items-center gap-2">
        <a className="kt-btn min-h-[44px]" data-accounts-git-manage="" href={manageHref()}>
          Reconnect, remove or back up
        </a>
        <button
          aria-disabled="true"
          className="kt-btn min-h-[44px] opacity-60"
          data-accounts-git-archive=""
          disabled
          title={GIT_ARCHIVE_WORDS}
          type="button"
        >
          Archive
        </button>
      </div>
      <p className="m-0 text-meta text-faint" data-accounts-git-archive-why="">
        {GIT_ARCHIVE_WORDS}
      </p>
    </div>
  );
}
