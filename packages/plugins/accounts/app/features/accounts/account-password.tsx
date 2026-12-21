/**
 * MAKE A PASSWORD, AND THE HISTORY OF ONE ACCOUNT (W4-1a). The daemon makes the password and seals it as the current
 * one: this screen sends a style and a length and is told only how long the new password is. Replacing a password
 * that exists asks first, in amber, because the old one moves to history. History lists when each old password was
 * replaced and who used the account, where and when: no value, ever.
 */
import { ActionButton, SelectBox } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type {
  AccountHistoryView,
  AccountSummary,
  GeneratedPassword,
  SignInSummary,
} from '../../../contract/routes/index.ts';
import { localTimeWords } from '../../lib/local-time.ts';
import {
  generatorBody,
  type GeneratorStyle,
  historyWords,
  LENGTH_UNIT,
  lengthDefault,
  lengthRange,
  madeWords,
  observedSiteRules,
  OLD_KEPT_NOTE,
  REPLACE_WORDS,
  RULES_NOTE,
  SEPARATOR_OPTIONS,
  STYLE_OPTIONS,
  usedWords,
} from '../../lib/password-generator.ts';
import { type AccountsClient, generatePassword, readAccountHistory } from './accounts-api.ts';
import { INPUT, Refusal } from './accounts-parts.tsx';

export interface AccountPasswordProps {
  readonly account: AccountSummary;
  /** The account's sign-ins: their recipes carry the limits the site's password box was seen to have. */
  readonly signIns?: readonly SignInSummary[];
  readonly client: AccountsClient;
  readonly busy: boolean;
  /** The list changed (a new password is now current): reload it. */
  readonly onSaved: () => void;
}

