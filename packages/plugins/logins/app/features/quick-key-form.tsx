/**
 * The one-click provider form (v4's): a tile that only needs a key asks for the key and nothing else. The key goes to
 * the Vault under the preset's secret name (`variable.secret ?? variable.name`, `POST /v1/secrets`, `lib/secrets-api.ts`)
 * and the login is added with the preset's own plain values and a `${secret:NAME}` reference — the key itself is typed
 * into a hidden, UNCONTROLLED field (read from a ref on submit, so React never mirrors it into a `value` attribute a DOM
 * snapshot would show), is cleared the moment it is filed, and is never put in a login file, a sentence or any other
 * field. A name the Vault ALREADY holds is asked about first (keep the one there, or replace it), as Paste variables… does,
 * so a key a working login may be using is never overwritten without the person's say-so. A preset that needs more than
 * a key (another value the person must type, or a cloud credential) gets the full form straight away, and **More fields…**
 * opens that full form for any preset. With no tool chosen (Settings) or a tool that spends every half, ONE login is made
 * with every variable of every half that reads the key: one key, one login, no choice. A panel locked to one CLI makes the
 * login for that CLI alone, carrying only the variables it reads (never the other CLI's).
 */

import { useId, useRef, useState } from 'react';
import type { ProviderPresetView } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { useLoginChanges } from '../lib/login-changes.ts';
import { readLogins } from '../lib/logins-api.ts';
import { type HarnessKind, loginKindOf, suggestLoginId } from '../lib/logins-view.ts';
import { KEY_EMPTIED, keyTextIssue } from '../lib/secret-slot.ts';
import { heldSecretNames, saveSecret, saveUnderFreeName } from '../lib/secrets-api.ts';
import { Button, ChangeApplyPanel, SecretInput, useSecretField } from '../ui.ts';
import { usableHarnesses } from './provider-grid.tsx';

type PresetVariable = ProviderPresetView['variables'][number];

/** The Vault name a preset files its key under. */
const secretName = (variable: PresetVariable): string => variable.secret ?? variable.name;

/**
 * Whether a variable is the ADDRESS of the person's own endpoint: a plain, required base URL or resource name that either
 * has nothing filled in or says in words that it is theirs ("your proxy's address"). A fixed service address (Vercel's) is
 * not one: nobody types it.
 */
const isAddress = (variable: PresetVariable): boolean =>
  variable.kind === 'plain' &&
  variable.required &&
  !variable.allowEmpty &&
  /(BASE_URL|_RESOURCE)$/u.test(variable.name) &&
  ((variable.value ?? '').trim() === '' || variable.description !== undefined);

/** What a person is asked in the quick form: the key and, for a maker that is their own endpoint, its address. */
export interface QuickFields {
  readonly key: PresetVariable;
  readonly addresses: readonly PresetVariable[];
}

/**
 * THE FIELDS a preset asks a person for, when the key (and the address of their own endpoint) is ALL it asks for: every
 * secret variable is filed under ONE Vault name (a tool that spends every half of a provider sees one variable per half,
 * ANTHROPIC_API_KEY and MINIMAX_API_KEY, and both are the same key), no cloud credential, and every other variable is
 * filled in by the preset, optional, or an address. `undefined` means the full form: a second DIFFERENT secret is a second
 * key, a value only the person knows (other than an address) is another field, and one field cannot hold two.
 */
export function quickKeyFields(preset: ProviderPresetView): QuickFields | undefined {
  const secrets = preset.variables.filter(variable => variable.kind === 'secret');
  const [first] = secrets;
  if (first === undefined) return undefined;
  if (secrets.some(variable => secretName(variable) !== secretName(first))) return undefined;
  if (preset.cloudCredential !== undefined) return undefined;
  const addresses = preset.variables.filter(isAddress);
  const needsTyping = preset.variables.some(
    variable =>
      variable.kind !== 'secret' &&
      !addresses.includes(variable) &&
      variable.required &&
      !variable.allowEmpty &&
      (variable.value ?? '').trim() === '',
  );
  return needsTyping ? undefined : { key: first, addresses };
}

/**
 * What the key field is called: "Paste your OpenAI API key", "Paste your GitHub Copilot token", "Paste your MiniMax key".
 * Brackets are left off (a bracket that ends in key or token is unwrapped, any other is dropped), and a name that already ends
 * in key or token gets no second one.
 */
export const keyLabel = (maker: string): string => {
  const plain = maker
    .replace(/\(([^)]*\b(?:key|token))\)/giu, '$1')
    .replace(/\([^)]*\)/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return /\b(key|token)$/iu.test(plain) ? `Paste your ${plain}` : `Paste your ${plain} key`;
};

/**
 * The CLIs the quick form offers: the ones the preset can drive here that read the key. A preset that offers several
 * leaves the person to choose; one that offers a single CLI never asks.
 */
const quickHarnesses = (preset: ProviderPresetView, key: PresetVariable): readonly HarnessKind[] => {
  const usable = usableHarnesses(preset);
  // The key is read by every CLI that has a variable filed under its name (one per half, MINIMAX_API_KEY for Codex).
  const readers = preset.variables
    .filter(variable => variable.kind === 'secret' && secretName(variable) === secretName(key))
    .flatMap(variable => variable.harnesses);
  const reading = usable.filter(harness => readers.includes(harness));
  return reading.length > 0 ? reading : usable;
};

