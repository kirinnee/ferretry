import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { refreshStep } from './refresh-step.ts';

/**
 * The account model's credentials, as this daemon serves them (docs/design/account-model.md §3.2, §7,
 * §8.1.2, §8.2.2, §9.4): every login on this machine with its status, its usage, the runtimes that use
 * it and what signing it out would do — plus the explicit **Check now**, the sign-in a credential with
 * no runtime yet needs, and the sign-out a reviewed change runs.
 *
 * ## Status and usage only
 *
 * Nothing here holds a credential. Status comes from `CredentialStatusService` (fleet), which reduces
 * every read to a word, a closed-set reason and some instants; usage is two percentages and their
 * reset times. The wire shapes in `@ferretry/protocol` are strict and carry no field a token or a
 * digest could occupy, and every answer is parsed through them on the way out.
 *
 * ## Zero unattended spend
 *
 * - {@link FleetCredentialsService.list} reads what is already known: the local store and the last
 *   heads. It makes no network call.
 * - {@link FleetCredentialsService.observeAll} rides the EXISTING usage pass. It is the passive
 *   reading, then — only when that is older than the pass interval — the one free usage read. Never a
 *   refresh, never a harness launch.
 * - A Codex credential is refreshed through three doors, all under the one per-credential lock so two never spend its
 *   single-use refresh token: a person's Check now ({@link FleetCredentialsService.check}); a Ferret start that finds it
 *   due (`checkForLaunch`, attended); and the refresher (`logins.health`, every minute), which renews an IDLE login only
 *   — `store: ferretry`, no live ferret on it, no launch lease held, due at 80 % of the token's life or 10 minutes before
 *   expiry (whichever is first), at most two at a time machine-wide — and starts it without waiting for it. Nothing else refreshes, and Ferretry never calls a provider's
 *   token endpoint itself: the harness's own command does.
 * - A sign-in or a sign-out launches the harness, and only on an explicit request.
 *
 * ## One document
 *
 * The machine's configuration files name its credentials and their stores directly. A retired
 * single-file `fleet/config.yaml` is refused as unreadable, with the sentence that says how to set the
 * machine up again.
 */

import { dirname, join } from 'node:path';
import { activeDisable, type Disabled } from '../shared/disabled.ts';
import type { ClaudeAccountIds } from './claude-account.ts';
import {
  CLAUDE_SECURE_STORAGE_VARIABLE,
  type ClaudeStoreResolution,
  CODEX_CREDENTIAL_STORE_FILE,
  CODEX_CREDENTIAL_STORE_KEY,
  type CodexStoreResolution,
  credentialLaunchEnvironment,
  type CredentialStorePaths,
  type CredentialStoreResolution,
  HOST_CLAUDE_SECURE_STORAGE,
  resolveCredentialStore,
  type StoredCredentialResolution,
} from './credentials.ts';
import {
  credentialStatusLabel,
  type CredentialStatusReason,
  type CredentialStatusView,
  type CredentialSubject,
  type CredentialUsage,
  type CredentialViewOptions,
  type RenewOutcome,
} from './credential-status.ts';
import { type Credential, takesAddress } from '../shared/credential.ts';
import {
  type CredentialStoreInspection,
  storeInspectionWords,
  usableCredentialReading,
} from '../shared/store-inspection.ts';
import { credentialHarnesses, credentialHarnessKeys } from '../shared/halves.ts';
import { ferretryHarnessKeys } from '../provider-plan/index.ts';
import type { FleetUsageWindow } from './usage.ts';
import type { UntriedLogins } from './untried.ts';
import { type HarnessKind, harnessKey, isHarness, isKind } from '../shared/harness.ts';
import type { LocatedProgram } from '../shared/located-program.ts';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type { ProviderPreset } from '../presets/schema.ts';
import {
  type LoginAct,
  type LoginFile,
  type LoginId,
  type LoginUsage,
  labelBesidesEmail,
  type LoginList,
  LoginListSchema,
  type LoginSignOut,
  type LoginTestResult,
  type LoginUsageWindow,
  type LoginView,
  LoginViewSchema,
  offeredFor,
  type LoginBudget,
  type LoginDisabled,
  type LoginLaunchStore,
  type ProviderPresetCatalog,
  type ProviderQuotaReading,
} from '../../../contract/index.ts';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { opencodeKeyAnswer } from '../../../contract/opencode-provider.ts';
import { credentialEnvironmentView } from '../provider-probe/environment-view.ts';
import type { ProviderProbeSubject } from '../provider-probe/service.ts';
import { halfAlone } from '../provider-probe/half-alone.ts';
import type { AddressedHalf } from '../../../contract/resting-halves.ts';
import { disabledUntilMs } from '../shared/disabled.ts';
import { credentialOf } from '../shared/credential.ts';

// ── Refusals ─────────────────────────────────────────────────────────────────────────────────────

export type FleetCredentialRefusalCode =
  | 'fleet_credential_unknown'
  | 'fleet_credential_unavailable'
  | 'fleet_credential_unauthorized'
  | 'fleet_credentials_unreadable';

/** Every refusal this surface answers with, so a client branches on cause rather than on prose. */
export class FleetCredentialRefusal extends Error {
  constructor(
    readonly code: FleetCredentialRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'FleetCredentialRefusal';
  }
}

// ── Ports ────────────────────────────────────────────────────────────────────────────────────────

/** What the status service offers, narrowed to the three calls this surface makes. */
interface CredentialStatusReader {
  view(subject: CredentialSubject, options?: CredentialViewOptions): Promise<CredentialStatusView>;
  observe(subject: CredentialSubject): Promise<CredentialStatusView>;
  checkNow(subject: CredentialSubject): Promise<CredentialStatusView>;
  readHostUsage(subject: CredentialSubject, by: 'person' | 'file'): Promise<CredentialStatusView>;
  readForMove(subject: CredentialSubject): Promise<CredentialStatusView>;
  renewCodex(subject: CredentialSubject, signal?: AbortSignal, canStart?: () => boolean): Promise<RenewOutcome>;
}

/** Where a credential's display email is recorded. A file the harness writes, or its Codex store. */
export type CredentialEmailSource =
  | { readonly harness: 'claude'; readonly accountFile: string }
  | { readonly harness: 'codex'; readonly resolution: CodexStoreResolution };

/** One harness child the daemon starts for a sign-out, and the code it ended with. */
interface CredentialHarnessRun {
  readonly command: readonly string[];
  readonly environment: Readonly<Record<string, string | undefined>>;
}

