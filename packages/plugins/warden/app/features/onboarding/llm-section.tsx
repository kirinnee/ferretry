/**
 * The LLM Warden's three choices on the first-run page: WHICH ACCOUNT investigates, WHICH MODEL (a small one suggested by name
 * from what this machine has, never the largest), and the DAILY LIMIT beside them. A machine with no account that can run gets
 * no suggestion and one way on: Skip. The page holds the draft; this draws it.
 */

import { SelectBox, type SelectOption } from '@ferretry/app/ui';
import { useId } from 'react';
import type { PickerAccount } from '../../lib/account-picker.ts';
import { parseDailyLimit, suggestSmallModel } from './warden-step-model.ts';

export interface LlmDraft {
  /** The runtime's `wrapper` (what `warden.yaml` names as `agent`), or `null` when none is chosen. */
  readonly agent: string | null;
  /** The model id, or `''` for the runtime's own default. */
  readonly model: string;
  /** The daily limit as typed. */
  readonly limit: string;
}

/** The accounts that can run an investigation now. */
export const usableAccounts = (accounts: readonly PickerAccount[]): readonly PickerAccount[] =>
  accounts.filter(account => account.available);

/** The draft a first look at the accounts gives: the first usable account and its suggested small model. Nothing paid is chosen by this: the card already was. */
export const startingDraft = (accounts: readonly PickerAccount[], dailyUsd: number): LlmDraft => {
  const first = usableAccounts(accounts)[0];
  return {
    agent: first?.wrapper ?? null,
    model: first === undefined ? '' : (suggestSmallModel(first.models) ?? ''),
    limit: String(dailyUsd),
  };
};

/** Moves to another account: its suggested small model comes with it. */
export const withAccount = (draft: LlmDraft, accounts: readonly PickerAccount[], agent: string): LlmDraft => {
  const account = accounts.find(candidate => candidate.wrapper === agent);
  return { ...draft, agent, model: account === undefined ? '' : (suggestSmallModel(account.models) ?? '') };
};

export interface LlmSectionProps {
  /** `'off'`: Runtimes is not running on this machine. */
  readonly accounts: readonly PickerAccount[] | 'off';
  readonly draft: LlmDraft;
  readonly onChange: (next: LlmDraft) => void;
}

export function LlmSection({ accounts, draft, onChange }: LlmSectionProps) {
  const ids = { account: useId(), model: useId(), limit: useId() };
  const usable = accounts === 'off' ? [] : usableAccounts(accounts);
  if (usable.length === 0)
    return (
      <div className="wd-llm" data-warden-llm="none">
        <p className="wd-llm__line" data-tone="warn">
          This machine has no account that can run an investigation yet, so there is nothing to suggest. Press Skip: the
          Warden goes on with rules, and you can add an account later.
        </p>
      </div>
    );
  const account = usable.find(candidate => candidate.wrapper === draft.agent) ?? usable[0];
  const suggested = account === undefined ? undefined : suggestSmallModel(account.models);
  const limit = parseDailyLimit(draft.limit);
  const accountOptions: readonly SelectOption[] = usable.map(candidate => ({
    value: candidate.wrapper,
    label: candidate.who === undefined ? candidate.displayName : `${candidate.displayName} (${candidate.who})`,
  }));
  const modelOptions: readonly SelectOption[] = [
    { value: '', label: 'This account’s own default' },
    ...(account?.models ?? [])
      .filter(model => model.available)
      .map(model => ({
        value: model.id,
        label: `${model.label ?? model.id}${model.id === suggested ? ' (suggested: small)' : ''}`,
      })),
  ];
  return (
    <div className="wd-llm" data-warden-llm="">
      <div className="wd-llm__field">
        <label htmlFor={ids.account}>Account</label>
        <SelectBox
          id={ids.account}
          label="Account"
          value={account?.wrapper ?? ''}
          options={accountOptions}
          onChange={next => onChange(withAccount(draft, usable, next))}
        />
      </div>
      <div className="wd-llm__field">
        <label htmlFor={ids.model}>Model</label>
        <SelectBox
          id={ids.model}
          label="Model"
          value={draft.model}
          options={modelOptions}
          onChange={next => onChange({ ...draft, model: next })}
        />
      </div>
      <label className="wd-llm__field" htmlFor={ids.limit}>
        <span>Daily limit (dollars)</span>
        <input
          id={ids.limit}
          className="kt-input"
          inputMode="decimal"
          value={draft.limit}
          aria-invalid={!limit.ok}
          onChange={event => onChange({ ...draft, limit: event.target.value })}
        />
      </label>
      {limit.ok ? (
        <p className="wd-llm__line">
          Investigations stop for the day at ${limit.usd}.{' '}
          {suggested === undefined ? '' : 'A small model is suggested: it is cheaper and fast enough to find out why.'}{' '}
          You can change all three later in Settings.
        </p>
      ) : (
        <p role="alert" className="wd-llm__line" data-tone="warn">
          {limit.why}
        </p>
      )}
    </div>
  );
}
