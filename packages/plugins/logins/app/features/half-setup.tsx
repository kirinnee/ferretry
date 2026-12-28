/**
 * SET UP A TOOL THAT GETS NO KEY (`resting-halves.ts`), on the login's own page: one button for each such tool, and in its place two
 * choices, none chosen before: the same key at an address of the tool's own, or a key of its own at the maker. The sentence beside Save
 * says which key goes where before anything is sent. The daemon refuses what would only rest again; the page does not decide it.
 *
 * ONE ACT, the daemon's. The change names what is written; a pasted key goes with its apply alone, into the secret store under a name
 * nobody holds, and the daemon takes it away again when the login is not written. So nothing is left behind by a refusal, and Cancel
 * sent nothing. The pasted key follows the one-click form's contract (`quick-key-form.tsx`): a hidden, uncontrolled field, sent once.
 */
import { MIN_SECRET_VALUE_LENGTH } from '@ferretry/core-vault/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { halfSendsSentence, hostOfAddress, type LoginEnvironment, type RestingHalf } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { useLoginChanges } from '../lib/login-changes.ts';
import { keyTextIssue } from '../lib/secret-slot.ts';
import { freeName, heldSecretNames } from '../lib/secrets-api.ts';
import { Button, ChangeApplyPanel, ChoiceCards, SecretInput, SelectBox, useSecretField } from '../ui.ts';
import { LoginTest } from './login-test.tsx';

/** The select's row for a key that is not saved yet. No secret has such a name. */
const PASTE = 'paste a new key';

/** What a save ended with, said until the page is left. */
type Done = RestingHalf;

interface HalfSetupFormProps {
  readonly loginId: string;
  readonly part: RestingHalf;
  /** The secret names the login uses already: none of them is a key of the tool's own. */
  readonly used: ReadonlySet<string>;
  readonly client: LoginsClient;
  readonly machineName: string;
  readonly onDone: (done: Done) => Promise<void>;
  readonly onCancel: () => void;
}

