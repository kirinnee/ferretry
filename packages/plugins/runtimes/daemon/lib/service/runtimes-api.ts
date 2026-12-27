/**
 * `RuntimesApi` (the port others read through): the runtimes on this machine, the default one, and what a start on one
 * would use or why it cannot start. Everything is read from the declared configuration (`config/runtimes/*.yaml`,
 * `config/profiles/*.yaml`, `config/runtimes.yaml`) and from the two things Runtimes needs of other subsystems: which
 * harnesses are on (Ferrets) and what state each login is in (Logins, behind {@link LoginsApi}).
 *
 * Pure apart from the seams in {@link RuntimesApiDeps}: no disk, no clock global.
 *
 * A runtime whose harness cannot be named (the file does not say, and Logins does not know its login) is not listed:
 * `resolve` answers `no_login` for it, so a start never guesses a harness. The harness of a login comes from the required Logins contract.
 */
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import {
  type ProfileFile,
  type ResolveResult,
  type RuntimeFile,
  type RuntimeFactsApi,
  type RuntimeHomesApi,
  type RuntimeLayersApi,
  type RuntimeId,
  RuntimeIdSchema,
  type RuntimesApi,
  type RuntimeSummary,
} from '../../../contract/index.ts';
import { deriveRuntimes, withDerived, type DerivedFrom } from '../account/derived-runtimes.ts';
import { launchOf } from '../account/runtimes-model.ts';
import { harnessName } from '../../../contract/harness-words.ts';
import type { ModelCatalogSources } from '../models/catalog.ts';
import { kindOrUndefined, supportedKindOfKey, supportedKinds, unsupportedHarnessSentence } from '../harness-kind.ts';
import type { HarnessKind } from '../manifest.ts';
import { disabledUntilMs } from '../account/disabled.ts';
import type { EnvironmentLoginTemplate, LoginView, LoginsApi } from '@ferretry/plugin-logins/contract';

/** The runtime a start uses when nobody names one and the setting is empty, when it is an agent runtime here. */
export const FALLBACK_DEFAULT_RUNTIME = 'claude-default';

export interface RuntimesApiDeps {
  /** `config/runtimes/*.yaml`, parsed, live. */
  runtimes(): ReadonlyMap<string, RuntimeFile>;
  /** `config/profiles/*.yaml`, parsed, live. */
  profiles(): ReadonlyMap<string, ProfileFile>;
  /** `config/runtimes.yaml`'s `defaultRuntime`. */
  defaultSetting(): string | undefined;
  /** `config/runtimes.yaml`'s `withoutRuntime`: the logins nothing is derived for. Absent: none. */
  withoutRuntime?(): readonly string[] | undefined;
  /** The logins whose row stands on an agent outside the account model: nothing is derived for them. Absent: none. */
  standsElsewhere?(): ReadonlySet<string> | undefined;
  /** The harness keys currently on (`FerretsApi.harnesses`). */
  harnesses(): readonly HarnessKey[];
  readonly logins: Pick<LoginsApi, 'list'> & Partial<Pick<LoginsApi, 'environmentTemplates' | 'launchRefusal'>>;
  now(): number;
  /**
   * The runtime a name it no longer carries now answers to (`ids.json` `formerNames`), or `undefined` when none claims it
   * or it cannot be read. Absent: only a runtime's own name resolves. A rename is committed in the catalogue before the
   * ferrets' records are rewritten, so a record left on the old name (a failed write, a crash between the two) still starts.
   */
  currentName?(former: string): Promise<string | undefined>;
  /** The harnesses installed here (`derived-runtimes.ts`): a login that drives both CLIs runs the first installed. Absent: not known. */
  installed?(): readonly HarnessKind[] | undefined;
  /** The tool each login's runtime has while nothing can be said of that tool (`derived-runtimes.ts`), as of the same lookup. */
  standing?(): ReadonlyMap<string, HarnessKind> | undefined;
  /** Looks the harness commands up ahead of reading `installed`, the way the catalogue's read does, so both see the same CLIs. Absent: nothing to look up. */
  primeInstalled?(): Promise<void>;
  /**
   * What the account model derives the runtimes from besides the files and the logins: the harness starters and the models
   * pinned (`DerivedFrom`), so a runtime derived here runs on the profile `runtime show` names, a pinned model's generated
   * profile included. Absent: nothing is pinned (the built-in profile of each harness).
   */
  derivation?(): Promise<
    Pick<DerivedFrom, 'starters' | 'pins' | 'pinsUnreadable'> & { readonly catalogs?: ModelCatalogSources }
  >;
}