export interface FleetCredentialCatalogDeps {
  /** The logins on this machine (`config/logins/*.yaml`, parsed and live), by id. */
  logins(): ReadonlyMap<string, LoginFile>;
  /** The runtimes that use a login, by name (Runtimes owns the fact; absent, a login reads as used by none). */
  usedBy?(id: string): Promise<readonly string[]> | readonly string[];
  /**
   * The absolute directories a login's store lives in. Absent when this build cannot name them, and every login that
   * keeps its sign-in in a store then reads as unreachable, with the sentence that says so.
   */
  readonly paths: CredentialStorePaths | undefined;
  /** An owned-root adapter may resolve stores without granting any host-home access. */
  resolveStore?(id: string, credential: Credential): CredentialStoreResolution;
  /**
   * One store read with its trail — the verdict and every place looked in, never material — so a sign-in
   * that found no usable login can say where it looked and what was there.
   */
  inspect(resolution: StoredCredentialResolution): Promise<CredentialStoreInspection>;
  /** Creates a directory a sign-in writes into (0700). */
  ensureDirectory(path: string): Promise<void>;
  /**
   * Runs one harness child whose home is the login folder `folder`, sweeping the harness's caches out of it before and after
   * (never while another child is still running there). Absent: the child just runs.
   */
  aroundChild?<T>(folder: string, run: () => Promise<T>): Promise<T>;
}

// ── The catalog: which credentials exist and where each one's login lives ───────────────────────

/** One credential, resolved against this machine. */
export interface CredentialEntry {
  readonly id: string;
  readonly credential: Credential;
  readonly resolution: CredentialStoreResolution;
  /** The runtimes that use it, by name, sorted. */
  readonly usedBy: readonly string[];
  /** The ones in `usedBy` that Runtimes made automatically (no file holds them), sorted. Absent: none. */
  readonly usedByDerived?: readonly string[];
}

/** The isolated config directory a Claude `store: ferretry` sign-in runs with, inside its store. */
const CREDENTIAL_SIGN_IN_DIRECTORY = 'sign-in';

/** The file Claude records the signed-in account in, inside a config directory. */
const CLAUDE_ACCOUNT_FILE = '.claude.json';

/**
 * The machine's credentials, read from its fleet document on every call.
 *
 * Read fresh because every fact here can change while the daemon runs — a reviewed change adds a
 * credential, a sign-in fills a slot — and a list that answered from boot would be confidently wrong
 * for exactly the person who just changed it.
 */
export class FleetCredentialCatalog {
  constructor(private readonly deps: FleetCredentialCatalogDeps) {}

  async entries(): Promise<{ readonly format: 1; readonly entries: readonly CredentialEntry[] }> {
    let logins: ReadonlyMap<string, LoginFile>;
    try {
      logins = this.deps.logins();
    } catch (error) {
      throw new FleetCredentialRefusal(
        'fleet_credentials_unreadable',
        `this machine's logins could not be read, so they cannot be listed: ${
          error instanceof Error && error.message.length > 0 ? error.message : 'unreadable'
        }`,
      );
    }
    return { format: 1, entries: await this.#modelEntries(logins) };
  }

  /** One credential, or a refusal naming the id. */
  async entry(id: string): Promise<CredentialEntry> {
    const found = (await this.entries()).entries.find(entry => entry.id === id);
    if (found === undefined) {
      throw new FleetCredentialRefusal('fleet_credential_unknown', `no login "${id}" exists on this machine`);
    }
    return found;
  }

  async #modelEntries(logins: ReadonlyMap<string, LoginFile>): Promise<readonly CredentialEntry[]> {
    return await Promise.all(
      [...logins.entries()]
        .toSorted(([left], [right]) => (left < right ? -1 : 1))
        .map(async ([id, file]) => {
          const credential = credentialOf(file);
          return {
            id,
            credential,
            resolution:
              this.deps.resolveStore?.(id, credential) ?? resolveCredentialStore(id, credential, this.deps.paths),
            usedBy: [...((await this.deps.usedBy?.(id)) ?? [])].sort(),
          };
        }),
    );
  }

  /** Runs one harness child in this store's folder with the cache sweeps around it (see `aroundChild`). */
  async aroundChild<T>(resolution: StoredCredentialResolution, run: () => Promise<T>): Promise<T> {
    const folder = resolution.ownedDirectory;
    if (folder === undefined || this.deps.aroundChild === undefined) return await run();
    return await this.deps.aroundChild(folder, run);
  }

  /** Where the harness recorded this login's email, for display. */
  emailSource(entry: CredentialEntry): CredentialEmailSource | undefined {
    const resolution = stored(entry.resolution);
    if (resolution === undefined) return undefined;
    switch (resolution.harness) {
      case 'codex':
        return { harness: 'codex', resolution };
      case 'claude': {
        if (resolution.ownedDirectory !== undefined) {
          return {
            harness: 'claude',
            accountFile: join(resolution.ownedDirectory, CREDENTIAL_SIGN_IN_DIRECTORY, CLAUDE_ACCOUNT_FILE),
          };
        }
        // The person's own account file is under their home: a build that cannot name it has no file to point at.
        const userHome = this.deps.paths?.userHome;
        return userHome === undefined
          ? undefined
          : { harness: 'claude', accountFile: join(userHome, CLAUDE_ACCOUNT_FILE) };
      }
    }
  }

  /**
   * What a sign-in for this credential launches, or why there is none.
   *
   * A sign-in launches the harness's own login with the credential's STORE in its environment, so a
   * slot no runtime uses yet can be signed in (E12, E31):
   *
   * - Claude `ferretry`: `CLAUDE_SECURESTORAGE_CONFIG_DIR=<store>` and an isolated `CLAUDE_CONFIG_DIR`
   *   inside it, so the account file lands beside the login rather than in the person's own config.
   * - Claude `host`: the empty secure-storage value and NO config directory — exactly the person's own
   *   `claude auth login`, because that is the login being signed in.
   * - Codex: `CODEX_HOME` is the directory of the canonical `auth.json`, with file storage forced, so
   *   the one file every runtime links to is the one written.
   *
   * The real `HOME` is never touched: on macOS the keychain is found through it (measured).
   */
  signInTarget(entry: CredentialEntry): CredentialSignInTarget {
    const resolution = entry.resolution;
    if (resolution.store === 'environment') return refusedSignIn(entry, environmentReason(entry));
    if ('unavailable' in resolution) return refusedSignIn(entry, resolution.unavailable);
    const inspect = this.deps.inspect;
    const check = async (): Promise<SignInCheck> => {
      let inspection: CredentialStoreInspection;
      try {
        inspection = await inspect(resolution);
      } catch {
        return { signedIn: false, finding: 'The store this login is kept in could not be read.' };
      }
      return usableCredentialReading(inspection.reading)
        ? { signedIn: true }
        : { signedIn: false, finding: storeInspectionWords(inspection) };
    };
    const launch = credentialLaunch(resolution);
    const ensure = this.deps.ensureDirectory;
    return {
      kind: 'store',
      loginId: entry.id as LoginId,
      harness: resolution.harness,
      environment: launch.environment,
      arguments: launch.arguments,
      prepare: async () => {
        for (const directory of launch.directories) await ensure(directory);
      },
      around: run => this.aroundChild(resolution, run),
      check,
    };
  }
}

/**
 * Whether a sign-in left a usable login in its store — and, when it did not, what looking there found:
 * which places were checked and what each held, in words, never a value.
 */
