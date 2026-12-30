/**
 * OWN ACCOUNTS OF A TOOL THAT SIGNS IN BY ITSELF (Kiro): the rows on the Logins page and the way to add one. The tool's own sign-in card
 * is mounted for the account; which account a ferret spends is chosen at the runtime, and never changes by itself.
 */
import { daemonSettingsHref, PanelSlot, useOptionalRouter } from '@ferretry/app';
import { ActionButton } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { TOOL_LOGIN_RULES, type ToolLoginList, type ToolLoginView } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import {
  accountName,
  addToolAccount,
  editToolAccount,
  removeToolAccount,
  useToolAccounts,
} from '../lib/tool-accounts.ts';
import { Button } from '../ui.ts';
import { Switch } from './login-changes-panels.tsx';

/** The link that opens the add-runtime form on this tool and this account. */
const runtimeOn = (daemon: string, tool: string, id: string): string =>
  `${daemonSettingsHref(daemon, 'runtimes', 'runtimes')}#machines/${encodeURIComponent(daemon)}/runtimes/${encodeURIComponent(`add:${tool}:${id}`)}`;

/** Said where an account is switched off: the ferret that runs holds what it was given at its start. */
const OFF_IS_FOR_STARTS =
  'Off: no ferret starts on it. A ferret that runs now may stay signed in until it starts again.';

function RuntimeLink({ daemon, tool, id }: { readonly daemon: string; readonly tool: string; readonly id: string }) {
  const router = useOptionalRouter();
  const to = runtimeOn(daemon, tool, id);
  return (
    <a
      className="inline-flex min-h-[44px] items-center text-cell font-semibold text-accent underline"
      href={to}
      data-tool-account-runtime={id}
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (router === null) return;
        event.preventDefault();
        router.navigate(to);
      }}
    >
      Use it for a runtime
    </a>
  );
}

/** The tool's own sign-in card, for this one account. */
function SignIn({
  daemon,
  tool,
  id,
  name,
  onSignedIn,
}: {
  readonly daemon: string;
  readonly tool: string;
  readonly id: string;
  readonly name: string;
  readonly onSignedIn: () => void;
}) {
  return (
    <div className="w-full min-w-0" data-tool-account-sign-in={id}>
      <PanelSlot
        daemon={daemon}
        slot="settings"
        include={ref => ref.plugin === tool && ref.id === 'sign-in'}
        props={{ account: id, name, onSignedIn }}
      />
    </div>
  );
}

/** Whose rules apply: said once, above the sign-in, when an account is added. */
function Rules({ tool }: { readonly tool: string }) {
  const rules = Object.entries(TOOL_LOGIN_RULES).find(([key]) => key === tool)?.[1];
  if (rules === undefined) return null;
  return (
    <p className="m-0 text-cell leading-base text-fg" data-tool-account-rules={tool}>
      {rules.words}{' '}
      <a className="text-accent underline" href={rules.link} target="_blank" rel="noreferrer noopener">
        {rules.linkWords}
      </a>
    </p>
  );
}

/** "Add another account" of one tool: a name, the maker's rules, then the tool's own sign-in for it. */
export function AddToolAccount({
  client,
  daemon,
  tool,
}: {
  readonly client: LoginsClient;
  readonly daemon: string;
  readonly tool: string;
}): ReactNode {
  const [state, reload] = useToolAccounts(client);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [made, setMade] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const field = useId();
  const takes = state.kind === 'ready' ? state.list.tools.find(item => item.harness === tool) : undefined;
  if (takes === undefined) return null;
  if (takes.refused !== undefined)
    return (
      <p className="m-0 text-cell leading-base text-muted" data-tool-account-refused={tool}>
        {takes.refused}.
      </p>
    );
  if (!open)
    return (
      <div>
        <Button type="button" variant="secondary" data-tool-account-add={tool} onClick={() => setOpen(true)}>
          Add another {takes.tool} account
        </Button>
      </div>
    );
  return (
    <div className="flex w-full min-w-0 flex-col gap-3 border-t border-border-soft pt-3" data-tool-account-new={tool}>
      <h4 className="m-0 text-ui font-semibold text-fg">
        {made === null ? `Another ${takes.tool} account` : made.name}
      </h4>
      <Rules tool={tool} />
      {made === null ? (
        <>
          <div className="fy-lg-field">
            <label htmlFor={field} className="text-ui font-semibold text-fg">
              Name
            </label>
            <input
              id={field}
              className="kt-input"
              autoComplete="off"
              maxLength={80}
              placeholder="e.g. Work"
              value={name}
              onChange={event => setName(event.target.value)}
              data-tool-account-name=""
            />
            <span className="fy-lg-field__hint text-meta leading-base text-muted">
              You choose it at a runtime by this name.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              variant="primary"
              disabled={name.trim() === ''}
              data-tool-account-create={tool}
              describeError={refusalSentence}
              onAction={async () => {
                const label = name.trim();
                const id = await addToolAccount(client, tool, label);
                setMade({ id, name: label });
                await reload();
              }}
            >
              Add and sign in
            </ActionButton>
            <Button type="button" variant="quiet" onClick={() => setOpen(false)} data-tool-account-cancel="">
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <SignIn
            key={made.id}
            daemon={daemon}
            tool={tool}
            id={made.id}
            name={made.name}
            onSignedIn={() => {
              setSignedIn(true);
              void reload();
            }}
          />
          {signedIn ? <RuntimeLink daemon={daemon} tool={tool} id={made.id} /> : null}
        </>
      )}
    </div>
  );
}

const standing = (account: ToolLoginView): string =>
  account.signedIn === 'yes'
    ? 'Signed in'
    : account.signedIn === 'no'
      ? 'Signed out'
      : `${account.tool} did not say whether it is signed in`;

