/**
 * "WHAT FERRETS MAY DO WITH THIS ACCOUNT" (W1-10): the account's one switch, drawn as a choose-one list like the agent
 * permissions of the AI browsers it was modelled on (docs/input-requests.md "The account switch"). Use automatically is
 * the lasting choice, so the daemon asks the passkey for it; the other two only narrow and ask nothing.
 *
 * The list shows what the daemon reads (never a guess): while it loads or fails nothing is ticked and nothing can be
 * chosen. A refused or failed change leaves the old choice ticked and says so.
 */
import { ChoiceList } from '@ferretry/app';
import { type ReactNode, useEffect, useState } from 'react';
import type { AccountId, AccountSwitch } from '../../../contract/wire.ts';
import {
  SWITCH_OPTIONS,
  SWITCH_PASSKEY_NOTE,
  SWITCH_SAVED_NOTE,
  switchFailureWords,
} from '../../lib/account-switch.ts';
import { runSwitchApproval } from '../../lib/sign-in-rules.ts';
import { useAccountsPasskeys } from '../../passkeys.ts';
import { type AccountsClient, putAccountSwitch, readAccountSwitches } from './accounts-api.ts';

export interface AccountSwitchPanelProps {
  readonly account: AccountId;
  readonly client: AccountsClient;
}

export function AccountSwitchPanel({ account, client }: AccountSwitchPanelProps): ReactNode {
  const [current, setCurrent] = useState<AccountSwitch | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [paused, setPaused] = useState<string | null>(null);
  const passkeys = useAccountsPasskeys(client);

  useEffect(() => {
    let live = true;
    setLoading(true);
    readAccountSwitches(client)
      .then(view => {
        if (!live) return;
        setCurrent(view.switches[account] ?? 'ask-first');
        setPaused(view.paused?.[account] ?? null);
      })
      .catch((cause: unknown) => {
        if (live) setFailure(switchFailureWords(cause));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, account]);

  const choose = async (id: string): Promise<void> => {
    const next = SWITCH_OPTIONS.find(option => option.id === id)?.id;
    if (next === undefined || saving) return;
    setSaving(true);
    setFailure(null);
    try {
      if (next === 'auto') {
        // Use automatically is the account's rule and its one passkey (W1-12); the daemon builds the rule itself.
        const outcome = await runSwitchApproval({ client, askPasskey: passkeys?.signInRule }, account);
        if (outcome.kind === 'failed') setFailure(outcome.words);
        if (outcome.kind !== 'settled') return;
        const view = await readAccountSwitches(client);
        setCurrent(view.switches[account] ?? 'ask-first');
        setPaused(view.paused?.[account] ?? null);
        return;
      }
      const view = await putAccountSwitch(client, account, next);
      setCurrent(view.switches[account] ?? next);
      setPaused(view.paused?.[account] ?? null);
    } catch (cause) {
      setFailure(switchFailureWords(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="What ferrets may do with this account"
      className="flex min-w-0 flex-col gap-2"
      data-accounts-switch=""
    >
      <h4 className="m-0 text-cell font-medium text-fg">Ferrets</h4>
      <ChoiceList
        disabled={saving || current === null}
        groups={[
          {
            id: 'switch',
            label: 'Ferrets',
            options: SWITCH_OPTIONS.map(({ id, title, value }) => ({ id, title, value })),
          },
        ]}
        label="What ferrets may do with this account"
        mode="one"
        onChange={id => void choose(id)}
        state={loading ? 'loading' : 'ready'}
        value={current}
      />
      <p className="m-0 text-meta text-muted" data-accounts-switch-note="">
        {SWITCH_PASSKEY_NOTE} {SWITCH_SAVED_NOTE}
      </p>
      {paused === null || current !== 'ask-first' ? null : (
        <p className="m-0 text-meta text-muted" data-accounts-switch-paused="" role="status">
          {paused}. Choose Use automatically to turn it back on.
        </p>
      )}
      {failure === null ? null : (
        <p className="m-0 text-meta text-err" data-accounts-switch-failure="" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