/** How a login's store takes part in a launch (see `launchStore`). Never a value. */
export type LaunchStore =
  | { readonly kind: 'none' }
  | { readonly kind: 'host'; readonly variables: Readonly<Record<string, string>> }
  | { readonly kind: 'owned'; readonly variables: Readonly<Record<string, string>>; readonly usable: boolean };

export type SignInCheck = { readonly signedIn: true } | { readonly signedIn: false; readonly finding: string };

/** What a sign-in by credential id resolves to. */
export type CredentialSignInTarget =
  | {
      readonly kind: 'store';
      readonly loginId: LoginId;
      readonly harness: HarnessKind;
      /** Set on top of the sanitized environment. Names a store, never a credential value. */
      readonly environment: Readonly<Record<string, string>>;
      /** Arguments that go BEFORE the harness's own login arguments. */
      readonly arguments: readonly string[];
      /** Creates the directories the login writes into. */
      prepare(): Promise<void>;
      /** Runs one harness child with the login folder's cache sweeps around it: the child's whole life goes through this. */
      around<T>(run: () => Promise<T>): Promise<T>;
      /** Whether the store now holds a usable login, and what was found when it does not. Re-reads every call. */
      check(): Promise<SignInCheck>;
    }
  | { readonly kind: 'refused'; readonly loginId: LoginId; readonly reason: string };

const refusedSignIn = (entry: CredentialEntry, reason: string): CredentialSignInTarget => ({
  kind: 'refused',
  loginId: entry.id as LoginId,
  reason,
});

const environmentReason = (entry: CredentialEntry): string =>
  `"${entry.id}" is authenticated by its environment variables, so there is nothing to sign in to`;

/** The environment, arguments and directories a harness launch against this store needs. */
function credentialLaunch(resolution: StoredCredentialResolution): {
  readonly environment: Readonly<Record<string, string>>;
  readonly arguments: readonly string[];
  readonly directories: readonly string[];
} {
  switch (resolution.harness) {
    case 'claude':
      return claudeLaunch(resolution);
    case 'codex': {
      const home = dirname(resolution.canonicalFile);
      return {
        environment: { CODEX_HOME: home },
        arguments: ['-c', `${CODEX_CREDENTIAL_STORE_KEY}="${CODEX_CREDENTIAL_STORE_FILE}"`],
        directories: resolution.ownedDirectory === undefined ? [] : [resolution.ownedDirectory],
      };
    }
  }
}

function claudeLaunch(resolution: ClaudeStoreResolution): {
  readonly environment: Readonly<Record<string, string>>;
  readonly arguments: readonly string[];
  readonly directories: readonly string[];
} {
  if (resolution.ownedDirectory === undefined) {
    return {
      environment: { [CLAUDE_SECURE_STORAGE_VARIABLE]: HOST_CLAUDE_SECURE_STORAGE },
      arguments: [],
      directories: [],
    };
  }
  const config = join(resolution.ownedDirectory, CREDENTIAL_SIGN_IN_DIRECTORY);
  return {
    environment: { [CLAUDE_SECURE_STORAGE_VARIABLE]: resolution.secureStorage, CLAUDE_CONFIG_DIR: config },
    arguments: [],
    directories: [resolution.ownedDirectory, config],
  };
}

/** The resolution, when it names a store a login can be read from. */
function stored(resolution: CredentialStoreResolution): StoredCredentialResolution | undefined {
  if (resolution.store === 'environment' || 'unavailable' in resolution) return undefined;
  return resolution;
}

// ── The words a surface shows ────────────────────────────────────────────────────────────────────

/** One plain sentence per reason. The daemon owns the code; this is the sentence that goes with it. */
const REASON_SENTENCES: Readonly<Record<CredentialStatusReason, string>> = {
  provider_accepted: 'The provider accepted this login on its last check.',
  usage_scope_unavailable: 'The provider accepted this login. Its usage cannot be read with this kind of login.',
  passive_usage_seen: 'A recent session on this login reported its usage, so the login works.',
  access_current: 'This login is current.',
  refresh_accepted: 'This login was renewed successfully.',
  not_checked_yet: 'This login is present and current. Nothing has checked it with the provider yet.',
  api_key: 'This login uses an API key, so there is nothing to renew.',
  from_environment: 'This login comes from environment variables, so there is no sign-in to check.',
  host_terminal:
    'This login is the sign-in in your terminal. Ferrets start with it. Ferretry only reads whether it has expired and what is left on it.',
  credential_unreadable:
    'This login could not be read just now. If it keeps happening, sign in again to replace its sign-in file.',
  access_expired_refreshable: 'The access token has expired. It renews itself the next time it is used.',
  access_expiring: 'The access token expires within five minutes. It renews the next time it is used.',
  last_refresh_old: 'This login has not been renewed for over eight days. It renews the next time it is used.',
  not_signed_in: 'Nothing is signed in here yet.',
  access_expired_no_refresh: 'The access token has expired and cannot renew itself. Sign in again.',
  provider_rejected: 'The provider rejected this login. Sign in again.',
  refresh_expired: 'This login expired. Sign in again.',
  refresh_revoked: 'This login was signed out somewhere else, or replaced. Sign in again.',
  refresh_rejected: 'The provider refused to renew this login. Sign in again.',
  store_unreachable: 'This login cannot be reached on this machine.',
  secret_not_stored: 'A secret this login names is not stored yet. Store it with fy secret set, then test the login.',
  check_in_flight: 'A check is running now.',
};

/** A login a setup import took over, before anything answered on it: it may start a ferret, and nobody has seen it work. */
const NOT_TRIED_LABEL = 'Not tried yet';
const NOT_TRIED_SENTENCE =
  'This login was taken over from your own settings. Nothing has answered on it yet: the first answer of a ferret, or a Test that passes, makes it Ready.';

/** Its provider takes a key and the settings it came from held none (a command prints it, say): known before anybody tries. */
const NO_KEY_SENTENCE =
  'This login was taken over from your own settings, and they held no key for it. Add the key to the login, then test it.';

/** What a login says that was taken over and has not answered yet. */
function notTried(credential: CredentialEntry['credential'], preset: ProviderPreset | undefined) {
  const wantsKey = Object.values(preset?.env ?? {}).some(
    variable => variable.secretName !== undefined && variable.required !== false,
  );
  // A key a person has under another name than the preset's is still a key.
  const holdsKey = Object.values(credential.env ?? {}).some(value => secretReferencesIn(value).length > 0);
  return wantsKey && !holdsKey
    ? ({
        word: 'needs_sign_in',
        reason: 'secret_not_stored',
        label: credentialStatusLabel('needs_sign_in', credential.store),
        explanation: NO_KEY_SENTENCE,
      } as const)
    : ({
        word: 'ready',
        reason: 'not_checked_yet',
        label: NOT_TRIED_LABEL,
        explanation: NOT_TRIED_SENTENCE,
      } as const);
}

