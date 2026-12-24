/**
 * The account model as the Runtimes plugin can read it from what it is given: its OWN files (`runtimes.yaml`,
 * `runtimes/<name>.yaml`, `profiles/<name>.yaml`, `model-sets/<name>.yaml`), the facts Logins offers about each login and
 * its environment logins' variable templates, and the component documents the plugins that own the other kinds provide
 * through the profile component source (`../../../contract/component-source.ts`).
 *
 * Today's evaluator (`assembleAccountModel`) read every fleet file from one folder. In 5.0 the folders belong to several
 * plugins and Runtimes may read only its own, so this assembles the same {@link AccountModel} from what it may read and
 * says, in `unreadable`, every part it had to stand in for:
 *
 *  - an environment login whose templates Logins did not give is stood in for with the variables the login view can state;
 *  - a layer naming a component of a kind (`instructions`, `mcp`, `skills`, `settings`, `hooks`) that NO provider answered
 *    for, or whose provider failed or gave something that is not a component, is kept in its profile (so an edit never
 *    drops it) and stood in for by an empty component of that kind.
 *
 * What stands in for something is NEVER written into a home: the caller refuses an apply while `unreadable` is not empty
 * and refuses a model that names a stood-in login (`stoodInLogins`, `standInsNamedBy`; `../../adapters/runtimes-config-files.ts`),
 * so a stand-in can be read and shown but can never replace a real document on disk. A kind whose owner answered is real: its components are in the model exactly as the owner projected them.
 *
 * Pure: no filesystem, no clock, no environment.
 */
import { createHash } from 'node:crypto';
import type { EnvironmentLoginTemplate, LoginView } from '@ferretry/plugin-logins/contract';
import type { RuntimesHarnessKit } from '../../../contract/harness-kit.ts';
import {
  PROFILE_COMPONENT_KINDS,
  type ProfileComponentKind,
  type ModelSetFile,
  type ProfileFile,
  type RuntimeFile,
  type RuntimesFile,
} from '../../../contract/index.ts';
import { supportedKindOfKey, supportedKinds, unsupportedHarnessSentence } from '../harness-kind.ts';
import { harnessKindOfKey, type HarnessKind } from '../manifest.ts';
import type { ModelCatalogSources, StarterModels } from '../models/catalog.ts';
import { type LaunchModels, launchModelsOf } from '../models/runtime.ts';
import { builtinComponents } from './builtin-autonomous.ts';
import { deriveRuntimes, pinKey, pinRefusal, withDerived } from './derived-runtimes.ts';
import {
  type AccountModel,
  AccountModelSchema,
  type Credential,
  type ModelSetComponent,
  parseLayerReference,
  type Runtime,
} from './schema.ts';

/** What reading one kind of component from its owners came to. */
export type KindReading =
  /** Every source of the kind answered: its components, in the model's shape, by name. */
  | {
      readonly state: 'read';
      readonly components: ReadonlyMap<string, unknown>;
      /**
       * Set when a part of the kind that is per harness is not running (the owner turned Codex off): what the running parts
       * gave is real, and a layer that names a component none of them has is unread, for this reason, not a gap in the files.
       */
      readonly partial?: string;
      /** Components the owner gave that do not check, by name, with the rule they broke: set aside one by one, never the kind. */
      readonly rejected?: ReadonlyMap<string, string>;
    }
  /** No source answered (none exists, it is off, it threw, or it gave something invalid): why, in a sentence of names and rules. */
  | { readonly state: 'unread'; readonly reason: string };

/** Every kind another plugin owns, as read at one moment. */
export type ComponentReading = Readonly<Record<ProfileComponentKind, KindReading>>;

