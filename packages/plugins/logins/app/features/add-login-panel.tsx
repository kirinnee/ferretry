/**
 * Add a login: a Claude Code or Codex sign-in, or an environment login made from a provider preset (read from
 * `GET /v1/logins/presets`). Adding stages ONE change at Logins' own route and applies it; a sign-in is then signed in
 * from the login's own page. A preset's secret travels as a `${secret:NAME}` reference — the value is stored in the
 * secret store, never typed into a login file — so a variable holding a raw key is refused by the daemon. A pasted
 * block of variables (Paste variables…) is recognised in this browser and fills a preset's plain values; a pasted
 * key is named only, and pasted into the secret store itself. A tile whose preset asks for nothing but a key opens
 * the key-only quick form first (`quick-key-form.tsx`); **More fields…** there opens the full form below.
 *
 * A page that is already ABOUT one tool (Codex's first-run "Sign in" page) mounts the registered panel with the subject
 * `harness:codex` or `harness:claude` ({@link harnessOfSubject}): the panel is then locked to that tool — no "Tool"
 * picker — and is that tool's own one-press sign-in (`HarnessSignInEmbed`: it makes the login and starts signing it in).
 * The things the one press does not need are FOLDED, closed, not removed: **Name it (optional)** and **Other ways to
 * sign in** (that tool's providers only, read when first opened), so a Codex page never offers Claude Code (r11 O6).
 */

import { Loading } from '@ferretry/app/ui';
import { Fragment, type RefObject, useEffect, useId, useRef, useState } from 'react';
import type { ProviderPresetCatalog, ProviderPresetView } from '../../contract/index.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { useLoginChanges } from '../lib/login-changes.ts';
import { readLogins, readPresets } from '../lib/logins-api.ts';
import { presetsSpentBy, toolKeyOfWord } from '../lib/tool-keys.ts';
import { harnessKeyOfCommand, harnessName, harnessWords, isSupportedHarnessKey } from '../../contract/harness-words.ts';
import { planOfHarness } from '../../contract/login-names.ts';
import { HARNESSES, type HarnessKind, loginKindOf, suggestLoginId } from '../lib/logins-view.ts';
import { type Prefill, withheldSentence } from '../lib/paste-model.ts';
import { KEY_EMPTIED, isSecretReference, keyTextIssue } from '../lib/secret-slot.ts';
import { heldSecretNames, saveSecret, saveUnderFreeName } from '../lib/secrets-api.ts';
import { Button, ChangeApplyPanel, SecretInput, useSecretField } from '../ui.ts';
import { HarnessChoice } from './harness-choice.tsx';
import { HarnessSignInEmbed } from './harness-sign-in-embed.tsx';
import { ToolTiles, providersOfTool } from './other-tools.tsx';
import { AddToolAccount } from './tool-accounts.tsx';
import { PasteVariables } from './paste-variables.tsx';
import { ProviderGrid, usableHarnesses } from './provider-grid.tsx';
import { QuickKeyForm, quickKeyFields } from './quick-key-form.tsx';

/** The panel subjects that lock the panel to one tool: a page names the tool in the subject it mounts the panel with. */
const HARNESS_SUBJECT_PREFIX = 'harness:';
/** The subject that locks the panel to one tool's API keys alone (first-run "Sign in": the tool's own sign-in is a different press). */
const KEYS_SUBJECT_PREFIX = 'keys:';

/**
 * The tool a `keys:<command>` subject names; `undefined` for any other subject. `claude` and `codex` are the two CLIs'
 * command words; any other well-shaped word is a registered tool's own harness key (`keys:ferretry-free`), which the panel
 * resolves against the daemon's list of tools when it reads the providers.
 */
export const keysOfSubject = (subject: string | undefined): HarnessKind | undefined => {
  if (subject?.startsWith(KEYS_SUBJECT_PREFIX) !== true) return undefined;
  const word = subject.slice(KEYS_SUBJECT_PREFIX.length);
  return harnessKeyOfCommand(word) ?? toolKeyOfWord(word);
};

/** The tool a panel subject locks the panel to; `undefined` for any other subject (Settings has none: the full chooser). */
export const harnessOfSubject = (subject: string | undefined): HarnessKind | undefined =>
  subject?.startsWith(HARNESS_SUBJECT_PREFIX) === true
    ? harnessKeyOfCommand(subject.slice(HARNESS_SUBJECT_PREFIX.length))
    : undefined;