const instant = (milliseconds: number): Instant => instantFromEpochMs(Math.trunc(milliseconds));

/** A login's `disabled` block as the wire carries it. */
function disabledOf(block: Disabled, source: LoginDisabled['source']): LoginDisabled {
  const until = disabledUntilMs(block.until);
  return {
    ...(block.reason === undefined ? {} : { reason: block.reason }),
    ...(until === undefined ? {} : { until: instant(until) }),
    source,
  };
}

const windowNamed = (reading: ProviderQuotaReading, label: '5h' | 'week') =>
  reading.windows.find(window => window.label === label);

function quotaWindow(reading: ProviderQuotaReading, label: '5h' | 'week'): LoginUsageWindow {
  const window = windowNamed(reading, label);
  return {
    ...(window?.usedPercent === undefined ? {} : { usedPercent: window.usedPercent }),
    ...(window?.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
  };
}

/** An environment login's provider quota reading laid over its usage (today's `withProviderQuota`). */
function withProviderQuota(usage: LoginUsage, reading: ProviderQuotaReading | undefined): LoginUsage {
  if (reading === undefined) return usage;
  if (usage.source !== undefined) return { ...usage, provider: reading };
  return {
    fiveHour: quotaWindow(reading, '5h'),
    weekly: quotaWindow(reading, 'week'),
    ...(reading.via === 'endpoint' ? { source: 'provider-quota' as const } : {}),
    at: reading.at,
    provider: reading,
  };
}

function windowOf(window: FleetUsageWindow): LoginUsageWindow {
  return {
    ...(window.usedPercent === undefined ? {} : { usedPercent: window.usedPercent }),
    ...(window.resetAt === undefined ? {} : { resetsAt: instant(window.resetAt) }),
  };
}

function usageOf(usage: CredentialUsage): LoginView['usage'] {
  return {
    fiveHour: windowOf(usage.fiveHour),
    weekly: windowOf(usage.weekly),
    ...(usage.source === undefined ? {} : { source: usage.source }),
    ...(usage.at === undefined ? {} : { at: instant(usage.at) }),
  };
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * Who a sentence names: the person's own label, else the login's id. NEVER the email: a sentence made here is stored in a proposal and read
 * later by a ferret, so the address stays in its own field, which the door takes off (`email-door.ts`).
 */
function whoOf(entry: CredentialEntry, email: string | undefined): string {
  return labelBesidesEmail(entry.credential.label, email) ?? entry.id;
}

/** The sign-out confirm card's question, its consequences included (C7, E25). */
function signOutSentence(entry: CredentialEntry, email: string | undefined, machine: string): LoginSignOut {
  const host = entry.credential.store === 'host';
  const runtimes = entry.usedBy.length;
  const terminal = host ? ` This also signs out ${entry.credential.harness} in your terminal on ${machine}.` : '';
  const consequence =
    runtimes === 0 ? ' No runtime uses it.' : ` ${plural(runtimes, 'runtime', 'runtimes')} will need sign-in.`;
  return {
    available: signOutRefusal(entry) === undefined,
    sentence: `Sign out of ${whoOf(entry, email)}?${terminal}${consequence}`,
    runtimesAffected: runtimes,
    signsOutTerminal: host,
  };
}

/** Why this credential cannot be signed out here, or nothing when it can. */
function signOutRefusal(entry: CredentialEntry): string | undefined {
  if (entry.credential.store === 'environment') return environmentReason(entry).replace('sign in to', 'sign out of');
  if (stored(entry.resolution) === undefined) return 'this login cannot be reached on this machine';
  return undefined;
}

/** Whether a person may press Check now on this credential, and why not when they may not. */
/**
 * Whether a login can be checked. A sign-in shared with the terminal can, by a PERSON: it reads what is left on it. A ferret
 * or a start finds nothing to check there, as before.
 */
function checkAct(entry: CredentialEntry, by: 'person' | 'machine'): LoginAct {
  if (entry.credential.store === 'environment') {
    return { available: false, reason: 'This login comes from environment variables, so there is nothing to check.' };
  }
  if (entry.credential.store === 'host' && by === 'person') return { available: true };
  const resolution = entry.resolution;
  if ('unavailable' in resolution) return { available: false, reason: resolution.unavailable };
  return { available: true };
}

function signInAct(target: CredentialSignInTarget): LoginAct {
  return target.kind === 'refused' ? { available: false, reason: sentence(target.reason) } : { available: true };
}

/** A clause as a sentence: capitalised and full-stopped. */
const sentence = (clause: string): string =>
  `${clause.charAt(0).toUpperCase()}${clause.slice(1)}${clause.endsWith('.') ? '' : '.'}`;

// ── The service ──────────────────────────────────────────────────────────────────────────────────

export interface FleetCredentialsServiceDeps {
  readonly catalog: FleetCredentialCatalog;
  readonly status: CredentialStatusReader;
  /** The display email of one login, when the harness recorded one. */
  email(source: CredentialEmailSource): Promise<string | undefined>;
  /** The two ids a Claude login's account file records for its account (non-secret), when it records both. Absent where nothing reads them. */
  accountIds?(source: CredentialEmailSource): Promise<ClaudeAccountIds | undefined>;
  /** The same two ids of the person's OWN Claude sign-in (`store: host`), which no owned store holds. Absent where nothing reads them. */
  hostAccountIds?(): Promise<ClaudeAccountIds | undefined>;
  /** The organisation type a Claude login's account file records (non-secret), when it does. Absent where nothing reads it. */
  organizationType?(source: CredentialEmailSource): Promise<string | undefined>;
  /** This machine's name, as the sign-out sentence says it. */
  machineName(): string;
  /** Whether a login's row may say its harness has a command here: a name, never looked up (a list read starts nothing). */
  locate(harness: HarnessKind): string | undefined;
  /** The harness's program, asked afresh by the one rule its starts use, for the sign-out that runs it. */
  program(harness: HarnessKind): Promise<LocatedProgram>;
  /** Runs one harness child to completion; its exit code, or the signal's name when a signal ended it. */
  run(spec: CredentialHarnessRun): Promise<number | string>;
  /** The environment a harness child starts from, already sanitized of inherited provider state. */
  baseEnvironment(): Readonly<Record<string, string | undefined>>;
  /**
   * What an environment login's row and its Test need (docs/provider-presets.md): the presets this
   * machine offers, the secret NAMES the store holds (`undefined` when it cannot be listed), and the
   * Test itself. Absent on a daemon that has none, where an environment login shows no variables.
   */
  readonly environment?: CredentialEnvironmentDeps;
  /**
   * An environment login's last provider quota reading (`lib/usage/provider-quota`). A cache read:
   * listing logins never asks a provider anything; whoever is watching asks the reader first.
   */
  readonly providerQuota?: { peek(id: string): ProviderQuotaReading | undefined };
  /** A login's spend budget and where it stands (docs/budgets.md), from the last check. Absent: none shown. */
  readonly budget?: { view(id: string): LoginBudget | undefined };
  /**
   * Whether a login's file is in effect right now (it checks, or a held edit waits beside the version in effect). A file
   * that does not check keeps its last good version in effect, which must never count as the owner's mark: the mark
   * ("allowed for automatic moves") is shown only while this says yes. Absent: every file is taken as in effect.
   */
  readonly fileInEffect?: (id: string) => boolean;
  /**
   * How long one list answers every caller that asks for the same view of the same catalogue. Absent, a
   * list is shared only by the callers that ask while it is being made.
   */
  readonly listCache?: CredentialListCache;
  /** The logins taken over that nothing has answered on yet. */
  readonly untried?: Pick<UntriedLogins, 'has' | 'settle' | 'tried'>;
  /**
   * The runtimes to show per login, once the list's rows exist (`LoginUsers.listed`: files plus the runtimes derived from
   * ready logins). Absent, or throwing: each row keeps the runtimes the files name.
   */
  shownUsers?(logins: readonly LoginView[]): Promise<Readonly<Record<string, readonly string[]>>>;
  /** Which of the shown runtimes Runtimes made automatically (derived, with no file). Absent: none. */
  derivedUsers?(names: readonly string[]): readonly string[];
  /**
   * What the login health job last found for a login, as the wire carries it: the sign-in counter and, while it holds,
   * the ended level. A cache read (no store read, no await): absent or throwing, the row carries neither.
   */
  readonly health?: {
    peek(id: string): Pick<LoginView, 'signInCounter' | 'ended' | 'renewal'> | undefined;
  };
}

/** The list's short keep: a clock, and how long a made list is answered again. */
interface CredentialListCache {
  now(): number;
  readonly freshMs: number;
}

/**
 * How long the daemon answers a made credentials list again. Short: the list is a view of what is already
 * known and nothing a person does waits on it — a Check now, a sign-out and every usage pass drop it.
 */
export const CREDENTIAL_LIST_FRESH_MS = 2_000;

/** One list, made or being made, and what it was made from. */
interface KeptList {
  readonly key: string;
  readonly list: Promise<LoginList>;
  /** When it was made; absent while it is being made. */
  at?: number;
}

/** The harness's own sign-out arguments. Neither touches a model. */
const LOGOUT_ARGV: Readonly<Record<HarnessKind, readonly string[]>> = {
  claude: ['auth', 'logout'],
  codex: ['logout'],
};

/** The environment-login half of the credentials surface. */
interface CredentialEnvironmentDeps {
  /** The catalogue the Add a login flow offers. */
  catalog(): Promise<ProviderPresetCatalog>;
  presets(): Promise<readonly ProviderPreset[]>;
  secretNames(): Promise<ReadonlySet<string> | undefined>;
  test(subject: ProviderProbeSubject, consent: { readonly allowInference: boolean }): Promise<LoginTestResult>;
}

export type LoginSignOutOutcome =
  | { readonly outcome: 'signed-out'; readonly credential: LoginView }
  | { readonly outcome: 'failed'; readonly reason: string; readonly credential: LoginView };

export class FleetCredentialsService {
  /** The list per view (`settled` or not), shared — see {@link list}. */
  readonly #lists = new Map<string, KeptList>();

  constructor(private readonly deps: FleetCredentialsServiceDeps) {}

  /**
   * Every credential on this machine, from what is already known. No network, no refresh.
   *
   * `settled` is for a reader that caches the list — the usage feed — and answers each credential's
   * last known word instead of "Checking" for one being read right now (see `CredentialViewOptions`).
   * The usage pass reads its credentials while the feed lists them, so without it the pass itself
   * would cache a working login as "not known" for a whole interval.
   *
   * SHARED. Many readers ask for this — the usage feed, the runtime catalogue, a start's readiness check,
   * the logins page — and making it asks every login's status, which for a Codex login reads the session
   * roster. So callers asking for the same view while one is being made share it (single flight), and a
   * made list answers again for {@link CredentialListCache.freshMs} while the catalogue it was made from,
   * every environment login's quota reading and the secret names the vault holds are unchanged. A Check now,
   * a sign-out and each usage pass drop it, so nothing a person did is answered from before they did it: a
   * secret stored a moment after a list was made makes its environment login Ready at the next list.
   */
  async list(options: CredentialViewOptions = {}): Promise<LoginList> {
    const catalog = await this.deps.catalog.entries();
    await this.deps.untried?.settle();
    const view = JSON.stringify(options);
    // Only the NAMES (never a value), read once and handed to the rows, so the key and the list agree.
    const held = await this.#heldNames(catalog.entries);
    const key = JSON.stringify([
      catalog,
      catalog.entries.map(entry =>
        entry.credential.store === 'environment' ? (this.deps.providerQuota?.peek(entry.id) ?? null) : null,
      ),
      held === undefined ? null : [...held].sort(),
      // A mark taken away, or a file that broke, changes what the Warden may do at once: never answered from a kept list.
      catalog.entries.map(entry => this.#marked(entry.id, entry.credential)),
      catalog.entries.filter(entry => this.deps.untried?.has(entry.id) === true).map(entry => entry.id),
    ]);
    const kept = this.#lists.get(view);
    const cache = this.deps.listCache;
    if (
      kept !== undefined &&
      kept.key === key &&
      (kept.at === undefined || (cache !== undefined && cache.now() - kept.at < cache.freshMs))
    )
      return await kept.list;
    const made: KeptList = { key, list: this.#list(catalog, options, held) };
    this.#lists.set(view, made);
    try {
      const list = await made.list;
      if (cache === undefined) this.#forgetList(view, made);
      else made.at = cache.now();
      return list;
    } catch (error) {
      this.#forgetList(view, made);
      throw error;
    }
  }

  /** Drops every kept list: what one would say may just have changed. */
  #forgetLists(): void {
    this.#lists.clear();
  }

  /** The same, for the login health job: a counter or ended level just changed, so no kept list may answer from before it. */
  forgetKeptLists(): void {
    this.#forgetLists();
  }

  #forgetList(view: string, made: KeptList): void {
    if (this.#lists.get(view) === made) this.#lists.delete(view);
  }

  async #list(
    { format, entries }: Awaited<ReturnType<FleetCredentialCatalog['entries']>>,
    options: CredentialViewOptions,
    held: ReadonlySet<string> | undefined,
  ): Promise<LoginList> {
    const emails = await this.#emails(entries);
    const environment = await this.#environmentFacts(entries, held);
    const views = new Map<string, CredentialStatusView>();
    for (const entry of entries) views.set(entry.id, await this.deps.status.view(subjectOf(entry), options));
    const rowsOf = (shown: readonly CredentialEntry[]): LoginView[] =>
      shown.map(entry => this.#row(entry, views.get(entry.id) as CredentialStatusView, emails, shown, environment));
    let credentials = rowsOf(entries);
    // Which runtimes use a login is what `runtime ls` shows: the files' runtimes plus the ones derived from ready logins,
    // which depend on these very rows. So Runtimes is handed the rows, and the rows are made again with its answer.
    try {
      const users = (await this.deps.shownUsers?.(credentials)) ?? {};
      credentials = rowsOf(
        entries.map(entry => {
          const usedBy = [...(users[entry.id] ?? entry.usedBy)].sort();
          const derived = this.deps.derivedUsers?.(usedBy) ?? [];
          return { ...entry, usedBy, ...(derived.length === 0 ? {} : { usedByDerived: [...derived].sort() }) };
        }),
      );
    } catch {
      // Runtimes cannot say: the rows keep what the files name.
    }
    return LoginListSchema.parse({ format, machine: this.deps.machineName(), logins: credentials });
  }

  /**
   * What the EXISTING usage pass runs: per credential, the passive reading and — only when it is older
   * than the pass interval — the one free usage read. Never a refresh, never a harness launch.
   * Never rejects: a pass that could not read leaves each credential's last known word. `ids` limits
   * the pass to the credentials due (the fleet reading's schedule); absent, every stored credential.
   */
  async observeAll(ids?: readonly string[]): Promise<void> {
    let entries: readonly CredentialEntry[];
    try {
      entries = (await this.deps.catalog.entries()).entries;
    } catch {
      return;
    }
    await Promise.allSettled(
      entries
        .filter(entry => stored(entry.resolution) !== undefined && (ids === undefined || ids.includes(entry.id)))
        .map(entry => this.deps.status.observe(subjectOf(entry))),
    );
    this.#forgetLists();
  }

  /**
   * The free usage read of these logins, asked for by the Warden just before it moves a ferret off a login near its limit (the
   * numbers of its targets). Never rejects: a login that is not here, or whose read fails, keeps its last known word. The
   * limit (once a minute for each login) is the status service's, and the terminal's own sign-in is never read by it.
   */
  async observeForMove(ids: readonly string[]): Promise<void> {
    let entries: readonly CredentialEntry[];
    try {
      entries = (await this.deps.catalog.entries()).entries;
    } catch {
      return;
    }
    await Promise.allSettled(
      entries
        .filter(entry => ids.includes(entry.id) && entry.credential.store !== 'host')
        .map(entry => this.deps.status.readForMove(subjectOf(entry))),
    );
    this.#forgetLists();
  }

  /**
   * A person's **Check now**: for Claude the free usage read, forced; for Codex one refresh under the
   * per-credential lock, then the free read. The only door to a Codex refresh in this daemon.
   *
   * A governed caller reaches here only with a live passkey step-up, exactly as a sign-in does, because
   * a Codex refresh the provider refuses leaves the login needing a person.
   *
   * `person` is the kernel's word for who called, never the caller's: what is left on the terminal's own sign-in is read for
   * a person only, so a ferret (which may call this route) gets the refusal it always got.
   */
  async check(id: string, governance: CallerGovernance | undefined, person: boolean): Promise<LoginView> {
    if (governance === undefined) {
      throw new FleetCredentialRefusal(
        'fleet_credential_unauthorized',
        'this daemon cannot say whether this caller may check this machine’s logins',
      );
    }
    return await this.#check(id, person ? 'person' : 'machine');
  }

  /**
   * What is left on a login that has just been signed in (a person did that) or whose file has appeared (anybody may have
   * written it, so a sign-in shared with the terminal is then asked about once in a while only). Besides a person's Check now
   * the only place where such a sign-in is asked about.
   */
  async readNewUsage(id: string, by: 'person' | 'file'): Promise<void> {
    const { entries } = await this.deps.catalog.entries();
    const entry = entries.find(candidate => candidate.id === id);
    if (entry?.credential.store !== 'host') return await this.observeAll([id]);
    await this.deps.status.readHostUsage(subjectOf(entry), by).finally(() => this.#forgetLists());
  }

  /**
   * The two account ids this login signs a Claude ferret in as, from the login's own account file (`LoginKind.account`), for a
   * login shared with the person's terminal from the terminal's own: `undefined` for a login with no such file (a key, a token, a proxy, Codex) or one that cannot be read.
   */
  async accountIds(id: string): Promise<ClaudeAccountIds | undefined> {
    const entry = await this.deps.catalog.entry(id);
    if (entry.resolution.store === 'host' && isKind(entry.resolution.harness, 'claude'))
      return await this.deps.hostAccountIds?.().catch(() => undefined);
    const source = this.deps.catalog.emailSource(entry);
    return source === undefined || this.deps.accountIds === undefined
      ? undefined
      : await this.deps.accountIds(source).catch(() => undefined);
  }

  /**
   * Inside Logins only: what a runtime on this login is launched with beyond its own config dir, and whether the login
   * can be admitted to a launch at all.
   *
   * - A Ferretry-kept Claude login gets its one secure-storage variable (`credentialLaunchEnvironment`) and is
   *   `usable` only when the store NOW holds material a harness can launch with: the file is there, is readable through
   *   the owned store, and parses as the JSON object Claude keeps. This is a fresh look at the local store, deliberately
   *   not the displayed status, which keeps its last-known state when the material cannot be read (a display choice, not
   *   proof of a usable credential). Nothing is quoted from the material.
   * - A host-kept Claude login gets the EMPTY selector and no look at all, as in v4: the real HOME is kept, so Claude
   *   selects the person's own default store, which this build has no authority to read.
   * - Every other login gets nothing here (an environment login's own `env` travels through the login kind's `env`,
   *   and Codex's credential is a link in its home, not a variable).
   */
  async launchStore(id: string): Promise<LaunchStore> {
    const entry = await this.deps.catalog.entry(id);
    const { resolution } = entry;
    if (resolution.store === 'host' && isKind(resolution.harness, 'claude'))
      return { kind: 'host', variables: { [CLAUDE_SECURE_STORAGE_VARIABLE]: HOST_CLAUDE_SECURE_STORAGE } };
    const owned = stored(resolution);
    if (owned === undefined || !isHarness(owned, 'claude') || owned.store !== 'ferretry') return { kind: 'none' };
    const target = this.deps.catalog.signInTarget(entry);
    const usable = target.kind === 'store' && (await target.check()).signedIn;
    return { kind: 'owned', variables: credentialLaunchEnvironment(owned), usable };
  }

  /**
   * What a runtime wrapper a PERSON runs needs to be signed in on each login (`LoginsApi.launchStores`): the same
   * projection {@link launchStore} hands a ferret (a Ferretry-kept Claude login's one secure-storage variable) and, for a Ferretry-kept
   * Codex login, the sign-in file its runtime home links to. The store path is spelled here and nowhere else; no value is
   * read, and a login with nothing to name is left out.
   */
  async launchStores(): Promise<readonly LoginLaunchStore[]> {
    const { entries } = await this.deps.catalog.entries();
    const out: LoginLaunchStore[] = [];
    for (const entry of entries) {
      const { id, resolution } = entry;
      const owned = stored(resolution);
      if (owned === undefined) continue;
      switch (owned.harness) {
        case 'claude': {
          const source = this.deps.catalog.emailSource(entry);
          const organizationType =
            source === undefined ? undefined : await this.deps.organizationType?.(source).catch(() => undefined);
          out.push({
            id,
            variables: credentialLaunchEnvironment(owned),
            ...(organizationType === undefined ? {} : { organizationType }),
          });
          break;
        }
        case 'codex':
          if (owned.store === 'ferretry') out.push({ id, variables: {}, signInFile: owned.canonicalFile });
          break;
      }
    }
    return out;
  }

  /**
   * Inside Logins only: the trusted Ferrets launch hook shares Check now's work, never its caller standing. A start never
   * reads what is left with the terminal's own sign-in: that is a person's press (or a login just added) and nothing else.
   */
  async checkForLaunch(id: string): Promise<LoginView> {
    return await this.#check(id, 'machine');
  }

  async #check(id: string, by: 'person' | 'machine'): Promise<LoginView> {
    const { entries } = await this.deps.catalog.entries();
    const entry = entries.find(candidate => candidate.id === id);
    if (entry === undefined) {
      throw new FleetCredentialRefusal('fleet_credential_unknown', `no login "${id}" exists on this machine`);
    }
    const act = checkAct(entry, by);
    if (!act.available) throw new FleetCredentialRefusal('fleet_credential_unavailable', act.reason);
    const subject = subjectOf(entry);
    const checked =
      by === 'person' && entry.credential.store === 'host'
        ? this.deps.status.readHostUsage(subject, 'person')
        : this.deps.status.checkNow(subject);
    const view = await checked.finally(() => this.#forgetLists());
    return this.#row(entry, view, await this.#emails(entries), entries);
  }

  /**
   * Inside Logins only: the refresher's renewal of one Codex login. The harness's own refresh under the same per-credential
   * lock as Check now, and nothing else (no usage read). The closed word it came to; a login that cannot be renewed this way
   * is `unavailable`; an unowned or unavailable store is `not_owned`. Nothing here throws for either.
   */
  async renewAhead(id: string, signal?: AbortSignal, canStart?: () => boolean): Promise<RenewOutcome> {
    const { entries } = await refreshStep(signal, () => this.deps.catalog.entries());
    const entry = entries.find(candidate => candidate.id === id);
    if (entry === undefined) return 'unavailable';
    // Check now allows a person's host store. Unattended refresh must use THIS resolution's owned store only.
    if (entry.resolution.store !== 'ferretry' || 'unavailable' in entry.resolution) return 'not_owned';
    return await this.deps.status.renewCodex(subjectOf(entry), signal, canStart).finally(() => this.#forgetLists());
  }

  /**
   * Sign one credential out: the harness's own logout against the one store (§9.4), so Claude revokes
   * the refresh token and Codex removes the canonical file. Every runtime on it needs sign-in after.
   *
   * The executor a reviewed `credential.signout` change runs. The change review is what authorizes it;
   * this proves nothing about the caller, and must only be reached from an applied proposal.
   */
  async signOut(id: string): Promise<LoginSignOutOutcome> {
    const { entries } = await this.deps.catalog.entries();
    const entry = entries.find(candidate => candidate.id === id);
    if (entry === undefined) {
      throw new FleetCredentialRefusal('fleet_credential_unknown', `no login "${id}" exists on this machine`);
    }
    const refusal = signOutRefusal(entry);
    const resolution = stored(entry.resolution);
    if (refusal !== undefined || resolution === undefined) {
      throw new FleetCredentialRefusal(
        'fleet_credential_unavailable',
        sentence(refusal ?? 'this login cannot be reached'),
      );
    }
    const answer = async (): Promise<LoginView> =>
      this.#row(entry, await this.deps.status.view(subjectOf(entry)), await this.#emails(entries), entries);
    const program = await this.deps.program(resolution.harness);
    if (!program.found) {
      return {
        outcome: 'failed',
        reason: `${program.reason} Its own command signs a login out, so nothing was changed. ${program.remedy}`,
        credential: await answer(),
      };
    }
    const launch = credentialLaunch(resolution);
    const code = await this.deps.catalog.aroundChild(
      resolution,
      async () =>
        await this.deps.run({
          command: [program.path, ...launch.arguments, ...LOGOUT_ARGV[resolution.harness]],
          environment: { ...this.deps.baseEnvironment(), ...launch.environment },
        }),
    );
    this.#forgetLists();
    const credential = await answer();
    if (credential.status.word === 'needs_sign_in') return { outcome: 'signed-out', credential };
    return {
      outcome: 'failed',
      reason:
        code === 0
          ? 'the harness said it signed out, but a login is still there'
          : typeof code === 'number'
            ? `the harness could not sign out (it exited with code ${code})`
            : `the harness could not sign out (it was ended by ${code})`,
      credential,
    };
  }

  /**
   * A person's **Test** of an environment login: one request, the cheapest its provider allows. Governed
   * like Check now — it spends the operator's key — so a caller off this machine needs `fleet.configure`
   * and so a passkey step-up.
   */
  async test(
    id: string,
    consent: { readonly allowInference: boolean; readonly half?: AddressedHalf | undefined },
    governance: CallerGovernance | undefined,
  ): Promise<LoginTestResult> {
    if (governance === undefined) {
      throw new FleetCredentialRefusal(
        'fleet_credential_unauthorized',
        'this daemon cannot say whether this caller may test this machine’s logins',
      );
    }
    const environment = this.deps.environment;
    const entry = await this.deps.catalog.entry(id);
    if (environment === undefined || entry.credential.store !== 'environment') {
      throw new FleetCredentialRefusal(
        'fleet_credential_unavailable',
        'Only a login made from environment variables has a Test. Use Check now for a sign-in.',
      );
    }
    const presets = await environment.presets();
    const preset =
      entry.credential.preset === undefined ? undefined : presets.find(p => p.id === entry.credential.preset);
    if (consent.half === undefined)
      return await environment.test({ id, credential: entry.credential, preset }, consent);
    const alone = halfAlone(entry.credential, consent.half, preset);
    if (alone === undefined)
      throw new FleetCredentialRefusal('fleet_credential_unavailable', 'This login has no part for that tool.');
    if (typeof alone === 'string')
      return await environment.test({ id, credential: entry.credential, preset, part: true, noKey: alone }, consent);
    return await environment.test({ id, credential: alone, preset, part: true }, consent);
  }

  /** The provider presets this machine offers (docs/provider-presets.md); none on a daemon without them. */
  async presets(): Promise<ProviderPresetCatalog> {
    return (await this.deps.environment?.catalog()) ?? { presets: [] };
  }

  /** The secret names the vault holds, read only when an environment login could need them. */
  async #heldNames(entries: readonly CredentialEntry[]): Promise<ReadonlySet<string> | undefined> {
    const environment = this.deps.environment;
    if (environment === undefined || !entries.some(entry => entry.credential.store === 'environment')) return undefined;
    return await environment.secretNames();
  }

  /** The owner's mark "allowed for automatic moves", only while the file that carries it is in effect. */
  #marked(id: string, credential: Credential): boolean {
    return credential.allowAutoMove === true && (this.deps.fileInEffect?.(id) ?? true);
  }

  /** The presets every environment row needs, and the names {@link list} read, once per list. */
  async #environmentFacts(
    entries: readonly CredentialEntry[],
    held: ReadonlySet<string> | undefined,
  ): Promise<EnvironmentFacts | undefined> {
    const environment = this.deps.environment;
    if (environment === undefined || !entries.some(entry => entry.credential.store === 'environment')) return undefined;
    return { presets: await environment.presets(), held };
  }

  async #emails(entries: readonly CredentialEntry[]): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    for (const entry of entries) {
      const source = this.deps.catalog.emailSource(entry);
      if (source === undefined) continue;
      const email = await this.deps.email(source).catch(() => undefined);
      if (email !== undefined) found.set(entry.id, email);
    }
    return found;
  }

  /** The sign-in counter and ended level the health job holds for a login (neither when it holds none). */
  #healthFields(id: string): Pick<LoginView, 'signInCounter' | 'ended' | 'renewal'> {
    try {
      const held = this.deps.health?.peek(id);
      return held === undefined
        ? {}
        : {
            ...(held.signInCounter === undefined ? {} : { signInCounter: held.signInCounter }),
            ...(held.ended === undefined ? {} : { ended: held.ended }),
            ...(held.renewal === undefined ? {} : { renewal: held.renewal }),
          };
    } catch {
      return {};
    }
  }

  #row(
    entry: CredentialEntry,
    view: CredentialStatusView,
    emails: ReadonlyMap<string, string>,
    entries: readonly CredentialEntry[],
    environment?: EnvironmentFacts,
  ): LoginView {
    const email = emails.get(entry.id);
    const status = view.status;
    const harnesses = [...credentialHarnessKeys(entry.credential), ...ferretryHarnessKeys(entry.credential)];
    const preset = environment?.presets.find(found => found.id === entry.credential.preset);
    const offered = offeredFor({
      harnesses,
      catalog: preset?.catalog,
      provider: entry.credential.provider,
      ...(preset === undefined
        ? {}
        : {
            // A login that stands at another address than its preset's gets no half by itself, so OpenCode is not offered for it.
            opencodeHalf:
              opencodeKeyAnswer(entry.credential).kind !== 'other-address' &&
              (entry.credential.opencode !== undefined || preset.opencode !== undefined),
          }),
    });
    const untried =
      status.word === 'ready' && entry.credential.store === 'environment' && this.deps.untried?.has(entry.id) === true;
    const said = untried ? notTried(entry.credential, preset) : undefined;
    return LoginViewSchema.parse({
      id: entry.id,
      harness: harnessKey(entry.credential.harness),
      harnesses,
      ...(offered === undefined ? {} : { offeredFor: offered }),
      store: entry.credential.store,
      ...(email === undefined ? {} : { email }),
      ...(entry.credential.label === undefined ? {} : { label: entry.credential.label }),
      ...(takesAddress(entry.credential)
        ? { goesTo: entry.credential.address === undefined ? {} : { address: entry.credential.address } }
        : {}),
      needsLabel: needsLabel(entry, email, emails, entries),
      ...disabledField(entry.credential.disabled, this.deps.listCache?.now() ?? 0),
      ...budgetField(this.deps.budget?.view(entry.id)),
      ...(this.#marked(entry.id, entry.credential) ? { allowAutoMove: true as const } : {}),
      ...(entry.credential.clonedFrom === undefined ? {} : { clonedFrom: entry.credential.clonedFrom }),
      ...(entry.credential.clonedFromDaemon === undefined
        ? {}
        : { clonedFromDaemon: entry.credential.clonedFromDaemon }),
      sharedWithTerminal: entry.credential.store === 'host',
      status: {
        word: said?.word ?? status.word,
        label: said?.label ?? credentialStatusLabel(status.word, entry.credential.store),
        reason: said?.reason ?? status.reason,
        explanation: said?.explanation ?? REASON_SENTENCES[status.reason],
        ...(status.since === undefined ? {} : { since: instant(status.since) }),
        ...(status.lastCheckedAt === undefined ? {} : { lastCheckedAt: instant(status.lastCheckedAt) }),
        lastCheckInconclusive: status.lastCheckInconclusive,
        ...(status.planType === undefined ? {} : { planType: status.planType }),
      },
      usage: withProviderQuota(
        usageOf(view.usage),
        entry.credential.store === 'environment' ? this.deps.providerQuota?.peek(entry.id) : undefined,
      ),
      usedBy: entry.usedBy,
      ...(entry.usedByDerived === undefined ? {} : { usedByDerived: entry.usedByDerived }),
      ...(credentialHarnesses(entry.credential).some(harness => this.deps.locate(harness) !== undefined)
        ? {}
        : { cliMissing: true as const }),
      ...this.#healthFields(entry.id),
      // The login file's own words, as written: absent stays absent (no default), so Warden and onboarding read what the person said.
      ...(entry.credential.provider === undefined ? {} : { provider: entry.credential.provider }),
      signIn: signInAct(this.deps.catalog.signInTarget(entry)),
      checkNow: checkAct(entry, 'person'),
      signOut: signOutSentence(entry, email, this.deps.machineName()),
      ...(environment === undefined || entry.credential.store !== 'environment'
        ? {}
        : { environment: credentialEnvironmentView(entry.credential, environment.presets, environment.held) }),
    });
  }
}

