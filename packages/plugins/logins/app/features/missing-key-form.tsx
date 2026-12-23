/**
 * The box a missing key is pasted into, on the login's own page: where "Add key" ends. One field for each secret the login names and
 * the Vault does not hold, its NAME already filled in. The key follows the one-click provider form's contract (`quick-key-form.tsx`):
 * typed into a hidden, uncontrolled field, read from it on submit, emptied as it is sent once to `POST /v1/secrets`, never put anywhere else.
 * For a login whose provider refused its key the same box takes the new one, and that press is the person's word to replace.
 * Otherwise a name the Vault turns out to hold after all is left as it is: this form adds a missing key. The look only saves
 * sending a key that would be refused; what holds is the write, "only if there is none", which the daemon checks and does in one step.
 */

import { useId, useRef, useState } from 'react';
import type { LoginEnvironment } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import type { LoginChanges } from '../lib/login-changes.ts';
import { heldSecretNames, SecretStoreOutdated, saveSecret } from '../lib/secrets-api.ts';
import { ChangeApplyPanel, SecretInput, useSecretField } from '../ui.ts';

export interface MissingKeyFormsProps {
  readonly environment: LoginEnvironment;
  /** The names of the stored keys to ask for anew, because the provider refused them; empty when it did not. */
  readonly refused: readonly string[];
  readonly client: LoginsClient;
  readonly machineName: string;
  readonly authority: LoginChanges['authority'];
  readonly reload: () => Promise<void>;
}

type MissingKeyFormProps = Omit<MissingKeyFormsProps, 'environment' | 'refused'> & {
  /** Saves over the stored key. */
  readonly replace: boolean;
  readonly name: string;
  readonly label: string;
  /** The login has a Test, and this is the last key it lacks. */
  readonly testable: boolean;
  /** What a save ended with; `null` as one starts, so no older answer stands beside it. */
  readonly onDone: (sentence: string | null) => void;
};

function MissingKeyForm({
  name,
  label,
  replace,
  testable,
  client,
  machineName,
  authority,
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
    onDone(null);
    let sent = false;
    try {
      let held = !replace && (await heldSecretNames(client)).has(name);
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
        held = (await saveSecret(client, name, key, replace)) === 'exists';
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
      const said = refusalSentence(error);
      // On a machine that is too old the same key would only be refused again.
      const again = sent && !(error instanceof SecretStoreOutdated);
      setRefusal(again ? `${/[.!?]$/u.test(said) ? said : `${said}.`} To try again, paste the key again.` : said);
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
          {replace ? 'Takes the place of' : 'Goes only into the secret store, as'}{' '}
          <span className="break-all font-mono">{name}</span>
          {replace ? ' in the secret store, for every login that uses it' : ''}. It is never shown.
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

export function MissingKeyForms({ environment, refused, ...form }: MissingKeyFormsProps) {
  const [done, setDone] = useState<string | null>(null);
  const missing = environment.missingSecrets;
  const names = [...refused.filter(name => !missing.includes(name)), ...missing];
  const labelOf = (name: string): string => {
    const provider = environment.preset === undefined ? '' : `${environment.preset.label} `;
    const label = missing.includes(name) ? (provider === '' ? 'Key' : `${provider}key`) : `New ${provider}key`;
    return names.length === 1 ? label : `${label}: ${name}`;
  };
  return (
    <>
      {names.map(name => (
        <MissingKeyForm
          key={name}
          name={name}
          replace={!missing.includes(name)}
          label={labelOf(name)}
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
