/**
 * A ferret's copy waiting to be saved onto an account, drawn on its request with the owner's two answers. Every word on it is
 * a fact the DAEMON recorded (the site the copy was read on, how long it is, the account and its profile, the field): never
 * the ferret's text and never a value, which no answer carries. "Save" is the owner's one yes; "Decline" saves nothing.
 */
import { Button, SelectBox } from '@ferretry/app/ui';
import { useId, useState } from 'react';
import type { CopySaveView, SaveCopyRequest } from '../../../contract/routes/index.ts';
import { Check, X } from '../../shell.tsx';

export const COPY_SAVE_WORDS = {
  replaces: "This replaces the field's current value.",
  saved: 'Saved. The value went straight onto the account; nothing was shown.',
  declined: 'Declined. The copy was not saved.',
  gone: 'This save is no longer waiting.',
} as const;

export interface CopySaveCardProps {
  readonly save: CopySaveView | undefined;
  /** Sends the owner's answer, with what they changed on the card, and returns the save as the daemon now holds it (the FIRST committed answer wins). Rejects with the daemon's words. */
  readonly onDecide: (decision: 'save' | 'decline', choice?: SaveCopyRequest) => Promise<CopySaveView>;
}

const NEW_ACCOUNT = 'new';
const INPUT = 'kt-input min-h-[44px] w-full rounded-control border border-border bg-surface-2 px-2 text-fg';
const folded = (label: string): string => label.normalize('NFKC').toLowerCase();

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

