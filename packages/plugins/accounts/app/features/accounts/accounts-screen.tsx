import { AccountExportSheet } from './account-export.tsx';
import { SignInWaysPanel } from './sign-in-ways-panel.tsx';
/**
 * SETTINGS › ACCOUNTS: the sign-ins and 2FA keys a machine holds, grouped by the site they sign in at.
 *
 * The screen is a pure drawing of a list the daemon sent: it shows which fields EXIST, never a value, and every change
 * goes out through `ops`, which the live surface wires to person routes only. A damaged store is said to be damaged,
 * never drawn as an empty list.
 */

import {
  type AccountId,
  AccountIdSchema,
  type AccountList,
  type AccountSummary,
  type SignInSummary,
  type TwoFactorStageId,
} from '../../../contract/routes/index.ts';
import { ArrowLeft, Check, ChevronRight, Plus, Star } from '../../shell.tsx';
import { type ReactNode, useId, useState } from 'react';
import {
  accountsBySite,
  accountTitle,
  type DefaultsRead,
  lookAlikeGroups,
  pairsOf,
  signInMethodWords,
} from '../../lib/accounts-screen.ts';
import { type ListFilter, kindLine, visibleList } from '../../lib/account-organise.ts';
import type { AccountsClient as InputClient } from './accounts-api.ts';
import { KindIcon } from './account-kind-icon.tsx';
import { AccountsToolbar } from './accounts-toolbar.tsx';
import { handleFromLabel, parseDomains, passwordLengthProblem } from '../../lib/login-form.ts';
import { daemonOfClient, SettingGroup } from '@ferretry/app';
import { ActionButton, Button, SecretInput, SelectBox, useSecretField } from '@ferretry/app/ui';
import { AccountDetail, type AccountTab } from './account-detail.tsx';
import { type AccountOps, INPUT as FULL_INPUT, Refusal, SelectField, useSubmitAction } from './accounts-parts.tsx';
import { DockerSignInPanel } from './docker-sign-in-panel.tsx';
import { ImportPanel } from './import-panel.tsx';
import { SiteDetail, type SiteTab } from './site-detail.tsx';
import type { RulesBinding } from './use-sign-in-rules.ts';

import type { AccountsHealth, AccountHealth } from '../../../contract/routes/health.ts';
import { HealthBadges, needsHealth } from './account-health.tsx';
import type { GitAccountsView } from '../../../contract/git-view.ts';
import { visibleGitAccounts } from '../../lib/git-accounts.ts';
import { GitAccountDetail, GitAccountRow } from './git-accounts.tsx';

type AccountsView =
  | { readonly kind: 'list' }
  | { readonly kind: 'account'; readonly id: AccountId; readonly tab: AccountTab }
  | { readonly kind: 'site'; readonly id: SignInSummary['id']; readonly tab: SiteTab }
  /** A Git account (W4-5): read-only; its actions are Git accounts' own. */
  | { readonly kind: 'git'; readonly id: string };

export interface AccountsScreenProps {
  /** The Git accounts' public facts, when Git accounts is on and answered (W4-5). */
  readonly git?: GitAccountsView | undefined;
  readonly health?: AccountsHealth | null;
  readonly list: AccountList;
  /** Handles the daemon thinks are one account; empty when it has no such route. */
  readonly lookAlike: readonly (readonly AccountId[])[];
  readonly defaults: DefaultsRead;
  readonly ops: AccountOps;
  readonly busy: boolean;
  readonly error: string | null;
  readonly client: InputClient;
  readonly addKey: ((stage: TwoFactorStageId, words: string) => Promise<boolean>) | undefined;
  /** Whether this machine has 2FA keys at all; without it the 2FA keys tab is not offered. */
  readonly withKeys: boolean;
  /** A seed was just saved by the shared panel: read the list again. */
  readonly onRefresh: () => void;
  /** Called when the person moves between views, so a refusal from the last one stops showing. */
  readonly onNavigate?: () => void;
  /** Standing sign-in rules, when this machine reports them. */
  readonly rules?: RulesBinding | undefined;
  readonly initialView?: AccountsView;
}

