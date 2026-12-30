import type { RouteHandler } from '@ferretry/kernel/contract';
import type { DaemonContext, DaemonHalf, FeatureContribution as KernelContribution } from '@ferretry/kernel/manifest';
import type { LoginsApi } from '../../contract/index.ts';
import type manifest from '../../manifest.ts';
import type { OwnedLoginStore } from '../adapters/credentials/owned-store.ts';
import type { loginFiles } from '../lib/config.ts';
import type { CredentialStatusService } from '../lib/credentials/credential-status.ts';
import type { FleetCredentialsService } from '../lib/credentials/credentials-service.ts';
import type { HarnessLoginService } from '../lib/harness-login/service.ts';
import type { RegisteredHealth } from '../lib/health/index.ts';
import type { ModelListService } from '../lib/model-lists/service.ts';
import type { LocalModelsService } from '../lib/local-models/service.ts';
import type { ModelCatalogService } from '../lib/models/service.ts';
import type { ProviderPresetService } from '../lib/provider-probe/presets.ts';
import type { ProviderProbeService } from '../lib/provider-probe/service.ts';
import type { ToolLoginService } from '../lib/tool-logins/service.ts';

/**
 * A Logins FEATURE: one file under `daemon/features/` (`NN-<feature>.feature.ts`), one default export, nothing else
 * to edit. The generator (`scripts/gen/registries.ts`) lists every such file into `daemon/generated/features.ts`, and
 * `build()` in `daemon/index.ts` composes the lot (`./compose.ts`), so a feature that adds a route, a hook or a piece of
 * the Logins port adds ONE file and touches no composition root.
 *
 * Features register in file-name order, and the numeric prefix is that order: the kernel jobs and stop callbacks a feature
 * adds keep the order the one `build` function used to add them in.
 */
export interface LoginsFeature {
  /** What this feature is called in a wiring fault (a key two features serve, a feature that throws). Unique. */
  readonly id: string;
  /** Builds the feature from the shared context and returns what it serves. */
  readonly register: (f: LoginsContext) => LoginsContribution | undefined;
}

type Half = DaemonHalf<typeof manifest>;
/** The hook implementations the manifest declares Logins takes (`hooks`), each under its `name:key`. */
type LoginsHooks = Partial<NonNullable<Half['hooks']>>;
/** The ports Logins provides besides the per-needer `logins` one (that one is made by the composition, over the merged members). */
type LoginsExtraProvides = Partial<Omit<NonNullable<Half['provides']>, 'logins'>>;
/** The members of the `logins` port every needer shares; `authorizeFetch` and `toolLoginCredential` are the per-needer ones (`./spend-port.ts`). */
export type SharedLoginsApi = Omit<LoginsApi, 'authorizeFetch' | 'toolLoginCredential'>;

/** What one feature serves: the kernel kit's sections (routes, sockets, port members) plus hooks and the other provided ports. */
export interface LoginsContribution extends KernelContribution<SharedLoginsApi> {
  readonly hooks?: LoginsHooks;
  readonly provides?: LoginsExtraProvides;
}

/**
 * Services one feature builds and another reads. The feature that owns a value assigns it when it registers; a reader
 * reads it at the moment of use (inside a handler, a callback or a timer) or, where it builds a service straight over it,
 * from a feature whose file name sorts after the owner's. `built()` refuses loudly when nobody assigned it yet.
 */
interface LateBindings {
  /** Machine presets over the built-ins (the `models` feature). */
  presets?: ProviderPresetService;
  /** The model catalogs in effect (the `models` feature). */
  catalogs?: ModelCatalogService;
  /** The local models read (the `models` feature). */
  localModels?: LocalModelsService;
  /** The keyed provider reads and Test (the `models` feature). */
  providerProbe?: ProviderProbeService;
  /** Each login's live model list (the `models` feature). */
  modelLists?: ModelListService;
  /** The owned sign-in stores (the `credentials` feature). */
  store?: OwnedLoginStore;
  /** The logins catalog over those stores and the files (the `credentials` feature). */
  catalog?: ReturnType<OwnedLoginStore['catalog']>;
  /** The usage and status reads (the `credentials` feature). */
  status?: CredentialStatusService;
  /** The logins list, Check now and Test (the `credentials` feature). */
  credentials?: FleetCredentialsService;
  /** Reads the quota of a sign-in just made or added, and says when it is in (the `credentials` feature). Never rejects. */
  newUsage?: (loginId: string, by: 'person' | 'file') => Promise<void>;
  /** One login as the list shows it (the `credentials` feature). */
  view?: SharedLoginsApi['get'];
  /** What each signed-in login's store holds, in one word (the `credentials` feature). */
  signInKinds?: SharedLoginsApi['signInKinds'];
  /** The health job's counter and ended level (the `health` feature). */
  health?: RegisteredHealth;
  /** The harness sign-in flows (the `sign-in` feature). */
  harnessLogin?: HarnessLoginService;
  /** The own accounts of the tools that sign in by themselves (the `tool-logins` feature). */
  toolLogins?: ToolLoginService;
}

/** The shared context every feature registers against: what the kernel handed `build`, built once, in one place. */
export interface LoginsContext {
  /** The context the kernel handed Logins' `build`. */
  readonly daemon: DaemonContext<typeof manifest>;
  readonly kernel: DaemonContext<typeof manifest>['kernel'];
  readonly needs: DaemonContext<typeof manifest>['needs'];
  readonly uses: DaemonContext<typeof manifest>['uses'];
  readonly hooks: DaemonContext<typeof manifest>['hooks'];
  /** This machine's login files as they are in effect now. */
  readonly files: () => ReturnType<typeof loginFiles>;
  readonly late: LateBindings;
}

/** A value another feature assigns to `late`, read at the moment of use: refused loudly when nobody assigned it. */
export function built<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`logins: the ${name} was read before any feature built it`);
  return value;
}

/** What the composition hands `build`: every feature's sections, merged. */
export interface ComposedLogins {
  readonly routes: Readonly<Record<string, RouteHandler>>;
  readonly port: Partial<SharedLoginsApi>;
  readonly hooks: LoginsHooks;
  readonly provides: LoginsExtraProvides;
}