/** The runtimes and profiles the logins derive, beside the files (`withDerived`): what the last derivation made. */
export interface DerivedStacks {
  readonly runtimes: ReadonlyMap<string, RuntimeFile>;
  readonly profiles: ReadonlyMap<string, ProfileFile>;
}

/** The environment logins' variable templates by id, or `undefined` when Logins cannot say (an environment login is then not derived). */
async function templatesById(
  logins: RuntimesApiDeps['logins'],
): Promise<ReadonlyMap<string, EnvironmentLoginTemplate> | undefined> {
  try {
    const templates = await logins.environmentTemplates?.();
    return templates === undefined ? undefined : new Map(templates.map(template => [template.id, template]));
  } catch {
    return undefined;
  }
}

async function loginsById(logins: Pick<LoginsApi, 'list'>): Promise<ReadonlyMap<string, LoginView>> {
  try {
    return new Map((await logins.list()).logins.map(login => [login.id, login]));
  } catch {
    // Logins cannot say: no runtime is known to have a harness, so none launches.
    return new Map();
  }
}

/** A block in effect at `now`: one whose `until` has passed is gone with no edit. */
function activeBlock(
  block: { readonly reason?: string | undefined; readonly until?: string | undefined } | undefined,
  now: number,
): { readonly reason?: string; readonly until?: Instant } | undefined {
  if (block === undefined) return undefined;
  const until = disabledUntilMs(block.until);
  if (until !== undefined && until <= now) return undefined;
  return {
    ...(block.reason === undefined ? {} : { reason: block.reason }),
    ...(until === undefined ? {} : { until: instantFromEpochMs(until) }),
  };
}

const phrase = (block: { readonly reason?: string; readonly until?: string }): string =>
  `switched off${block.reason === undefined ? '' : ` (${block.reason})`}${block.until === undefined ? '' : ` until ${block.until}`}`;

export function createRuntimesApi(deps: RuntimesApiDeps): Omit<
  RuntimesApi,
  keyof RuntimeHomesApi | keyof RuntimeLayersApi | keyof RuntimeFactsApi
