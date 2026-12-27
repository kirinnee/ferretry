import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import {
  ApiError,
  type HookDecision,
  type ConfigCollectionDef,
  type ConfigFileDef,
  type ConfigWriteAllDocument,
  type KernelPorts,
} from '@ferretry/kernel/contract';
import type {
  FerretsApi,
  HarnessInstallSource,
  HarnessRuntimeDescriptor,
  HarnessRuntimeModels,
  RuntimeStartSource,
  StartDecideInput,
} from '@ferretry/core-ferrets/contract';
import { windowOf } from '@ferretry/core-ferrets/contract';
import { LoginIdSchema, type LoginsApi } from '@ferretry/plugin-logins/contract';
import { instantFromEpochMs, milliseconds, minutes } from '@ferretry/std';
import {
  RUNTIME_ITEMS,
  RUNTIMES_PINS,
  PROFILE_ITEMS,
  MODEL_SET_ITEMS,
  RUNTIMES_CONFIG,
  RuntimesChanged,
  runtimeFileLoosens,
  runtimesFileLoosens,
  type AccountChange,
  type AccountChangeView,
  CloneBundleSchema,
  labelTaken,
  labelTakenSentence,
  type RuntimeFile,
  type MachineNativeModels,
  type RuntimeView,
  type RuntimeSummary,
  type RuntimeId,
  type RuntimeLayersApi,
  type RuntimesFile,
  type ProfileFile,
  type ModelSetFile,
  type ToolInstallOutcome,
  type ToolInstallRequest,
  type ToolInstallResult,
} from '../../contract/index.ts';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import type { RuntimesAssembly } from '../index.ts';
import { builtinProfileName } from './account/builtin-autonomous.ts';
import { slugName } from './account/document.ts';
import { freeName } from './account/import.ts';
import { isRuntimeName } from './account/schema.ts';
import { supportedKindOfKey, supportedKinds } from './harness-kind.ts';
import { type createRuntimesApi, FALLBACK_DEFAULT_RUNTIME } from './service/runtimes-api.ts';
import { InstallProgress } from './install-progress.ts';
import { scrubInstallOutput } from './service/install-output.ts';
import { FleetProposalStore, type FleetProposalRecord } from './service/proposals.ts';
import { type ApplyAct, assertRequestLive } from './service/apply-bracket.ts';
import { nativeModelPlan } from './native-model-profile.ts';
import { nativeSettingsEdit } from './native-machine-settings.ts';
import { WITHOUT_RUNTIME_WORDS } from './service/mutations.ts';
import { deriveGenericRuntimes, derivedGenericProfile } from './account/derived-generic.ts';
import { standsKey } from './account/derived-runtimes.ts';

type RuntimeApi = ReturnType<typeof createRuntimesApi>;
type NativeChange = Extract<
  AccountChange,
  { kind: 'runtime.put' | 'runtime.remove' | 'runtime.channel' | 'runtime.label' | 'machine.settings' }
>;
interface Staged {
  readonly documents: readonly ConfigWriteAllDocument[];
  readonly dependencies: readonly ConfigWriteAllDocument[];
  /** What the owner is told besides the summary. */
  readonly consequences?: readonly string[];
}
interface Registered {
  readonly key: string;
  readonly label: string;
  readonly runtime: HarnessRuntimeDescriptor;
}
interface Reading {
  readonly summary: RuntimeSummary;
  readonly view: RuntimeView;
  readonly models: HarnessRuntimeModels;
}
const unsupported = (label: string): never => {
  throw new ApiError(409, `${label}: not supported by Ferretry yet`, 'runtime_unsupported');
};
const refused = (sentence: string): never => {
  throw new ApiError(409, sentence, 'runtime_refused');
};
/** The scan's sentence for a copy that is the person's own, never Ferretry's pinned one; nothing for the pinned copy or an unsaid source. */
const ownerCopyNote = (source: HarnessInstallSource | undefined): string | undefined =>
  source === 'configured'
    ? "This is the program you configured, not Ferretry's pinned copy."
    : source === 'path'
      ? "This is the copy on your PATH, not Ferretry's pinned copy."
      : undefined;
/**
 * What a runtime's own model list states for one model, asked of the ONE window function (`windowOf`) so this file keeps
 * no spelling of the rule: the list's FULL window, or its USABLE part (what a catalog choice carries). Absent states none.
 */
const listedWindow = (harness: string, context: number | undefined, part: 'full' | 'usable'): { context?: number } => {
  const window = context === undefined ? undefined : windowOf({ harness, listed: context });
  return window === undefined ? {} : { context: window[part] };
};