/**
 * What the login is made with: each plain variable's own value, an address as the person typed it, and a reference to the
 * key (filed under `vaultName`) for EVERY variable the preset files under the key's own name. A preset that drives several
 * CLIs sends only the chosen CLI's variables.
 */
function loginEnvironment(
  preset: ProviderPresetView,
  key: PresetVariable,
  vaultName: string,
  typed: Readonly<Record<string, string>>,
  harness?: HarnessKind,
): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  for (const variable of preset.variables) {
    if (harness !== undefined && !variable.harnesses.includes(harness)) continue;
    const given = typed[variable.name];
    if (variable.kind === 'secret' && secretName(variable) === secretName(key))
      entries.push([variable.name, `\${secret:${vaultName}}`]);
    else if (given !== undefined) entries.push([variable.name, given.trim()]);
    else if ((variable.value ?? '').trim() !== '' || variable.allowEmpty)
      entries.push([variable.name, variable.value ?? '']);
  }
  return Object.fromEntries(entries);
}

/** What an address field is called: a resource name is not an address. */
const addressLabel = (variable: PresetVariable): string =>
  variable.name.endsWith('_RESOURCE') ? 'Resource name' : 'Address';

export interface QuickKeyFormProps {
  readonly client: LoginsClient;
  readonly preset: ProviderPresetView;
  /** The preset's key variable, from {@link quickKeyFields}. */
  readonly variable: PresetVariable;
  /** The addresses of the person's own endpoint the form also asks, from {@link quickKeyFields}. */
  readonly addresses?: readonly PresetVariable[];
  readonly onAdded: (id: string) => void;
  readonly onCancel: () => void;
  /**
   * Open today's full form for this provider. Gets what was typed in the key field, so the full form's key field starts with it:
   * the text goes in the page's memory only (never into a store, an address or a login), and is taken away the moment it is used.
   */
  readonly onMore: (typedKey: string) => void;
  /** The tool the panel is locked to: the login is made for it and the form never asks which. */
  readonly lock?: HarnessKind;
  /** Keys for a tool that spends the login by its provider variables: every half, and no "Use it with" picker. */
  readonly spenderTool?: boolean;
}

