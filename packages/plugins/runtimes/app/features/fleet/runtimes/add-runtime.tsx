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
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { harnessName } from '../../../../contract/harness-words.ts';
import {
  type LayeredProfileView,
  type MachineView,
  type RuntimeView,
  modelWords,
  profileDisplayName,
  terminalSignInWords,
} from '../../../../contract/index.ts';
import { planWarning } from '@ferretry/plugin-logins/contract';
import { madeByFerretry, notChosen } from '../../../lib/chosen-runtimes.ts';
import { loginWords } from '../../../../contract/index.ts';
import { credentialHarnesses, HARNESSES, type HarnessKind } from '../../../lib/logins-view.ts';
import { freshName, nameTaken, runtimeWords } from '../../../../contract/index.ts';
import { ActionRow, Button, cn, SelectBox } from '../../../ui.ts';
import { type AccountChanges, ChangeApplyPanel } from '../shell/apply-change-panel.tsx';
import { AddLoginSlot, MachineSignInSlot, MissingToolSlot, SignInSlot } from './add-runtime-login-slots.tsx';
import type { MachineData } from './machine-data.ts';
import { launchHref } from './launch-href.ts';
import { currentDaemon, followInApp } from '../shell/machine-route.ts';
import { LONGEST_NAME } from './rename-in-place.tsx';
import {
  harnessInstalled,
  machineSignInLogins,
  ownAccountLogins,
  offeredAgents,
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
  /** Back to the list without adding. */
  readonly onCancel?: () => void;
}

/**
 * What the page opens on: `<agent>` or `<agent>:<account>` (a link from an agent's Add, or from an account's "Use it with"), else an
 * older link that names an account only. The agent is known only if the machine's registry names it.
 */
