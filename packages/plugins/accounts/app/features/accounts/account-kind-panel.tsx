/**
 * WHAT KIND OF ACCOUNT THIS IS, AND THE PARTS THAT COME WITH IT (W3-1 part 2): the kind, the owner's own extra fields, a
 * note and a recovery-code list. A sealed value is only ever said to exist ("hidden"): there is no reveal here and no
 * route that would give one. A secret you type lives in the field's own value (or an uncontrolled box) and is cleared
 * once it is sent; state only knows whether a box is filled.
 */
import { ActionButton, SecretInput, SelectBox, useSecretField } from '@ferretry/app/ui';
import { type ReactNode, useId, useRef, useState } from 'react';
import type { AccountSummary } from '../../../contract/routes/index.ts';
import {
  ADD_CODES_WORDS,
  codesFromText,
  extrasWrite,
  KIND_OPTIONS,
  kindWords,
  recoveryWords,
  replaceCodesWarning,
} from '../../lib/account-organise.ts';
import { Check, ListChecks, Plus, Trash2 } from '../../shell.tsx';
import { type AccountOps, INPUT, SelectField } from './accounts-parts.tsx';
import { KindIcon } from './account-kind-icon.tsx';

/** What a sealed value looks like on screen: dots, and words for a screen reader. Never the value. */
function Hidden(): ReactNode {
  return (
    <span aria-label="hidden" className="mono tracking-widest text-muted" data-accounts-hidden="" role="img">
      ••••••••
    </span>
  );
}