export function AccountPassword({ account, signIns = [], client, busy, onSaved }: AccountPasswordProps): ReactNode {
  const [open, setOpen] = useState(false);
  const seen = observedSiteRules(signIns);
  const [style, setStyle] = useState<GeneratorStyle>('random');
  const [length, setLength] = useState(lengthDefault('random'));
  const [separator, setSeparator] = useState<string>('-');
  const [asking, setAsking] = useState(false);
  const [maxlength, setMaxlength] = useState(seen.maxlength);
  const [rules, setRules] = useState(seen.rules);
  const maxlengthId = useId();
  const rulesId = useId();
  const [made, setMade] = useState<GeneratedPassword | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lengthId = useId();
  const range = lengthRange(style);
  const replaces = account.fields.password;

  const choose = (next: GeneratorStyle): void => {
    setStyle(next);
    setLength(lengthDefault(next));
    setAsking(false);
  };
  const make = async (): Promise<void> => {
    setError(null);
    try {
      if (seen.refusal !== undefined) throw new Error(seen.refusal);
      const answer = await generatePassword(
        client,
        account.id,
        generatorBody(style, length, separator, { maxlength, rules }),
      );
      setMade(answer);
      setAsking(false);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The daemon could not make a password.');
    }
  };

  return (
    <section aria-label="Make a password" className="flex min-w-0 flex-col gap-2" data-accounts-generator="">
      <h4 className="m-0 text-cell font-medium text-fg">Make a password</h4>
      <p className="m-0 text-meta text-muted">
        Your machine makes it and saves it for this account. You are told how long it is, never what it is.
      </p>
      {open ? (
        <div className="flex min-w-0 flex-col gap-3" data-accounts-generator-sheet="">
          <SelectBox
            className={INPUT}
            disabled={busy}
            label="Style"
            onChange={next => choose(next as GeneratorStyle)}
            options={STYLE_OPTIONS.map(option => ({ value: option.value, label: option.label }))}
            value={style}
          />
          <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={lengthId}>
            Length ({LENGTH_UNIT[style]}, {String(range.min)} to {String(range.max)})
            <input
              className={INPUT}
              data-accounts-generator-length=""
              disabled={busy}
              id={lengthId}
              inputMode="numeric"
              max={range.max}
              min={range.min}
              onChange={event => setLength(Number(event.target.value))}
              type="number"
              value={length}
            />
          </label>
          {style === 'words' ? (
            <SelectBox
              className={INPUT}
              disabled={busy}
              label="Between words"
              onChange={setSeparator}
              options={SEPARATOR_OPTIONS.map(option => ({ value: option.value, label: option.label }))}
              value={separator}
            />
          ) : null}
          <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={maxlengthId}>
            Site limit on length (optional)
            <input
              className={INPUT}
              data-accounts-generator-maxlength=""
              disabled={busy}
              id={maxlengthId}
              inputMode="numeric"
              onChange={event => setMaxlength(event.target.value)}
              placeholder="The most characters the site takes"
              value={maxlength}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={rulesId}>
            Site password rules (optional)
            <input
              className={INPUT}
              data-accounts-generator-rules=""
              disabled={busy}
              id={rulesId}
              onChange={event => setRules(event.target.value)}
              placeholder="required: upper; required: digit; maxlength: 20"
              spellCheck={false}
              value={rules}
            />
            <span className="text-meta font-normal text-muted">
              Copy them from the site if it shows rules. Nothing shorter than 8 characters is ever made.
            </span>
          </label>
          {asking ? (
            <p className="m-0 text-ui text-warn" data-accounts-generator-replace="" role="status">
              {REPLACE_WORDS}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <ActionButton
              busyLabel="Making…"
              className="min-h-[44px]"
              data-accounts-generator-make=""
              disabled={busy}
              onAction={async () => {
                if (replaces && !asking) setAsking(true);
                else await make();
              }}
              variant="primary"
            >
              {asking ? 'Replace it' : 'Make a password'}
            </ActionButton>
            <button
              className="kt-btn min-h-[44px]"
              onClick={() => {
                setOpen(false);
                setAsking(false);
              }}
              type="button"
            >
              Close
            </button>
          </div>
        </div>
      ) : (
        <div>
          <button
            className="kt-btn min-h-[44px]"
            data-accounts-generator-open=""
            disabled={busy}
            onClick={() => {
              setMaxlength(seen.maxlength);
              setRules(seen.rules);
              setOpen(true);
            }}
            type="button"
          >
            Make a password…
          </button>
        </div>
      )}
      {made === null ? null : (
        <p className="m-0 text-ui text-fg" data-accounts-generator-made="" role="status">
          {madeWords(made)} {made.ruleApplied ? RULES_NOTE : ''} {made.keptOld ? OLD_KEPT_NOTE : ''}
        </p>
      )}
      <Refusal error={error} />
    </section>
  );
}

/** The account's old passwords (when each was replaced) and its uses. Keyed by the account's change time, so a change reloads it. */
export function AccountHistory({
  account,
  client,
}: {
  readonly account: AccountSummary;
  readonly client: AccountsClient;
}): ReactNode {
  const [view, setView] = useState<AccountHistoryView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    readAccountHistory(client, account.id)
      .then(next => live && setView(next))
      .catch(
        (cause: unknown) => live && setFailure(cause instanceof Error ? cause.message : 'History is not available.'),
      );
    return () => {
      live = false;
    };
  }, [client, account.id]);

  return (
    <section aria-label="History" className="flex min-w-0 flex-col gap-2" data-accounts-history="">
      <h4 className="m-0 text-cell font-medium text-fg">History</h4>
      <p className="m-0 text-meta text-muted" data-accounts-history-passwords="">
        {historyWords(account.history, localTimeWords)}
      </p>
      {view === null || view.uses.length === 0 ? (
        <p className="m-0 text-meta text-faint" data-accounts-history-uses-empty="">
          {failure ?? 'No uses recorded yet.'}
        </p>
      ) : (
        <ul aria-label="Uses" className="m-0 flex max-h-64 list-none flex-col gap-1 overflow-y-auto p-0">
          {view.uses.map((use, at) => (
            <li
              className="min-w-0 break-words text-meta text-muted"
              data-accounts-history-use=""
              key={`${use.at}-${String(at)}`}
            >
              {usedWords(use, localTimeWords)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