export function AccountsScreen(props: AccountsScreenProps): ReactNode {
  const { list, ops, busy, error, onNavigate } = props;
  const [view, setView] = useState<AccountsView>(props.initialView ?? { kind: 'list' });
  const go = (next: AccountsView): void => {
    onNavigate?.();
    setView(next);
  };
  const back = (): void => go({ kind: 'list' });

  const account = view.kind === 'account' ? list.accounts.find(each => each.id === view.id) : undefined;
  const signIn = view.kind === 'site' ? list.signIns.find(each => each.id === view.id) : undefined;
  const siteAccount = signIn === undefined ? undefined : list.accounts.find(each => each.id === signIn.account);

  const gitAccount = view.kind === 'git' ? props.git?.accounts.find(each => each.id === view.id) : undefined;
  if (view.kind === 'git' && gitAccount !== undefined)
    return (
      <Frame back={back} backLabel="All accounts">
        <GitAccountDetail account={gitAccount} />
      </Frame>
    );
  if (view.kind === 'account' && account !== undefined) {
    return (
      <Frame back={back} backLabel="All accounts">
        <AccountDetail
          account={account}
          health={props.health}
          accounts={list.accounts}
          addKey={props.addKey}
          withKeys={props.withKeys}
          busy={busy}
          client={props.client}
          error={error}
          onClosed={back}
          onOpenSite={each => go({ kind: 'site', id: each.id, tab: 'method' })}
          onSaved={props.onRefresh}
          onTab={tab => go({ kind: 'account', id: account.id, tab })}
          ops={ops}
          rules={props.rules}
          signIns={list.signIns.filter(each => each.account === account.id)}
          tab={view.tab}
        />
      </Frame>
    );
  }
  if (view.kind === 'site' && signIn !== undefined && siteAccount !== undefined) {
    return (
      <Frame
        back={() => go({ kind: 'account', id: siteAccount.id, tab: 'sites' })}
        backLabel={accountTitle(siteAccount)}
      >
        <SiteDetail
          account={siteAccount}
          accounts={list.accounts}
          busy={busy}
          daemon={daemonOfClient(props.client)}
          onAnswered={props.onRefresh}
          defaults={props.defaults}
          error={error}
          onClosed={() => go({ kind: 'account', id: siteAccount.id, tab: 'sites' })}
          onTab={tab => go({ kind: 'site', id: signIn.id, tab })}
          ops={ops}
          rules={props.rules}
          signIn={signIn}
          tab={view.tab}
        />
      </Frame>
    );
  }
  return <ListView {...props} onOpen={go} />;
}

function Frame({
  back,
  backLabel,
  children,
}: {
  readonly back: () => void;
  readonly backLabel: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-accounts-screen="">
      <div>
        <button className="kt-btn min-h-[44px]" data-accounts-back="" onClick={back} type="button">
          <ArrowLeft aria-hidden="true" size={14} /> {backLabel}
        </button>
      </div>
      {children}
    </div>
  );
}

// ── The list ─────────────────────────────────────────────────────────────────────────────────────────