/**
 * A provider as ONE tool sees it: only that tool's half and only the variables that half reads, so a provider shared by
 * both tools (OpenRouter) shows, and a login made from it carries, the locked half alone — never the other tool's.
 */
const lockedPreset = (preset: ProviderPresetView, lock: HarnessKind): ProviderPresetView => ({
  ...preset,
  harness: lock,
  halves: preset.halves.filter(half => half.harness === lock),
  variables: preset.variables.filter(variable => variable.harnesses.includes(lock)),
});

/** The tools a maker works with, by the halves it offers ("Claude Code and Codex"); empty when it offers none. */
const worksWith = (preset: ProviderPresetView): string => {
  const names = preset.halves
    .filter(half => half.offered.available)
    .map(half => harnessWords(half.harness)?.name ?? planOfHarness(half.harness));
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};

export interface AddLoginPanelProps {
  readonly client: LoginsClient;
  /** Told the new login's id once it is added, so a screen can open it. Not used when the panel is locked to a `harness`. */
  readonly onAdded?: (id: string) => void;
  /** Lock the panel to this one tool: its one-press sign-in, with no picker; other ways are folded (see above). */
  readonly harness?: HarnessKind;
  /** With `harness`: only that tool's other ways in (API keys and the providers it spends), with no sign-in press of its own. */
  readonly keysOnly?: boolean;
  /** With `harness`: a first-run page's footer takes the one press as its primary (`StepHost.act`). */
  readonly setup?: boolean;
}

const secretReference = (variable: ProviderPresetView['variables'][number]): string =>
  variable.kind === 'secret' ? `\${secret:${variable.secret ?? variable.name}}` : (variable.value ?? '');

/** What the form needs of a key field: to read what is typed now, and to empty it. */
type KeyHandle = Pick<ReturnType<typeof useSecretField>, 'read' | 'clear'>;

/**
 * The ONE field a pasted key goes in, for one Vault name. The key lives only in the input's own value (read at the press, emptied
 * when it is filed or when the page is hidden), so the page's HTML never holds it; a slot above holds the reference only.
 */