export function CopySaveCard({ save, onDecide }: CopySaveCardProps) {
  const accountId = useId();
  const fieldId = useId();
  const nameId = useId();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [field, setField] = useState<string | undefined>(undefined);
  const [name, setName] = useState<string | undefined>(undefined);
  const [settled, setSettled] = useState<CopySaveView['state'] | null>(null);
  const [sending, setSending] = useState<'save' | 'decline' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  if (save === undefined || (save.state !== 'pending' && settled === null))
    return (
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-copy-save-state="gone">
        {COPY_SAVE_WORDS.gone}
      </p>
    );
  if (settled !== null && settled !== 'pending')
    return (
      <p className="m-0 min-w-0 break-words text-cell text-fg" data-copy-save-state="done">
        {settled === 'saved'
          ? COPY_SAVE_WORDS.saved
          : settled === 'declined'
            ? COPY_SAVE_WORDS.declined
            : COPY_SAVE_WORDS.gone}
      </p>
    );

  const asked = save.account.id ?? NEW_ACCOUNT;
  const selected = picked ?? asked;
  const options = [
    ...save.choices.accounts.map(each => ({ value: each.id, label: each.label })),
    ...(save.choices.canCreate ? [{ value: NEW_ACCOUNT, label: 'New API key account' }] : []),
  ];
  // The owner can pick only when the daemon named the accounts (no `secrets.use`: it names none) and there is a choice.
  const canPick = options.length > 1 && options.some(each => each.value === selected);
  const creating = canPick ? selected === NEW_ACCOUNT : save.account.isNew;
  const fieldLabel = field ?? save.field.label;
  const nameLabel = name ?? (save.account.isNew ? save.account.label : (save.from ?? ''));
  const held = save.choices.accounts.find(each => each.id === selected);
  // Whatever the account holds (plain or sealed) is checked against the CURRENT label, picker or not; only when the daemon
  // named no accounts (no `secrets.use`) does the card fall back on its own word, and only for the label it was drawn with.
  const replaces = creating
    ? false
    : held === undefined
      ? save.field.replaces && fieldLabel.trim() === save.field.label
      : held.fields.some(each => folded(each) === folded(fieldLabel.trim()));

  /** Only what the owner changed travels; `{}` keeps what the ferret asked. */
  const choice = (): SaveCopyRequest => {
    const changed: { account?: string; field?: string; name?: string; seen?: string } = {};
    if (canPick && selected !== asked) changed.account = selected;
    if (fieldLabel.trim() !== save.field.label) changed.field = fieldLabel.trim();
    if (creating && ((canPick && selected !== asked) || nameLabel.trim() !== save.account.label))
      changed.name = nameLabel.trim();
    // An existing account is named back with the revision the owner saw: Save is refused if it has moved since.
    if (!creating && held !== undefined) {
      changed.account = held.id;
      changed.seen = held.revision;
    }
    return changed as SaveCopyRequest;
  };

  const answer = async (decision: 'save' | 'decline'): Promise<void> => {
    if (sending !== null) return;
    setSending(decision);
    setFailure(null);
    try {
      const outcome = await (decision === 'save' ? onDecide(decision, choice()) : onDecide(decision));
      setSettled(outcome.state);
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-copy-save={save.id} data-copy-save-state="pending">
      <dl className="m-0 flex min-w-0 flex-col gap-1 text-cell text-fg">
        <div className="flex min-w-0 gap-2" data-copy-save-from="">
          <dt className="shrink-0 text-muted">Copied from</dt>
          <dd className="m-0 min-w-0 break-words">
            {save.from ?? 'a command'} · {plural(save.length, 'character')}
          </dd>
        </div>
        <div className="flex min-w-0 gap-2" data-copy-save-profile="">
          <dt className="shrink-0 text-muted">Profile</dt>
          <dd className="m-0 min-w-0 break-words">{save.profile}</dd>
        </div>
        {canPick ? null : (
          <div className="flex min-w-0 gap-2" data-copy-save-account="">
            <dt className="shrink-0 text-muted">{save.account.isNew ? 'New API key account' : 'Account'}</dt>
            <dd className="m-0 min-w-0 break-words">{save.account.label}</dd>
          </div>
        )}
      </dl>
      <div className="flex min-w-0 flex-col gap-3">
        {canPick ? (
          <div className="flex min-w-0 flex-col gap-1" data-copy-save-account="">
            <label className="text-cell font-medium text-fg" htmlFor={accountId}>
              Save on
            </label>
            <SelectBox
              className={INPUT}
              id={accountId}
              label="Save on"
              onChange={setPicked}
              options={options}
              value={selected}
            />
          </div>
        ) : null}
        {creating ? (
          <div className="flex min-w-0 flex-col gap-1" data-copy-save-new-name="">
            <label className="text-cell font-medium text-fg" htmlFor={nameId}>
              New account name
            </label>
            <input
              autoComplete="off"
              className={INPUT}
              id={nameId}
              maxLength={80}
              onChange={event => setName(event.target.value)}
              spellCheck={false}
              value={nameLabel}
            />
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-1" data-copy-save-field="">
          <label className="text-cell font-medium text-fg" htmlFor={fieldId}>
            Saved as
          </label>
          <input
            autoComplete="off"
            className={INPUT}
            id={fieldId}
            maxLength={40}
            onChange={event => setField(event.target.value)}
            spellCheck={false}
            value={fieldLabel}
          />
        </div>
      </div>
      {replaces ? (
        <p className="m-0 min-w-0 break-words text-cell text-warn" data-copy-save-replaces="">
          {COPY_SAVE_WORDS.replaces}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          busy={sending === 'save'}
          busyLabel="Saving…"
          className="min-h-[44px]"
          data-copy-save-save=""
          disabled={
            sending !== null ||
            fieldLabel.trim() === '' ||
            (creating && nameLabel.trim() === '') ||
            (!creating && held === undefined)
          }
          icon={<Check aria-hidden="true" size={14} />}
          onClick={() => void answer('save')}
          type="button"
          variant="primary"
        >
          Save
        </Button>
        <Button
          busy={sending === 'decline'}
          busyLabel="Declining…"
          className="min-h-[44px]"
          data-copy-save-decline=""
          disabled={sending !== null}
          icon={<X aria-hidden="true" size={14} />}
          onClick={() => void answer('decline')}
          type="button"
        >
          Decline
        </Button>
      </div>
      {failure === null ? null : (
        <p className="m-0 min-w-0 break-words text-cell text-err" data-copy-save-refused="" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