function ListView({
  client,
  list,
  git,
  lookAlike,
  health,
  ops,
  busy,
  error,
  onRefresh,
  onOpen,
}: AccountsScreenProps & { readonly onOpen: (view: AccountsView) => void }): ReactNode {
  const [filter, setFilter] = useState<ListFilter>({ view: 'all', query: '' });
  const [healthOnly, setHealthOnly] = useState(false);
  const shown = visibleList(list, filter);
  // The health filter only applies once THIS revision has a result: while health is pending or unavailable the whole
  // (toolbar-filtered) list shows.
  const filtering = healthOnly && health != null;
  const visible = filtering
    ? {
        ...shown,
        accounts: shown.accounts.filter(each => needsHealth(health, each.id)),
        signIns: shown.signIns.filter(each => needsHealth(health, each.account)),
      }
    : shown;
  const { groups, unplaced } = accountsBySite(visible);
  const gitShown = filtering ? [] : visibleGitAccounts(git, filter);
  const gitHeld = git?.accounts.length ?? 0;
  const similar = lookAlikeGroups(lookAlike, visibleList(list, { view: 'all', query: '' }));
  const damaged = list.health === 'damaged';
  const narrowed = filter.view !== 'all' || filter.tag !== undefined || filter.query.trim() !== '';

  return (
    <div className="flex min-w-0 max-w-[48rem] flex-col gap-3" data-accounts-screen="">
      <div className="flex flex-wrap items-center gap-2">
        <button
          aria-pressed={healthOnly}
          className="kt-btn min-h-[44px]"
          data-accounts-health-filter=""
          onClick={() => setHealthOnly(value => !value)}
          type="button"
        >
          Health
        </button>
        {health === undefined ? (
          <span className="text-meta text-muted" role="status">
            Checking health…
          </span>
        ) : health === null ? (
          <span className="text-meta text-muted">Health could not be checked.</span>
        ) : (
          <span className="text-meta text-muted">{filtering ? 'Accounts needing attention' : 'All accounts'}</span>
        )}
      </div>
      {filtering && visible.accounts.length === 0 ? (
        <p className="m-0 text-meta text-muted" role="status">
          No health flags in the checked accounts.
        </p>
      ) : null}
      {damaged ? (
        <p className="m-0 text-ui text-err" data-accounts-damaged="" role="alert">
          {list.diagnosis ?? 'The account store could not be read cleanly.'} What is listed here may not be everything
          saved.
        </p>
      ) : null}
      {similar.map(group => (
        <LookAlikeBanner key={group.map(each => each.id).join('|')} accounts={group} busy={busy} ops={ops} />
      ))}
      {list.accounts.length === 0 || damaged ? null : <AccountExportSheet accounts={list.accounts} client={client} />}
      {list.accounts.length === 0 && gitHeld === 0 ? null : (
        <AccountsToolbar filter={filter} list={list} onChange={setFilter} />
      )}
      {list.accounts.length === 0 && gitHeld === 0 && !damaged ? (
        <p className="m-0 text-ui text-faint" data-accounts-empty="">
          No accounts saved on this machine yet.
        </p>
      ) : null}
      {(list.accounts.length > 0 || gitHeld > 0) && shown.accounts.length === 0 && gitShown.length === 0 && narrowed ? (
        <p className="m-0 text-ui text-faint" data-accounts-none-match="">
          {filter.view === 'archived' ? 'Nothing is archived.' : 'No account matches.'}
        </p>
      ) : null}
      {groups.map(group => (
        <div key={group.key} data-accounts-site-group={group.key}>
          <SettingGroup label={group.key}>
            {group.rows.map(({ signIn, account }) => (
              <AccountRow
                key={signIn.id}
                account={account}
                health={health?.accounts[account.id]}
                method={signInMethodWords(signIn)}
                onOpen={onOpen}
              />
            ))}
          </SettingGroup>
        </div>
      ))}
      {gitShown.length === 0 ? null : (
        <div data-accounts-git-group="">
          <SettingGroup label="Git accounts">
            {gitShown.map(each => (
              <GitAccountRow key={each.id} account={each} onOpen={() => onOpen({ kind: 'git', id: each.id })} />
            ))}
          </SettingGroup>
        </div>
      )}
      {unplaced.length === 0 ? null : (
        <div data-accounts-unplaced="">
          <SettingGroup label="No site yet">
            {unplaced.map(account => (
              <AccountRow
                key={account.id}
                account={account}
                health={health?.accounts[account.id]}
                method={undefined}
                onOpen={onOpen}
              />
            ))}
          </SettingGroup>
        </div>
      )}
      <Refusal error={error} />
      <AddAccountForm accounts={list.accounts} busy={busy} ops={ops} onOpen={onOpen} />
      <DockerSignInPanel client={client} />
      <ImportPanel client={client} onSaved={onRefresh} />
      <SignInWaysPanel client={client} />
    </div>
  );
}

/** One saved account: a hairline row that opens it, its chevron beside the words, not at the far edge of the panel. */
function AccountRow({
  health,
  account,
  method,
  onOpen,
}: {
  readonly account: AccountSummary;
  readonly health: AccountHealth | undefined;
  readonly method: string | undefined;
  readonly onOpen: (view: AccountsView) => void;
}): ReactNode {
  return (
    <li className="min-w-0" data-accounts-row={account.id}>
      <button
        aria-label={`Open ${accountTitle(account)}`}
        className="flex min-h-[52px] w-full min-w-0 items-center gap-2 border-0 bg-transparent py-1 pl-panel pr-3 text-left text-fg"
        onClick={() => onOpen({ kind: 'account', id: account.id, tab: 'details' })}
        type="button"
      >
        <span className="min-w-0 flex-1">
          <AccountLine account={account} method={method} />
          <HealthBadges health={health} />
        </span>
        <ChevronRight aria-hidden="true" className="shrink-0 text-faint" size={16} />
      </button>
    </li>
  );
}