function KeyField({
  vaultName,
  handles,
  disabled,
  carry,
}: {
  readonly vaultName: string;
  readonly handles: RefObject<Map<string, KeyHandle>>;
  readonly disabled: boolean;
  readonly carry?: { readonly value: string; readonly taken: () => void } | undefined;
}) {
  const field = useSecretField();
  const id = useId();
  // A key typed in the quick form is placed in the field's own value once, and forgotten at once (never kept in state or HTML).
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed once, when the field first stands
  useEffect(() => {
    if (carry === undefined) return;
    const input = document.getElementById(id);
    if (input instanceof HTMLInputElement) {
      input.value = carry.value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    carry.taken();
  }, []);
  useEffect(() => {
    const map = handles.current;
    map.set(vaultName, field);
    return () => {
      map.delete(vaultName);
    };
  });
  return (
    <label htmlFor={id} className="fy-lg-field text-cell text-fg" data-add-login-key={vaultName}>
      <span>{`Paste the key for ${vaultName}`}</span>
      <SecretInput field={field} id={id} className="kt-input font-mono" disabled={disabled} />
      <span className="fy-lg-field__hint text-meta leading-base text-muted">
        It goes to the secret store, and the login only holds its name.
      </span>
    </label>
  );
}

/** One preset's form: which CLI it is listed under first, its variables, its cloud credential reference, a label. */
function PresetForm({
  client,
  preset,
  prefill,
  lock,
  spenderTool,
  carry,
  toolNames,
  onAdded,
  onCancel,
}: {
  readonly client: LoginsClient;
  readonly preset: ProviderPresetView;
  /** A key typed in the quick form, for the first key field; `taken` forgets it the moment it is placed. */
  readonly carry?: { readonly value: string; readonly taken: () => void };
  /** The tools' own names by key, from the daemon's list of tools: the choice row says OpenCode, never opencode. */
  readonly toolNames?: Readonly<Record<string, string>>;
  /** The tool the panel is locked to: the form is for that tool and never asks which. */
  readonly lock?: HarnessKind;
  /** Keys for a tool that spends the login by its provider variables (not one CLI's half): every half, and no "Listed under" picker. */
  readonly spenderTool?: boolean;
  /** A paste's plain values, when the form was reached from Paste variables…. */
  readonly prefill?: Prefill;
  readonly onAdded: (id: string) => void;
  readonly onCancel: () => void;
}) {
  const changes = useLoginChanges(client);
  const harnesses = usableHarnesses(preset);
  const [harness, setHarness] = useState<HarnessKind>(
    lock !== undefined && harnesses.includes(lock) ? lock : (harnesses[0] ?? preset.harness),
  );
  const [label, setLabel] = useState('');
  const [env, setEnv] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      preset.variables.map(variable => {
        const pasted = prefill?.values[variable.name];
        if (variable.kind === 'plain' && pasted !== undefined) return [variable.name, pasted];
        return [variable.name, secretReference(variable)];
      }),
    ),
  );
  const [cloud, setCloud] = useState(preset.cloudCredential?.suggested ?? '');
  /** The Vault names a pasted key would land on and the person has been asked about. */
  const [asking, setAsking] = useState<readonly string[] | null>(null);
  const inFlight = useRef(false);
  /** The key fields by Vault name: what is typed is read from them at the press and never held in state. */
  const handles = useRef(new Map<string, KeyHandle>());
  // The secrets a paste carried, by NAME only: Continue already filed each key in the Vault, and this form
  // takes a `${secret:NAME}` reference — a key's value never reaches this screen.
  const pastedSecrets = prefill?.secrets ?? [];
  const withheld = withheldSentence(prefill?.withheld ?? []);

  /** The Vault names the secret slots are filed under, once each, in the order the form draws them. */
  const vaultNames = [
    ...new Set(
      preset.variables.filter(variable => variable.kind === 'secret').map(variable => variable.secret ?? variable.name),
    ),
  ];
  /** The first key field of the form is the one a key typed in the quick form goes to. */
  const firstKey = vaultNames[0];
  /** The first slot of each Vault name: its key field is drawn right under it. */
  const firstOfName = new Map<string, string>();
  for (const variable of preset.variables)
    if (variable.kind === 'secret' && !firstOfName.has(variable.secret ?? variable.name))
      firstOfName.set(variable.secret ?? variable.name, variable.name);
  /** The keys typed now, by the Vault name each is filed under: read from the key fields at this moment. */
  const typedKeys = (): ReadonlyMap<string, string> => {
    const keys = new Map<string, string>();
    for (const name of vaultNames) {
      const value = handles.current.get(name)?.read().trim() ?? '';
      if (value !== '') keys.set(name, value);
    }
    return keys;
  };
  /** Whether this maker is the person's own endpoint (an address of theirs): its key never shares a name with another's. */
  const ownAddress = preset.variables.some(
    variable => variable.kind === 'plain' && /(BASE_URL|_RESOURCE)$/u.test(variable.name) && variable.required,
  );

  /**
   * The tool a typed ANOTHER address belongs to: the maker's own address was replaced, so the other tools would still send
   * this key to the maker's own address. `undefined` when every address is the maker's own (or the preset has none).
   */
  const addressTool = ((): HarnessKind | undefined => {
    for (const variable of preset.variables) {
      const own = (variable.value ?? '').trim();
      const typedValue = (env[variable.name] ?? '').trim();
      if (variable.kind !== 'plain' || !/BASE_URL$/u.test(variable.name) || own === '') continue;
      if (typedValue !== '' && typedValue !== own && variable.harnesses.length > 0) return variable.harnesses[0];
    }
    return undefined;
  })();
  /** The tool's half alone: nothing of another tool's goes with an address that is not the maker's. */
  const addressOnly: HarnessKind | undefined = preset.halves.length > 1 ? addressTool : undefined;

  /** Adds the login with these slot values (the keys, if any, are in the Vault by now). */
  const addWith = async (slots: Readonly<Record<string, string>>): Promise<void> => {
    let taken: ReadonlySet<string>;
    try {
      taken = new Set((await readLogins(client)).logins.map(login => login.id));
    } catch (error) {
      changes.refuse(refusalSentence(error));
      return;
    }
    const id = suggestLoginId(loginKindOf(harness, preset), label.trim() === '' ? preset.id : label, taken);
    // A variable the preset leaves empty on purpose is sent as its `''`; any other empty one is left out.
    const kept = new Set(preset.variables.filter(variable => variable.allowEmpty).map(variable => variable.name));
    const theirs = (name: string): boolean =>
      addressOnly === undefined ||
      (preset.variables.find(variable => variable.name === name)?.harnesses ?? []).includes(addressOnly);
    const given = Object.fromEntries(
      Object.entries(slots).filter(([name, value]) => theirs(name) && (value.trim() !== '' || kept.has(name))),
    );
    const result = await changes.apply({
      kind: 'login.add',
      id,
      harness: loginKindOf(harness, preset),
      store: 'environment',
      preset: preset.id,
      // Locked to one tool: the login drives that tool's half alone (absent, the daemon enables every half it offers).
      ...(addressOnly !== undefined
        ? { halves: [addressOnly] }
        : lock === undefined || spenderTool === true
          ? {}
          : { halves: [harness] }),
      env: given,
      ...(label.trim() === '' ? {} : { label: label.trim() }),
      ...(cloud.trim() === '' ? {} : { cloudCredential: cloud.trim() }),
    });
    if (result.kind === 'applied') onAdded(id);
  };

  /**
   * Files each typed key in the Vault (the one the person said, or under a name of its own for an endpoint of theirs), writes
   * the reference into its slots, empties what was typed, and adds the login. `answer` is what the person said about a name
   * the Vault already holds.
   */
  const fileAndAdd = async (
    keys: ReadonlyMap<string, string>,
    held: ReadonlySet<string>,
    write: 'new' | 'replace' | 'keep',
  ): Promise<void> => {
    setAsking(null);
    const names = new Map<string, string>();
    if (write !== 'keep') {
      changes.clear();
      try {
        for (const [base, value] of keys) {
          if (ownAddress) {
            // An endpoint of their own: the next free name, even when it is taken in the same moment. No question.
            names.set(base, await saveUnderFreeName(client, base, value, held));
          } else if ((await saveSecret(client, base, value, write === 'replace')) === 'exists') {
            // Saved from somewhere else since the Vault was asked: the same question as if it had been there all along.
            setAsking([...keys.keys()]);
            return;
          }
          // Filed: the key leaves its field the moment it is in the Vault, not when the answer comes back.
          handles.current.get(base)?.clear();
        }
      } catch (error) {
        changes.refuse(refusalSentence(error));
        return;
      }
    } else for (const base of keys.keys()) handles.current.get(base)?.clear();
    const slots = { ...env };
    for (const variable of preset.variables) {
      const base = variable.secret ?? variable.name;
      if (variable.kind === 'secret' && keys.has(base)) slots[variable.name] = `\${secret:${names.get(base) ?? base}}`;
    }
    setEnv(slots);
    await addWith(slots);
  };

  const exclusive = async (work: () => Promise<void>): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await work();
    } finally {
      inFlight.current = false;
    }
  };

  const add = async (): Promise<void> => {
    // A secret slot holds a reference, or a KEY the person pasted: the key goes to the Vault under the name the slot shows
    // and the slot then holds the reference. The value is read here, filed, and dropped; no sentence ever carries it.
    const keys = typedKeys();
    // A slot holds a reference only: a key belongs in the key field, so a slot with anything else is refused, never filed.
    const misplacedSlots = preset.variables.filter(
      variable =>
        variable.kind === 'secret' &&
        !keys.has(variable.secret ?? variable.name) &&
        !isSecretReference(variable.name, env[variable.name] ?? ''),
    );
    const [misplaced] = misplacedSlots;
    if (misplaced !== undefined) {
      // What was typed in the wrong place is not kept: the slot goes back to its reference, so the page holds no copy.
      setEnv({
        ...env,
        ...Object.fromEntries(misplacedSlots.map(variable => [variable.name, secretReference(variable)])),
      });
      changes.refuse(
        `${misplaced.name} takes the name of a saved secret, written as \${secret:NAME}. To give a key, paste it in the key field.`,
      );
      return;
    }
    if (keys.size === 0) {
      await addWith(env);
      return;
    }
    changes.clear();
    let held: ReadonlySet<string>;
    try {
      held = await heldSecretNames(client);
    } catch (error) {
      // Unable to tell what the Vault holds: nothing is written without knowing.
      changes.refuse(refusalSentence(error));
      return;
    }
    for (const value of keys.values()) {
      const issue = keyTextIssue(value, held, preset.origin !== 'built-in');
      if (issue !== undefined) {
        changes.refuse(issue);
        return;
      }
    }
    const clash = [...keys.keys()].filter(name => held.has(name));
    if (clash.length > 0 && !ownAddress) {
      setAsking(clash);
      return;
    }
    await fileAndAdd(keys, held, 'new');
  };

  return (
    <div className="flex flex-col gap-4" data-add-login-form={preset.id}>
      {pastedSecrets.length === 0 ? null : (
        <p role="status" className="m-0 text-cell leading-base text-muted" data-paste-secrets="">
          Your pasted {pastedSecrets.join(', ')} {pastedSecrets.length === 1 ? 'is' : 'are'} in the secret store, and
          the fields below name {pastedSecrets.length === 1 ? 'it' : 'them'} as {`\${secret:NAME}`}.
        </p>
      )}
      {withheld === null ? null : (
        <p role="status" className="m-0 text-cell leading-base text-warn" data-paste-withheld="">
          {withheld}
        </p>
      )}
      {harnesses.length > 1 && lock === undefined && spenderTool !== true ? (
        <HarnessChoice
          label="Listed under"
          harnesses={harnesses}
          value={harness}
          onChange={setHarness}
          {...(toolNames === undefined ? {} : { names: toolNames })}
        />
      ) : null}
      {addressOnly !== undefined ? (
        <p className="m-0 text-cell leading-base text-muted" data-add-login-another-address="">
          Another address: this login works with {harnessWords(addressOnly)?.name ?? addressOnly} only.
        </p>
      ) : null}
      <div className="fy-lg-fields">
        {preset.variables.map(variable => {
          const vaultName = variable.secret ?? variable.name;
          return (
            <Fragment key={variable.name}>
              <label className="fy-lg-field text-cell text-fg">
                <span className="font-mono">{variable.name}</span>
                <input
                  className="kt-input"
                  autoComplete="off"
                  spellCheck={false}
                  {...(variable.kind === 'secret' && !isSecretReference(variable.name, env[variable.name] ?? '')
                    ? { type: 'password', 'data-secret-masked': '' }
                    : {})}
                  value={env[variable.name] ?? ''}
                  onChange={event => {
                    changes.clear();
                    setEnv({ ...env, [variable.name]: event.target.value });
                  }}
                />
                <span className="fy-lg-field__hint text-meta leading-base text-muted">
                  {variable.kind === 'secret'
                    ? `The name of a saved secret, written as \${secret:NAME}. To give a key, paste it in the key field.`
                    : (variable.description ?? (variable.required ? 'Needed.' : 'Optional.'))}
                </span>
              </label>
              {variable.kind === 'secret' && firstOfName.get(vaultName) === variable.name ? (
                <KeyField
                  vaultName={vaultName}
                  handles={handles}
                  disabled={asking !== null}
                  carry={firstKey === vaultName ? carry : undefined}
                />
              ) : null}
            </Fragment>
          );
        })}
        {preset.cloudCredential === undefined ? null : (
          <label className="fy-lg-field text-cell text-fg">
            <span>Cloud credential ({preset.cloudCredential.kinds.join(' or ')})</span>
            <input
              className="kt-input"
              autoComplete="off"
              value={cloud}
              onChange={event => setCloud(event.target.value)}
            />
          </label>
        )}
        <label className="fy-lg-field text-cell text-fg">
          <span>Nickname (optional)</span>
          <input
            className="kt-input"
            autoComplete="off"
            value={label}
            onChange={event => setLabel(event.target.value)}
          />
        </label>
      </div>
      {asking === null ? (
        <ChangeApplyPanel
          machineName="this machine"
          authority={changes.authority}
          busy={changes.busy}
          busyLabel="Adding…"
          refusal={changes.refusal}
          submitLabel={`Add ${preset.label}`}
          onSubmit={() => void exclusive(add)}
          answerRow
        >
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
        </ChangeApplyPanel>
      ) : (
        <div className="flex flex-col gap-2" data-add-login-held={asking.join(' ')}>
          <p role="status" className="m-0 break-words text-cell leading-base text-warn">
            <span className="font-mono">{asking.join(', ')}</span> {asking.length === 1 ? 'is' : 'are'} already in the
            secret store. Keep the key that is there, or replace it with the one you typed?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              data-add-login-keep=""
              onClick={() => void exclusive(() => fileAndAdd(typedKeys(), new Set(), 'keep'))}
            >
              Use the one already there
            </Button>
            <Button
              type="button"
              data-add-login-replace=""
              onClick={() =>
                void exclusive(async () => {
                  const keys = typedKeys();
                  if (asking.some(name => !keys.has(name))) {
                    // A field was emptied while the question stood (the page went to the background): nothing is filed.
                    setAsking(null);
                    changes.refuse(KEY_EMPTIED);
                    return;
                  }
                  await fileAndAdd(keys, new Set(), 'replace');
                })
              }
            >
              Replace it with mine
            </Button>
            <Button type="button" onClick={() => setAsking(null)}>
              Back
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** One tool's sign-in (Claude Code or Codex), drawn inside that tool's tile: an empty login that needs sign-in, which the login's own page then does. */
function SignInForm({
  client,
  onAdded,
  harness,
}: {
  readonly client: LoginsClient;
  readonly onAdded: (id: string) => void;
  readonly harness: HarnessKind;
}) {
  const changes = useLoginChanges(client);
  const [label, setLabel] = useState('');

  const add = async (): Promise<void> => {
    let taken: ReadonlySet<string>;
    try {
      taken = new Set((await readLogins(client)).logins.map(login => login.id));
    } catch (error) {
      changes.refuse(refusalSentence(error));
      return;
    }
    const id = suggestLoginId(harness, label.trim() === '' ? undefined : label, taken);
    const result = await changes.apply({
      kind: 'login.add',
      id,
      harness,
      ...(label.trim() === '' ? {} : { label: label.trim() }),
    });
    if (result.kind === 'applied') onAdded(id);
  };

  return (
    <div className="fy-lg-group" data-add-login-sign-in="">
      <p className="m-0 text-row font-semibold text-fg">Sign in to {harnessName(harness)}</p>
      <div className="fy-lg-fields">
        <label className="fy-lg-field text-cell text-fg">
          <span>Nickname (optional)</span>
          <input
            className="kt-input"
            autoComplete="off"
            value={label}
            placeholder="e.g. studio laptop"
            onChange={event => setLabel(event.target.value)}
          />
          <span className="fy-lg-field__hint text-meta leading-base text-muted">
            It starts as an empty login that needs sign-in; you sign it in next.
          </span>
        </label>
      </div>
      <ChangeApplyPanel
        machineName="this machine"
        authority={changes.authority}
        busy={changes.busy}
        busyLabel="Adding…"
        refusal={changes.refusal}
        submitLabel={`Add a ${harnessName(harness)} login`}
        onSubmit={() => void add()}
        answerRow
      />
    </div>
  );
}

export function AddLoginPanel({ client, onAdded, harness, keysOnly, setup }: AddLoginPanelProps) {
  if (harness !== undefined && keysOnly === true)
    return <AddAnyLogin client={client} lock={harness} {...(onAdded === undefined ? {} : { onAdded })} />;
  if (harness !== undefined)
    return <LockedAddLogin client={client} harness={harness} {...(setup === true ? { setup } : {})} />;
  return <AddAnyLogin client={client} {...(onAdded === undefined ? {} : { onAdded })} />;
}

/**
 * One tool's own sign-in: the one press, with the optional name and the other providers folded away (closed). The name
 * goes on the login the press makes; the other providers are read the first time that fold is opened.
 */
function LockedAddLogin({
  client,
  harness,
  setup,
}: {
  readonly client: LoginsClient;
  readonly harness: HarnessKind;
  readonly setup?: boolean;
}) {
  const [label, setLabel] = useState('');
  const [opened, setOpened] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-4" data-add-login-locked={harness}>
      <HarnessSignInEmbed
        client={client}
        harness={harness}
        {...(setup === true ? { setup } : {})}
        {...(label.trim() === '' ? {} : { label: label.trim() })}
        beforeMake={
          <details className="min-w-0" data-add-login-name="">
            <summary className="cursor-pointer text-cell font-semibold text-fg">Name it (optional)</summary>
            <label className="fy-lg-field mt-2 text-cell text-fg">
              <span className="sr-only">Name</span>
              <input
                className="kt-input"
                autoComplete="off"
                value={label}
                placeholder="e.g. studio laptop"
                onChange={event => setLabel(event.target.value)}
              />
            </label>
          </details>
        }
      />
      <details
        className="min-w-0"
        data-add-login-other-ways=""
        onToggle={event => {
          if (event.currentTarget.open) setOpened(true);
        }}
      >
        <summary className="cursor-pointer text-cell font-semibold text-fg">Other ways to sign in</summary>
        <div className="mt-3">{opened ? <AddAnyLogin client={client} lock={harness} /> : null}</div>
      </details>
    </div>
  );
}

function AddAnyLogin({
  client,
  onAdded,
  lock,
}: Omit<AddLoginPanelProps, 'harness'> & {
  /** Offer only this tool's providers, and make every login for it. */
  readonly lock?: HarnessKind;
}) {
  // A lock that is not one of the two CLIs is a registered tool's key: its providers are the ones that tool says it spends.
  const spenderTool = lock !== undefined && !isSupportedHarnessKey(lock);
  const [catalog, setCatalog] = useState<ProviderPresetCatalog | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  // A paste is held for the preset it picked and for no other: another preset's form never reads it.
  const [held, setHeld] = useState<{ readonly presetId: string; readonly prefill: Prefill } | undefined>(undefined);
  const [added, setAdded] = useState<string | null>(null);
  // The tool whose providers alone are listed (an Other tools tile with several).
  const [only, setOnly] = useState<string | null>(null);
  // The provider whose full form was asked for from its quick form (More fields…).
  const [more, setMore] = useState<string | null>(null);
  /** The key typed in the quick field when More fields… was pressed: in this page's memory only, taken the moment the full form uses it. */
  const carried = useRef<string>('');
  // The fold around the other tools and the provider list (full page only).
  const [moreOpen, setMoreOpen] = useState(false);
  const fold = useRef<HTMLDetailsElement>(null);
  /** A tool's tile that points at "the providers below": open the fold and bring it into view. */
  const showProviders = (): void => {
    setMoreOpen(true);
    globalThis.setTimeout(() => fold.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 0);
  };

  useEffect(() => {
    let alive = true;
    readPresets(client).then(
      read => {
        if (alive)
          setCatalog(
            lock === undefined
              ? read
              : spenderTool
                ? { ...read, presets: presetsSpentBy(read, lock) }
                : {
                    ...read,
                    presets: read.presets
                      .filter(preset => usableHarnesses(preset).includes(lock))
                      .map(preset => lockedPreset(preset, lock)),
                  },
          );
      },
      (error: unknown) => {
        if (alive) setFailure(refusalSentence(error));
      },
    );
    return () => {
      alive = false;
    };
  }, [client, lock, spenderTool]);

  const done = (id: string): void => {
    setAdded(id);
    setChoosing(null);
    setHeld(undefined);
    setMore(null);
    onAdded?.(id);
  };

  // The paste screen replaces the list; its Continue opens the form it picked, prefilled.
  if (choosing === 'paste' && catalog !== null)
    return (
      <section className="flex min-w-0 flex-col gap-3" data-add-login="">
        <PasteVariables
          client={client}
          presets={catalog.presets}
          onBack={() => {
            setHeld(undefined);
            setChoosing(null);
          }}
          onContinue={(presetId, filled) => {
            setHeld({ presetId, prefill: filled });
            setChoosing(presetId);
          }}
        />
      </section>
    );

  // A tile folds the grid to its provider's own form.
  const picked = catalog?.presets.find(preset => preset.id === choosing && preset.offered.available);
  if (picked !== undefined) {
    const close = (): void => {
      setHeld(undefined);
      setChoosing(null);
      setMore(null);
    };
    // A paste's prefill, or More fields…, goes to the full form; otherwise a key-only preset asks for its key alone.
    const keyFields =
      more === picked.id || (held !== undefined && held.presetId === picked.id) ? undefined : quickKeyFields(picked);
    return (
      <section className="flex min-w-0 flex-col gap-3" data-add-login="">
        <div className="fy-lg-group" data-add-login-preset={picked.id}>
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-row font-semibold text-fg">{picked.label}</span>
          </span>
          <span className="text-cell leading-base text-muted">{picked.summary}</span>
          {/* A page for ONE tool speaks of the key alone; the full page says which tools the maker works with, from its halves. */}
          {lock === undefined && worksWith(picked) !== '' ? (
            <span className="text-cell leading-base text-muted" data-add-login-works-with="">
              Works with {worksWith(picked)}.
            </span>
          ) : null}
          {keyFields !== undefined ? (
            <QuickKeyForm
              client={client}
              preset={picked}
              variable={keyFields.key}
              addresses={keyFields.addresses}
              onAdded={done}
              onCancel={close}
              onMore={typedKey => {
                carried.current = typedKey;
                setMore(picked.id);
              }}
              {...(lock === undefined ? {} : { lock })}
              {...(spenderTool ? { spenderTool } : {})}
            />
          ) : (
            <PresetForm
              client={client}
              preset={picked}
              {...(held === undefined || held.presetId !== picked.id ? {} : { prefill: held.prefill })}
              {...(lock === undefined ? {} : { lock })}
              {...(spenderTool ? { spenderTool } : {})}
              toolNames={Object.fromEntries((catalog?.tools ?? []).map(tool => [tool.key, tool.label]))}
              {...(carried.current === ''
                ? {}
                : {
                    carry: {
                      value: carried.current,
                      taken: () => {
                        carried.current = '';
                      },
                    },
                  })}
              onAdded={done}
              onCancel={close}
            />
          )}
        </div>
      </section>
    );
  }

  // The provider list: shown straight away inside a tool's own panel, and behind one fold on the full page, so the tools are not followed by
  // a wall of 25 providers. The tools themselves stand on the page, never in the fold.
  const providers = (
    <>
      {catalog === null ? (
        failure === null && <Loading kind="bar" label="Reading the providers…" />
      ) : (
        <ProviderGrid
          presets={only === null ? catalog.presets : providersOfTool(catalog, only)}
          onPick={setChoosing}
          onPaste={() => setChoosing('paste')}
        />
      )}
    </>
  );

  return (
    <section className="fy-lg-groups min-w-0" data-add-login="">
      {added === null ? null : (
        <p role="status" className="m-0 text-cell leading-base text-ok" data-add-login-done="">
          Added {added}.
        </p>
      )}
      {lock === undefined ? (
        <p className="m-0 text-cell leading-base text-muted" data-add-login-explainer="">
          A login is how a tool proves who is paying: an account sign-in or an API key. A tool (Claude Code, Codex,
          OpenCode…) is the program that uses it.
        </p>
      ) : null}
      {/* Every tool stands here in the one tool order, Claude Code and Codex among them, not behind the fold. */}
      {lock === undefined && catalog !== null && only === null ? (
        <ToolTiles
          catalog={catalog}
          ownAccounts={(key, daemon) => <AddToolAccount client={client} daemon={daemon} tool={key} />}
          signIn={key => <SignInForm client={client} onAdded={done} harness={key as HarnessKind} />}
          onPick={key => {
            const list = providersOfTool(catalog, key);
            if (list.length === 1 && list[0] !== undefined) setChoosing(list[0].id);
            else setOnly(key);
          }}
          onShowProviders={showProviders}
        />
      ) : null}
      {/* The tool list could not be read: the two sign-ins still stand, so adding an account never waits on it. */}
      {lock === undefined && catalog === null
        ? HARNESSES.map(key => <SignInForm key={key} client={client} onAdded={done} harness={key} />)
        : null}
      {failure === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-warn">
          {failure}
        </p>
      )}
      {lock === undefined ? (
        <details
          ref={fold}
          className="min-w-0"
          data-add-login-more=""
          open={moreOpen || only !== null}
          onToggle={event => setMoreOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer text-row font-semibold text-fg">API keys and providers</summary>
          <div className="fy-lg-groups mt-3">{providers}</div>
        </details>
      ) : (
        providers
      )}
    </section>
  );
}