/** Everything the model is assembled from. */
export interface RuntimesFiles {
  readonly runtimes: ReadonlyMap<string, RuntimeFile>;
  readonly profiles: ReadonlyMap<string, ProfileFile>;
  readonly modelSets: ReadonlyMap<string, ModelSetFile>;
  /** `runtimes.yaml`, or `undefined` when it does not exist. */
  readonly settings: RuntimesFile | undefined;
  /** The logins the person set another tool up on, when `runtimes` leaves that tool's files out. Absent: none. */
  readonly loginsOfOtherTools?: ReadonlySet<string> | undefined;
  /** Logins' safe facts: never a token and never a `${secret:NAME}` template. */
  readonly logins: readonly LoginView[];
  /** The environment logins' variable templates by login id; `undefined` when Logins could not give them. */
  readonly templates: ReadonlyMap<string, EnvironmentLoginTemplate> | undefined;
  /** The components the owning plugins provided, per kind. */
  readonly components: ComponentReading;
  /** The model each harness starts with (the catalog default); what the built-in model sets hold. Absent: none is known. */
  readonly starters?: StarterModels;
  /** The catalogs and presets Logins holds: what each login's own default model is read through (`derived-runtimes.ts`). */
  readonly catalogs?: ModelCatalogSources;
  /** The model each (login, harness) was pinned to when first seen, by `pinKey` (`derived-runtimes.ts`). */
  readonly pins?: ReadonlyMap<string, string>;
  /** Set when the pin state exists and could not be read (the file it names): every derived runtime is then refused. */
  readonly pinsUnreadable?: string;
  /** The harnesses installed here (`derived-runtimes.ts`); absent when the caller does not know. */
  readonly installed?: readonly HarnessKind[] | undefined;
  /** What each harness's plugin gives the built-in profiles (`kit.comfortSettings`); a harness without a plugin has none. */
  readonly kits?: ReadonlyMap<HarnessKind, Pick<RuntimesHarnessKit, 'comfortSettings'>>;
}

/** An environment login whose variables the model holds as a stand-in, and why (names and rules only, never a value). */
export interface StoodInLogin {
  readonly id: string;
  readonly because: string;
}

/**
 * The stood-in logins a model names: those a runtime of `model` uses. A login no runtime names is shown stood in and
 * holds nothing back; one a runtime names would have its stand-in written into that runtime's wrapper.
 */
export function standInsNamedBy(model: AccountModel, stoodIn: readonly StoodInLogin[]): readonly StoodInLogin[] {
  const used = new Set(Object.values(model.runtimes).map(runtime => runtime.credential as string));
  return stoodIn.filter(login => used.has(login.id));
}

/**
 * The sentence a change is refused with when the home it would write names a login that stands in. It names each login,
 * its file and why, and says nothing was changed. A login stands in only when a variable of the version IN EFFECT holds what
 * looks like a secret value, so the one way out it names is that file: a held or broken file never stands in.
 */
export const stoodInLoginSentence = (named: readonly StoodInLogin[]): string =>
  `nothing was changed: ${named
    .map(login => `the login "${login.id}" keeps its variables as ${login.because}`)
    .join(
      '; ',
    )}, so a runtime that uses ${named.length === 1 ? 'it' : 'them'} would be written with a stand-in in place of ${named.length === 1 ? 'its' : 'their'} variables (put the value in the Vault and write a \${secret:NAME} reference in ${named.length === 1 ? `config/logins/${(named[0] as StoodInLogin).id}.yaml` : 'their files'}; \`fy config check\` shows where)`;

/** A runtime file whose login is not on this machine: kept on disk, left out of the model, and never started. */
interface UnavailableRuntime {
  readonly runtime: string;
  readonly login: string;
}