export function QuickKeyForm({
  client,
  preset,
  variable,
  addresses = [],
  onAdded,
  onCancel,
  onMore,
  lock,
  spenderTool,
}: QuickKeyFormProps) {
  const changes = useLoginChanges(client);
  const baseName = secretName(variable);
  /** The Vault name the key is filed under: the preset's, or a free one when another endpoint already holds it. */
  const [name, setName] = useState(baseName);
  /** The addresses as typed; each starts as the preset's own value. */
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(addresses.map(address => [address.name, address.value ?? ''])),
  );
  const addressMissing = addresses.some(address => (typed[address.name] ?? '').trim() === '');
  const harnesses = quickHarnesses(preset, variable);
  /** Locked to ONE CLI: only its variables and its half. Otherwise every half that reads the key goes into one login. */
  const lockedTool = lock !== undefined && spenderTool !== true && harnesses.includes(lock);
  /** The person's own endpoint has one tool's half: the login is made for that tool. */
  const ownEndpoint = addresses.length > 0;
  const oneTool = lockedTool || ownEndpoint;
  const harness: HarnessKind = lockedTool ? lock : (harnesses[0] ?? preset.harness);
  /** The key lives only in the field's own value: read from here on submit, never held in React state. */
  const field = useSecretField();
  /** The key without the space or line break it was copied with. */
  const pasted = (): string => field.read().trim();
  const inputId = useId();
  /** Set synchronously the moment a submit starts: a second click in the same tick finds it taken. */
  const inFlight = useRef(false);
  /** The Vault already holds the name: asked about before anything is written. */
  const [asking, setAsking] = useState(false);
  /** The key is in the Vault: a retry after a refused add needs no key. */
  const [filed, setFiled] = useState(false);
  const [saving, setSaving] = useState(false);

  /** Adds the login that names the key; the Vault holds the key by now. */
  const addLogin = async (vaultName: string): Promise<void> => {
    let taken: ReadonlySet<string>;
    try {
      taken = new Set((await readLogins(client)).logins.map(login => login.id));
    } catch (error) {
      changes.refuse(refusalSentence(error));
      return;
    }
    const id = suggestLoginId(loginKindOf(harness, preset), preset.id, taken);
    const result = await changes.apply({
      kind: 'login.add',
      id,
      harness: loginKindOf(harness, preset),
      store: 'environment',
      preset: preset.id,
      env: loginEnvironment(preset, variable, vaultName, typed, oneTool ? harness : undefined),
      ...(oneTool ? { halves: [harness] } : {}),
    });
    if (result.kind === 'applied') onAdded(id);
  };

  /**
   * Runs one submit at a time. The guard is a ref, so it holds against a second click in the same tick, before any
   * render has disabled the button; `saving` then shows it. Every path that reads the Vault or writes to it goes
   * through here — Add, the filed retry, and both answers to the held question.
   */
  const exclusive = async (work: () => Promise<void>): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await work();
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  /** Files the key (when asked to), empties the field, then adds the login. */
  const fileAndAdd = async (write: 'new' | 'replace' | 'keep', vaultName: string): Promise<void> => {
    if (write !== 'keep' && pasted() === '') {
      // The field was emptied while the question stood (the page went to the background): nothing is filed, and it is said.
      setAsking(false);
      changes.refuse(KEY_EMPTIED);
      return;
    }
    setAsking(false);
    if (write !== 'keep') {
      changes.clear();
      try {
        if ((await saveSecret(client, vaultName, pasted(), write === 'replace')) === 'exists') {
          // Saved from somewhere else since the Vault was asked: the same question as if it had been there all along.
          setAsking(true);
          return;
        }
      } catch (error) {
        changes.refuse(refusalSentence(error));
        return;
      }
    }
    field.clear();
    setName(vaultName);
    setFiled(true);
    await addLogin(vaultName);
  };

  const submit = async (): Promise<void> => {
    if (filed) {
      await addLogin(name);
      return;
    }
    if (pasted() === '') return;
    changes.clear();
    let held: ReadonlySet<string>;
    try {
      held = await heldSecretNames(client);
    } catch (error) {
      // Unable to tell what the Vault holds: nothing is written without knowing.
      changes.refuse(refusalSentence(error));
      return;
    }
    const issue = keyTextIssue(pasted(), held, preset.origin !== 'built-in');
    if (issue !== undefined) {
      changes.refuse(issue);
      return;
    }
    if (addresses.length > 0) {
      // Another endpoint's key must not be taken or replaced by this one: its own name, no question, even when the name is
      // taken in the same moment from another device.
      let vaultName: string;
      try {
        vaultName = await saveUnderFreeName(client, baseName, pasted(), held);
      } catch (error) {
        changes.refuse(refusalSentence(error));
        return;
      }
      field.clear();
      setName(vaultName);
      setFiled(true);
      await addLogin(vaultName);
      return;
    }
    if (held.has(baseName)) {
      setAsking(true);
      return;
    }
    await fileAndAdd('new', baseName);
  };

  return (
    <div className="flex flex-col gap-4" data-quick-key-form={preset.id}>
      {addresses.map(address => (
        <label key={address.name} className="fy-lg-field text-cell text-fg" data-quick-key-address={address.name}>
          <span>{addressLabel(address)}</span>
          <input
            className="kt-input"
            autoComplete="off"
            spellCheck={false}
            inputMode="url"
            disabled={saving}
            value={typed[address.name] ?? ''}
            onChange={event => {
              changes.clear();
              setTyped({ ...typed, [address.name]: event.target.value });
            }}
          />
          {address.description === undefined ? null : (
            <span className="fy-lg-field__hint text-meta leading-base text-muted">{address.description}</span>
          )}
        </label>
      ))}
      {filed ? (
        <p role="status" className="m-0 text-cell leading-base text-muted" data-quick-key-filed="">
          Your key is in the secret store as <span className="font-mono">{name}</span>; it needs no typing again.
        </p>
      ) : (
        <label htmlFor={inputId} className="fy-lg-field text-cell text-fg">
          <span>{addresses.length > 0 ? 'Key' : keyLabel(preset.label)}</span>
          <SecretInput
            field={field}
            id={inputId}
            className="kt-input font-mono"
            disabled={asking || saving}
            data-quick-key-input=""
          />
          <span className="fy-lg-field__hint text-meta leading-base text-muted">Kept in your Vault.</span>
        </label>
      )}
      {asking ? (
        <div className="flex flex-col gap-2" data-quick-key-held={name}>
          <p role="status" className="m-0 break-words text-cell leading-base text-warn">
            <span className="font-mono">{name}</span> is already in the secret store. Keep the key that is there, or
            replace it with the one you typed?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              data-quick-key-keep=""
              onClick={() => void exclusive(() => fileAndAdd('keep', baseName))}
            >
              Use the one already there
            </Button>
            <Button
              type="button"
              data-quick-key-replace=""
              onClick={() => void exclusive(() => fileAndAdd('replace', baseName))}
            >
              Replace it with mine
            </Button>
            <Button type="button" data-quick-key-back="" onClick={() => setAsking(false)}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <ChangeApplyPanel
          machineName="this machine"
          authority={changes.authority}
          busy={changes.busy || saving}
          busyLabel="Adding…"
          refusal={changes.refusal}
          disabled={(!filed && !field.filled) || addressMissing}
          submitLabel={`Add ${preset.label}`}
          submitClassName="w-full sm:w-auto"
          onSubmit={() => void exclusive(submit)}
        >
          {/* On a phone: Add as wide as the page, and under it the two quiet buttons side by side. Wide: one row. */}
          <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">
            <Button type="button" data-quick-key-more="" onClick={() => onMore(pasted())}>
              More fields…
            </Button>
            <Button type="button" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </ChangeApplyPanel>
      )}
    </div>
  );
}