const runtimeItems = RUNTIME_ITEMS as unknown as ConfigCollectionDef<RuntimeFile>;
const profileItems = PROFILE_ITEMS as unknown as ConfigCollectionDef<ProfileFile>;
const modelSetItems = MODEL_SET_ITEMS as unknown as ConfigCollectionDef<ModelSetFile>;
const runtimesConfig = RUNTIMES_CONFIG as unknown as ConfigFileDef<RuntimesFile>;
/** How long one reading of the logins and the installed agents serves every entry that asks about the derived rows. */
const DERIVE_KEPT_MS = 1000;
/** How long a request waits for the logins before it answers with the rows it knew, and how long that answer is then kept. */
const DERIVE_WAIT_MS = 5000;
const DERIVE_STALE_MS = 30_000;
/** How long an agent found installed is believed without asking its program again. */
const INSTALLED_KEPT_MS = 60_000;
/** What a row says of a machine sign-in's account: the harness's own CLI keeps it, and none of them tells its account name without a sign-in. */
const MACHINE_SIGN_IN_WORDS = "this computer's sign-in";
/** A path on this machine inside a sentence: a downloads folder or a temp path is never shown to a browser. */
const PLACE_ON_DISK = /(^|[\s"'(=])~?\/[\w.@+-]*(?:\/[\w.@+-]*)+/gu;

/**
 * The sentence a harness's own installer gave for a failure. The plugins spell it `sentence` or `reason` (the declared answer names
 * neither), so it is read as data: only a non-empty string is taken, and nothing else about the answer is trusted.
 */
function sayingOf(done: object): string | undefined {
  for (const key of ['reason', 'sentence'] as const) {
    const said: unknown = Reflect.get(done, key);
    if (typeof said !== 'string') continue;
    // The plugin's sentence reaches a browser: a credential-shaped word is hidden, and a place on this machine (a downloads
    // folder, a temp path) is never named.
    const clean = scrubInstallOutput([said])
      .join(' ')
      .replaceAll(PLACE_ON_DISK, '$1(a folder on this machine)')
      .slice(0, 300);
    if (clean !== '') return clean;
  }
  return undefined;
}

/** How one install ended: whether it left a tool, and the installer's own sentence when it did not. */
interface InstallRun {
  readonly ok: boolean;
  readonly reason?: string;
}

/**
 * The one plain line of how a tool gets here, from what the installer really does: a pinned copy says its own sentence (what is
 * downloaded, from where, what is checked), a manager run says the command it will run.
 */
function installHow(choice: { readonly command: string; readonly pinned?: true }): string {
  if (choice.pinned !== true) return `Runs ${choice.command}.`;
  const said = choice.command.trim();
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}

function overlay<T extends object>(base: T, overrides: Partial<T>): T {
  return new Proxy(base, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** One opt-in path for every registered harness outside the legacy account model. */
export class GenericRuntimes {
  readonly #changes: FleetProposalStore<Staged, NativeChange>;
  /** The rows nobody made (E0): derived from the logins at each entry, never written. An explicit file of the same name wins. */
  #derived: ReadonlyMap<string, RuntimeFile> = new Map();
  /** What the install now running is doing, for `GET …/tools/install/progress`. */
  readonly #progress = new InstallProgress();
  constructor(
    private readonly deps: {
      readonly kernel: KernelPorts;
      readonly ferrets: Pick<FerretsApi, 'harnesses' | 'harnessFacts' | 'harnessRuntime' | 'rereadHarnessInstall'>;
      readonly logins: Pick<LoginsApi, 'list' | 'get' | 'launchRefusal'>;
      /** The plugin keys of Claude Code and Codex installed here (as of the last lookup); absent or `undefined`: not known. */
      readonly installedKinds?: () => Promise<readonly string[] | undefined>;
    },
  ) {
    this.#changes = new FleetProposalStore({
      now: () => deps.kernel.clock.nowMs(),
      mintId: () => randomUUID().replaceAll('-', '').slice(0, 22),
    });
  }

  private registered(key: string): Registered | undefined {
    if (supportedKindOfKey(key) !== undefined || !this.deps.ferrets.harnesses().includes(key)) return undefined;
    const runtime = this.deps.ferrets.harnessRuntime?.(key);
    const facts = this.deps.ferrets.harnessFacts(key);
    return runtime === undefined || facts === undefined ? undefined : { key, label: facts.displayName, runtime };
  }
  private registrations(): readonly Registered[] {
    return this.deps.ferrets.harnesses().flatMap(key => this.registered(key) ?? []);
  }
  private async detect(item: Registered) {
    try {
      return await item.runtime.detect();
    } catch {
      return refused(`${item.label} could not report its installation`);
    }
  }
  /**
   * Whether an install request has nothing to do for this tool. A copy that only sits on the host's PATH does not satisfy a tool
   * that has a pinned installer: asking for the install is asking for Ferretry's pinned copy, so it is offered (the scan still
   * reports the PATH copy as found, labelled as the person's own). A configured binary is the person's explicit choice and stays.
   */
  private async satisfied(item: Registered): Promise<boolean> {
    const found = await this.detect(item);
    return found.found && !(found.source === 'path' && item.runtime.installer !== undefined);
  }
  /** The logins the person set another tool up on: `accountKernel` hides those files, and what is derived beside one is nobody's choice. */
  readonly loginsOfOtherTools = (): ReadonlySet<string> =>
    new Set(
      [...this.deps.kernel.config.collection(runtimeItems).values()]
        .filter(file => file.harness !== undefined && this.registered(file.harness) !== undefined)
        .map(file => file.login as string),
    );
  /** Native runtime files and unsupported native-only profiles stay out of the account provisioner. */
  accountKernel(): KernelPorts {
    const original = this.deps.kernel;
    return {
      ...original,
      config: overlay(original.config, {
        collection: ((def: ConfigCollectionDef<unknown>) => {
          const held = original.config.collection(def);
          if (Object.is(def, runtimeItems))
            return new Map(
              [...held].filter(([, value]) => {
                const file = value as RuntimeFile;
                return file.harness === undefined || this.registered(file.harness) === undefined;
              }),
            );
          if (Object.is(def, profileItems)) {
            const files = original.config.collection(runtimeItems);
            const native = new Set(
              [...files.values()]
                .filter(file => file.harness !== undefined && this.registered(file.harness) !== undefined)
                .map(file => file.profile),
            );
            const shared = new Set(
              [...files.values()]
                .filter(file => file.harness === undefined || this.registered(file.harness) === undefined)
                .map(file => file.profile),
            );
            for (const [name, profile] of original.config.collection(profileItems))
              if (!native.has(name))
                for (const reference of profile.contents)
                  if (reference.startsWith('profile/')) shared.add(reference.slice('profile/'.length));
            return new Map(
              [...held].filter(
                ([name, profile]) =>
                  !native.has(name) ||
                  shared.has(name) ||
                  (profile as ProfileFile).contents.every(reference => reference.startsWith('modelSets/')),
              ),
            );
          }
          return held;
        }) as KernelPorts['config']['collection'],
      }),
    };
  }
  private file(name: string): RuntimeFile | undefined {
    return this.deps.kernel.config.collection(runtimeItems).get(name) ?? this.#derived.get(name);
  }
  /** {@link derive}, unless `name` is held by a file of the person's: its answer never depends on a derived row, so no login is read for it. */
  private async deriveFor(name: string | undefined): Promise<void> {
    if (name === undefined || !this.deps.kernel.config.collection(runtimeItems).has(name)) await this.derive();
  }
  /** Whether this name is a derived row only (no file of the person's holds it). */
  private derivedOnly(name: string): boolean {
    return !this.deps.kernel.config.collection(runtimeItems).has(name) && this.#derived.has(name);
  }
  /** When the derived rows were last read (kernel clock), and the read under way; a read is kept this long unless a change here ends it. */
  #derivedAt = Number.NEGATIVE_INFINITY;
  #deriving: Promise<void> | undefined;
  /** A change made through here (or an install) ends the kept reading at once: the next entry reads again. */
  private forgetDerived(): void {
    this.#derivedAt = Number.NEGATIVE_INFINITY;
  }
  /**
   * Reads the logins and the installed agents again and keeps the rows they derive (`deriveGenericRuntimes`), at most once a second:
   * every entry that answers about a runtime asks, and one reading serves them all (a login or an install seen by another plugin
   * shows within that second; a change made here shows at once). Nothing is started for it: the logins' own list and each agent's
   * `detect` (its command lookup). A failure to read the logins leaves the last answer: a row never appears or goes because a read failed.
   */
  private async derive(): Promise<void> {
    if (this.deps.kernel.clock.nowMs() - this.#derivedAt < DERIVE_KEPT_MS) return;
    this.#deriving ??= this.deriveNow().finally(() => {
      this.#deriving = undefined;
    });
    // The logins are another plugin's answer, and a daemon just started may not give it for a long while (a first machine reads
    // nothing yet): a request never waits for it beyond a few seconds, answers with the rows it knew, and asks again after a while.
    let cancel = (): void => undefined;
    const late = new Promise<true>(resolve => {
      cancel = this.deps.kernel.clock.after(milliseconds(DERIVE_WAIT_MS), () => resolve(true));
    });
    try {
      if ((await Promise.race([this.#deriving.then(() => false as const), late])) === true)
        this.#derivedAt = this.deps.kernel.clock.nowMs() + DERIVE_STALE_MS - DERIVE_KEPT_MS;
    } finally {
      cancel();
    }
  }
  /** Agents found installed, by key, and when (kernel clock). */
  readonly #foundAt = new Map<string, number>();
  /**
   * Whether an agent is installed, for the derived rows. Its own `detect` runs the program's `--version` when the program is there, so a
   * "found" is kept for a minute (an agent does not go away between two reads), and a "not found" is asked again every time: that
   * answer comes from the command lookup alone and starts nothing, so an install shows at once.
   */
  private async installedAgent(item: Registered): Promise<boolean> {
    const now = this.deps.kernel.clock.nowMs();
    const known = this.#foundAt.get(item.key);
    if (known !== undefined && now - known < INSTALLED_KEPT_MS) return true;
    const found = await item.runtime.detect().then(
      answer => answer.found,
      () => false,
    );
    if (found) this.#foundAt.set(item.key, now);
    else this.#foundAt.delete(item.key);
    return found;
  }
  private async deriveNow(): Promise<void> {
    const at = this.deps.kernel.clock.nowMs();
    let logins: Awaited<ReturnType<LoginsApi['list']>>['logins'];
    try {
      logins = (await this.deps.logins.list()).logins;
    } catch {
      return;
    }
    const agents = await Promise.all(
      this.registrations().map(async item => ({
        key: item.key,
        machine: item.runtime.signIn === 'machine',
        installed: await this.installedAgent(item),
      })),
    );
    const read = await this.deps.kernel.state.read(RUNTIMES_PINS);
    const stands = new Map<string, string>();
    if (read.ok)
      for (const [key, agent] of Object.entries(read.value?.models ?? {}))
        if (key.startsWith(standsKey(''))) stands.set(key.slice(standsKey('').length), agent);
    const { rows, stood } = deriveGenericRuntimes({
      logins,
      agents,
      explicit: new Map(this.deps.kernel.config.collection(runtimeItems)),
      withoutRuntime: this.withoutRuntime(),
      installedKinds: await this.deps.installedKinds?.(),
      stands,
    });
    this.#derived = rows;
    this.#derivedAt = at;
    this.#stoodLogins = new Set(stood.keys());
    // A row that exists STANDS on its agent: kept, so installing Claude Code later does not move it. Pruned with the login, as pins are.
    const fresh = [...stood].filter(([login, agent]) => stands.get(login) !== agent);
    if (read.ok && fresh.length > 0)
      await this.deps.kernel.state.update(RUNTIMES_PINS, current => ({
        models: { ...current?.models, ...Object.fromEntries(fresh.map(([login, agent]) => [standsKey(login), agent])) },
      }));
  }
  /** The logins whose row stands on an agent outside the account model, as of the last reading: the account side derives nothing for them. */
  #stoodLogins: ReadonlySet<string> = new Set();
  readonly standsElsewhere = (): ReadonlySet<string> => this.#stoodLogins;
  /** The logins nothing is derived for (`runtimes.yaml` `withoutRuntime`). */
  private withoutRuntime(): readonly string[] {
    return this.deps.kernel.config.file(runtimesConfig)?.withoutRuntime ?? [];
  }
  /**
   * Whether the config layer would hold this set for a device that may not loosen: judged by the files' own two rules, so there is
   * no second one beside them. A held set is written nowhere, so the page has to ask for the passkey before the write.
   */
  private async wouldHold(documents: readonly ConfigWriteAllDocument[]): Promise<boolean> {
    const logins = (await this.deps.logins.list()).logins.map(login => login.id as string);
    const next = <T>(current: T | undefined, edit: ConfigWriteAllDocument['edit']): T | undefined => {
      if (typeof edit === 'string') return JSON.parse(edit) as T;
      return 'remove' in edit ? undefined : ({ ...current, ...edit.patch } as T);
    };
    return documents.some(({ def, name, edit }) => {
      if (def === runtimeItems && name !== undefined) {
        const current = this.file(name);
        return runtimeFileLoosens(current, next(current, edit), { name, names: () => logins }).length > 0;
      }
      if (def !== runtimesConfig) return false;
      const current = this.deps.kernel.config.file(runtimesConfig);
      return runtimesFileLoosens(current, next(current, edit)).length > 0;
    });
  }
  private nativeFile(name: string): boolean {
    const key = this.file(name)?.harness;
    return key !== undefined && supportedKindOfKey(key) === undefined;
  }
  private require(key: string): Registered {
    return this.registered(key) ?? refused(`${key} is not registered with runtime support on this machine`);
  }
  private profile(name: string, label: string): string | undefined {
    if (this.deps.kernel.config.fileState(profileItems, name).state === 'invalid')
      return refused(`Profile ${name} could not be read`);
    const profile = this.deps.kernel.config.collection(profileItems).get(name);
    if (profile === undefined)
      return refused(
        supportedKinds().some(kind => builtinProfileName(kind) === name)
          ? `Profile ${name} is built in for Claude Code and Codex and holds their instructions and settings, which ${label} cannot use; use a plain profile, or leave the profile out and one is made`
          : `Profile ${name} does not exist`,
      );
    let model: string | undefined;
    for (const reference of profile.contents) {
      if (!reference.startsWith('modelSets/'))
        return refused(
          `Profile ${name} holds ${reference}, which ${label} cannot use (it takes only model sets); use a plain profile, or leave the profile out and one is made`,
        );
      const set = this.deps.kernel.config.collection(modelSetItems).get(reference.slice('modelSets/'.length));
      if (this.deps.kernel.config.fileState(modelSetItems, reference.slice('modelSets/'.length)).state === 'invalid')
        return refused(`Model set ${reference} could not be read`);
      if (set === undefined) return refused(`Model set ${reference} does not exist`);
      model = set.default;
    }
    return model;
  }
  /** The runtimes of other tools on this machine, by file name: a copy into it neither sees nor writes them. */
  private nativeFiles(): readonly (readonly [string, RuntimeFile])[] {
    return [...this.deps.kernel.config.collection(runtimeItems)].filter(([name]) => this.nativeFile(name));
  }
  /**
   * The copied setup as this machine can take it. Another tool's runtime here keeps its file and its shown name: a runtime
   * of the copy under the same file name stays behind and is named, and one that shows the same name comes without it. The
   * review and the change both pass here, so a person applies what they were shown.
   */
  private forThisMachine<T extends { readonly bundle: unknown }>(request: T): T {
    const natives = this.nativeFiles();
    const parsed = CloneBundleSchema.safeParse(request.bundle);
    if (natives.length === 0 || !parsed.success) return request;
    const bundle = parsed.data;
    const held = new Set(natives.map(([name]) => name));
    const labels = natives.map(([, file]) => file.label);
    const runtimes = Object.fromEntries(
      Object.entries(bundle.runtimes).flatMap(([name, value]) => {
        if (held.has(name)) return [];
        const { label, ...rest } = value as { readonly label?: unknown };
        return [[name, typeof label === 'string' && labelTaken(labels, label) ? rest : value] as const];
      }),
    );
    return {
      ...request,
      bundle: {
        ...bundle,
        runtimes,
        keys: Object.fromEntries(
          Object.entries(bundle.keys).filter(([ref]) => !ref.startsWith('runtime/') || !held.has(ref.slice(8))),
        ),
        notCopied: [
          ...bundle.notCopied,
          ...Object.keys(bundle.runtimes)
            .filter(name => held.has(name))
            .map(name => ({
              path: `the runtime ${name}`,
              reason: 'this computer has a runtime of another tool stored under that name',
            })),
        ],
      },
    };
  }
  /** A copy never takes away what another tool's runtime here starts with: the copy itself cannot see that it is used. */
  private assertCopySpares(change: Extract<AccountChange, { kind: 'clone.import' }>): void {
    const natives = this.nativeFiles();
    if (natives.length === 0) return;
    const shown = (file: RuntimeFile, name: string) => file.label ?? name;
    if (change.mode === 'replace')
      refused(
        `Replacing everything would take away what ${natives.map(([name, file]) => shown(file, name)).join(', ')} starts with. Add the copy alongside instead.`,
      );
    for (const [name, file] of natives)
      for (const ref of [
        `profile/${file.profile}`,
        ...(this.deps.kernel.config.collection(profileItems).get(file.profile)?.contents ?? []),
      ])
        if (change.decisions?.[ref] === 'remove')
          refused(`${shown(file, name)} still uses ${ref}, so it cannot be removed. Keep it, then copy again.`);
  }
  /** Whether the harness's own CLI holds its sign-in for the whole machine (`HarnessRuntimeDescriptor.signIn`): no login record. */
  private machineSignIn(key: string | undefined): boolean {
    return key !== undefined && this.registered(key)?.runtime.signIn === 'machine';
  }
  private machineFile(name: string): boolean {
    return this.nativeFile(name) && this.machineSignIn(this.file(name)?.harness);
  }
  /** What a machine sign-in runtime says about its login (several runtimes may share it, so the words name no runtime): the harness's own CLI holds it, and Ferretry cannot read whether it is current. */
  private machineCredential(item: Registered): RuntimeView['credential'] {
    return {
      id: item.key,
      store: 'host',
      label: MACHINE_SIGN_IN_WORDS,
      status: 'checking',
    };
  }
  private async read(
    name: string,
    file: RuntimeFile = this.file(name) ?? refused(`Runtime ${name} does not exist`),
    plainProfile = false,
  ): Promise<Reading> {
    const registered = this.require(file.harness ?? '');
    if (this.deps.kernel.config.fileState(runtimeItems, name).state === 'invalid')
      return refused(`Runtime ${name} could not be read`);
    if (file.shell !== undefined) return unsupported(registered.label);
    // A derived row names no profile file: its model is the agent's own default.
    plainProfile ||= this.derivedOnly(name);
    const machine = registered.runtime.signIn === 'machine';
    let login: Awaited<ReturnType<LoginsApi['get']>> | undefined;
    if (!machine) {
      const loginId = LoginIdSchema.safeParse(file.login);
      if (!loginId.success) return refused('A login id uses only lowercase letters, digits and dashes (at most 64)');
      const compatibility = await this.deps.logins.launchRefusal(file.login, registered.key);
      if (compatibility !== undefined) return refused(compatibility);
      login = await this.deps.logins.get(loginId.data).catch(() => undefined);
      if (login === undefined) return refused(`Login ${file.login} does not exist`);
      if (!login.harnesses.includes(registered.key))
        return refused(`Login ${file.login} cannot be spent by ${registered.label}`);
    }
    const pinned = plainProfile ? undefined : this.profile(file.profile, registered.label);
    let models: HarnessRuntimeModels;
    let installed: Awaited<ReturnType<HarnessRuntimeDescriptor['detect']>>;
    try {
      [models, installed] = await Promise.all([registered.runtime.models(file.login), this.detect(registered)]);
    } catch {
      return refused(`${registered.label} could not report its installation and models`);
    }
    const ids = new Set<string>();
    for (const choice of models.choices) {
      if (
        !choice.id ||
        !choice.label ||
        ids.has(choice.id) ||
        (choice.context !== undefined && (!Number.isSafeInteger(choice.context) || choice.context <= 0))
      )
        return refused(`${registered.label} reported an invalid model list`);
      ids.add(choice.id);
    }
    const preferred = pinned ?? (models.default !== undefined && ids.has(models.default) ? models.default : undefined);
    if (preferred !== undefined && !ids.has(preferred))
      return refused(`${registered.label} does not offer the chosen model`);
    const off = file.disabled ?? login?.disabled;
    const activeOff =
      off !== undefined && (off.until === undefined || Date.parse(off.until) > this.deps.kernel.clock.nowMs());
    const reason = activeOff
      ? `${name} is switched off`
      : login?.status.word === 'needs_sign_in'
        ? `Login ${file.login} needs ${login.store === 'environment' ? 'a key' : 'sign-in'}`
        : models.choices.length === 0
          ? `${registered.label} has no models available`
          : !installed.found
            ? installed.reason
            : undefined;
    const launch = reason === undefined ? { available: true as const } : { available: false as const, reason };
    const discovery = {
      choices: models.choices.map(choice => ({
        id: choice.id,
        label: choice.label,
        available: true,
        efforts: [...(choice.variants ?? [])],
        ...listedWindow(registered.key, choice.context, 'full'),
        ...(choice.reasoning === undefined ? {} : { reasoning: choice.reasoning }),
      })),
      ...(preferred === undefined ? {} : { default: preferred }),
    };
    const summary: RuntimeSummary = {
      id: name as RuntimeId,
      harness: registered.key,
      login: file.login,
      profile: file.profile,
      ...(file.channel === undefined ? {} : { channel: file.channel }),
      ...(file.label === undefined ? {} : { label: file.label }),
      launch,
    };
    const view: RuntimeView = {
      id: name,
      name,
      wrapper: name,
      harness: registered.key,
      harnessDisplayName: registered.label,
      credential:
        login === undefined
          ? this.machineCredential(registered)
          : { id: file.login, store: login.store, status: login.status.word },
      profile: file.profile,
      ...(file.label === undefined ? {} : { label: file.label }),
      stack: { harness: registered.key, available: launch, applied: [], skipped: [], conflicts: [], partial: [] },
      modelSet: { source: 'harness-default' },
      discovery,
      launch,
      sameAs: [],
    };
    return {
      summary,
      view,
      models: { choices: models.choices, ...(preferred === undefined ? {} : { default: preferred }) },
    };
  }
  /** What each login offers each registered tool, from the descriptor a runtime on it would be checked against. */
  private async nativeModels(): Promise<readonly MachineNativeModels[]> {
    const registrations = this.registrations();
    if (registrations.length === 0) return [];
    const { logins } = await this.deps.logins.list();
    const rows = await Promise.all(
      registrations.flatMap(item =>
        [
          ...(item.runtime.signIn === 'machine' ? [{ id: item.key }] : []),
          ...logins.filter(login => login.harnesses.includes(item.key)),
        ].map(async login => {
          try {
            const { choices } = await item.runtime.models(login.id);
            return [{ login: login.id, harness: item.key, models: choices.map(choice => choice.id) }];
          } catch {
            return [];
          }
        }),
      ),
    );
    return rows.flat();
  }
  private async views(notices: string[] = [], withDerived = true): Promise<readonly RuntimeView[]> {
    const rows: RuntimeView[] = [];
    await this.derive();
    const explicit = [...this.deps.kernel.config.collection(runtimeItems)];
    for (const [name, file] of [...explicit, ...(withDerived ? this.#derived : [])]) {
      if (file.harness === undefined || supportedKindOfKey(file.harness) !== undefined) continue;
      // Unregistered files are set aside and reported by the legacy config reader.
      if (this.registered(file.harness) === undefined) continue;
      try {
        rows.push((await this.read(name, file)).view);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        notices.push(`config/runtimes/${name}.yaml could not be read: ${error.message}`);
      }
    }
    return rows;
  }
  /**
   * The default a file settles by itself, read without asking any login (a start's own gate comes first): the saved runtime when it is
   * a tool of its own, and with none saved `claude-default`, whatever tool it runs in. The account side does not see such a file.
   */
  private nativeDefault(): string | undefined {
    const name = this.deps.kernel.config.file(runtimesConfig)?.defaultRuntime ?? FALLBACK_DEFAULT_RUNTIME;
    return this.nativeFile(name) ? name : undefined;
  }
  /**
   * The default for new ferrets, asking the account side only when no file settles it. A saved one is somebody's choice and stays; a saved one that is gone
   * counts as none. Then a tool the person set up themselves stands before a runtime made from the same login, when it can start.
   */
  private async standingDefault(
    ask: () => Promise<string | undefined>,
    loginOf: (name: string) => Promise<string | undefined>,
    own: () => Promise<readonly RuntimeView[]>,
  ): Promise<string | undefined> {
    const { config } = this.deps.kernel;
    const settled = this.nativeDefault();
    if (settled !== undefined) return settled;
    const account = await ask();
    if (account === undefined || account !== config.file(runtimesConfig)?.defaultRuntime) {
      if (this.nativeFile(FALLBACK_DEFAULT_RUNTIME)) return FALLBACK_DEFAULT_RUNTIME;
      if (account !== undefined && !config.collection(runtimeItems).has(account)) {
        const login = await loginOf(account);
        const chosen = (await own()).find(
          row => row.credential.id === login && row.launch.available && row.disabled === undefined,
        );
        if (chosen !== undefined) return chosen.name;
      }
    }
    return account;
  }
  api(base: RuntimeApi): RuntimeApi {
    const list = async () => {
      const generic = await this.views();
      return [
        ...(await base.list()).filter(row => !this.nativeFile(row.id)),
        ...generic.map(row => {
          const channel = this.file(row.name)?.channel;
          return {
            ...(row.label === undefined ? {} : { label: row.label }),
            id: row.name as RuntimeId,
            harness: row.harness,
            login: row.credential.id,
            profile: row.profile,
            ...(channel === undefined ? {} : { channel }),
            launch: row.launch,
          };
        }),
      ];
    };
    const standing = async () =>
      (await this.standingDefault(
        async () => await base.default(),
        async name => (await base.get(name as RuntimeId))?.login,
        async () => await this.views([], false),
      )) as RuntimeId | undefined;
    return {
      ...base,
      get: async name => {
        await this.deriveFor(name);
        return this.nativeFile(name) ? (await list()).find(row => row.id === name) : await base.get(name);
      },
      list,
      listFor: async logins => {
        await this.derive();
        const ids = new Set(logins.map(login => login.id as string));
        const generic: RuntimeSummary[] = [];
        for (const [name, file] of [...this.deps.kernel.config.collection(runtimeItems), ...this.#derived]) {
          if (!this.nativeFile(name) || !ids.has(file.login) || this.registered(file.harness ?? '') === undefined)
            continue;
          const label = this.registered(file.harness ?? '')?.label ?? file.harness ?? name;
          generic.push({
            id: name as RuntimeId,
            harness: file.harness ?? '',
            login: file.login,
            profile: file.profile,
            launch: { available: false, reason: `${label}: discovery must be checked before launch` },
          });
        }
        return [...(await base.listFor(logins)).filter(row => !this.nativeFile(row.id)), ...generic];
      },
      default: standing,
      resolve: async (name, harness) => {
        await this.deriveFor(name);
        name ??= await standing();
        if (name === undefined || !this.nativeFile(name)) return await base.resolve(name, harness);
        try {
          const file = this.file(name);
          if (file !== undefined && harness !== undefined && harness !== file.harness) {
            const refusal = await this.deps.logins.launchRefusal(file.login, harness);
            if (refusal !== undefined)
              return { ok: false as const, refusal: 'not_signed_in' as const, sentence: refusal };
          }
          const runtime = (await this.read(name)).summary;
          return runtime.launch.available
            ? { ok: true as const, runtime }
            : { ok: false as const, refusal: 'disabled' as const, sentence: runtime.launch.reason };
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return { ok: false as const, refusal: 'unknown' as const, sentence: error.message };
        }
      },
    };
  }
  start(base: RuntimeStartSource): RuntimeStartSource {
    return {
      ...base,
      resolve: async (name, harness, mode) => {
        await this.deriveFor(name);
        // A machine sign-in runtime spends no login record: Runtimes answers alone, and the answer names none.
        if (this.machineFile(name)) {
          try {
            const row = await this.read(name);
            if (!row.summary.launch.available)
              return { ok: false, sentence: `runtime ${name} was not started: ${row.summary.launch.reason}` };
            if (harness !== undefined && harness !== row.summary.harness)
              return { ok: false, sentence: `runtime ${name} runs the ${row.summary.harness} harness, not ${harness}` };
            return {
              ok: true,
              harness: row.summary.harness,
              ...(row.models.default === undefined ? {} : { model: row.models.default }),
            };
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
            return { ok: false, sentence: error.message };
          }
        }
        const answer = await base.resolve(name, harness, mode);
        if (!answer.ok || !this.nativeFile(name)) return answer;
        try {
          const model = (await this.read(name)).models.default;
          return { ...answer, ...(model === undefined ? {} : { model }) };
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          return { ok: false, sentence: error.message };
        }
      },
      catalog: async name => {
        await this.deriveFor(name);
        if (!this.nativeFile(name)) return await base.catalog?.(name);
        const row = await this.read(name);
        return {
          harness: row.summary.harness,
          source: 'wrapper-inventory' as const,
          choices: row.models.choices.map(choice => ({
            value: choice.id,
            label: choice.label,
            ...listedWindow(row.summary.harness, choice.context, 'usable'),
            reasoningEfforts: (choice.variants ?? []).map(value => ({ value })),
            ...(choice.id === row.models.default ? { isDefault: true as const } : {}),
          })),
        };
      },
    };
  }
  layers(base: RuntimeLayersApi): RuntimeLayersApi {
    return {
      ...base,
      layers: async id => {
        await this.deriveFor(id);
        const file = this.file(id);
        if (this.nativeFile(id) && file !== undefined && !this.derivedOnly(id))
          this.profile(file.profile, this.require(file.harness ?? '').label);
        return await base.layers(id);
      },
      changeProfileLayers: async (change, governance) => {
        if (change.kind === 'add')
          for (const [name, file] of this.deps.kernel.config.collection(runtimeItems))
            if (this.nativeFile(name) && file.profile === change.profile)
              return {
                kind: 'refused',
                code: 'fleet_change_refused',
                sentence: `${this.require(file.harness ?? '').label} runs on profile ${change.profile} and takes only model sets, so a layer cannot be added to it`,
              };
        return await base.changeProfileLayers(change, governance);
      },
    };
  }
  async decide(input: StartDecideInput): Promise<HookDecision | undefined> {
    if (input.runtime === undefined) return undefined;
    await this.deriveFor(input.runtime);
    if (!this.nativeFile(input.runtime)) return undefined;
    try {
      const row = await this.read(input.runtime);
      if (!row.summary.launch.available) return { allow: false, reason: row.summary.launch.reason };
      if (input.harness !== row.summary.harness)
        return { allow: false, reason: 'The registered runtime harness changed' };
      if (input.compactAt !== undefined || input.fast === true)
        return refused(
          `${row.view.harnessDisplayName ?? input.harness} does not take compaction settings or fast mode`,
        );
      if (input.model === undefined && row.models.default === undefined)
        return { allow: false, reason: `Choose a model for ${row.view.harnessDisplayName}` };
      if (input.model !== undefined && !row.models.choices.some(model => model.id === input.model))
        return { allow: false, reason: 'This runtime does not offer the chosen model' };
      return { allow: true };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { allow: false, reason: error.message };
    }
  }
  private view(record: FleetProposalRecord<Staged, NativeChange>): AccountChangeView {
    return {
      id: record.id,
      revision: record.revision,
      change: record.mutation,
      summary: record.summary,
      consequences: [...(record.payload.consequences ?? [])],
      expiresAt: instantFromEpochMs(record.expiresAt),
      state: record.state,
      preview: {
        kind: 'apply',
        operations: [],
        documents: record.payload.documents.map(document => ({
          path: Object.is(document.def, runtimesConfig)
            ? 'runtimes.yaml'
            : `${Object.is(document.def, profileItems) ? 'profiles' : Object.is(document.def, modelSetItems) ? 'model-sets' : 'runtimes'}/${document.name}.yaml`,
          bytes:
            typeof document.edit === 'string'
              ? Buffer.byteLength(document.edit)
              : 'remove' in document.edit
                ? 0
                : Buffer.byteLength(JSON.stringify(document.edit.patch)),
        })),
        runtimes: [],
      },
    };
  }
  /**
   * A new runtime on a login that no Claude Code or Codex can spend, and exactly one registered tool can (a GitHub Copilot token),
   * runs that tool: the login says which, so nobody has to repeat it. A login either of them can spend keeps their default.
   */
  private async withLoginHarness(change: AccountChange): Promise<AccountChange> {
    if (change.kind !== 'runtime.put' || change.harness !== undefined || change.create !== true) return change;
    const parsed = LoginIdSchema.safeParse(change.credential);
    if (!parsed.success) return change;
    const login = await this.deps.logins.get(parsed.data).catch(() => undefined);
    const keys = login?.harnesses ?? [];
    if (keys.length === 0 || keys.some(key => supportedKindOfKey(key) !== undefined)) return change;
    const owners = keys.filter(key => this.registered(key) !== undefined);
    return owners.length === 1 ? { ...change, harness: owners[0] as string } : change;
  }
  private nativeChange(change: AccountChange): boolean {
    if (change.kind === 'runtime.put')
      return (
        this.nativeFile(change.name) ||
        (change.harness !== undefined && supportedKindOfKey(change.harness) === undefined)
      );
    if (change.kind === 'runtime.channel') return this.channelWritable(change.name);
    if (change.kind === 'machine.settings') return this.settingsNative(change);
    if (change.kind === 'runtime.label') return this.nativeFile(change.name);
    return (change.kind === 'runtime.remove' || change.kind === 'runtime.rename') && this.nativeFile(change.name);
  }
  /**
   * A `machine.settings` save is ours when it names a default that is a tool of its own, or clears a saved one that is: the
   * account side cannot see that file and would refuse the whole save, its other keys too. Any other save is the account's.
   */
  private settingsNative(change: Extract<AccountChange, { kind: 'machine.settings' }>): boolean {
    const saved = this.deps.kernel.config.file(runtimesConfig)?.defaultRuntime;
    return change.defaultRuntime === null
      ? saved !== undefined && this.nativeFile(saved)
      : this.nativeFile(change.defaultRuntime);
  }
  /** Two runtimes never show the same name, ignoring case: read over every runtime file, whichever tool it runs. */
  private assertLabelFree(name: string, label: string): void {
    const others = [...this.deps.kernel.config.collection(runtimeItems)].flatMap(([other, file]) =>
      other === name ? [] : [file.label],
    );
    const stored = label !== name && this.deps.kernel.config.collection(runtimeItems).has(label);
    if (stored || labelTaken(others, label)) refused(labelTakenSentence(label));
  }
  /** Only the file's `label` key changes. */
  /**
   * The documents that WRITE a derived row as the person's own file (with `extra` on it) and the plain profile it names when that is not
   * a file yet: what an edit of a row made by itself, or a runtime added beside it, writes in the same change, as for Claude Code and
   * Codex (`realisedEdits`), so both stay and a ferret on it goes on.
   */
  private async realised(name: string, extra: Partial<RuntimeFile> = {}): Promise<ConfigWriteAllDocument[]> {
    const file = this.#derived.get(name);
    if (file === undefined) return [];
    const { config } = this.deps.kernel;
    const profileEtag = await config.etag(profileItems, file.profile);
    return [
      ...(profileEtag === 'absent'
        ? [{ def: profileItems, name: file.profile, edit: 'contents: []\n', ifMatch: profileEtag }]
        : []),
      {
        def: runtimeItems,
        name,
        edit: `${JSON.stringify({ ...file, ...extra }, null, 2)}\n`,
        ifMatch: await config.etag(runtimeItems, name),
      },
    ];
  }
  private async proposeLabel(change: Extract<NativeChange, { kind: 'runtime.label' }>): Promise<AccountChangeView> {
    const revision = await this.deps.kernel.config.etag(runtimeItems, change.name);
    return this.view(
      this.#changes.open({
        revision,
        mutation: change,
        payload: {
          documents: this.derivedOnly(change.name)
            ? await this.realised(change.name, { label: change.label })
            : [{ def: runtimeItems, name: change.name, edit: { patch: { label: change.label } }, ifMatch: revision }],
          dependencies: [],
          consequences: [
            `${change.name} keeps starting it: \`--agent ${change.name}\` still works. Ferrets already running keep going.`,
          ],
        },
        summary: `Name runtime ${change.name} ${change.label}`,
      }),
    );
  }
  /** Only the `runtimes.yaml` keys the save moves are patched, so the others and the comments stay as written. */
  private async proposeSettings(
    change: Extract<NativeChange, { kind: 'machine.settings' }>,
  ): Promise<AccountChangeView> {
    const { config } = this.deps.kernel;
    const edit = nativeSettingsEdit(change, config.file(runtimesConfig), this.nativeDefault());
    const revision = await config.etag(runtimesConfig);
    const documents: ConfigWriteAllDocument[] =
      Object.keys(edit.patch).length === 0
        ? []
        : [{ def: runtimesConfig, edit: { patch: edit.patch }, ifMatch: revision }];
    return this.view(
      this.#changes.open({
        revision,
        mutation: change,
        payload: { documents, dependencies: [] },
        summary: edit.summary,
      }),
    );
  }
  /**
   * A `runtime.channel` write is taken for a non-Claude/Codex runtime file only when its harness declares a protocol WITH a typed
   * route (`HarnessFacts.protocol.typedRoute`): that is the harness the Replies control offers a choice for, so the screen and
   * the write agree. A harness with no protocol (or whose protocol is its only route) is still refused: it has nothing to switch.
   */
  private channelWritable(name: string): boolean {
    const key = this.file(name)?.harness;
    return (
      this.nativeFile(name) && key !== undefined && this.deps.ferrets.harnessFacts(key)?.protocol?.typedRoute === true
    );
  }
  /** Only the file's `channel` key changes (`default` is the key left out), so its other keys and comments stay as written. */
  private async proposeChannel(change: Extract<NativeChange, { kind: 'runtime.channel' }>): Promise<AccountChangeView> {
    const revision = await this.deps.kernel.config.etag(runtimeItems, change.name);
    const record = this.#changes.open({
      revision,
      mutation: change,
      payload: {
        documents: this.derivedOnly(change.name)
          ? await this.realised(change.name, change.channel === 'default' ? {} : { channel: change.channel })
          : [
              {
                def: runtimeItems,
                name: change.name,
                edit: { patch: { channel: change.channel === 'default' ? undefined : change.channel } },
                ifMatch: revision,
              },
            ],
        dependencies: [],
      },
      summary: `Set how runtime ${change.name} replies`,
    });
    return this.view(record);
  }
  private async propose(change: AccountChange): Promise<AccountChangeView> {
    this.forgetDerived();
    await this.deriveFor(undefined);
    if (change.kind === 'runtime.channel') return this.proposeChannel(change);
    if (change.kind === 'machine.settings') return this.proposeSettings(change);
    if (change.kind === 'runtime.label') return this.proposeLabel(change);
    if (change.kind !== 'runtime.put' && change.kind !== 'runtime.remove') return unsupported('This harness');
    const { config } = this.deps.kernel;
    // A runtime's name is its file name: one outside the name grammar is refused in a sentence, as the other harnesses' runtimes are, never read as a file.
    if (change.kind === 'runtime.put' && !isRuntimeName(change.name))
      return refused(
        `Use only letters, digits and dashes. Use ${freeName(slugName(change.name, 'runtime'), name => config.collection(runtimeItems).has(name))}?`,
      );
    // A new runtime under the name of a derived row is the person's own file, and it wins over that row.
    const current =
      change.kind === 'runtime.put' && change.create === true && this.derivedOnly(change.name)
        ? undefined
        : this.file(change.name);
    const revision = await config.etag(runtimeItems, change.name);
    const dependencies: Staged['dependencies'][number][] = [];
    const documents: ConfigWriteAllDocument[] = [];
    let edit: ConfigWriteAllDocument['edit'];
    if (change.kind === 'runtime.remove') {
      if (current === undefined) return refused(`Runtime ${change.name} does not exist`);
      edit = { remove: true };
    } else {
      if (change.create && current !== undefined) return refused(`Runtime ${change.name} already exists`);
      const registered = this.require(change.harness ?? current?.harness ?? '');
      if (current !== undefined && !this.nativeFile(change.name)) return unsupported(registered.label);
      const value: RuntimeFile = {
        ...current,
        harness: registered.key,
        login: registered.runtime.signIn === 'machine' ? registered.key : change.credential,
        profile: change.profile,
        ...(change.label === undefined ? {} : { label: change.label }),
      };
      const profileEtag = await config.etag(profileItems, change.profile);
      const plain =
        change.createPlainProfile === true ||
        (profileEtag === 'absent' && change.profile === derivedGenericProfile(registered.key));
      const fromDerived = this.derivedOnly(change.name);
      let started: string | undefined;
      if (plain) {
        if (profileEtag !== 'absent') return refused(`Profile ${change.profile} already exists`);
      } else {
        started = this.profile(change.profile, registered.label);
        dependencies.push({ def: profileItems, name: change.profile, edit: { patch: {} }, ifMatch: profileEtag });
        for (const reference of new Set(config.collection(profileItems).get(change.profile)?.contents ?? [])) {
          const name = reference.slice('modelSets/'.length);
          dependencies.push({
            def: modelSetItems,
            name,
            edit: { patch: {} },
            ifMatch: await config.etag(modelSetItems, name),
          });
        }
      }
      // "Start it on this model": a model set and a profile that ends with it, written in this same change.
      const wanted = change.create ? change.model : undefined;
      let made = false;
      if (wanted !== undefined) {
        const tool = await this.read(change.name, value, true);
        const plan = nativeModelPlan({
          runtime: change.name,
          profile: change.profile,
          plain,
          model: wanted,
          tool: registered.label,
          offered: tool.models.choices.map(choice => choice.id),
          startsOn: started ?? tool.models.default,
          contents: plain ? [] : (config.collection(profileItems).get(change.profile)?.contents ?? []),
          hasProfile: name => config.collection(profileItems).has(name),
          hasModelSet: name => config.collection(modelSetItems).has(name),
        });
        if (plan !== undefined && 'refusal' in plan) return refused(plan.refusal);
        if (plan !== undefined) {
          made = true;
          value.profile = plan.profile;
          documents.push(
            {
              def: modelSetItems,
              name: plan.set,
              edit: `${JSON.stringify({ models: [wanted], default: wanted }, null, 2)}\n`,
              ifMatch: await config.etag(modelSetItems, plan.set),
            },
            {
              def: profileItems,
              name: plan.profile,
              edit: `${JSON.stringify({ contents: plan.contents }, null, 2)}\n`,
              ifMatch: await config.etag(profileItems, plan.profile),
            },
          );
        }
      }
      if (plain && !made)
        documents.push({ def: profileItems, name: change.profile, edit: 'contents: []\n', ifMatch: profileEtag });
      await this.read(change.name, value, plain || made);
      edit =
        current === undefined || fromDerived
          ? `${JSON.stringify(value, null, 2)}\n`
          : {
              patch: {
                harness: value.harness,
                login: value.login,
                profile: value.profile,
                ...(change.label === undefined ? {} : { label: change.label }),
              },
            };
    }
    // A derived row has no file: removing one writes none (it stays removed through `withoutRuntime`, below).
    if (!(change.kind === 'runtime.remove' && this.derivedOnly(change.name)))
      documents.unshift({ def: runtimeItems, name: change.name, edit, ifMatch: revision });
    // A runtime added on a login that has a derived row writes that row too, in this change: both stay.
    if (change.kind === 'runtime.put' && change.create === true)
      for (const [other, file] of this.#derived)
        if (other !== change.name && file.login === change.credential) documents.push(...(await this.realised(other)));
    // One write per file: two rows of one agent name the same plain profile.
    const seen = new Map<unknown, Set<string | undefined>>();
    documents.splice(
      0,
      documents.length,
      ...documents.filter(document => {
        const names = seen.get(document.def) ?? new Set<string | undefined>();
        seen.set(document.def, names);
        if (names.has(document.name)) return false;
        names.add(document.name);
        return true;
      }),
    );
    // What `runtimes.yaml` changes with it: no default left on the runtime, and the logins nothing is derived for.
    const settings: Record<string, unknown> = {};
    const consequences: string[] = [];
    if (change.kind === 'runtime.remove') {
      consequences.push('Ferrets already running on it keep going. Its past sessions stay in history.');
      if (config.file(runtimesConfig)?.defaultRuntime === change.name) settings.defaultRuntime = undefined;
      const login = current?.login;
      const kept = [...config.collection(runtimeItems)].some(
        ([name, file]) => name !== change.name && file.login === login,
      );
      if (login !== undefined && !kept && !this.machineFile(change.name)) {
        settings.withoutRuntime = [...new Set([...this.withoutRuntime(), login])];
        consequences.push(WITHOUT_RUNTIME_WORDS);
      }
    } else if (change.create === true && this.withoutRuntime().includes(change.credential)) {
      const rest = this.withoutRuntime().filter(login => login !== change.credential);
      settings.withoutRuntime = rest.length === 0 ? undefined : rest;
    }
    if (Object.keys(settings).length > 0)
      documents.push({
        def: runtimesConfig,
        edit: { patch: settings },
        ifMatch: await config.etag(runtimesConfig),
      });
    const record = this.#changes.open({
      revision,
      mutation: change,
      payload: { documents, dependencies, consequences },
      summary: `${change.kind === 'runtime.remove' ? 'Remove' : current === undefined ? 'Add' : 'Update'} runtime ${change.name}`,
    });
    return this.view(record);
  }

  assembly(base: RuntimesAssembly): RuntimesAssembly {
    return {
      ...base,
      installProgress: () => this.#progress.view(),
      catalog: overlay(base.catalog, {
        machine: async governance => {
          const old = await base.catalog.machine(governance);
          const notices = [...(old.notices ?? [])];
          const rows = await this.views(notices);
          // A row this side derives stands in place of the base's own derived row of the same name: counted once.
          const shadowed = (await base.catalog.runtimes()).runtimes.filter(row => this.derivedOnly(row.name)).length;
          const tools = await Promise.all(
            this.registrations().map(async item => {
              const detected = await this.detect(item);
              return {
                harness: item.key,
                label: item.label,
                installed: detected.found,
                ...(detected.found ? { command: detected.binary } : {}),
                ...(item.runtime.signIn === 'machine' ? { signIn: 'machine' as const } : {}),
              };
            }),
          );
          const nativeModels = await this.nativeModels();
          return {
            ...old,
            defaultRuntime:
              (await this.standingDefault(
                async () => old.defaultRuntime ?? undefined,
                async name => (await base.catalog.runtimes()).runtimes.find(row => row.name === name)?.credential.id,
                async () => rows.filter(row => !this.derivedOnly(row.name)),
              )) ?? old.defaultRuntime,
            tools: [...old.tools, ...tools],
            ...(nativeModels.length === 0 ? {} : { nativeModels }),
            setUp: old.setUp || rows.length > 0,
            runtimeCount: old.runtimeCount + rows.length - shadowed,
            ...(notices.length === 0 ? {} : { notices }),
          };
        },
        runtimes: async () => {
          const old = await base.catalog.runtimes();
          const views = await this.views();
          return { ...old, runtimes: [...old.runtimes.filter(row => !this.derivedOnly(row.name)), ...views] };
        },
        propose: async (requested, caller) => {
          // A name that is only a derived row is known before anything is asked of it.
          await this.deriveFor('name' in requested && typeof requested.name === 'string' ? requested.name : undefined);
          const change = await this.withLoginHarness(requested);
          // A runtime of another agent added on a login whose row stands under this name would take the name, and a ferret recorded on it would go
          // on with the other agent: the name is taken, and one that is free is offered.
          if (
            change.kind === 'runtime.put' &&
            change.create === true &&
            this.#derived.get(change.name)?.login === change.credential
          )
            return refused(
              `Runtime ${change.name} already exists. Use ${freeName(slugName(change.name, 'runtime'), name => this.deps.kernel.config.collection(runtimeItems).has(name) || this.#derived.has(name))}?`,
            );
          // One rule for every tool: the check reads the files of Claude, Codex and the others together.
          if (change.kind === 'runtime.label' || (change.kind === 'runtime.put' && change.label !== undefined))
            this.assertLabelFree(change.name, change.label as string);
          if (this.nativeChange(change)) return await this.propose(change);
          if (change.kind === 'runtime.put' && change.createPlainProfile === true) return unsupported('This harness');
          // Its protocol route is a later change of its own plugin: until then the Replies control is a line, never a write.
          if (change.kind === 'runtime.channel' && this.nativeFile(change.name))
            return unsupported(this.require(this.file(change.name)?.harness ?? '').label);
          if (change.kind === 'profile.put' || change.kind === 'profile.remove')
            for (const [name, file] of this.deps.kernel.config.collection(runtimeItems))
              if (this.nativeFile(name) && file.profile === change.name)
                return unsupported(this.require(file.harness ?? '').label);
          if (
            change.kind === 'component.put' &&
            'harness' in change.component &&
            typeof change.component.harness === 'string' &&
            supportedKindOfKey(change.component.harness) === undefined
          )
            return unsupported(this.require(change.component.harness).label);
          if (change.kind === 'clone.import') {
            this.assertCopySpares(change);
            return await base.catalog.propose(this.forThisMachine(change), caller);
          }
          if (change.kind === 'setup.import' && change.include?.some(key => supportedKindOfKey(key) === undefined))
            return unsupported('This harness');
          return await base.catalog.propose(change, caller);
        },
        read: async id =>
          this.#changes.knows(id) ? this.view(this.#changes.require(id)) : await base.catalog.read(id),
        apply: async (id, governance, stepUp, bracket) => {
          this.forgetDerived();
          if (!this.#changes.knows(id)) return await base.catalog.apply(id, governance, stepUp, bracket);
          return await base.catalog.serialise(async () => {
            // A change written here is seen at once by the next entry, whatever the reading kept.
            this.#derivedAt = Number.NEGATIVE_INFINITY;
            let record: FleetProposalRecord<Staged, NativeChange>;
            let act: ApplyAct | undefined;
            try {
              record = this.#changes.consume(id);
            } catch {
              return refused('The runtime change has expired or was already applied; review it again');
            }
            try {
              bracket?.known?.();
              assertRequestLive(bracket);
              const mutation = record.mutation;
              // Each document is compared with the file as it is BEFORE the passkey is asked for, so a stale change costs no proof.
              for (const document of [...record.payload.documents, ...record.payload.dependencies]) {
                if (document.ifMatch === undefined) continue;
                const now =
                  document.name === undefined
                    ? await this.deps.kernel.config.etag(document.def)
                    : await this.deps.kernel.config.etag(document.def, document.name);
                if (now !== document.ifMatch) {
                  this.#changes.restore(record);
                  return refused(
                    'The runtime configuration changed on this machine after this change was previewed; review it again',
                  );
                }
              }
              // Read what the set would hold FIRST (it asks Logins for its list), then check the request is still live with nothing
              // awaited before the open: a request that ended in between never uses its proof.
              const asks = await this.wouldHold(record.payload.documents);
              assertRequestLive(bracket);
              // Asked here, in the serialised section, for the change as it is now: with no proof nothing is written and it stays pending.
              act = bracket?.open?.(mutation.kind, asks);
              const outcome = await this.deps.kernel.config.writeAll([
                ...record.payload.documents,
                ...record.payload.dependencies,
              ]);
              if (outcome.kind !== 'written') {
                this.#changes.restore(record);
                return refused(
                  outcome.kind === 'held'
                    ? outcome.sentence
                    : 'The runtime configuration could not be written; review it again',
                );
              }
            } catch (error) {
              this.#changes.restore(record);
              throw error;
            } finally {
              act?.end();
            }
            this.deps.kernel.events.publish(RuntimesChanged, {
              runtimes: record.mutation.kind === 'machine.settings' ? [] : [record.mutation.name],
              profiles: [],
              modelSets: [],
            });
            return { outcome: 'executed' as const, executor: 'runtime' as const, summary: record.summary };
          });
        },
      }),
      setup: overlay(base.setup, {
        exportBundle: async () => {
          const natives = await this.views();
          const [first] = natives;
          // Nothing of Claude's or Codex's to copy: say what is here, never that the machine is not set up.
          if (first !== undefined && (await base.catalog.runtimes()).runtimes.length === 0)
            return unsupported(first.harnessDisplayName ?? first.harness);
          const bundle = await base.setup.exportBundle();
          // A copy carries Claude's and Codex's runtimes only; each other one is named with its reason, so none is lost unsaid.
          return {
            ...bundle,
            notCopied: [
              ...bundle.notCopied,
              ...natives.map(row => ({
                path: `the runtime ${row.label ?? row.name}`,
                reason: `${row.harnessDisplayName ?? row.harness} runtimes are not copied yet; add it there by hand`,
              })),
            ],
          };
        },
        reviewClone: async (request, governance) =>
          await base.setup.reviewClone(this.forThisMachine(request), governance),
        scan: async options => {
          const old = await base.setup.scan(options);
          // The agents that already have a row a ferret can start on (made by a person or by itself): setup has nothing to bring over for them.
          const ready = new Set(
            (await this.views())
              .filter(row => row.launch.available && row.disabled === undefined)
              .map(row => row.harness),
          );
          const tools = await Promise.all(
            this.registrations().map(async item => {
              const found = await this.detect(item);
              if (found.found) {
                const note = ownerCopyNote(found.source);
                return {
                  harness: item.key,
                  label: item.label,
                  installed: true as const,
                  ...(note === undefined ? {} : { note }),
                  ...(ready.has(item.key) ? { hasReadyRow: true as const } : {}),
                };
              }
              const manualCommand = Object.entries(item.runtime.install ?? {}).map(([manager, args]) =>
                [manager, ...(args ?? [])].join(' '),
              )[0];
              const choice = await this.installChoice(item);
              const command = choice?.command;
              return {
                harness: item.key,
                label: item.label,
                installed: false as const,
                ...(item.runtime.installer?.optIn === true ? { optIn: true as const } : {}),
                install:
                  command === undefined
                    ? {
                        kind: 'no-package-manager' as const,
                        reason:
                          manualCommand !== undefined
                            ? `No supported package manager is available for ${item.label}.`
                            : isAbsolute(item.runtime.binary)
                              ? `${item.label} is set to run ${item.runtime.binary}, which is not there: fix that path or change the binary setting.`
                              : `Ferretry has no install step for ${item.label}: install its CLI so \`${item.runtime.binary}\` is on PATH.`,
                        ...(manualCommand === undefined ? {} : { manualCommand }),
                      }
                    : {
                        kind: 'runnable' as const,
                        command,
                        ...(choice?.pinned === true ? { pinned: true as const } : {}),
                      },
              };
            }),
          );
          return { ...old, tools: [...old.tools, ...tools] };
        },
        installTools: async (request, governance) => {
          const generic = request.harnesses.filter(key => supportedKindOfKey(key) === undefined);
          if (generic.length === 0) return await this.seenByAll(await this.installWithSteps(base, request, governance));
          const registrations = generic.map(key => this.require(key));
          const plans = await Promise.all(
            registrations.map(async item =>
              (await this.satisfied(item))
                ? { item, installed: true as const }
                : {
                    item,
                    installed: false as const,
                    choice:
                      (await this.installChoice(item)) ??
                      refused(
                        `${item.label} has no install command Ferretry can run; install it yourself (${item.runtime.binary})`,
                      ),
                  },
            ),
          );
          for (const plan of plans) {
            if (plan.installed) continue;
            const { item, choice } = plan;
            if (request.shown?.some(shown => shown.harness === item.key && shown.command !== choice.command))
              return refused('The install command changed; check the tool again');
          }
          const outcomes: ToolInstallOutcome[] = [];
          // `running` stays true over BOTH halves (this one, then Claude Code/Codex): one begin here, one end after the second half.
          let began = false;
          try {
            // The ONE install lock (the one Claude Code and Codex take): refused while any install runs, held until this half ends or throws.
            await base.setup.exclusively(async () => {
              // The page reads these steps while this runs: waiting, installing, checking, then how it ended.
              this.#progress.begin(
                plans.flatMap(plan =>
                  plan.installed ? [] : [{ harness: plan.item.key, how: installHow(plan.choice) }],
                ),
              );
              began = true;
              for (const plan of plans) {
                const { item } = plan;
                if (plan.installed) {
                  outcomes.push({ harness: item.key, outcome: 'already-installed' });
                  continue;
                }
                const { choice } = plan;
                this.#progress.stage(item.key, 'installing');
                let done: InstallRun = { ok: false };
                try {
                  // A pinned download tells how far it is; the progress keeps it (at most twice a second) for the page that asks.
                  done = await choice.run((received, total) =>
                    this.#progress.bytes(item.key, received, total, this.deps.kernel.clock.nowMs()),
                  );
                } catch {
                  /* The fixed refusal below never quotes package-manager output. */
                }
                if (done.ok) this.#progress.stage(item.key, 'checking');
                const found = done.ok && (await this.detect(item)).found;
                // The installer's own sentence says why (a download that did not match, a program that does not run here); a
                // manager's raw output is never quoted, so a manager run says only that it did not leave a tool to find.
                // An installer whose own sentence already says it could not install (Codex's does) is not wrapped a second time.
                const reason =
                  done.reason === undefined
                    ? `${item.label} could not be installed`
                    : /could not be installed/i.test(done.reason)
                      ? done.reason
                      : `${item.label} could not be installed: ${done.reason}`;
                // Installed but not found is a different ending from a failed install, and the footer must say so.
                const notFound = done.ok && !found;
                const notFoundSentence = `${item.label} was installed, but this machine still cannot find it.`;
                this.#progress.stage(
                  item.key,
                  found ? 'done' : 'failed',
                  found ? undefined : notFound ? notFoundSentence : reason,
                );
                outcomes.push(
                  found
                    ? { harness: item.key, outcome: 'installed', command: choice.command, output: [] }
                    : {
                        harness: item.key,
                        outcome: 'failed',
                        cause: notFound ? 'not-found-after-install' : 'failed',
                        reason: notFound
                          ? `${notFoundSentence} Press Retry; if it still cannot find it, put the tool's folder on this machine's PATH.`
                          : reason,
                        manualCommand: choice.command,
                        output: [],
                      },
                );
              }
            });
            const accountHarnesses = request.harnesses.filter(key => supportedKindOfKey(key) !== undefined);
            if (accountHarnesses.length > 0)
              outcomes.push(
                ...(await this.installWithSteps(base, { ...request, harnesses: accountHarnesses }, governance))
                  .outcomes,
              );
            return await this.seenByAll({ outcomes });
          } finally {
            if (began) this.#progress.end();
          }
        },
      }),
    };
  }
  /** Ferrets reads each tool that is here now again before the answer goes out: its held reading would tell the next page "missing" once more. */
  private async seenByAll(result: ToolInstallResult): Promise<ToolInstallResult> {
    const here = result.outcomes.filter(outcome => outcome.outcome !== 'failed');
    await Promise.all(here.map(outcome => this.deps.ferrets.rereadHarnessInstall?.(outcome.harness)));
    return result;
  }
  /**
   * Claude Code and Codex: the installer's own steps feed the same progress the page reads for every other tool (waiting with the
   * command it will run, installing, then how it ended). Nothing is touched when the install is refused before it starts.
   */
  private async installWithSteps(
    base: RuntimesAssembly,
    request: ToolInstallRequest,
    governance: CallerGovernance | undefined,
  ): Promise<ToolInstallResult> {
    let began = false;
    try {
      // Their installer knows its own tools only, and the page sends the command of every row it drew.
      const shown = request.shown?.filter(entry => supportedKindOfKey(entry.harness) !== undefined);
      const own = { harnesses: request.harnesses, ...(shown === undefined ? {} : { shown }) };
      return await base.setup.installTools(own, governance, step => {
        if (step.stage === 'waiting') {
          if (!began) this.#progress.begin([]);
          began = true;
          this.#progress.stage(
            step.harness,
            'waiting',
            undefined,
            installHow({ command: step.command, ...(step.pinned ? { pinned: true as const } : {}) }),
          );
        } else if (step.stage === 'running') this.#progress.stage(step.harness, 'installing');
        else if (step.stage === 'bytes')
          this.#progress.bytes(step.harness, step.received, step.total, this.deps.kernel.clock.nowMs());
        else if (step.outcome.outcome === 'failed') this.#progress.stage(step.harness, 'failed', step.outcome.reason);
        else this.#progress.stage(step.harness, 'done');
      });
    } finally {
      if (began) this.#progress.end();
    }
  }

  private async installChoice(item: Registered): Promise<
    | {
        readonly command: string;
        readonly pinned?: true;
        readonly run: (onBytes?: (received: number, total: number) => void) => Promise<InstallRun>;
      }
    | undefined
  > {
    for (const [manager, args] of Object.entries(item.runtime.install ?? {})) {
      const program = manager;
      if (args === undefined) continue;
      const path = await this.deps.kernel.paths.which(program);
      if (path !== undefined)
        return {
          command: [program, ...args].join(' '),
          run: async () => ({
            ok:
              (
                await this.deps.kernel.spawn.run(path, args, {
                  sealed: true,
                  timeout: minutes(15),
                  maxBytes: 16 * 1024 * 1024,
                })
              ).exitCode === 0,
          }),
        };
    }
    const installer = item.runtime.installer;
    return installer === undefined
      ? undefined
      : {
          command: installer.command,
          pinned: true,
          run: async onBytes => {
            const done = await installer.run(onBytes);
            const reason = sayingOf(done);
            return { ok: done.installed, ...(reason === undefined || done.installed ? {} : { reason }) };
          },
        };
  }
}
