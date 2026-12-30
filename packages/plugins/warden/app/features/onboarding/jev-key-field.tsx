/**
 * The Jev key, asked ON the Warden's page whether Voice is on or off. Write-only like every secret: the key lives only in the
 * field's own node (`useSecretField`), is read once when Save is pressed, goes to the secret store, and the field is emptied
 * before the answer comes back. The page never holds the value, the key is never named in `warden.yaml`, and once it is
 * saved the row can say only that a key is there. "Skip" is on the page, never here: a person with no key goes on with rules.
 */

import { SecretInput, useSecretField } from '@ferretry/app/ui';
import { MIN_SECRET_VALUE_LENGTH } from '@ferretry/core-vault/contract';
import { Check } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import type { JevStored } from '../../lib/jev-key.ts';
import { ActionButton } from '../../ui.ts';

/** What leaves the machine when Jev is on: the words of the settings page, which are true (see `wardenPrivacyNote`). */
export const JEV_SENDS =
  'About a ferret that looks stuck, the end of its screen and a short note from the Warden go to TypeSafe AI (Jev), with every stored secret masked.';

/** Where a key comes from, in one line. */
export const JEV_WHERE = 'Get a Jev key from TypeSafe AI.';

export interface JevKeyFieldProps {
  readonly stored: JevStored;
  /** Where to get a key, from the machine's own description; absent when the machine does not say. */
  readonly keyUrl?: string | undefined;
  /** Files the key. Rejects with the reason; the value is dropped either way. */
  readonly onSave: (value: string) => Promise<void>;
}

const reasonOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

export function JevKeyField({ stored, keyUrl, onSave }: JevKeyFieldProps) {
  const fieldId = useId();
  const key = useSecretField(typed => typed.trim().length);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const present = stored === 'set' || stored === 'not_named';
  const showField = !present || replacing;
  const tooShort = key.length > 0 && key.length < MIN_SECRET_VALUE_LENGTH;
  const ready = key.length >= MIN_SECRET_VALUE_LENGTH;

  const save = async (): Promise<void> => {
    if (!ready) return;
    setError(null);
    const value = key.read().trim();
    // Emptied BEFORE the answer: nothing of the key stays in the page while the request is in flight.
    key.clear();
    try {
      await onSave(value);
      setReplacing(false);
    } catch (cause) {
      setError(reasonOf(cause));
    }
  };

  return (
    <div className="wd-key" data-warden-key="">
      <p className="wd-key__lead">Jev key</p>
      <p className="wd-key__line">
        {JEV_WHERE}{' '}
        {keyUrl === undefined ? null : (
          <a href={keyUrl} target="_blank" rel="noreferrer noopener">
            Open the quickstart
          </a>
        )}
      </p>
      <details className="wd-key__sends" data-warden-sends="">
        <summary>What is sent?</summary>
        <p className="wd-key__line">
          {JEV_SENDS} The key stays in this machine’s secret store, never in a file, and is not shown again.
        </p>
      </details>
      {present ? (
        <p className="wd-key__saved" data-warden-key-saved="" role="status">
          <Check size={14} aria-hidden="true" /> A key is saved.
          {stored === 'not_named' ? ' It starts working when you press Next.' : ''}
          {replacing ? null : (
            <button type="button" className="kt-btn" data-variant="quiet" onClick={() => setReplacing(true)}>
              Replace it
            </button>
          )}
        </p>
      ) : null}
      {showField ? (
        <form
          className="wd-key__form"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save();
          }}
          aria-label="Save the Jev key"
        >
          <SecretInput
            id={fieldId}
            field={key}
            aria-label={present ? 'Replace the Jev key' : 'Jev key'}
            className="kt-input wd-key__input"
            placeholder="paste it here: it is masked and never shown again"
          />
          <ActionButton onAction={save} busyLabel="Saving…" disabled={!ready}>
            Save the key
          </ActionButton>
        </form>
      ) : null}
      {tooShort ? (
        <p className="wd-key__line" data-tone="warn">
          At least {MIN_SECRET_VALUE_LENGTH} characters. That looks too short to be a whole key.
        </p>
      ) : null}
      {stored === 'unknown' ? (
        <p className="wd-key__line" data-tone="warn">
          This machine’s secret store could not be read, so it is not known whether a key is saved.
        </p>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="wd-key__line" data-tone="warn">
          {error}
        </p>
      )}
    </div>
  );
}