function AccountLine({
  account,
  method,
}: {
  readonly account: AccountSummary;
  readonly method: string | undefined;
}): ReactNode {
  return (
    <>
      <KindIcon kind={account.kind} />
      <span className="min-w-0 flex-1 py-1">
        <span className="flex min-w-0 items-center gap-1 break-words text-ui font-medium">
          {accountTitle(account)}
          {account.favourite === true ? (
            <span
              aria-label="Favourite"
              className="inline-flex shrink-0 text-warn [&_svg]:fill-current"
              data-accounts-star=""
              role="img"
            >
              <Star aria-hidden="true" size={12} />
            </span>
          ) : null}
          {account.archived === true ? <span className="kt-badge">Archived</span> : null}
        </span>
        <span className="block break-words text-meta text-muted">
          {[method, ...kindLine(account)].filter(part => part !== undefined && part !== '').join(' · ')}
        </span>
        {(account.tags ?? []).length === 0 ? null : (
          <span className="mt-0.5 flex min-w-0 flex-wrap gap-1" data-accounts-row-tags="">
            {(account.tags ?? []).map(tag => (
              <span className="kt-badge" key={tag}>
                {tag}
              </span>
            ))}
          </span>
        )}
      </span>
    </>
  );
}

// ── Look-alikes ──────────────────────────────────────────────────────────────────────────────────────

/** A field in this tab's forms: one text input never runs the width of a wide panel. */
const INPUT = `${FULL_INPUT} max-w-[28rem]`;

function LookAlikeBanner({
  accounts,
  ops,
  busy,
}: {
  readonly accounts: readonly AccountSummary[];
  readonly ops: AccountOps;
  readonly busy: boolean;
}): ReactNode {
  const [merging, setMerging] = useState(false);
  const [keep, setKeep] = useState<AccountId>(accounts[0]?.id ?? '');
  const names = accounts.map(each => each.label).join(', ');

  const merge = async (): Promise<void> => {
    for (const other of accounts.filter(each => each.id !== keep)) {
      if (!(await ops.merge(keep, other.id))) return;
    }
  };
  const apart = async (): Promise<void> => {
    for (const [one, other] of pairsOf(accounts)) {
      if (!(await ops.apart(one.id, other.id))) return;
    }
  };

  return (
    <section
      aria-label="These may be one account"
      className="flex min-w-0 flex-col gap-2 rounded-panel border border-warn bg-warn-bg p-panel"
      data-accounts-lookalike=""
    >
      <p className="m-0 min-w-0 break-words text-ui text-fg">
        <strong>These may be one account:</strong> {names}. They share a username and a password.
      </p>
      {merging ? (
        <div className="flex min-w-0 flex-col gap-2">
          <SelectField className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" label="Keep which one">
            {id => (
              <SelectBox
                id={id}
                className={INPUT}
                disabled={busy}
                label="Keep which one"
                onChange={setKeep}
                options={accounts.map(each => ({ value: each.id, label: accountTitle(each) }))}
                value={keep}
              />
            )}
          </SelectField>
          <p className="m-0 text-meta text-muted">The others' sites and 2FA keys move onto it, and they are removed.</p>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              busyLabel="Merging…"
              className="min-h-[44px]"
              data-accounts-merge-confirm=""
              disabled={busy}
              icon={<Check aria-hidden="true" size={14} />}
              onAction={merge}
              variant="primary"
            >
              Merge into one
            </ActionButton>
            <button className="kt-btn min-h-[44px]" onClick={() => setMerging(false)} type="button">
              Not now
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            className="kt-btn min-h-[44px]"
            data-accounts-merge=""
            data-variant="primary"
            disabled={busy}
            onClick={() => setMerging(true)}
            type="button"
          >
            Merge
          </button>
          <ActionButton
            busyLabel="Saving…"
            className="min-h-[44px]"
            data-accounts-apart=""
            disabled={busy}
            onAction={apart}
          >
            Keep apart
          </ActionButton>
        </div>
      )}
    </section>
  );
}

// ── Add ──────────────────────────────────────────────────────────────────────────────────────────────

