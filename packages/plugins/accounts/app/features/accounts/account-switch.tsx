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
import { ONE_FACTOR_WARNING } from '../../../contract/account-switch.ts';
import type { AccountId, AccountSwitch } from '../../../contract/wire.ts';
import {
  CODES_HERE_AFTER_NOTE,
  CODES_HERE_BEFORE_NOTE,
  CODES_HERE_TITLE,
  CODES_HERE_VALUE,
  SWITCH_OPTIONS,
  SWITCH_PASSKEY_NOTE,
  SWITCH_SAVED_NOTE,
  switchFailureWords,
} from '../../lib/account-switch.ts';
import { runSwitchApproval } from '../../lib/sign-in-rules.ts';
import { useAccountsPasskeys } from '../../passkeys.ts';
import { type AccountsClient, dropAccountCodes, putAccountSwitch, readAccountSwitches } from './accounts-api.ts';

export interface AccountSwitchPanelProps {
  readonly account: AccountId;
  readonly client: AccountsClient;
  /** How many code seeds this account keeps: "codes made here" is offered only beside one. */
  readonly seeds?: number;
  /** SSH keys always require their own per-ferret/server approval, even with an inherited website rule. */
  readonly sshKey?: boolean | undefined;
}

/** The red line on an account card whenever the machine holds both its password and a code seed (W1-19): one factor. */
export function OneFactorLine(): ReactNode {
  return (
    <p className="m-0 text-cell font-medium text-err" data-accounts-one-factor="" role="note">
      {ONE_FACTOR_WARNING}
    </p>
  );
}

export function AccountSwitchPanel({ account, client, seeds = 0, sshKey = false }: AccountSwitchPanelProps): ReactNode {
  const [current, setCurrent] = useState<AccountSwitch | null>(null);
  // Before Use automatically: the choice to carry into its one passkey. After: what the rule in force does.
  const [codes, setCodes] = useState(false);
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
        const value = view.switches[account] ?? 'ask-first';
        setCurrent(sshKey && value === 'auto' ? 'ask-first' : value);
        setCodes(view.codes?.[account] === true);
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
  }, [client, account, sshKey]);

  const choose = async (id: string): Promise<void> => {
    const next = SWITCH_OPTIONS.find(option => option.id === id)?.id;
    if (next === undefined || saving || (sshKey && next === 'auto')) return;
    setSaving(true);
    setFailure(null);
    try {
      if (next === 'auto') {
        // Use automatically is the account's rule and its one passkey (W1-12); the daemon builds the rule itself.
        const outcome = await runSwitchApproval({ client, askPasskey: passkeys?.signInRule }, account, codes);
        if (outcome.kind === 'failed') setFailure(outcome.words);
        if (outcome.kind !== 'settled') return;
        const view = await readAccountSwitches(client);
        setCurrent(view.switches[account] ?? 'ask-first');
        setCodes(view.codes?.[account] === true);
        setPaused(view.paused?.[account] ?? null);
        return;
      }
      const view = await putAccountSwitch(client, account, next);
      setCurrent(view.switches[account] ?? next);
      setCodes(false);
      setPaused(view.paused?.[account] ?? null);
    } catch (cause) {
      setFailure(switchFailureWords(cause));
    } finally {
      setSaving(false);
    }
  };

  const chooseCodes = async (on: boolean): Promise<void> => {
    if (saving) return;
    if (current !== 'auto') {
      setCodes(on);
      return;
    }
    // Only a narrowing is possible while the rule is in force; adding codes back is a new stage with its passkey.
    if (on) return;
    setSaving(true);
    setFailure(null);
    try {
      await dropAccountCodes(client, account);
      setCodes(false);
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
            options: SWITCH_OPTIONS.filter(option => !sshKey || option.id !== 'auto').map(({ id, title, value }) => ({
              id,
              title,
              value,
            })),
          },
        ]}
        label="What ferrets may do with this account"
        mode="one"
        onChange={id => void choose(id)}
        state={loading ? 'loading' : 'ready'}
        value={current}
      />
      {seeds === 0 ? null : (
        <label className="flex min-h-[44px] items-start gap-2 text-cell text-fg" data-accounts-codes-here="">
          <input
            checked={codes}
            className="mt-1"
            data-accounts-codes-here-box=""
            disabled={saving || current === null || (current === 'auto' && !codes)}
            onChange={event => void chooseCodes(event.target.checked)}
            type="checkbox"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">{CODES_HERE_TITLE}</span>
            <span className="text-meta text-muted">{CODES_HERE_VALUE}</span>
            <span className="text-meta text-muted" data-accounts-codes-here-note="">
              {current === 'auto' ? CODES_HERE_AFTER_NOTE : CODES_HERE_BEFORE_NOTE}
            </span>
          </span>
        </label>
      )}
      <p className="m-0 text-meta text-muted" data-accounts-switch-note="">
        {sshKey
          ? 'An SSH key needs your yes for each ferret and server. Never stops existing approvals.'
          : `${SWITCH_PASSKEY_NOTE} ${SWITCH_SAVED_NOTE}`}
      </p>
      {sshKey || paused === null || current !== 'ask-first' ? null : (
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