function HalfSetupForm({ loginId, part, used, client, machineName, onDone, onCancel }: HalfSetupFormProps) {
  const changes = useLoginChanges(client);
  const field = useSecretField(typed => typed.trim().length);
  const [choice, setChoice] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [picked, setPicked] = useState('');
  const [held, setHeld] = useState<ReadonlySet<string> | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const id = useId();
  const { refuse } = changes;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for each machine; `refuse` is new at every draw
  useEffect(() => {
    let here = true;
    heldSecretNames(client)
      .then(names => here && setHeld(names))
      .catch(error => here && refuse(refusalSentence(error)));
    return () => {
      here = false;
    };
  }, [client]);

  const base = part.keys[0] ?? 'API_KEY';
  const newName = freeName(base, new Set([...(held ?? []), ...used]));
  const host = /^\s*https?:\/\/[^\s/]/iu.test(address) ? hostOfAddress(address, {}) : undefined;
  const sends =
    choice === 'address'
      ? host === undefined
        ? null
        : halfSendsSentence(part.tool, part.keys.join(' and '), host)
      : picked === ''
        ? null
        : halfSendsSentence(
            part.tool,
            picked === PASTE ? `the key you paste (saved as ${newName})` : picked,
            part.place,
          );
  const ready = sends !== null && (choice === 'address' || picked !== PASTE || field.filled);

  const save = async (): Promise<void> => {
    if (inFlight.current || sends === null) return;
    inFlight.current = true;
    setSaving(true);
    changes.clear();
    try {
      const pasted = choice === 'key' && picked === PASTE ? field.read().trim() : undefined;
      const issue =
        pasted === undefined
          ? undefined
          : pasted === ''
            ? 'The box was emptied. Paste the key again.'
            : pasted.length < MIN_SECRET_VALUE_LENGTH
              ? 'That is too short for a key. Paste the whole key.'
              : keyTextIssue(pasted, held ?? new Set());
      if (issue !== undefined) return changes.refuse(issue);
      const result = await changes.apply(
        {
          kind: 'login.half',
          id: loginId,
          half: part.half,
          choice:
            choice === 'address'
              ? { address: address.trim(), keys: part.keys }
              : pasted === undefined
                ? { secret: picked }
                : { secret: newName, fresh: true },
        },
        pasted,
      );
      // Refused, or held for the owner: the sentence stands beside Save. The names are read again, for one may be taken by now.
      if (result.kind !== 'applied' || result.outcome.outcome !== 'applied') {
        if (pasted !== undefined) setHeld(await heldSecretNames(client).catch(() => held));
        return;
      }
      field.clear();
      await onDone(part);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="fy-lg-open flex flex-col gap-4" data-half-setup-form={part.half}>
      <ChoiceCards
        label={`How ${part.tool} gets a key`}
        options={[
          { id: 'address', title: 'Same key, at another address', line: `For a gateway that serves ${part.tool} too.` },
          { id: 'key', title: `At ${part.maker}, with a key of its own`, line: `Only ${part.tool} uses that key.` },
        ]}
        value={choice}
        onChange={next => {
          changes.clear();
          setChoice(next);
        }}
        disabled={saving}
      />
      {choice === 'address' ? (
        <label className="fy-lg-field text-cell text-fg">
          <span>{part.tool}’s address</span>
          <input
            className="kt-input"
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
            placeholder="https://"
            disabled={saving}
            value={address}
            data-half-setup-address=""
            onChange={event => {
              changes.clear();
              setAddress(event.target.value);
            }}
          />
        </label>
      ) : null}
      {choice === 'key' ? (
        <>
          <div className="fy-lg-field text-cell text-fg">
            <label htmlFor={`${id}-pick`}>Key</label>
            <SelectBox
              id={`${id}-pick`}
              label="Key"
              value={picked}
              placeholder="Choose a key"
              disabled={saving || held === null}
              options={[
                { value: PASTE, label: 'Paste a new key' },
                ...[...(held ?? [])]
                  .filter(name => !used.has(name))
                  .toSorted()
                  .map(name => ({ value: name, label: name })),
              ]}
              onChange={next => {
                changes.clear();
                setPicked(next);
              }}
            />
          </div>
          {picked === PASTE ? (
            <label htmlFor={`${id}-new`} className="fy-lg-field text-cell text-fg">
              <span>New key</span>
              <SecretInput
                field={field}
                id={`${id}-new`}
                className="kt-input font-mono"
                placeholder="Paste it here"
                disabled={saving}
                data-half-setup-key=""
              />
            </label>
          ) : null}
        </>
      ) : null}
      {choice === null || sends === null ? null : (
        <p className="m-0 break-words text-cell leading-base text-fg" data-half-setup-sends="">
          {sends}
        </p>
      )}
      <ChangeApplyPanel
        machineName={machineName}
        authority={changes.authority}
        busy={saving}
        refusal={changes.refusal}
        disabled={choice === null || !ready}
        submitLabel="Save"
        onSubmit={() => void save()}
      >
        <Button type="button" disabled={saving} data-half-setup-cancel="" onClick={onCancel}>
          Cancel
        </Button>
      </ChangeApplyPanel>
    </div>
  );
}

export interface HalfSetupsProps {
  readonly loginId: string;
  readonly environment: LoginEnvironment;
  readonly client: LoginsClient;
  readonly online: boolean;
  readonly machineName: string;
  readonly reload: () => Promise<void>;
}

export function HalfSetups({ loginId, environment, client, online, machineName, reload }: HalfSetupsProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [done, setDone] = useState<readonly Done[]>([]);
  const used = new Set(environment.variables.flatMap(variable => (variable.kind === 'secret' ? variable.secrets : [])));
  return (
    <>
      {environment.resting?.map(part => (
        <div key={part.half} className="flex min-w-0 flex-col items-start gap-2" data-half-setup={part.half}>
          <p className="m-0 text-cell leading-base text-warn" data-login-resting="">
            {part.sentence}
          </p>
          {open === part.half ? (
            <div className="w-full">
              <HalfSetupForm
                loginId={loginId}
                part={part}
                used={used}
                client={client}
                machineName={machineName}
                onCancel={() => setOpen(null)}
                onDone={async ended => {
                  setOpen(null);
                  await reload();
                  setDone(before => [...before.filter(each => each.half !== part.half), ended]);
                }}
              />
            </div>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!online}
              data-half-setup-open=""
              onClick={() => setOpen(part.half)}
            >
              Set up {part.tool}
            </Button>
          )}
        </div>
      ))}
      {done.map(part => (
        <div key={part.half} className="flex min-w-0 flex-col gap-2" data-half-setup-done={part.half}>
          <p role="status" className="m-0 break-words text-cell leading-base text-fg">
            {part.tool} is set up.
          </p>
          <LoginTest
            loginId={loginId}
            half={part.half}
            now
            client={client}
            disabled={!online}
            act={{ available: true, spends: 'nothing', note: `Tests ${part.tool}’s key alone.` }}
          />
        </div>
      ))}
    </>
  );
}