const Row = ({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode => (
  <div className="flex min-w-0 items-baseline justify-between gap-3 border-b border-border py-2 last:border-b-0">
    <span className="shrink-0 text-meta text-muted">{label}</span>
    <span className="min-w-0 break-words text-right text-ui text-fg">{children}</span>
  </div>
);

interface PanelProps {
  readonly account: AccountSummary;
  readonly ops: AccountOps;
  readonly busy: boolean;
}

export function AccountKindPanel({ account, ops, busy }: PanelProps): ReactNode {
  return (
    <section
      aria-label="Kind and extra parts"
      className="flex min-w-0 flex-col gap-3"
      data-accounts-kind-panel={account.kind}
    >
      <div className="flex min-w-0 items-center gap-2">
        <KindIcon kind={account.kind} />
        <h4 className="m-0 text-cell font-medium text-fg">{kindWords(account.kind)}</h4>
      </div>
      <SelectField className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" label="Kind">
        {id => (
          <SelectBox
            id={id}
            className="max-w-[28rem]"
            disabled={busy}
            label="Kind"
            onChange={(value: string) => {
              const kind = KIND_OPTIONS.find(each => each.kind === value)?.kind;
              if (kind !== undefined) void ops.putAccount(account.id, { kind });
            }}
            options={KIND_OPTIONS.map(each => ({ value: each.kind, label: `${each.label} · ${each.for}` }))}
            value={account.kind}
          />
        )}
      </SelectField>
      {account.kind === 'api-key' ? <Row label="Key">{account.fields.password ? <Hidden /> : 'not saved'}</Row> : null}
      {account.kind === 'authenticator' ? (
        <Row label="2FA seeds">
          {account.factors.filter(key => key.automatic).length === 0
            ? 'none yet; add one under 2FA keys'
            : `${String(account.factors.filter(key => key.automatic).length)} saved, hidden`}
        </Row>
      ) : null}
      {account.kind === 'recovery-codes' || account.recoveryCodes !== undefined ? (
        <RecoveryCodesPanel {...{ account, ops, busy }} />
      ) : null}
      {account.kind === 'secure-note' || account.note !== undefined ? <NotePanel {...{ account, ops, busy }} /> : null}
      <ExtraFieldsPanel {...{ account, ops, busy }} />
    </section>
  );
}

// ── Recovery codes ────────────────────────────────────────────────────────────────────────────────────

function RecoveryCodesPanel({ account, ops, busy }: PanelProps): ReactNode {
  const box = useRef<HTMLTextAreaElement>(null);
  const [filled, setFilled] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const id = useId();
  const saved = account.recoveryCodes !== undefined;

  /** Reads the box, clears it, and sends: the codes are never held in state. */
  const send = async (mode: 'add' | 'replace'): Promise<void> => {
    const codes = codesFromText(box.current?.value ?? '');
    if (codes.length === 0) return;
    const took = await ops.putAccount(
      account.id,
      mode === 'add' ? { addRecoveryCodes: [...codes] } : { recoveryCodes: [...codes] },
    );
    if (took && box.current !== null) {
      box.current.value = '';
      setFilled(false);
      setReplacing(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-codes-panel="">
      <Row label="Recovery codes">
        {saved ? (
          <>
            <ListChecks aria-hidden="true" className="mr-1 inline" size={14} />
            {recoveryWords(account)} <Hidden />
          </>
        ) : (
          'none saved'
        )}
      </Row>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={id}>
        {saved ? 'New codes, one per line' : 'Codes, one per line'}
        <textarea
          autoComplete="off"
          className={`${INPUT} mono min-h-[96px] max-w-[28rem]`}
          data-accounts-codes-box=""
          disabled={busy}
          id={id}
          onChange={event => setFilled(event.target.value.trim() !== '')}
          ref={box}
          spellCheck={false}
        />
      </label>
      <p className="m-0 text-meta text-muted" data-accounts-codes-note="">
        {ADD_CODES_WORDS}
      </p>
      {replacing ? (
        <p className="m-0 text-meta text-err" data-accounts-replace-warning="" role="alert">
          {replaceCodesWarning(account)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <ActionButton
          busyLabel="Adding…"
          className="min-h-[44px]"
          data-accounts-codes-add=""
          disabled={busy || !filled}
          icon={<Plus aria-hidden="true" size={14} />}
          onAction={() => send('add')}
          variant="primary"
        >
          Add these codes
        </ActionButton>
        {!saved ? null : replacing ? (
          <>
            <ActionButton
              busyLabel="Replacing…"
              className="min-h-[44px]"
              data-accounts-codes-replace-confirm=""
              disabled={busy || !filled}
              icon={<Check aria-hidden="true" size={14} />}
              onAction={() => send('replace')}
              variant="danger"
            >
              Yes, replace all {account.recoveryCodes?.total}
            </ActionButton>
            <button className="kt-btn min-h-[44px]" onClick={() => setReplacing(false)} type="button">
              Keep what is saved
            </button>
          </>
        ) : (
          <button
            className="kt-btn min-h-[44px]"
            data-accounts-codes-replace=""
            disabled={busy || !filled}
            onClick={() => setReplacing(true)}
            type="button"
          >
            Replace all…
          </button>
        )}
      </div>
    </div>
  );
}

// ── Note ──────────────────────────────────────────────────────────────────────────────────────────────

function NotePanel({ account, ops, busy }: PanelProps): ReactNode {
  const box = useRef<HTMLTextAreaElement>(null);
  const [filled, setFilled] = useState(false);
  const [priv, setPriv] = useState(true);
  const id = useId();
  const note = account.note;
  const save = async (): Promise<void> => {
    const text = box.current?.value.trim() ?? '';
    if (text === '') return;
    const took = await ops.putAccount(account.id, { note: { text, private: priv } });
    if (took && box.current !== null) {
      box.current.value = '';
      setFilled(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-note-panel="">
      <Row label="Note">
        {note === undefined ? (
          'none'
        ) : note.sealed ? (
          <>
            <Hidden /> private
          </>
        ) : (
          (note.text ?? '')
        )}
      </Row>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={id}>
        {note === undefined ? 'Write a note' : 'Replace the note'}
        <textarea
          className={`${INPUT} min-h-[80px] max-w-[28rem]`}
          data-accounts-note-box=""
          disabled={busy}
          id={id}
          onChange={event => setFilled(event.target.value.trim() !== '')}
          ref={box}
        />
      </label>
      <label className="flex min-h-[44px] items-center gap-2 text-cell text-fg">
        <input
          checked={priv}
          data-accounts-note-private=""
          onChange={event => setPriv(event.target.checked)}
          type="checkbox"
        />
        Private: sealed, and never shown again
      </label>
      <div>
        <ActionButton
          busyLabel="Saving…"
          className="min-h-[44px]"
          data-accounts-note-save=""
          disabled={busy || !filled}
          onAction={save}
          variant="primary"
        >
          Save note
        </ActionButton>
        {note === undefined ? null : (
          <button
            className="kt-btn ml-2 min-h-[44px]"
            disabled={busy}
            onClick={() => void ops.putAccount(account.id, { note: null })}
            type="button"
          >
            Remove note
          </button>
        )}
      </div>
    </div>
  );
}

// ── Extra fields ──────────────────────────────────────────────────────────────────────────────────────

function ExtraFieldsPanel({ account, ops, busy }: PanelProps): ReactNode {
  const [label, setLabel] = useState('');
  const [sealed, setSealed] = useState(true);
  const value = useSecretField();
  const valueId = useId();
  const add = async (): Promise<void> => {
    if (label.trim() === '' || !value.filled) return;
    const took = await ops.putAccount(account.id, {
      extras: [...extrasWrite(account.extras, { add: { label: label.trim(), value: value.read(), sealed } })],
    });
    if (took) {
      value.clear();
      setLabel('');
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-extras-panel="">
      <h4 className="m-0 text-cell font-medium text-fg">Extra fields</h4>
      {(account.extras ?? []).length === 0 ? (
        <p className="m-0 text-meta text-muted">None. Add a label and a value, like “Account ID”.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {(account.extras ?? []).map(field => (
            <li className="flex min-w-0 items-center gap-2" data-accounts-extra={field.id} key={field.id}>
              <span className="min-w-0 flex-1">
                <Row label={field.label}>{field.sealed ? <Hidden /> : (field.text ?? '')}</Row>
              </span>
              <button
                aria-label={`Remove field ${field.label}`}
                className="kt-btn min-h-[44px] min-w-[44px]"
                disabled={busy}
                onClick={() =>
                  void ops.putAccount(account.id, { extras: [...extrasWrite(account.extras, { remove: field.id })] })
                }
                type="button"
              >
                <Trash2 aria-hidden="true" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        Label
        <input
          autoComplete="off"
          className={`${INPUT} max-w-[28rem]`}
          data-accounts-extra-label=""
          disabled={busy}
          onChange={event => setLabel(event.target.value)}
          value={label}
        />
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={valueId}>
        Value
        <SecretInput
          className={`${INPUT} max-w-[28rem]`}
          data-accounts-extra-value=""
          disabled={busy}
          field={value}
          id={valueId}
        />
      </label>
      <label className="flex min-h-[44px] items-center gap-2 text-cell text-fg">
        <input
          checked={sealed}
          data-accounts-extra-sealed=""
          onChange={event => setSealed(event.target.checked)}
          type="checkbox"
        />
        Sealed: hidden here, and never shown to a ferret
      </label>
      <div>
        <ActionButton
          busyLabel="Adding…"
          className="min-h-[44px]"
          data-accounts-extra-add=""
          disabled={busy || label.trim() === '' || !value.filled}
          icon={<Plus aria-hidden="true" size={14} />}
          onAction={add}
        >
          Add field
        </ActionButton>
      </div>
    </div>
  );
}