/** What the files assemble to, and every part that is a stand-in rather than a document read. */
export interface RuntimesModel {
  readonly model: AccountModel;
  /**
   * The runtimes whose login is not here (a deletion the owner still holds, a login held out of a preview, a file
   * edited by hand). Each is UNAVAILABLE: set aside so one of them never takes the whole fleet down, while its file is
   * untouched and no change writes it.
   */
  readonly unavailable: readonly UnavailableRuntime[];
  /**
   * Plain sentences naming what stands in (names only, never a value) for a component that could not be read; empty when
   * every one was read. While it is not empty NOTHING is written: a home built from it would replace what is there.
   */
  readonly unreadable: readonly string[];
  /** Plain sentences about a saved setting that was read as unset (a default runtime that is no longer here); they block nothing. */
  readonly notices: readonly string[];
  /**
   * The environment logins whose variables stand in (Logins withheld their templates or gave none), used or not. Judged
   * against the model a change would WRITE ({@link standInsNamedBy}), never against the model in effect: a change that
   * removes the last runtime on such a login must stay possible.
   */
  readonly stoodInLogins: readonly StoodInLogin[];
  /** The (login, harness) pairs seen for the first time, with the model each launches with: to be recorded as their pins. */
  readonly firstSeen: ReadonlyMap<string, string>;
  /**
   * What exists only because it is derived (no file holds it), for a change that saves one: such a runtime is written whole,
   * and a generated profile it names is replaced by a real one holding the pinned model (`pinnedModelOf`).
   */
  readonly derived: {
    readonly runtimes: ReadonlySet<string>;
    /** Those of them nobody chose: the person set up another tool on the login, and it is not the saved default (no list shows it). */
    readonly notChosen: ReadonlySet<string>;
    readonly profiles: ReadonlySet<string>;
    /** The model a runtime of this login and harness is pinned to (or would be pinned to now). */
    readonly pinnedModelOf: (login: string, harness: HarnessKind) => string | undefined;
    /** Why a runtime of this login and harness may not launch on its pin (a saved copy of a derived runtime included), if it may not. */
    readonly refusedFor: (login: string, harness: HarnessKind) => string | undefined;
  };
  /** The number of files and logins the model came from; zero is a machine nobody has set up. */
  readonly sources: number;
  /** A digest of the model, so a staged change can tell the machine moved under it. */
  readonly revision: string;
}

/** Nothing read: what a caller that has no providers (a test of the pure part, an unavailable seam) gives. */
export const NO_COMPONENTS: ComponentReading = Object.fromEntries(
  PROFILE_COMPONENT_KINDS.map(kind => [
    kind,
    { state: 'unread', reason: 'no part of Ferretry provides these components yet' } as const,
  ]),
) as ComponentReading;

/** The word a stand-in carries where a document would name a file, so nothing mistakes it for one. */
const STAND_IN = 'not-read';

/** The harness a stand-in settings or hooks document names: the first Runtimes lists. */
const STAND_IN_HARNESS = supportedKinds()[0];

const standIn = (kind: ProfileComponentKind): unknown => {
  switch (kind) {
    case 'instructions':
      return { file: STAND_IN };
    case 'mcp':
      // A server reached at an address, so nothing reports a command that is "missing".
      return { url: `https://${STAND_IN}.invalid/` };
    case 'skills':
      return { items: [STAND_IN] };
    case 'settings':
      return { harness: STAND_IN_HARNESS, flags: [STAND_IN] };
    case 'hooks':
      return { harness: STAND_IN_HARNESS, directory: STAND_IN };
  }
};

/** A login as the model holds it, from the facts Logins states about it and, for an environment login, its templates. */
function credentialOf(
  view: LoginView,
  template: EnvironmentLoginTemplate | undefined,
): { readonly credential: Credential; readonly stoodIn: boolean } {
  const harness: HarnessKind = harnessKindOfKey(view.harness);
  const disabled =
    view.disabled === undefined || view.disabled.source !== 'login'
      ? {}
      : {
          disabled: {
            ...(view.disabled.reason === undefined ? {} : { reason: view.disabled.reason }),
            ...(view.disabled.until === undefined ? {} : { until: view.disabled.until }),
          },
        };
  const base = {
    harness,
    store: view.store,
    ...(view.label === undefined ? {} : { label: view.label }),
    ...(view.clonedFrom === undefined ? {} : { clonedFrom: view.clonedFrom }),
    ...(view.clonedFromDaemon === undefined ? {} : { clonedFromDaemon: view.clonedFromDaemon }),
    ...disabled,
  };
  if (view.store !== 'environment') return { credential: base as Credential, stoodIn: false };
  if (template?.kind === 'templates') {
    // The login's own templates, as Logins gave them: a secret is a `${secret:NAME}` reference, never a value.
    return {
      credential: {
        ...base,
        ...(template.env === undefined ? {} : { env: template.env }),
        ...(template.preset === undefined ? {} : { preset: template.preset }),
        ...(template.cloudCredential === undefined ? {} : { cloudCredential: template.cloudCredential }),
        ...(template.codexProvider === undefined ? {} : { codexProvider: template.codexProvider }),
        ...(template.claude === undefined ? {} : { claude: template.claude }),
        ...(template.codex === undefined ? {} : { codex: template.codex }),
      } as Credential,
      stoodIn: false,
    };
  }
  // No templates: the variables the view states. A secret's template is not among them, so the variable is given as a
  // reference to the one secret it names; a login that cannot be stated at all gets one empty variable.
  const env: Record<string, string> = {};
  for (const variable of view.environment?.variables ?? []) {
    if (variable.kind === 'plain') env[variable.name] = variable.value;
    else if (variable.kind === 'secret') env[variable.name] = `\${secret:${variable.secrets[0] ?? 'unknown'}}`;
  }
  if (Object.keys(env).length === 0 && view.environment?.cloudCredential === undefined) env.NOT_READ = STAND_IN;
  return { credential: { ...base, env } as Credential, stoodIn: true };
}