/** The login's `budget` field, when it has a budget the last check stood it against. */
const budgetField = (budget: LoginBudget | undefined): { readonly budget?: LoginBudget } =>
  budget === undefined ? {} : { budget };

/** The login's `disabled` field when its block is in effect at `now`, else nothing. */
function disabledField(block: Disabled | undefined, now: number): { readonly disabled?: LoginDisabled } {
  const active = activeDisable(block, now);
  return active === undefined ? {} : { disabled: disabledOf(active, 'login') };
}

/**
 * Two logins of one harness with one email must be told apart by labels that differ (C9, E26).
 * A login whose email nobody recorded cannot collide with anything.
 */
function needsLabel(
  entry: CredentialEntry,
  email: string | undefined,
  emails: ReadonlyMap<string, string>,
  entries: readonly CredentialEntry[],
): boolean {
  if (email === undefined) return false;
  const label = entry.credential.label;
  return entries.some(
    other =>
      other.id !== entry.id &&
      other.credential.harness === entry.credential.harness &&
      emails.get(other.id) === email &&
      (label === undefined || other.credential.label === label),
  );
}

/** What every environment row of one list reads. */
interface EnvironmentFacts {
  readonly presets: readonly ProviderPreset[];
  readonly held: ReadonlySet<string> | undefined;
}

const subjectOf = (entry: CredentialEntry): CredentialSubject => ({ id: entry.id, resolution: entry.resolution });

// ── The subsystem ────────────────────────────────────────────────────────────────────────────────