const uses = (account: ToolLoginView): string =>
  account.usedBy === undefined
    ? ''
    : account.usedBy.length === 0
      ? ' · no runtime uses it yet'
      : ` · used by ${account.usedBy.join(', ')}`;

function AccountRow({
  account,
  client,
  daemon,
  reload,
  wanted,
  onRemoved,
}: {
  readonly account: ToolLoginView;
  readonly client: LoginsClient;
  readonly daemon: string;
  readonly reload: () => Promise<void>;
  readonly wanted: boolean;
  readonly onRemoved: (sentence: string) => void;
}) {
  const [act, setAct] = useState<'sign-in' | 'remove' | null>(wanted && account.signedIn === 'no' ? 'sign-in' : null);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (wanted) row.current?.scrollIntoView({ block: 'nearest' });
  }, [wanted]);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = accountName(account);
  const off = account.disabled !== undefined;
  const flip = async (): Promise<void> => {
    setBusy(true);
    setRefused(null);
    try {
      await editToolAccount(client, account.id, { disabled: !off });
      await reload();
    } catch (error) {
      setRefused(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="kt-panel flex min-w-0 flex-col gap-3 p-panel" data-tool-account={account.id} ref={row}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="block break-words text-row font-semibold text-fg" data-tool-account-label="">
            {name}
          </span>
          <span className="text-cell leading-base text-muted" data-tool-account-state={account.signedIn}>
            {account.tool} · {standing(account)}
            {uses(account)}
          </span>
        </div>
        <span data-tool-account-switch={account.id}>
          <Switch
            on={!off}
            label={`${name}: ${off ? 'off' : 'on'} for new starts`}
            disabled={busy}
            title={undefined}
            onClick={() => void flip()}
          />
        </span>
      </div>
      {off ? (
        <p className="m-0 text-cell leading-base text-muted" data-tool-account-off="">
          {OFF_IS_FOR_STARTS}
        </p>
      ) : account.problem === undefined ? null : (
        <p className="m-0 text-cell leading-base text-warn" data-tool-account-problem="">
          {account.problem}.
        </p>
      )}
      {refused === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-tool-account-refusal="">
          {refused}
        </p>
      )}
      {act === 'sign-in' ? (
        <>
          <SignIn daemon={daemon} tool={account.harness} id={account.id} name={name} onSignedIn={() => void reload()} />
          <div>
            <Button type="button" variant="quiet" onClick={() => setAct(null)} data-tool-account-close="">
              Close
            </Button>
          </div>
        </>
      ) : act === 'remove' ? (
        <div className="flex min-w-0 flex-col gap-2" data-tool-account-removing="">
          <p className="m-0 text-cell leading-base text-fg">
            Remove {name}? Its sign-in on this computer is deleted. The account at {account.tool} stays.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              variant="danger"
              data-tool-account-remove-yes={account.id}
              describeError={refusalSentence}
              onAction={async () => {
                const stays = await removeToolAccount(client, account.id);
                onRemoved(
                  stays
                    ? `${name} is removed, but its folder on this computer could not be deleted.`
                    : `${name} is removed.`,
                );
                await reload();
              }}
            >
              Remove
            </ActionButton>
            <Button type="button" variant="quiet" onClick={() => setAct(null)} data-tool-account-keep="">
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {account.signedIn === 'yes' && !off ? (
            <RuntimeLink daemon={daemon} tool={account.harness} id={account.id} />
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-err"
            aria-label={`Remove ${name}`}
            onClick={() => setAct('remove')}
            data-tool-account-remove={account.id}
          >
            Remove
          </Button>
          {account.signedIn === 'yes' ? null : (
            <Button
              type="button"
              variant="primary"
              aria-label={`Sign in to ${name}`}
              onClick={() => setAct('sign-in')}
              data-tool-account-open-sign-in={account.id}
            >
              Sign in
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** The own accounts on the Logins page, one group for each tool. Nothing is drawn when there is none. */
export function ToolAccounts({
  client,
  daemon,
  read: [state, reload],
  wanted,
}: {
  readonly client: LoginsClient;
  readonly daemon: string;
  readonly read: ReturnType<typeof useToolAccounts>;
  /** The account a link names (a runtime's page): its row comes into view, with the sign-in open when it needs one. */
  readonly wanted?: string;
}) {
  const [removed, setRemoved] = useState<string | null>(null);
  if (state.kind === 'loading') return null;
  if (state.kind === 'failed')
    return (
      <p role="alert" className="m-0 text-cell leading-base text-warn" data-tool-accounts-failed="">
        The accounts of the tools that sign in by themselves could not be read: {state.sentence}
      </p>
    );
  return (
    <>
      {removed === null ? null : (
        <p role="status" className="m-0 text-cell text-fg" data-tool-account-removed="">
          {removed}
        </p>
      )}
      {groupsOf(state.list).map(({ tool, accounts }) => (
        <div key={tool} className="fy-lg-group" data-tool-accounts={tool}>
          <h4 className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{tool} accounts</h4>
          <ul className="fy-lg-cards">
            {accounts.map(account => (
              <li key={account.id} className="min-w-0">
                <AccountRow
                  account={account}
                  client={client}
                  daemon={daemon}
                  reload={reload}
                  wanted={account.id === wanted}
                  onRemoved={setRemoved}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

const groupsOf = (list: ToolLoginList): readonly { tool: string; accounts: readonly ToolLoginView[] }[] =>
  [...new Set(list.toolLogins.map(account => account.tool as string))].map(tool => ({
    tool,
    accounts: list.toolLogins.filter(account => account.tool === tool),
  }));