/**
 * What each login launches a harness with, resolved through THAT login's catalog: the one function the roster's model and a
 * start's admission both derive the runtimes with, so they agree on the profile. `undefined` when no catalogs are known.
 */
export function launchOf(
  from: Pick<RuntimesFiles, 'templates' | 'catalogs' | 'starters'>,
): ((login: LoginView, harness: HarnessKind) => LaunchModels) | undefined {
  const { catalogs } = from;
  return catalogs === undefined
    ? undefined
    : (login, harness) =>
        launchModelsOf(
          credentialOf(login, from.templates?.get(login.id as string)).credential,
          harness,
          catalogs,
          from.starters?.[harness],
        );
}

/** The `Runtime` a runtime file declares. */
function runtimeOf(file: RuntimeFile): Runtime {
  return {
    credential: file.login,
    profile: file.profile,
    ...(file.harness === undefined ? {} : { harness: harnessKindOfKey(file.harness) }),
    ...(file.shell === undefined ? {} : { shell: file.shell }),
    ...(file.disabled === undefined ? {} : { disabled: file.disabled }),
    ...(file.compactAt === undefined ? {} : { compactAt: file.compactAt }),
    ...(file.channel === undefined ? {} : { channel: file.channel }),
    ...(file.label === undefined ? {} : { label: file.label }),
    ...(file.namedByOwner === undefined ? {} : { namedByOwner: true }),
    ...(file.clonedFromKey === undefined ? {} : { clonedFromKey: file.clonedFromKey }),
  } as Runtime;
}

const modelSetOf = (file: ModelSetFile): ModelSetComponent => ({
  models: [...file.models],
  default: file.default,
  ...(file.clonedFrom === undefined ? {} : { clonedFrom: file.clonedFrom }),
  ...(file.clonedFromDaemon === undefined ? {} : { clonedFromDaemon: file.clonedFromDaemon }),
  ...(file.clonedFromKey === undefined ? {} : { clonedFromKey: file.clonedFromKey }),
});

/** The layers every profile names whose component another plugin owns, as `kind/name`. */
function foreignLayers(
  profiles: ReadonlyMap<string, ProfileFile>,
): ReadonlyMap<ProfileComponentKind, ReadonlySet<string>> {
  const named = new Map<ProfileComponentKind, Set<string>>(
    PROFILE_COMPONENT_KINDS.map(kind => [kind, new Set<string>()]),
  );
  for (const profile of profiles.values()) {
    for (const layer of profile.contents) {
      const reference = parseLayerReference(layer);
      if (reference?.kind !== 'component') continue;
      if ((PROFILE_COMPONENT_KINDS as readonly string[]).includes(reference.componentKind))
        named.get(reference.componentKind as ProfileComponentKind)?.add(reference.name);
    }
  }
  return named;
}

/** The built-in components of a kind (`builtin-autonomous.ts`); an owner's component of the same name wins over them. */
const builtIn = (kind: ProfileComponentKind, kits: RuntimesFiles['kits']): Readonly<Record<string, unknown>> =>
  kind === 'instructions' || kind === 'settings' ? builtinComponents(kits)[kind] : {};

