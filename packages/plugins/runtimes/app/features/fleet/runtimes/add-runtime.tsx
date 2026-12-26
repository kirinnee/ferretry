/**
 * Add runtime: ONE SHORT FORM. The login that pays (or a new one), the harness it runs in (only those that can use that login, one
 * picked), the model, and the name, which is filled in and can be changed. How its ferrets work beyond the model (a profile) is under
 * "More", already picked. The stored id is made for the person and never typed or shown.
 *
 * A missing login is added IN PLACE ("Add a new login" opens Logins' add-login panel right under the field, through the slot this page
 * offers) and comes back picked; a login that needs sign-in is signed in under it the same way.
 */

import { inToolOrder } from '@ferretry/plugin-logins/contract';
import { ChevronLeft } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { harnessName } from '../../../../contract/harness-words.ts';
import {
  type LayeredProfileView,
  type MachineView,
  type RuntimeView,
  modelWords,
  profileDisplayName,
  terminalSignInWords,
} from '../../../../contract/index.ts';
import { madeByFerretry, notChosen } from '../../../lib/chosen-runtimes.ts';
import { harnessAbout } from '../../../lib/harness-about.ts';
import { loginWords } from '../../../../contract/index.ts';
import { credentialHarnesses, HARNESSES, type HarnessKind } from '../../../lib/logins-view.ts';
import { freshName, nameTaken, runtimeWords } from '../../../../contract/index.ts';
import { Button, cn, SelectBox } from '../../../ui.ts';
import { AccountStatus } from '../shell/account-status.tsx';
import { type AccountChanges, ChangeApplyPanel } from '../shell/apply-change-panel.tsx';
import { AddLoginSlot, MachineSignInSlot, MissingToolSlot, SignInSlot } from './add-runtime-login-slots.tsx';
import type { MachineData } from './machine-data.ts';
import { LONGEST_NAME } from './rename-in-place.tsx';
import {
  harnessInstalled,
  machineSignInLogins,
  type PickableLogin,
  profileFit,
  sameLoginAndProfile,
  sharedAccountWords,
  suggestedRuntimeName,
  uniqueName,
} from './runtimes-model.ts';

/** What the person has changed; every field not touched follows the ones above it. */
interface Draft {
  readonly login: string | null;
  readonly harness: HarnessKind | null;
  readonly model: string | null;
  readonly profile: string | null;
  readonly name: string | null;
}

const EMPTY: Draft = { login: null, harness: null, model: null, profile: null, name: null };

export interface AddRuntimeFormProps {
  readonly data: MachineData;
  readonly reload: () => Promise<MachineData | null>;
  readonly changes: AccountChanges;
  readonly machine: MachineView | null;
  readonly machineName: string;
  readonly online: boolean;
  /** The login (or the tool that holds its own sign-in) the form opens on. */
  readonly on?: string;
  /** The runtime was made: its stored name. */
  readonly onMade: (name: string) => void;
}

/** One labelled field. */
function Field({
  title,
  name,
  htmlFor,
  children,
}: {
  readonly title: string;
  readonly name: string;
  readonly htmlFor: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-add-runtime-part={name}>
      <label htmlFor={htmlFor} className="text-ui font-semibold text-fg">
        {title}
      </label>
      {children}
    </div>
  );
}

/** The model a profile starts a runtime on, read from its model set component; `undefined` when it has none to name. */
const profileModel = (profile: LayeredProfileView, data: MachineData): string | undefined => {
  const reference = profile.layers.findLast(layer => layer.startsWith('modelSets/'));
  const found = data.components?.kinds
    .flatMap(kind => kind.components)
    .find(component => component.reference === reference);
  return found?.detail.kind === 'modelSets' ? found.detail.default : undefined;
};

interface ModelChoice {
  readonly id: string;
  readonly label?: string | undefined;
  readonly available?: boolean | undefined;
}