> & {
  /** The list `list` gives, made from logins the caller already holds (so it never asks Logins for the list it is part of). */
  listFor(logins: readonly LoginView[]): Promise<readonly RuntimeSummary[]>;
  /** What the last list, get or resolve derived (nothing before the first): read without asking Logins anything. */
  derived(): DerivedStacks;
} {
  /** The harness's command is installed here; true when that is not known (never "not installed" on a guess). */
  const isInstalled = (harness: string): boolean => {
    const kind = kindOrUndefined(harness);
    const installed = deps.installed?.();
    if (kind === undefined || installed === undefined || installed.includes(kind)) return true;
    return [...(deps.standing?.()?.values() ?? [])].includes(kind);
  };

  type Read = { readonly summary: RuntimeSummary } | { readonly refusal: Extract<ResolveResult, { ok: false }> };

  let lastDerived: DerivedStacks = { runtimes: new Map(), profiles: new Map() };

  /** The files' runtimes and profile names with the ones derived from ready logins beside them (`derived-runtimes.ts`). */
  const effective = async (logins: ReadonlyMap<string, LoginView>) => {
    // A CLI installed since the last lookup shows now, as in the catalogue's read (`runtime ls`): one lookup, then `installed`.
    await deps.primeInstalled?.();
    const templates = await templatesById(deps.logins);
    const { catalogs, ...from } = (await deps.derivation?.()) ?? {};
    const launch = launchOf({ templates, catalogs, starters: from.starters });
    const derived = deriveRuntimes({
      templates,
      runtimes: deps.runtimes(),
      profiles: deps.profiles(),
      modelSets: new Map(),
      logins: [...logins.values()],
      installed: deps.installed?.(),
      standing: deps.standing?.(),
      withoutRuntime: deps.withoutRuntime?.(),
      standsElsewhere: deps.standsElsewhere?.(),
      ...from,
      ...(launch === undefined ? {} : { launch }),
    });
    lastDerived = { runtimes: derived.runtimes, profiles: derived.profiles };
    return {
      runtimes: withDerived(deps.runtimes(), derived.runtimes),
      hasProfile: (name: string): boolean => deps.profiles().has(name) || derived.profiles.has(name),
    };
  };

  const read = (
    name: string,
    file: RuntimeFile,
    logins: ReadonlyMap<string, LoginView>,
    now: number,
    hasProfile: (name: string) => boolean,
  ): Read => {
    const id = RuntimeIdSchema.parse(name);
    const login = logins.get(file.login);
    // A file may name ANY word (a typo loads, so it is refused by name below and not kept from an older copy). The summary's
    // wire type is still the two shipped keys until the contract opens (part 1b); an unsupported word never launches.
    const harness = (file.harness ?? login?.harness) as RuntimeSummary['harness'] | undefined;
    if (harness === undefined) {
      return {
        refusal: {
          ok: false,
          refusal: 'no_login',
          sentence: `${name} runs on the login ${file.login}, which this machine does not know, so Ferretry cannot tell which harness it drives`,
        },
      };
    }
    const own = activeBlock(file.disabled, now);
    const viaLogin = login === undefined ? undefined : activeBlock(login.disabled, now);
    const off = own ?? viaLogin;
    const profile = hasProfile(file.profile);
    let launch: RuntimeSummary['launch'] = { available: true };
    if (off !== undefined) {
      launch = {
        available: false,
        reason: own !== undefined ? `${name} is ${phrase(off)}` : `Its login ${file.login} is ${phrase(off)}`,
      };
    } else if (!profile) {
      launch = { available: false, reason: `Profile ${file.profile} does not exist` };
    } else if (login === undefined) {
      launch = { available: false, reason: `Login ${file.login} does not exist` };
    } else if (login.status.word === 'needs_sign_in') {
      launch = {
        available: false,
        reason: `Login ${file.login} needs ${login.store === 'environment' ? 'a key' : 'sign-in'}`,
      };
    } else if (supportedKindOfKey(harness) === undefined) {
      // Installed or not, a harness Runtimes has no behaviour for is refused by name and never started as Claude.
      launch = { available: false, reason: unsupportedHarnessSentence(harness) };
    } else if (!deps.harnesses().includes(harness)) {
      launch = { available: false, reason: `${harness} is not on this machine` };
    } else if (!isInstalled(harness)) {
      launch = { available: false, reason: `${harnessName(harness)} is not installed on this machine` };
    }
    return {
      summary: {
        id,
        harness,
        login: file.login,
        profile: file.profile,
        launch,
        ...(off === undefined ? {} : { disabled: off }),
        ...(file.channel === undefined ? {} : { channel: file.channel }),
        ...(file.label === undefined ? {} : { label: file.label }),
      },
    };
  };

  const all = async (logins: ReadonlyMap<string, LoginView>): Promise<readonly Read[]> => {
    const now = deps.now();
    const { runtimes, hasProfile } = await effective(logins);
    return [...runtimes]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, file]) => read(name, file, logins, now, hasProfile));
  };

  const summariesOf = async (logins: ReadonlyMap<string, LoginView>): Promise<readonly RuntimeSummary[]> =>
    (await all(logins)).flatMap(entry => ('summary' in entry ? [entry.summary] : []));

  const summaries = async (): Promise<readonly RuntimeSummary[]> => await summariesOf(await loginsById(deps.logins));

  const defaultRuntime = async (): Promise<RuntimeId | undefined> => {
    const named = deps.defaultSetting();
    if (named !== undefined && deps.runtimes().has(named)) return RuntimeIdSchema.parse(named);
    // The configured fallback is selected from metadata too: resolve must gate its login before any status read.
    if (named === undefined && deps.runtimes().get(FALLBACK_DEFAULT_RUNTIME)?.harness !== undefined)
      return RuntimeIdSchema.parse(FALLBACK_DEFAULT_RUNTIME);
    const logins = await loginsById(deps.logins);
    const ready = await summariesOf(logins);
    // A runtime a login DERIVES and that cannot start only because that login ENDED (it needs sign-in): kept so a ferret on it can
    // be moved, but never the default while another can start. Anything else that cannot start (a login the owner switched off, a
    // runtime file) stays as it was: a start on it is REFUSED, never silently sent to another login (maybe one paid per use).
    const waiting = (summary: RuntimeSummary | undefined): summary is RuntimeSummary =>
      summary !== undefined &&
      !summary.launch.available &&
      !deps.runtimes().has(summary.id) &&
      logins.get(summary.login)?.status.word === 'needs_sign_in';
    if (named !== undefined && (await effective(logins)).runtimes.has(named)) {
      if (!waiting(ready.find(summary => summary.id === named))) return RuntimeIdSchema.parse(named);
    }
    const fallback = ready.find(summary => summary.id === FALLBACK_DEFAULT_RUNTIME);
    // The default that cannot start (a saved one, else the fallback name) because its login ENDED: a ready runtime of the SAME
    // harness and provider comes first, so a Codex default goes to the other Codex login and not to the Claude login that sorts first.
    const providerOf = (summary: RuntimeSummary): string =>
      logins.get(summary.login)?.provider ??
      (kindOrUndefined(summary.harness) === supportedKinds()[0] ? 'anthropic' : 'openai');
    const passedOver =
      named === undefined
        ? waiting(fallback)
          ? fallback
          : undefined
        : ready.find(summary => summary.id === named && waiting(summary));
    const sameKind =
      passedOver === undefined
        ? undefined
        : ready.find(
            summary =>
              summary.launch.available &&
              summary.harness === passedOver.harness &&
              providerOf(summary) === providerOf(passedOver),
          );
    // No default named: the fallback name, else the first runtime that can launch, Claude Code's before Codex's. Only when nothing
    // else can start is a kept runtime of an ended login the default, so a start says "sign in" and not "no default runtime".
    return (
      sameKind ??
      (waiting(fallback) ? undefined : fallback) ??
      ready.find(summary => kindOrUndefined(summary.harness) === supportedKinds()[0] && summary.launch.available) ??
      ready.find(summary => summary.launch.available) ??
      ready.find(summary => summary.id === named && waiting(summary)) ??
      (waiting(fallback) ? fallback : undefined) ??
      ready.find(summary => kindOrUndefined(summary.harness) === supportedKinds()[0] && waiting(summary)) ??
      ready.find(waiting)
    )?.id;
  };

  return {
    list: summaries,
    derived: () => lastDerived,
    listFor: async logins => await summariesOf(new Map(logins.map(login => [login.id, login]))),
    get: async id => (await summaries()).find(summary => summary.id === id),
    default: defaultRuntime,
    resolve: async (id, harness): Promise<ResolveResult> => {
      const named = id ?? (await defaultRuntime());
      if (named === undefined) {
        return {
          ok: false,
          refusal: 'unknown',
          sentence: 'no runtime was named, and this machine has no default runtime for new agents',
        };
      }
      let wanted = named;
      const configured =
        deps.runtimes().get(wanted) ??
        deps.runtimes().get((await deps.currentName?.(wanted).catch(() => undefined)) ?? '');
      const destination = harness ?? configured?.harness;
      if (configured !== undefined && destination !== undefined) {
        const refusal = await deps.logins.launchRefusal?.(configured.login, destination);
        if (refusal !== undefined) return { ok: false, refusal: 'not_signed_in', sentence: refusal };
      }
      const logins = await loginsById(deps.logins);
      const { runtimes, hasProfile } = await effective(logins);
      let file = runtimes.get(wanted);
      if (file === undefined) {
        const current = await deps.currentName?.(named).catch(() => undefined);
        const renamed = current === undefined ? undefined : runtimes.get(current);
        if (current === undefined || renamed === undefined) {
          // A runtime a login derives is there only while that login is signed in: say so, not "does not exist".
          const login = logins.get(named);
          if (login?.status.word === 'needs_sign_in')
            return {
              ok: false,
              refusal: 'not_signed_in',
              sentence: `Login ${named} needs ${login.store === 'environment' ? 'a key' : 'sign-in'}`,
            };
          return { ok: false, refusal: 'unknown', sentence: `no runtime ${named} exists on this machine` };
        }
        wanted = RuntimeIdSchema.parse(current);
        file = renamed;
      }
      const entry = read(wanted, file, logins, deps.now(), hasProfile);
      if ('refusal' in entry) return entry.refusal;
      if (!logins.has(file.login)) {
        return { ok: false, refusal: 'no_login', sentence: `Login ${file.login} does not exist` };
      }
      const { summary } = entry;
      if (summary.disabled !== undefined) {
        return {
          ok: false,
          refusal: 'disabled',
          sentence: summary.launch.available ? `${wanted} is switched off` : summary.launch.reason,
        };
      }
      if (!hasProfile(file.profile)) {
        return { ok: false, refusal: 'no_profile', sentence: `Profile ${file.profile} does not exist` };
      }
      if (!summary.launch.available) {
        // A harness Runtimes has no behaviour for is one FILE's fault: say which.
        const sentence =
          supportedKindOfKey(summary.harness) === undefined
            ? `config/runtimes/${wanted}.yaml: ${summary.launch.reason}`
            : summary.launch.reason;
        return { ok: false, refusal: 'not_signed_in', sentence };
      }
      return { ok: true, runtime: summary, ...(deps.runtimes().has(wanted) ? {} : { derived: true as const }) };
    },
  };
}