/**
 * The profiles that cannot be used, each with the one phrase of why (names and rules, never a value): a layer names a base profile
 * or a component that is not there, the bases lead back to the profile itself, or a base it builds on is itself one of these. They
 * are the files' own problem (a profile deleted by hand, a typo), and ONE of them must not take the whole machine down.
 */
function unusableProfiles(
  profiles: ReadonlyMap<string, ProfileFile>,
  components: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): ReadonlyMap<string, string> {
  const names = [...profiles.keys()].toSorted((left, right) => left.localeCompare(right));
  const basesOf = (name: string): readonly string[] =>
    (profiles.get(name)?.contents ?? []).flatMap(layer => {
      const reference = parseLayerReference(layer);
      return reference?.kind === 'profile' && profiles.has(reference.name) ? [reference.name] : [];
    });
  const reachedFrom = (name: string): ReadonlySet<string> => {
    const reached = new Set<string>();
    const pending = [name];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const base of basesOf(next)) {
        if (reached.has(base)) continue;
        reached.add(base);
        pending.push(base);
      }
    }
    return reached;
  };
  const own = new Map<string, string>();
  for (const name of names) {
    for (const layer of profiles.get(name)?.contents ?? []) {
      const reference = parseLayerReference(layer);
      if (reference === undefined) continue;
      if (reference.kind === 'profile' && !profiles.has(reference.name)) {
        own.set(name, `names the base profile ${reference.name}, which does not exist`);
        break;
      }
      if (reference.kind === 'component' && components[reference.componentKind]?.[reference.name] === undefined) {
        own.set(name, `names ${reference.componentKind} ${reference.name}, which does not exist`);
        break;
      }
    }
    if (!own.has(name) && reachedFrom(name).has(name)) own.set(name, 'builds on itself through its bases');
  }
  const unusable = new Map(own);
  for (const name of names) {
    if (unusable.has(name)) continue;
    const broken = [...reachedFrom(name)]
      .toSorted((left, right) => left.localeCompare(right))
      .find(base => own.has(base));
    if (broken !== undefined)
      unusable.set(name, `builds on ${broken}, which cannot be used (${own.get(broken) as string})`);
  }
  return unusable;
}

/**
 * Assembles the model. Throws the account model's `ZodError` when a cross-file rule fails (a runtime naming a login or
 * profile that is not there, a layer naming a component its owner does not have): the caller words it as the files' own
 * problem.
 */