const splitOn = (
  on: string | undefined,
  registered: ReadonlySet<string>,
): { readonly agent?: HarnessKind; readonly account?: string } => {
  if (on === undefined) return {};
  const [first = '', ...rest] = on.split(':');
  if (!registered.has(first)) return { account: on };
  const account = rest.join(':');
  return { agent: first as HarnessKind, ...(account === '' ? {} : { account }) };
};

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
  onCancel,
  on,
}: AddRuntimeFormProps) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [made, setMade] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The first account of an agent that had none: the row is made by itself once it shows (no form between a finished sign-in and a ready row).
  const [autoFor, setAutoFor] = useState<string | null>(null);
  const autoRun = useRef<() => boolean>(() => false);
  useEffect(() => {
    if (autoFor === null) return;
    if (autoRun.current()) setAutoFor(null);
  });
  const id = useId();
  const runtimes = data.runtimes.runtimes;
  const { logins } = data.credentials;
  const unasked = notChosen(runtimes, logins, machine?.defaultRuntime);
  const listed = runtimes.filter(runtime => !unasked.has(runtime.name));
  const accounts = ownAccountLogins(data.accounts);
  const words = runtimeWords(listed, [...logins, ...accounts], runtimes);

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
    ...accounts,
  ];
  // The page opens on an agent, and the accounts that agent can use are the ones offered: another agent's accounts are never listed.
  const opened = splitOn(on, registered);
  const agent = draft.harness ?? opened.agent;
  // Offered newly only for the agents the daemon offers it for; an account the link names stays allowed when the agent can run it.
  const candidates =
    agent === undefined
      ? credentials
      : credentials.filter(
          item =>
            offeredAgents(item).includes(agent) ||
            (item.id === opened.account && credentialHarnesses(item).includes(agent)),
        );
  // A link whose account the agent cannot use picks none: the person chooses.
  const credential =
    candidates.find(item => item.id === draft.login) ??
    (opened.account === undefined ? candidates[0] : candidates.find(item => item.id === opened.account));
  const names = loginWords(runtimes, logins, true);
  const loginName = (item: PickableLogin): string =>
    item.machine?.label ?? item.account?.label ?? names.get(item.id)?.name ?? item.id;

  // Only the harnesses on this machine that can use this login: one nobody put here is not named (owner, 2026-12-22). With none of them
  // here it says which it needs. With more than one nothing is chosen beforehand: which one is the person's choice, not ours.
  const installed = (key: HarnessKind): boolean => harnessInstalled(machine, key);
  const usable =
    agent !== undefined
      ? [agent]
      : credential === undefined
        ? []
        : offeredAgents(credential).filter(key => registered.has(key));
  const here = usable.filter(installed);
  // The one tool order (Logins' tool-order.ts), whether the tool is here or not.
  const harnesses = inToolOrder(here.length === 0 ? usable : here, key => key);
  const onLogin = (key: HarnessKind, all: readonly RuntimeView[]) =>
    all.find(item => item.credential.id === credential?.id && item.harness === key);
  const harness = harnesses.length === 1 ? harnesses[0] : harnesses.find(key => key === draft.harness);
  const harnessLabel = (key: HarnessKind): string =>
    machine?.tools.find(tool => tool.harness === key)?.label ?? harnessName(key);
  const native = harness !== undefined && !HARNESSES.includes(harness);
  // One plain line, asking nothing: the maker's plan does not list this agent (plan-rules.ts owns it); said once the account AND the agent stand.
  const planLogin = credential === undefined ? undefined : logins.find(item => item.id === credential.id);
  const planLine = planLogin === undefined || harness === undefined ? undefined : planWarning(planLogin, harness);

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
  // An account other coding agents already use (a sign-in of this computer, a key, a plan): the new one shares it and its limits, and says so.
  const sharing =
    credential === undefined
      ? []
      : runtimes.filter(runtime => runtime.credential.id === credential.id && runtime.name !== leaving?.name);
  const called = new Set(runtimes.flatMap(runtime => [runtime.name, (runtime.label ?? runtime.name).toLowerCase()]));
  // A second one on the sign-in of this computer is named after it (antigravity-2); any other account's name is made from the account's.
  const suggested =
    credential === undefined
      ? ''
      : credential.machine !== undefined && sharing.length > 0
        ? uniqueName(`${credential.id}-${String(sharing.length + 1)}`, called)
        : freshName(kept, loginName(credential));
  const name = draft.name ?? suggested;
  const typed = name.trim();
  const taken = nameTaken(kept, typed);

  const set = (patch: Partial<Draft>): void => {
    changes.clear();
    setAutoFor(null);
    setDraft(current => ({ ...current, ...patch }));
  };
  const pickLogin = (login: string): void =>
    set({ login, model: null, profile: null, ...(opened.agent === undefined ? { harness: null } : {}) });
  // A login added in place: re-read the machine so it is listed, close the panel, and come back with it picked.
  const added = (login: string): void => {
    const first = candidates.length === 0;
    void reload().then(() => {
      setAdding(false);
      pickLogin(login);
      if (first) setAutoFor(login);
    });
  };

  // Added: ready. The one thing that can be left is a sign-in of this computer; it is here, never a surprise at the start.
  if (made !== null) {
    const runtime = runtimes.find(item => item.name === made);
    const tool = machine?.tools.find(
      item => item.harness === runtime?.harness && item.signIn === 'machine' && runtime.credential.id === item.harness,
    );
    const needs = runtime?.credential.status === 'needs_sign_in';
    return (
      <section className="flex min-w-0 flex-col gap-4" data-add-runtime="" data-add-runtime-made={made}>
        <div role="status" className="kt-panel flex flex-col gap-2 p-panel" data-add-runtime-done="">
          <p className="m-0 text-row font-semibold text-ok">{words.get(made)?.name ?? made} is ready</p>
          {tool !== undefined ? (
            <>
              <p className="m-0 text-ui text-muted" data-add-runtime-machine-sign-in="">
                {tool.label} signs in once on this computer. Not signed in yet? Sign in below.
              </p>
              <MachineSignInSlot tool={tool.harness} />
            </>
          ) : needs ? (
            <p className="m-0 text-ui text-muted">Sign in to its account before you start a ferret on it.</p>
          ) : (
            <p className="m-0 text-ui text-muted">Start a ferret on it now, or later from New ferret.</p>
          )}
        </div>
        <ActionRow
          secondary={
            <Button type="button" variant="secondary" data-add-runtime-finish="" onClick={() => onMade(made)}>
              Back to Runtimes
            </Button>
          }
          primary={
            runtime === undefined || needs ? undefined : (
              <a
                href={launchHref(currentDaemon(), runtime.wrapper)}
                onClick={event => followInApp(event)}
                className="kt-btn justify-center no-underline hover:no-underline"
                data-variant="primary"
                data-add-runtime-start=""
              >
                Start a ferret
              </a>
            )
          }
        />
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
      // A name is kept only when the person changed the filled-in one: nobody's typing is never saved as a name (a row would say its account twice).
      // (A second runtime on the sign-in of this computer is the exception: its name, antigravity-2, is how it is told apart.)
      ...(typed === suggested.trim() && !(credential.machine !== undefined && sharing.length > 0)
        ? {}
        : { label: typed }),
      credential: credential.id,
      profile: profileName,
      ...(plain ? { createPlainProfile: true as const } : {}),
      ...(credentialHarnesses(credential).length > 1 || native ? { harness } : {}),
      ...(model === undefined || model === startsOn ? {} : { model }),
      create: true,
      // Two runtimes on one login are two rows: nothing to ask.
      ...(sameLoginAndProfile(runtimes, credential.id, profileName) === undefined ? {} : { addAnother: true }),
    });
    if (result.kind !== 'applied') return;
    await reload();
    setMade(stored);
  };

  const agentLabel = harness === undefined ? undefined : harnessLabel(harness);
  // Ready to be made by itself: this account is the one just added, nothing is held back, and no sign-in is left.
  autoRun.current = (): boolean => {
    if (autoFor === null || credential?.id !== autoFor || !ready || !online || changes.busy || needsSignIn)
      return false;
    void create();
    return true;
  };
  const usedBy = (item: PickableLogin): string =>
    runtimes
      .filter(runtime => runtime.credential.id === item.id)
      .map(runtime => runtime.label ?? runtime.name)
      .join(', ');
  /** The quiet line under an account: how it stands, and who uses it. */
  const accountSub = (item: PickableLogin): string => {
    const standing =
      item.machine !== undefined
        ? item.machine.signedIn
        : item.account !== undefined && item.status.word !== 'needs_sign_in' && item.account.problem !== undefined
          ? item.account.problem
          : item.status.word === 'ready'
            ? item.store === 'environment'
              ? 'Key added'
              : 'Signed in already'
            : item.status.word === 'needs_sign_in'
              ? item.store === 'environment'
                ? 'Needs a key'
                : 'Signed out'
              : (terminalSignInWords(item.store, item.status.word) ?? '');
    const users = usedBy(item);
    return [standing, users === '' ? '' : `used by ${users}`].filter(part => part !== '').join(' · ');
  };
  // Which coding agent: asked only when the page was not opened on one and the account does not decide it.
  const askAgent = harness === undefined;
  const agentChoices: readonly HarnessKind[] = inToolOrder(
    opened.account === undefined && on === undefined ? (machine?.tools.map(tool => tool.harness) ?? []) : harnesses,
    key => key,
  );

  return (
    <section className="flex min-w-0 flex-col gap-5" data-add-runtime="">
      {askAgent ? (
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" data-add-runtime-part="harness">
          <legend className="mb-2 p-0 text-ui font-semibold text-fg">Which coding agent?</legend>
          <div className="flex min-w-0 flex-col gap-2">
            {agentChoices.map(key => (
              <label
                key={key}
                className="kt-panel flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 px-3 py-3"
                data-add-runtime-harness={key}
              >
                <input
                  type="radio"
                  className="mt-1 shrink-0"
                  name={`${id}-harness`}
                  checked={false}
                  onChange={() => set({ harness: key, model: null, profile: null })}
                />
                <span className="text-ui font-medium text-fg">{harnessLabel(key)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {harness === undefined ? null : (
        <>
          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" data-add-runtime-part="login">
            <legend className="mb-2 p-0 text-ui font-semibold text-fg">Which account?</legend>
            <div className="kt-panel flex min-w-0 flex-col overflow-hidden p-0">
              {candidates.length === 0 ? (
                <p className="m-0 p-panel text-ui text-muted" data-add-runtime-no-logins="">
                  There is no account for {agentLabel} on {machineName} yet. Add one below.
                </p>
              ) : (
                candidates.map(item => (
                  <label
                    key={item.id}
                    className={cn(
                      'flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 border-b border-border-soft px-3 py-3 last:border-b-0',
                      item.id === credential?.id && 'bg-surface-2',
                    )}
                    data-add-runtime-account={item.id}
                  >
                    <input
                      type="radio"
                      className="mt-1 shrink-0"
                      name={`${id}-account`}
                      checked={item.id === credential?.id}
                      onChange={() => pickLogin(item.id)}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-ui font-semibold text-fg">{loginName(item)}</span>
                      <span className="text-ui text-muted">{accountSub(item)}</span>
                    </span>
                  </label>
                ))
              )}
            </div>
            {needsSignIn && credential?.account !== undefined ? (
              <MachineSignInSlot
                tool={credential.harness}
                account={{ id: credential.id, name: credential.account.label, onSignedIn: () => void reload() }}
              />
            ) : needsSignIn && credential !== undefined ? (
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
            {sharing.length === 0 || typed === '' ? null : (
              <p className="m-0 text-ui text-muted" data-add-runtime-shared-account="">
                {sharedAccountWords([...sharing.map(runtime => runtime.label ?? runtime.name), typed])}
              </p>
            )}
          </fieldset>

          {planLine === undefined ? null : (
            <p className="m-0 text-ui leading-base text-warn" data-plan-warning="">
              {planLine}
            </p>
          )}

          {installed(harness) ? null : (
            <MissingToolSlot harness={harness} label={harnessLabel(harness)} onInstalled={() => void reload()} />
          )}

          {credential === undefined ? null : (
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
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
              </Field>
              {offered.length === 0 ? null : (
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
                                label: native
                                  ? 'Pick it when I start a ferret'
                                  : `Leave it to ${harnessLabel(harness)}`,
                              },
                            ]
                          : []),
                        ...offered.map(choice => ({ value: choice.id, label: modelWords(choice.id, choices) })),
                      ]}
                    />
                  </span>
                </Field>
              )}
            </div>
          )}
          {credential === undefined || offered.length === 0 ? null : (
            <p className="m-0 text-ui text-muted" data-add-runtime-model-note="">
              {model === undefined
                ? native
                  ? 'A new ferret asks which model when you start it. You can change it in every chat.'
                  : `${harness === undefined ? 'The agent' : harnessLabel(harness)} picks the model. You can change it in every chat.`
                : 'A new ferret starts with this model. You can change it in every chat.'}
            </p>
          )}

          {credential === undefined ? null : (
            <details className="kt-panel min-w-0 p-panel" data-add-runtime-more="">
              <summary className="min-h-[44px] cursor-pointer content-center">
                <span className="block text-ui font-semibold text-fg">Instructions, skills, settings</span>
                <span className="block text-ui font-normal text-muted">The usual ones of {machineName}</span>
              </summary>
              {fitting.length < 2 ? (
                <p className="m-0 mt-2 text-ui text-muted" data-add-runtime-profile-only="">
                  {profile === undefined ? 'Plain settings.' : profileDisplayName(profile.name)}
                </p>
              ) : (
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
              )}
            </details>
          )}

          {leaving === undefined ? null : (
            <p className="m-0 text-ui text-muted" data-add-runtime-leaving="">
              This takes the place of {words.get(leaving.name)?.name} ({words.get(leaving.name)?.harness}), which
              Ferretry made for this account. Rename that one first if you want to keep both.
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
            answerRow
          >
            {onCancel === undefined ? null : (
              <Button type="button" variant="secondary" data-add-runtime-cancel="" onClick={onCancel}>
                Cancel
              </Button>
            )}
          </ChangeApplyPanel>
        </>
      )}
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
      <AddRuntimeForm {...form} onMade={onFinish} onCancel={onFinish} />
    </div>
  );
}
