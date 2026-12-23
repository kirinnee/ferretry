/**
 * The box a missing key is pasted into, on the login's own page: where "Add key" ends. One field for each secret the login names and
 * the Vault does not hold, its NAME already filled in. The key follows the one-click provider form's contract (`quick-key-form.tsx`):
 * typed into a hidden, uncontrolled field, read from it on submit, emptied as it is sent once to `POST /v1/secrets`, never put anywhere else.
 * A name the Vault turns out to hold after all is left as it is: this form adds a missing key. The look is the last thing before the
 * write, after the passkey question (`passkey-first.ts`). GAP: the two are separate requests, so a key another device saves in the
 * instant between them is replaced; only the daemon can close that (an "only if there is none" write).
 */

import { useId, useRef, useState } from 'react';
import type { LoginEnvironment } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import type { LoginChanges } from '../lib/login-changes.ts';
import type { PasskeyFirst } from '../lib/passkey-first.ts';
import { heldSecretNames, saveSecret } from '../lib/secrets-api.ts';
import { ChangeApplyPanel, SecretInput, useSecretField } from '../ui.ts';

export interface MissingKeyFormsProps {
  readonly environment: LoginEnvironment;
  readonly client: LoginsClient;
  readonly machineName: string;
  readonly authority: LoginChanges['authority'];
  readonly passkeyFirst: PasskeyFirst;
  readonly reload: () => Promise<void>;
}

type MissingKeyFormProps = Omit<MissingKeyFormsProps, 'environment'> & {
  readonly name: string;
  readonly label: string;
  /** The login has a Test, and this is the last key it lacks. */
  readonly testable: boolean;
  readonly onDone: (sentence: string) => void;
};

function MissingKeyForm({
  name,
  label,
  testable,
  client,
  machineName,
  authority,
  passkeyFirst,
  reload,
  onDone,
}: MissingKeyFormProps) {
  const field = useSecretField(typed => typed.trim().length);
  const inputId = useId();
  /** Set synchronously the moment a submit starts: a second press in the same tick finds it taken. */
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setRefusal(null);
    let sent = false;
    try {
      let held = (await heldSecretNames(client)).has(name);
      if (!held) {
        const passkey = await passkeyFirst();
        if (passkey === 'dismissed') {
          setRefusal('Not saved: it was not confirmed with your passkey.');
          return;
        }
        // Looked at again: the person may have taken a minute, and another device may have saved the name in it.
        if (passkey === 'confirmed') held = (await heldSecretNames(client)).has(name);
      }
      const key = field.read().trim();
      if (!held && key === '') {
        // The page was hidden while this looked, and a hidden page keeps no key.
        setRefusal('The box was emptied. Paste the key again.');
        return;
      }
      // Emptied as it is sent, not when the answer comes: a refusal or a lost answer leaves no key on the screen.
      field.clear();
      if (!held) {
        sent = true;
        await saveSecret(client, name, key);
      }
      onDone(
        held
          ? `${name} was already in the secret store, so the key you typed was not saved.`
          : testable
            ? 'Key saved. Press Test to check it with the provider.'
            : 'Key saved.',
      );
      await reload();
    } catch (error) {
      setRefusal(sent ? `${refusalSentence(error)} To try again, paste the key again.` : refusalSentence(error));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-login-missing-key={name}>
      <label htmlFor={inputId} className="fy-lg-field text-cell text-fg">
        <span className="font-semibold">{label}</span>
        <SecretInput
          field={field}
          id={inputId}
          className="kt-input font-mono"
          placeholder="Paste it here"
          disabled={saving}
          data-login-missing-key-input=""
        />
        <span className="fy-lg-field__hint break-words text-meta leading-base text-muted">
          Goes only into the secret store, as <span className="break-all font-mono">{name}</span>. It is never shown.
        </span>
      </label>
      <ChangeApplyPanel
        machineName={machineName}
        authority={authority}
        busy={saving}
        refusal={refusal}
        disabled={!field.filled}
        submitLabel="Save key"
        onSubmit={() => void save()}
      />
    </div>
  );
}

export function MissingKeyForms({ environment, ...form }: MissingKeyFormsProps) {
  const [done, setDone] = useState<string | null>(null);
  const names = environment.missingSecrets;
  const label = environment.preset === undefined ? 'Key' : `${environment.preset.label} key`;
  return (
    <>
      {names.map(name => (
        <MissingKeyForm
          key={name}
          name={name}
          label={names.length === 1 ? label : `${label}: ${name}`}
          testable={names.length === 1 && environment.test.available}
          onDone={setDone}
          {...form}
        />
      ))}
      {done === null ? null : (
        <p role="status" className="m-0 break-words text-cell leading-base text-fg" data-login-key-saved="">
          {done}
        </p>
      )}
    </>
  );
}