function AddAccountForm({
  accounts,
  ops,
  busy,
  onOpen,
}: {
  readonly accounts: readonly AccountSummary[];
  readonly ops: AccountOps;
  readonly busy: boolean;
  readonly onOpen: (view: AccountsView) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [handle, setHandle] = useState('');
  const [handleEdited, setHandleEdited] = useState(false);
  const [username, setUsername] = useState('');
  // The password lives only in the field's own value (read on Save); state knows how long it is, never what it says.
  const password = useSecretField();
  const passwordId = useId();
  const [site, setSite] = useState('');

  const id = AccountIdSchema.safeParse(handle.trim());
  const taken = id.success && accounts.some(each => each.id === id.data);
  const domains = parseDomains(site);
  const siteProblem =
    site.trim() !== '' && domains.length === 0 ? 'That is not a web host, like app.vercel.com.' : undefined;
  const problem = passwordLengthProblem(password.length) ?? siteProblem;
  const ready = label.trim() !== '' && id.success && !taken && password.filled && problem === undefined;

  const submit = async (): Promise<void> => {
    if (!ready || !id.success || busy) return;
    const made = await ops.putAccount(id.data, {
      label: label.trim(),
      ...(username.trim() === '' ? {} : { username: username.trim() }),
      password: password.read(),
    });
    password.clear();
    if (!made) return;
    if (domains.length > 0) await ops.addSignIn(id.data, { place: { kind: 'site', domains: [...domains], match: [] } });
    setOpen(false);
    onOpen({ kind: 'account', id: id.data, tab: 'details' });
  };
  const saving = useSubmitAction(submit);

  if (!open)
    return (
      <div className="mt-2">
        <button className="kt-btn min-h-[44px]" data-accounts-add-open="" onClick={() => setOpen(true)} type="button">
          <Plus aria-hidden="true" size={14} /> Add an account
        </button>
      </div>
    );

  return (
    <form
      aria-label="Add an account"
      className="flex min-w-0 flex-col gap-3 border-t border-border pt-4"
      data-accounts-add=""
      onSubmit={saving.onSubmit}
    >
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        Name
        <input
          autoComplete="off"
          className={INPUT}
          data-accounts-new-label=""
          disabled={busy}
          onChange={event => {
            setLabel(event.target.value);
            if (!handleEdited) setHandle(handleFromLabel(event.target.value));
          }}
          placeholder="GitHub (sam-oss)"
          value={label}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        Name in the terminal
        <input
          autoCapitalize="characters"
          autoComplete="off"
          className={`${INPUT} mono`}
          data-accounts-new-handle=""
          disabled={busy}
          onChange={event => {
            setHandleEdited(true);
            setHandle(event.target.value.toUpperCase());
          }}
          spellCheck={false}
          value={handle}
        />
      </label>
      {handle !== '' && !id.success ? (
        <p className="m-0 text-meta text-err" role="alert">
          A name in the terminal is capital letters, digits and underscores, starting with a letter.
        </p>
      ) : null}
      {taken ? (
        <p className="m-0 text-meta text-err" role="alert">
          Another account already has that name in the terminal.
        </p>
      ) : null}
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        Username
        <input
          autoCapitalize="off"
          autoComplete="off"
          className={INPUT}
          data-accounts-new-username=""
          disabled={busy}
          onChange={event => setUsername(event.target.value)}
          spellCheck={false}
          value={username}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={passwordId}>
        Password
        <SecretInput className={INPUT} data-accounts-new-password="" disabled={busy} field={password} id={passwordId} />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        Signs in at (optional)
        <input
          autoCapitalize="off"
          autoComplete="off"
          className={INPUT}
          data-accounts-new-site=""
          disabled={busy}
          onChange={event => setSite(event.target.value)}
          placeholder="github.com"
          spellCheck={false}
          value={site}
        />
      </label>
      {problem === undefined ? null : (
        <p className="m-0 text-meta text-err" role="alert">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          busy={saving.spinner}
          busyLabel="Saving…"
          className="min-h-[44px]"
          data-accounts-new-save=""
          disabled={busy || !ready || saving.pending}
          icon={<Check aria-hidden="true" size={14} />}
          type="submit"
          variant="primary"
        >
          Save account
        </Button>
        <button className="kt-btn min-h-[44px]" onClick={() => setOpen(false)} type="button">
          Cancel
        </button>
      </div>
    </form>
  );
}