export function assembleRuntimesModel(explicit: RuntimesFiles): RuntimesModel {
  // A ready login with no runtime of its own has one derived beside the files (`derived-runtimes.ts`); the files win.
  const loginOf = new Map(explicit.logins.map(login => [login.id as string, login]));
  const launch = launchOf(explicit);
  const derived = deriveRuntimes({
    ...explicit,
    ...(launch === undefined ? {} : { launch }),
    withoutRuntime: explicit.settings?.withoutRuntime,
  });
  const files: RuntimesFiles = {
    ...explicit,
    runtimes: withDerived(explicit.runtimes, derived.runtimes),
    profiles: withDerived(explicit.profiles, derived.profiles),
    modelSets: withDerived(explicit.modelSets, derived.modelSets),
  };
  const unreadable: string[] = [];
  const credentials: Record<string, Credential> = {};
  // A login whose variables stand in blocks only a model that names it (see `standInsNamedBy`), so it is kept apart from
  // the components: the model in effect may use it and still be changed by a change that stops using it.
  const stoodInLogins: StoodInLogin[] = [];
  // A login or runtime file naming a harness Runtimes has no behaviour for is ONE file's problem: it is set aside and said by
  // name (the file and the one refusal sentence), and every other file still loads. Never a throw, never Claude.
  const refusedNotices: string[] = [];
  for (const view of files.logins) {
    if (supportedKindOfKey(view.harness) === undefined) {
      refusedNotices.push(
        `config/logins/${view.id as string}.yaml: ${unsupportedHarnessSentence(view.harness)}, so this login is not used`,
      );
      continue;
    }
    const template = files.templates?.get(view.id as string);
    const { credential, stoodIn } = credentialOf(view, template);
    credentials[view.id as string] = credential;
    if (stoodIn)
      stoodInLogins.push({
        id: view.id as string,
        because:
          template?.kind === 'withheld'
            ? `\${secret:NAME} templates, which Logins withheld: a variable of config/logins/${view.id as string}.yaml holds what looks like a secret value`
            : '${secret:NAME} templates, which Logins did not give to Runtimes',
      });
  }
  const components: Record<string, Record<string, unknown>> = {
    modelSets: Object.fromEntries([...files.modelSets].map(([name, file]) => [name, modelSetOf(file)])),
  };
  for (const [kind, names] of foreignLayers(files.profiles)) {
    const reading = files.components[kind];
    if (reading.state === 'read') {
      // The owner's components, as it projected them. A name a layer uses that the owner does not have is a real gap in
      // the machine's files, which the cross-reference rules below refuse by name.
      components[kind] = { ...builtIn(kind, files.kits), ...Object.fromEntries(reading.components) };
      // A component that did not check is set aside by name; a layer that USES it stands in for it and is unread for it.
      for (const [name, why] of [...(reading.rejected ?? [])].toSorted(([left], [right]) =>
        left.localeCompare(right),
      )) {
        refusedNotices.push(`the ${kind} component ${why}, so it is not used`);
        if (!names.has(name) || reading.components.has(name) || Object.hasOwn(builtIn(kind, files.kits), name))
          continue;
        components[kind][name] = standIn(kind);
        unreadable.push(`the ${kind} component "${name}" is set aside: ${why}`);
      }
      if (reading.partial === undefined) continue;
      // ...unless a part of the kind is not running: then the name may be one of ITS components, which stands in.
      for (const name of [...names].toSorted((left, right) => left.localeCompare(right))) {
        if (
          reading.components.has(name) ||
          reading.rejected?.has(name) ||
          Object.hasOwn(builtIn(kind, files.kits), name)
        )
          continue;
        components[kind][name] = standIn(kind);
        unreadable.push(
          `the ${kind} component "${name}" could not be read from the part of Ferretry that owns it: ${reading.partial}`,
        );
      }
      continue;
    }
    // A built-in component needs no owner to read it, so it is never a stand-in and never unread.
    const missing = [...names].filter(name => !Object.hasOwn(builtIn(kind, files.kits), name));
    components[kind] = {
      ...builtIn(kind, files.kits),
      ...Object.fromEntries(missing.map(name => [name, standIn(kind)])),
    };
    for (const name of missing.toSorted((left, right) => left.localeCompare(right)))
      unreadable.push(
        `the ${kind} component "${name}" could not be read from the part of Ferretry that owns it: ${reading.reason}`,
      );
  }
  // A runtime on a login that is not here is unavailable, not a fault of the whole machine: the login's deletion may be
  // HELD for the owner, or held out of a preview, and the other runtimes must still load. It is only set aside here; its
  // file stays on disk and nothing writes it from the model.
  const unavailable: UnavailableRuntime[] = [];
  const present = new Map<string, RuntimeFile>();
  for (const [name, file] of files.runtimes) {
    if (file.harness !== undefined && supportedKindOfKey(file.harness) === undefined) {
      refusedNotices.push(
        `config/runtimes/${name}.yaml: ${unsupportedHarnessSentence(file.harness)}, so this runtime is not started`,
      );
      unavailable.push({ runtime: name, login: file.login });
    } else if (Object.hasOwn(credentials, file.login)) present.set(name, file);
    else unavailable.push({ runtime: name, login: file.login });
  }
  // A saved default that names a runtime that is not here (a derived one whose login needs sign-in, a file removed by hand)
  // is read as unset, never a reason to refuse the whole model: the first runtime stands in, and a notice says so.
  const saved = files.settings?.defaultRuntime;
  const defaultRuntime = saved !== undefined && present.has(saved) ? saved : undefined;
  // A profile that cannot be used is left out of the model, by name and reason, and every runtime on it (or on a profile that is
  // not there at all) stays in the model SET ASIDE: its `refused` sentence is in memory only (no file carries it), the schema lets
  // that one runtime stand on a profile it does not have, and the plan writes nothing for it and removes nothing of it. Everything
  // else is read, listed, changed and published as always; a change that would SAVE a runtime on a missing profile is still refused.
  const unusable = unusableProfiles(files.profiles, components);
  for (const [name, why] of unusable)
    refusedNotices.push(
      `config/profiles/${name}.yaml ${why}, so this profile and the runtimes on it are not used until it is fixed`,
    );
  const profileSentence = (profile: string): string | undefined => {
    if (!files.profiles.has(profile)) return `Its profile ${profile} does not exist any more. Pick another profile.`;
    const why = unusable.get(profile);
    return why === undefined ? undefined : `Its profile ${profile} cannot be used: it ${why}. Pick another profile.`;
  };
  const notices: string[] = [
    ...refusedNotices,
    ...(saved === undefined || defaultRuntime !== undefined
      ? []
      : [
          `The saved default runtime "${saved}" is not available on this machine (its login may need signing in), so the first runtime that can start is used until you pick another.`,
        ]),
  ];
  const document = {
    version: 1,
    machine: {
      ...(defaultRuntime === undefined ? {} : { defaultRuntime }),
      ...(files.settings?.autoResume === undefined ? {} : { autoResume: files.settings.autoResume }),
      ...(files.settings?.withoutRuntime === undefined ? {} : { withoutRuntime: [...files.settings.withoutRuntime] }),
      ...(files.settings?.browserPorts === undefined ? {} : { browserPorts: files.settings.browserPorts }),
      ...(files.settings?.browserFirewallFailure === undefined
        ? {}
        : { browserFirewallFailure: files.settings.browserFirewallFailure }),
    },
    credentials,
    components,
    profiles: Object.fromEntries(
      [...files.profiles]
        .filter(([name]) => !unusable.has(name))
        .map(([name, profile]) => [
          name,
          {
            layers: [...profile.contents],
            ...(profile.compactAt === undefined ? {} : { compactAt: profile.compactAt }),
            ...(profile.clonedFromKey === undefined ? {} : { clonedFromKey: profile.clonedFromKey }),
          },
        ]),
    ),
    runtimes: Object.fromEntries(
      [...present].map(([name, file]) => {
        const aside = profileSentence(file.profile);
        return [
          name,
          {
            ...runtimeOf(file),
            ...(aside !== undefined
              ? { refused: aside }
              : derived.refused.has(name)
                ? { refused: derived.refused.get(name) }
                : {}),
          },
        ];
      }),
    ),
  };
  const model = AccountModelSchema.parse(document);
  return {
    model,
    unavailable,
    unreadable,
    notices,
    stoodInLogins,
    firstSeen: derived.firstSeen,
    derived: {
      runtimes: new Set(derived.runtimes.keys()),
      notChosen: new Set(
        [...derived.runtimes].flatMap(([name, file]) =>
          name !== saved &&
          (files.loginsOfOtherTools?.has(file.login) === true ||
            [...explicit.runtimes.values()].some(own => own.login === file.login))
            ? [name]
            : [],
        ),
      ),
      profiles: new Set(derived.profiles.keys()),
      pinnedModelOf: (login, harness) => {
        const view = loginOf.get(login);
        return (
          explicit.pins?.get(pinKey(login, harness)) ??
          (view === undefined
            ? explicit.starters?.[harness]
            : (launch?.(view, harness).model ?? explicit.starters?.[harness]))
        );
      },
      refusedFor: (login, harness) => {
        const view = loginOf.get(login);
        return pinRefusal(
          login,
          explicit.pins?.get(pinKey(login, harness)),
          view === undefined ? undefined : launch?.(view, harness).offered,
          explicit.pinsUnreadable,
        );
      },
    },
    sources:
      explicit.runtimes.size +
      explicit.profiles.size +
      explicit.modelSets.size +
      explicit.logins.length +
      (explicit.settings === undefined ? 0 : 1),
    revision: createHash('sha256').update(JSON.stringify(model)).digest('hex'),
  };
}
