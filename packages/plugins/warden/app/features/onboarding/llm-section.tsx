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

/** The draft's `agent` when no account is named: the investigation uses the machine's own default login. */
export const MACHINE_DEFAULT = '';

/** The accounts that can run an investigation now. */
export const usableAccounts = (accounts: readonly PickerAccount[]): readonly PickerAccount[] =>
  accounts.filter(account => account.available);

/**
 * The draft a first look gives. A machine that already has a list of accounts begins from the FIRST one and ITS model (a model it
 * does not name is the account's own default): the page never swaps what stands. Only an empty list gets a suggestion: the first
 * usable account and its small model. Nothing paid is chosen by this: the card already was.
 */
export const startingDraft = (
  accounts: readonly PickerAccount[],
  dailyUsd: number,
  configured: readonly { readonly agent: string; readonly model?: string | undefined }[] = [],
  llmOn = false,
): LlmDraft => {
  const own = configured[0];
  if (own !== undefined) return { agent: own.agent, model: own.model ?? '', limit: String(dailyUsd) };
  // The LLM layer is ON with no list: the investigation runs on the machine's own default login. That stands; nothing is suggested over it.
  if (llmOn) return { agent: MACHINE_DEFAULT, model: '', limit: String(dailyUsd) };
  const first = usableAccounts(accounts)[0];
  return {
    agent: first?.wrapper ?? null,
    model: first === undefined ? '' : (suggestSmallModel(first.models) ?? ''),
    limit: String(dailyUsd),
  };
};

/** Moves to another account: its suggested small model comes with it. */
const withAccount = (draft: LlmDraft, accounts: readonly PickerAccount[], agent: string): LlmDraft => {
  const account = accounts.find(candidate => candidate.wrapper === agent);
  return { ...draft, agent, model: account === undefined ? '' : (suggestSmallModel(account.models) ?? '') };
};

export interface LlmSectionProps {
  /** `'off'`: Runtimes is not running on this machine. */
  readonly accounts: readonly PickerAccount[] | 'off';
  readonly draft: LlmDraft;
  readonly onChange: (next: LlmDraft) => void;
  /** There is a warden.yaml: Skip leaves it as it is (it does not go on with rules). */
  readonly keeps?: boolean;
  /** The LLM layer is on and the file names no account: "this machine's default login" stays a choice to come back to. */
  readonly offerDefault?: boolean;
}

export function LlmSection({ accounts, draft, onChange, keeps = false, offerDefault = false }: LlmSectionProps) {
  const ids = { account: useId(), model: useId(), limit: useId() };
  const usable = accounts === 'off' ? [] : usableAccounts(accounts);
  // An account the machine already names that cannot run now is SHOWN, never swapped for another.
  const byDefault = draft.agent === MACHINE_DEFAULT;
  const kept =
    draft.agent !== null && !byDefault && !usable.some(candidate => candidate.wrapper === draft.agent)
      ? draft.agent
      : null;
  if (usable.length === 0 && kept === null && !byDefault)
    return (
      <div className="wd-llm" data-warden-llm="none">
        <p className="wd-llm__line" data-tone="warn">
          This machine has no account that can run an investigation yet, so there is nothing to suggest. Press Skip:{' '}
          {keeps ? 'nothing is changed' : 'the Warden goes on with rules'}, and you can add an account later.
        </p>
      </div>
    );
  const account =
    kept === null && !byDefault
      ? (usable.find(candidate => candidate.wrapper === draft.agent) ?? usable[0])
      : undefined;
  const suggested = account === undefined ? undefined : suggestSmallModel(account.models);
  const limit = parseDailyLimit(draft.limit);
  const accountOptions: readonly SelectOption[] = [
    ...(byDefault || offerDefault ? [{ value: MACHINE_DEFAULT, label: 'This machine’s default login' }] : []),
    ...(kept === null ? [] : [{ value: kept, label: `${kept} (cannot run now)` }]),
    ...usable.map(candidate => ({
      value: candidate.wrapper,
      label: candidate.who === undefined ? candidate.displayName : `${candidate.displayName} (${candidate.who})`,
    })),
  ];
  const listed = (account?.models ?? []).filter(model => model.available);
  const modelOptions: readonly SelectOption[] = [
    { value: '', label: 'This account’s own default' },
    ...(draft.model !== '' && !listed.some(model => model.id === draft.model)
      ? [{ value: draft.model, label: draft.model }]
      : []),
    ...listed.map(model => ({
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
          value={kept ?? (byDefault ? MACHINE_DEFAULT : (account?.wrapper ?? ''))}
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
      {kept === null ? null : (
        <p className="wd-llm__line" data-tone="warn" data-warden-llm-kept="">
          {kept} cannot run now. It stays as it is: nothing is swapped. Pick another account only if you want to change
          it.
        </p>
      )}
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
