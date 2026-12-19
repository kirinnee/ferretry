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
  CODES_HERE_NEEDS_AUTO,
  CODES_HERE_PASSKEY_NOTE,
  CODES_HERE_TITLE,
  CODES_HERE_VALUE,
  SWITCH_OPTIONS,
  SWITCH_PASSKEY_NOTE,
  SWITCH_SAVED_NOTE,
  switchFailureWords,
} from '../../lib/account-switch.ts';
import { type AccountsClient, putAccountCodesHere, putAccountSwitch, readAccountSwitches } from './accounts-api.ts';

export interface AccountSwitchPanelProps {
  readonly account: AccountId;
  readonly client: AccountsClient;
  /** How many code seeds this account keeps: the "codes made here" pin is offered only beside one. */
  readonly seeds?: number;
}

/** The red line on an account card whenever the machine holds both its password and a code seed (W1-19): one factor. */
export function OneFactorLine(): ReactNode {
  return (
    <p className="m-0 text-cell font-medium text-err" data-accounts-one-factor="" role="note">
      {ONE_FACTOR_WARNING}
    </p>
  );
}

export function AccountSwitchPanel({ account, client, seeds = 0 }: AccountSwitchPanelProps): ReactNode {
  const [current, setCurrent] = useState<AccountSwitch | null>(null);
  const [codesHere, setCodesHere] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    readAccountSwitches(client)
      .then(view => {
        if (!live) return;
        setCurrent(view.switches[account] ?? 'ask-first');
        setCodesHere(view.codesHere[account] === true);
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
      const view = await putAccountSwitch(client, account, next);
      setCurrent(view.switches[account] ?? next);
      setCodesHere(view.codesHere[account] === true);
    } catch (cause) {
      setFailure(switchFailureWords(cause));
    } finally {
      setSaving(false);
    }
  };

  const chooseCodes = async (on: boolean): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      const view = await putAccountCodesHere(client, account, on);
      setCodesHere(view.codesHere[account] === true);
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
      {seeds === 0 ? null : (
        <label className="flex min-h-[44px] items-start gap-2 text-cell text-fg" data-accounts-codes-here="">
          <input
            checked={codesHere}
            className="mt-1"
            data-accounts-codes-here-box=""
            disabled={saving || current !== 'auto'}
            onChange={event => void chooseCodes(event.target.checked)}
            type="checkbox"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">{CODES_HERE_TITLE}</span>
            <span className="text-meta text-muted">{CODES_HERE_VALUE}</span>
            <span className="text-meta text-muted" data-accounts-codes-here-note="">
              {current === 'auto' ? CODES_HERE_PASSKEY_NOTE : CODES_HERE_NEEDS_AUTO}
            </span>
          </span>
        </label>
      )}
      <p className="m-0 text-meta text-muted" data-accounts-switch-note="">
        {SWITCH_PASSKEY_NOTE} {SWITCH_SAVED_NOTE}
      </p>
      {failure === null ? null : (
        <p className="m-0 text-meta text-err" data-accounts-switch-failure="" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