/** The form alone, for any page that places it: it asks, adds, and says which one it made. */
export function AddRuntimeForm({
  data,
  reload,
  changes,
  machine,
  machineName,
  online,
  onMade,
  on,
}: AddRuntimeFormProps) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [made, setMade] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const id = useId();
  const runtimes = data.runtimes.runtimes;
  const { logins } = data.credentials;
  const unasked = notChosen(runtimes, logins, machine?.defaultRuntime);
  const listed = runtimes.filter(runtime => !unasked.has(runtime.name));
  const words = runtimeWords(listed, logins, runtimes);

  const registered = new Set(machine?.tools.map(tool => tool.harness) ?? HARNESSES);
  // Claude first, then Codex, then the keys only another harness can use.
  const ordered = HARNESSES.flatMap(harness => logins.filter(item => item.harness === harness));
  const credentials: readonly PickableLogin[] = [
    ...ordered,
    ...inToolOrder(
      logins.filter(login => !ordered.includes(login) && login.harnesses.some(key => registered.has(key))),
      login => login.harness,
    ),
    // A tool whose own CLI holds the machine's sign-in has no login record: it is picked here by what the machine says of it.
    ...machineSignInLogins(machine),
  ];
  const credential =
    credentials.find(item => item.id === draft.login) ?? credentials.find(item => item.id === on) ?? credentials[0];
  const names = loginWords(runtimes, logins, true);
  const loginName = (item: PickableLogin): string => item.machine?.label ?? names.get(item.id)?.name ?? item.id;

  // Only the harnesses on this machine that can use this login: one nobody put here is not named (owner, 2026-12-22). With none of them
  // here it says which it needs. With more than one nothing is chosen beforehand: which one is the person's choice, not ours.
  const installed = (key: HarnessKind): boolean => harnessInstalled(machine, key);
  const usable = credential === undefined ? [] : credentialHarnesses(credential).filter(key => registered.has(key));
  const here = usable.filter(installed);
  // The one tool order (Logins' tool-order.ts), whether the tool is here or not.
  const harnesses = inToolOrder(here.length === 0 ? usable : here, key => key);
  const onLogin = (key: HarnessKind, all: readonly RuntimeView[]) =>
    all.find(item => item.credential.id === credential?.id && item.harness === key);
  const harness = harnesses.length === 1 ? harnesses[0] : harnesses.find(key => key === draft.harness);
  const harnessLabel = (key: HarnessKind): string =>
    machine?.tools.find(tool => tool.harness === key)?.label ?? harnessName(key);
  const native = harness !== undefined && !HARNESSES.includes(harness);

  // What the daemon checks a model against: a runtime already on this login and harness says it with its names, else the harness does.
  const known = harness === undefined ? undefined : onLogin(harness, runtimes);
  const choices: readonly ModelChoice[] =
    known?.discovery?.choices ??
    known?.models?.choices ??
    machine?.nativeModels
      ?.find(item => item.login === credential?.id && item.harness === harness)
      ?.models.map(model => ({ id: model })) ??
    [];
  const fitting = data.profiles.profiles.filter(
    profile =>
      harness !== undefined &&
      profileFit(profile, harness, registered.has(harness), { model: profileModel(profile, data), choices }).fits,
  );
  const like = (name: string | undefined) => fitting.find(profile => profile.name === name);
  const standing = runtimes.find(runtime => runtime.name === machine?.defaultRuntime);
  const profile = like(draft.profile ?? undefined) ?? like(known?.profile) ?? like(standing?.profile) ?? fitting[0];
  // Another harness takes no Claude or Codex profile: with none of its own yet, a plain one is made with the runtime.
  const plain = native && profile === undefined;
  const freePlain = (): string => {
    const taken = new Set(data.profiles.profiles.map(item => item.name));
    let name = 'plain';
    for (let number = 2; taken.has(name); number += 1) name = `plain-${String(number)}`;
    return name;
  };
  const profileName = profile?.name ?? (plain ? freePlain() : undefined);
  // What it starts on with nothing picked: a runtime like it says so, else its profile.
  const standingModel = known?.discovery?.default ?? known?.models?.default;
  const startsOn =
    known !== undefined && known.profile === profile?.name && standingModel !== undefined
      ? standingModel
      : profile === undefined
        ? undefined
        : (profileModel(profile, data) ?? standingModel);
  const offered = choices.filter(choice => choice.available !== false);
  const model = draft.model ?? (offered.some(choice => choice.id === startsOn) ? startsOn : undefined);

  // Beside another harness of the person's own, the one Ferretry made for this login is one nobody chose (`notChosen`): it leaves the
  // list, so its name is free again. Beside a second one of its own harness family it stays: two on one login are two.
  const automatic = madeByFerretry(logins);
  const leaving = listed.find(
    item =>
      native &&
      automatic.has(item.name) &&
      item.credential.id === credential?.id &&
      item.name !== machine?.defaultRuntime,
  );
  const kept = new Map([...words].filter(([stored]) => stored !== leaving?.name));
  // A machine sign-in other runtimes already use: the new one shares that account, so it is named after it (antigravity-2) and says so.
  const sharing =
    credential?.machine === undefined ? [] : runtimes.filter(runtime => runtime.credential.id === credential.id);
  const called = new Set(runtimes.flatMap(runtime => [runtime.name, (runtime.label ?? runtime.name).toLowerCase()]));
  const name =
    draft.name ??
    (credential === undefined
      ? ''
      : sharing.length > 0
        ? uniqueName(`${credential.id}-${String(sharing.length + 1)}`, called)
        : freshName(kept, loginName(credential)));
  const typed = name.trim();
  const taken = nameTaken(kept, typed);

  const set = (patch: Partial<Draft>): void => {
    changes.clear();
    setDraft(current => ({ ...current, ...patch }));
  };
  const pickLogin = (login: string): void => set({ login, harness: null, model: null, profile: null });
  // A login added in place: re-read the machine so it is listed, close the panel, and come back with it picked.
  const added = (login: string): void => {
    void reload().then(() => {
      setAdding(false);
      pickLogin(login);
    });
  };

  // Added, but one thing is left to do before a ferret can start on it: that thing is here, never a surprise at the start.
  if (made !== null) {
    const runtime = runtimes.find(item => item.name === made);
    const tool = machine?.tools.find(item => item.harness === runtime?.harness && item.signIn === 'machine');
    return (
      <section className="flex min-w-0 flex-col gap-4" data-add-runtime="" data-add-runtime-made={made}>
        <div role="status" className="kt-panel flex flex-col gap-2 p-panel" data-add-runtime-done="">
          <p className="m-0 text-row font-semibold text-ok">{words.get(made)?.name ?? made} is added</p>
          {tool === undefined || runtime === undefined ? (
            <p className="m-0 text-ui text-muted">Sign in to its login before you start a ferret on it.</p>
          ) : (
            <>
              <p className="m-0 text-ui text-muted" data-add-runtime-machine-sign-in="">
                {tool.label} signs in once for the whole computer. Sign in below, then start a ferret on it.
              </p>
              <MachineSignInSlot tool={tool.harness} />
            </>
          )}
        </div>
        <div>
          <Button type="button" variant="primary" data-add-runtime-finish="" onClick={() => onMade(made)}>
            Done
          </Button>
        </div>
      </section>
    );
  }

  const needsSignIn = credential?.status.word === 'needs_sign_in';
  const ready = credential !== undefined && profileName !== undefined && typed !== '' && !taken;
  const create = async (): Promise<void> => {
    if (credential === undefined || harness === undefined || profileName === undefined) return;
    const stored = suggestedRuntimeName(harness, profileName, runtimes);
    const result = await changes.apply({
      kind: 'runtime.put',
      name: stored,
      label: typed,
      credential: credential.id,
      profile: profileName,
      ...(plain ? { createPlainProfile: true as const } : {}),
      ...(usable.length > 1 || native ? { harness } : {}),
      ...(model === undefined || model === startsOn ? {} : { model }),
      create: true,
      // Two runtimes on one login are two rows: nothing to ask.
      ...(sameLoginAndProfile(runtimes, credential.id, profileName) === undefined ? {} : { addAnother: true }),
    });
    if (result.kind !== 'applied') return;
    await reload();
    if (needsSignIn || credential.machine !== undefined) setMade(stored);
    else onMade(stored);
  };

  const statusWords =
    credential === undefined ? undefined : terminalSignInWords(credential.store, credential.status.word);
  return (
    <section className="flex min-w-0 flex-col gap-5" data-add-runtime="">
      <Field title="Login" name="login" htmlFor={`${id}-login`}>
        {credentials.length === 0 ? (
          <p className="m-0 text-ui text-muted" data-add-runtime-no-logins="">
            There is no login on {machineName} yet.
          </p>
        ) : (
          <span className="contents" data-add-runtime-credential-select="">
            <SelectBox
              id={`${id}-login`}
              label="Login"
              value={credential?.id ?? ''}
              onChange={pickLogin}
              options={credentials.map(item => {
                const who = names.get(item.id)?.who;
                return { value: item.id, label: loginName(item), ...(who === undefined ? {} : { hint: who }) };
              })}
            />
          </span>
        )}
        {credential === undefined || credential.status.word === 'ready' ? null : (
          <span className="inline-flex items-center gap-1 text-ui text-muted" data-add-runtime-login-sub="">
            <AccountStatus
              word={credential.status.word}
              showLabel
              {...(credential.machine !== undefined
                ? { label: credential.machine.signedIn }
                : statusWords !== undefined
                  ? { label: statusWords }
                  : credential.store === 'environment' && credential.status.word === 'needs_sign_in'
                    ? { label: 'Needs a key' }
                    : {})}
            />
          </span>
        )}
        {needsSignIn && credential !== undefined ? (
          <div data-add-runtime-needs-sign-in="">
            <SignInSlot
              machineName={machineName}
              login={credential.id}
              harness={credential.harness}
              onSignedIn={() => void reload()}
            />
          </div>
        ) : null}
        {credential?.machine === undefined ? null : <MachineSignInSlot tool={credential.harness} />}
        <AddLoginSlot machineName={machineName} open={adding} onOpenChange={setAdding} onAdded={added} />
      </Field>

      {harnesses.length === 0 ? null : (
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" data-add-runtime-part="harness">
          <legend className="mb-2 p-0 text-ui font-semibold text-fg">
            {harnesses.length === 1 ? 'Harness' : 'Harness: pick one'}
          </legend>
          <div className="flex min-w-0 flex-col gap-2">
            {harnesses.map(key => (
              <label
                key={key}
                className={cn(
                  'kt-panel flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 px-3 py-3',
                  key === harness && 'border-accent',
                )}
                data-add-runtime-harness={key}
              >
                <input
                  type="radio"
                  className="mt-1 shrink-0"
                  name={`${id}-harness`}
                  checked={key === harness}
                  onChange={() => set({ harness: key, model: null, profile: null })}
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-ui font-medium text-fg">
                    {harnessLabel(key)}
                    {installed(key) ? null : <span className="font-normal text-warn"> not installed</span>}
                  </span>
                  {harnessAbout(key) === undefined ? null : (
                    <span className="text-ui text-muted" data-add-runtime-harness-about="">
                      {harnessAbout(key)}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {harness === undefined || installed(harness) ? null : (
        <MissingToolSlot harness={harness} label={harnessLabel(harness)} onInstalled={() => void reload()} />
      )}

      {harness === undefined || offered.length === 0 ? null : (
        <Field title="Model" name="model" htmlFor={`${id}-model`}>
          <span className="contents" data-add-runtime-model-select="">
            <SelectBox
              id={`${id}-model`}
              label="Model"
              value={model ?? ''}
              onChange={next => set({ model: next === '' ? null : next })}
              options={[
                ...(startsOn === undefined || !offered.some(choice => choice.id === startsOn)
                  ? [
                      {
                        value: '',
                        label: native ? 'Pick it when I start a ferret' : `Leave it to ${harnessLabel(harness)}`,
                      },
                    ]
                  : []),
                ...offered.map(choice => ({ value: choice.id, label: modelWords(choice.id, choices) })),
              ]}
            />
          </span>
        </Field>
      )}

      {credential === undefined ? null : (
        <Field title="Name" name="name" htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            className="kt-input min-h-[44px] w-full"
            autoComplete="off"
            maxLength={LONGEST_NAME}
            aria-invalid={taken}
            aria-describedby={taken ? `${id}-taken` : undefined}
            data-add-runtime-name=""
            value={name}
            onChange={event => set({ name: event.target.value })}
          />
          {taken ? (
            <p className="m-0 text-ui text-err" id={`${id}-taken`} role="alert" data-add-runtime-name-taken="">
              {typed} is already the name of another runtime.
            </p>
          ) : null}
          {sharing.length === 0 || typed === '' ? null : (
            <p className="m-0 text-ui text-muted" data-add-runtime-shared-account="">
              {sharedAccountWords([...sharing.map(runtime => runtime.label ?? runtime.name), typed])}
            </p>
          )}
        </Field>
      )}

      {fitting.length < 2 ? null : (
        <details className="min-w-0" data-add-runtime-more="">
          <summary className="min-h-[44px] cursor-pointer content-center text-ui font-semibold text-fg">More</summary>
          <Field title="How its ferrets work" name="profile" htmlFor={`${id}-profile`}>
            <span className="contents" data-add-runtime-profile-select="">
              <SelectBox
                id={`${id}-profile`}
                label="How its ferrets work"
                value={profile?.name ?? ''}
                onChange={next => set({ profile: next, model: null })}
                options={fitting.map(item => ({ value: item.name, label: profileDisplayName(item.name) }))}
              />
            </span>
          </Field>
        </details>
      )}

      {leaving === undefined ? null : (
        <p className="m-0 text-ui text-muted" data-add-runtime-leaving="">
          This takes the place of {words.get(leaving.name)?.name} ({words.get(leaving.name)?.harness}), which Ferretry
          made for this login. Rename that one first if you want to keep both.
        </p>
      )}

      <ChangeApplyPanel
        machineName={machineName}
        authority={changes.authority}
        busy={changes.busy}
        busyLabel="Adding…"
        refusal={changes.refusal}
        submitLabel="Add runtime"
        disabled={!ready || !online}
        onSubmit={() => void create()}
      />
    </section>
  );
}

export interface AddRuntimeProps extends Omit<AddRuntimeFormProps, 'onMade'> {
  /** Back to the list. */
  readonly onFinish: () => void;
}

/** The form as a page of Settings › Runtimes. */
export function AddRuntime({ onFinish, ...form }: AddRuntimeProps) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="kt-btn--flush-start"
          data-page-back=""
          onClick={onFinish}
        >
          <ChevronLeft size={16} aria-hidden="true" />
          Runtimes
        </Button>
        <h3 className="m-0 mt-2 text-title font-semibold text-fg">Add runtime</h3>
      </div>
      <AddRuntimeForm {...form} onMade={onFinish} />
    </div>
  );
}
