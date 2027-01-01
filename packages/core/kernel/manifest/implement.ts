import type { Duration, Instant, JsonValue, Result } from '@ferretry/std';
import type {
  ApiOf,
  ConfigFileDef,
  ContributeHook,
  Contribution,
  DecideAnswer,
  DecideHook,
  EventDef,
  HookDecision,
  HookHandlerOf,
  ObserveHook,
  PayloadOf,
  PortToken,
  ProvideHook,
  TransformHook,
} from '../contract/define.ts';
import type { DoctorFinding } from '../contract/kernel.ts';
import type { StepHost } from '../contract/snapshot.ts';
import type { Cancel, Clock, KernelPorts, SpawnPort, StatePort } from '../contract/ports.ts';
import type { CallContext, MemberRouteHandler, RouteHandler } from '../contract/route.ts';
import type { SocketAccept } from '../contract/socket.ts';
import type { Manifest, Needer } from './types.ts';

// ─── reading a manifest's literals ────────────────────────────────────────────────────────────────────────────────

type Actions<M> = M extends { readonly actions: infer A } ? A : {};
type Ui<M> = M extends { readonly ui: infer U } ? U : {};
type Data<M> = M extends { readonly data: infer D } ? D : {};
type Hooks<M> = M extends { readonly hooks: infer H } ? H : {};
type Elem<T, K extends string> = T extends { readonly [P in K]: readonly (infer E)[] } ? E : never;

type Field<E, F extends string> = E extends { readonly [P in F]: infer V extends string } ? V : never;

export type RouteKeysOf<M> = Field<Elem<Actions<M>, 'routes'>, 'key'>;
export type SocketKeysOf<M> = Field<Elem<Actions<M>, 'sockets'>, 'key'>;
export type MemberRouteKeysOf<M> = Field<Elem<Actions<M>, 'memberRoutes'>, 'key'>;
export type ToolNamesOf<M> = Field<Elem<Actions<M>, 'agentTools'>, 'name'>;
export type VerbsOf<M> = Field<Elem<Actions<M>, 'cli'>, 'verb'>;
export type ScreenIdsOf<M> = Field<Elem<Ui<M>, 'screens'>, 'id'>;
export type PanelIdsOf<M> = Field<Elem<Ui<M>, 'panels'>, 'id'>;
export type SettingsIdsOf<M> = Field<Elem<Ui<M>, 'settings'>, 'id'>;
export type RendererKeysOf<M> = Field<Elem<Ui<M>, 'renderers'>, 'key'>;
export type SubscribesOf<M> = Elem<Data<M>, 'subscribes'>;
export type TakesOf<M> = Elem<Hooks<M>, 'takes'>;
export type DoctorIdsOf<M> = M extends { readonly doctor: readonly (infer D extends string)[] } ? D : never;
export type PreflightIdsOf<M> = M extends { readonly preflight: readonly (infer D extends string)[] } ? D : never;
export type SelftestIdsOf<M> = M extends { readonly selftest: readonly (infer D extends string)[] } ? D : never;
export type WorkerIdsOf<M> = M extends { readonly workers: readonly (infer D extends string)[] } ? D : never;
type NetworkEntryOf<M> = M extends { readonly permissions: { readonly network: readonly (infer E)[] } } ? E : never;
type SpawnEntryOf<M> = M extends { readonly permissions: { readonly spawn: readonly (infer E)[] } } ? E : never;
export type ResolverIdsOf<M> =
  | (NetworkEntryOf<M> extends infer E ? (E extends { readonly resolver: infer R extends string } ? R : never) : never)
  | (SpawnEntryOf<M> extends infer E ? (E extends { readonly resolver: infer R extends string } ? R : never) : never);

type TokensOf<M, K extends 'needs' | 'uses' | 'provides'> = M extends { readonly [P in K]: infer T } ? T : {};

/** `needs: { asks: AsksPort }` → `{ asks: AsksApi }`. */
export type PortsOf<T> = { readonly [K in keyof T]: ApiOf<T[K]> };

const PER_NEEDER: unique symbol = Symbol('fy.per-needer');

/**
 * A `provides` entry built once for EACH plugin that needs or uses it, instead of one value shared by all (§3.7):
 * the kernel calls `build` with that plugin's id and effective permissions the first time it binds the port for it,
 * and hands the same answer to it ever after. Mark one with {@link perNeeder}; a plain value is shared, as before.
 */
export interface PerNeeder<Api> {
  readonly [PER_NEEDER]: (needer: Needer) => Api;
}

/** A per-needer `provides` entry: `provides: { vault: perNeeder(needer => apiFor(needer)) }`. */
export function perNeeder<Api>(build: (needer: Needer) => Api): PerNeeder<Api> {
  return Object.freeze({ [PER_NEEDER]: build });
}

/** Whether a provided value is a {@link perNeeder} factory rather than a shared value. */
export function isPerNeeder(value: unknown): value is PerNeeder<unknown> {
  return typeof value === 'object' && value !== null && PER_NEEDER in value;
}

/** The value a needer is handed: a shared value as it is, a {@link PerNeeder} built for that needer. */
export function providedFor(value: unknown, needer: Needer): unknown {
  return isPerNeeder(value) ? value[PER_NEEDER](needer) : value;
}

/** `provides: { vault: VaultPort }` → `{ vault: VaultApi | PerNeeder<VaultApi> }`. */
export type ProvidedOf<T> = { readonly [K in keyof T]: ApiOf<T[K]> | PerNeeder<ApiOf<T[K]>> };

/**
 * An optional port (§7.6 step 5): unbound during `build` (calling `current()` there throws); from `started` on it is
 * the provider's port, or `undefined` when that plugin is off.
 */
export interface UsesHandle<Api> {
  /** Whether the provider is configured on, independently of boot/failure/damage. Read-only. */
  enabled(): boolean;
  current(): Api | undefined;
}
export type UsesOf<T> = { readonly [K in keyof T]: UsesHandle<ApiOf<T[K]>> };

type TakeKey<T> = T extends {
  readonly hook: ProvideHook<infer N, string, unknown>;
  readonly key: infer K extends string;
}
  ? `${N}:${K}`
  : T extends { readonly hook: { readonly name: infer N extends string } }
    ? N
    : never;

/** One implementation per taken hook, keyed `name` (or `name:key` for a provide hook). */
export type HookImplsOf<M> = {
  readonly [T in TakesOf<M> as TakeKey<T>]: HookHandlerOf<T extends { readonly hook: infer H } ? H : never>;
};

export type SubscribersOf<M> = {
  readonly [E in SubscribesOf<M> as E extends EventDef<infer N, unknown> ? N : never]: (
    payload: PayloadOf<E>,
  ) => void | Promise<void>;
};

/** A required section when the manifest declares something in it; optional (and empty) when it declares nothing. */
type Section<Name extends string, T> = [keyof T] extends [never]
  ? { readonly [P in Name]?: T }
  : { readonly [P in Name]: T };

// ─── daemon half ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Invokes a hook THIS plugin offers (the kernel refuses one it did not declare in `hooks.offers`). */
export interface HookInvoker {
  observe<P>(hook: ObserveHook<string, P>, payload: P): void;
  decide<I>(hook: DecideHook<string, I>, input: I): Promise<HookDecision>;
  /**
   * `decide`, by the same rule and with the same decision, plus how each live taker answered on the way (ADDITIVE). It
   * is how an offerer learns that a NAMED taker said yes, rather than that nobody said no: Ferrets' helper admission
   * is Packs' own `allowed` on `start.decide`, and no answer from Packs refuses the child.
   */
  decideAnswered<I>(hook: DecideHook<string, I>, input: I): Promise<DecideAnswer>;
  transform<V>(hook: TransformHook<string, V>, value: V): Promise<Result<V, string>>;
  provider<K extends string, V>(hook: ProvideHook<string, K, V>, key: K): V | 'unavailable';
  /** The declaring plugin id, even when off, failed or skeleton; undefined when nobody declares that key. */
  declaredProvider<K extends string, V>(hook: ProvideHook<string, K, V>, key: K): string | undefined;
  providers<K extends string, V>(hook: ProvideHook<string, K, V>): ReadonlyMap<K, V>;
  contributions<I>(hook: ContributeHook<string, I>): readonly Contribution<I>[];
}

/** What `build` receives: its declared needs, unbound `uses` handles, the kernel ports, and its offered hooks. */
export interface DaemonContext<M extends Manifest> {
  readonly manifest: M;
  readonly needs: PortsOf<TokensOf<M, 'needs'>>;
  readonly uses: UsesOf<TokensOf<M, 'uses'>>;
  readonly kernel: KernelPorts;
  readonly hooks: HookInvoker;
}

/** An agent tool's answer (MCP). Text already masked; never a secret. */
export interface ToolResult {
  readonly text: string;
  readonly isError?: boolean;
  readonly data?: JsonValue;
}

export type ToolHandler = (call: CallContext, input: unknown) => Promise<ToolResult>;

/** A declared resolver: the hosts (`network`) or programs (`spawn`) it allows right now, from the plugin's own config/state only. */
export type NetworkResolver = () => readonly string[];

/** One declared `fy doctor` check: reads only the plugin's own ports; never a secret in `detail` or `fix`. */
/**
 * One declared doctor check. `undefined` is NO ROW: the check had nothing to judge (a program that could not be asked
 * at all), so the report says nothing rather than a guess.
 */
export type DoctorRun = () => Promise<DoctorFinding | undefined>;

/** What `build` returns: one implementation for everything the manifest declares, nothing more (`manifest-match`). */
export type DaemonHalf<M extends Manifest> = Section<'routes', { readonly [K in RouteKeysOf<M>]: RouteHandler }> &
  Section<'sockets', { readonly [K in SocketKeysOf<M>]: SocketAccept }> &
  Section<'memberRoutes', { readonly [K in MemberRouteKeysOf<M>]: MemberRouteHandler }> &
  Section<'tools', { readonly [K in ToolNamesOf<M>]: ToolHandler }> &
  Section<'provides', ProvidedOf<TokensOf<M, 'provides'>>> &
  Section<'hooks', HookImplsOf<M>> &
  Section<'subscribers', SubscribersOf<M>> /**
   * A declared check with no run still boots: `fy doctor` reports it as a note that names it (`is not
   * built yet`, a warning and never a failure), so a missing check is seen, never silent. A run for an undeclared id is refused.
   */ & { readonly doctor?: { readonly [K in DoctorIdsOf<M>]?: DoctorRun } } & Section<
    'resolvers',
    { readonly [K in ResolverIdsOf<M>]: NetworkResolver }
  > & {
    /** Once per boot after state and ports are ready, under the home lock, before listeners. Best effort; at most 5 seconds. */
    readonly beforeListen?: (ctx: DaemonContext<M>) => Promise<void>;
  };

// ─── `fyd --check` seams (DECISIONS-2 #22) ───────────────────────────────────────────────────────────────────────────
// Three declarations a plugin makes BESIDE `build`, never inside it: `fyd --check` runs them with no host booted, so
// there is no context, no kernel port and no state to hand over. None of them runs at boot.

/** What the kernel passes a preflight: facts about this run and nothing else — no port, no IO, no clock. */
export interface PreflightFacts {
  readonly home: string;
  readonly host: string;
  readonly port: number;
  readonly version: string;
  readonly platform: string;
  readonly arch: string;
}

/**
 * One line `fyd --check` prints. `label` is single-spaced lowercase words of at most 11 characters, unique across the
 * run, and the kernel renders the label column itself. A label whose first word is `state`, `address`, `workers`,
 * `webrtc`, `plugin` or `plugins` is refused (the smoke judges those lines); `webrtc` alone belongs to Connections'
 * `webrtc` selftest. `text` says what was found.
 */
export interface CheckLine {
  readonly label: string;
  readonly text: string;
}

/**
 * A PURE half: the same lines for the same facts. Synchronous (a returned promise is a failed line), no port, no IO,
 * no clock. The kernel catches a throw and shows it as a failed line; it cannot preempt a synchronous loop, so a
 * preflight is code review's to keep short.
 */
export type PreflightRun = (facts: PreflightFacts) => readonly CheckLine[];

/**
 * What the kernel hands a selftest: its OWN temp directory (removed after, whatever happened), a signal that aborts at
 * the kernel's timeout, and a clock. Deliberately NOT here: the state home, config, any kernel port, the daemon's
 * address. A selftest listens on loopback with port 0 only, reaches nothing beyond loopback, and releases every
 * socket, thread and file before it returns. The kernel cannot sandbox in-process code, so these last rules are
 * reviewed, not enforced; the timeout, the temp directory and the absence of state and ports are enforced.
 *
 * Both this object and its `clock` are frozen, and every selftest gets its own: the kernel's timeout runs on a timer
 * it took before any plugin was loaded, so nothing done to what a selftest was handed can lengthen or cancel it. A
 * selftest must stop writing to `tempDir` once `signal` aborts (the host removes the directory again before it exits).
 * What no in-process code can stop is a module that replaces `globalThis.setTimeout` or `process.exit` while it loads:
 * the host's own exit uses copies taken before the registry is read, and code review keeps the rest honest.
 */
export interface SelftestEnvironment {
  /**
   * ONLY for a probe that declares `host: true`: the calling plugin's OWN state folder (`<home>/state/<plugin>`) as
   * TEXT, read-only, nothing opened or listed (DECISIONS-2 #27 Q1: Terminals names its tmux socket in it).
   */
  readonly stateDir?: string;
  /**
   * ONLY for a probe that declares `host: true`: the plugin's own spawn port narrowed to its `permissions.spawn`, under
   * the selftest's own abort signal (the kernel's timeout kills the child), with no `cwd`, no caller `env` and an environment of the
   * check's `PATH` alone.
   */
  readonly spawn?: SpawnPort;
  readonly tempDir: string;
  readonly signal: AbortSignal;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
}

/** A bounded probe ONLY `fyd --check` runs. `run` answers the text after `label`; a throw or a timeout is a failed line. */
export interface SelftestProbe {
  readonly label: string;
  /** Asks for `stateDir` and `spawn` in the environment; a probe that does not still gets only `{ tempDir, signal, clock }`. */
  readonly host?: true;
  /**
   * With `host`: the programs this probe runs, a subset of the manifest's `permissions.spawn`. Its `spawn` then runs
   * only these (a name the manifest does not declare grants nothing); absent, every declared program.
   */
  readonly programs?: readonly string[];
  /**
   * The probe runs only when this plugin's OWN config file, as in effect, says on (today's `webrtc … switched off in
   * <config>`). The kernel reads the file read-only, as boot would put it into effect (its last good version, the
   * schema's defaults when there is no file), calls the pure `on` with that value, and on an exact `false` prints
   * `<label> switched off in <path>` (then ` — <consequence>`) without running the probe. The probe itself is given
   * nothing more than without it: no config port. A file with nothing in effect, `on` throwing or answering anything
   * but a boolean, or no reader in this check, runs the probe: `--check` never claims "off" on a broken file. A def
   * that is not one of the manifest's own `data.config` file defs is a failed line, and the probe does not run.
   */
  readonly enabledBy?: {
    // biome-ignore lint/suspicious/noExplicitAny: any file def of the plugin's own; `on` judges the value
    readonly def: ConfigFileDef<any>;
    readonly on: (value: unknown) => boolean;
    readonly consequence?: string;
  };
  readonly run: (environment: SelftestEnvironment) => Promise<string>;
}

/** Only declared ids may be implemented; `manifest-match` refuses a declared id with no implementation. */
type CheckSeams<M> = {
  readonly preflight?: { readonly [K in PreflightIdsOf<M>]?: PreflightRun };
  readonly selftest?: { readonly [K in SelftestIdsOf<M>]?: SelftestProbe };
  readonly workers?: { readonly [K in WorkerIdsOf<M>]?: URL };
};

export interface DaemonImplementation<M extends Manifest = Manifest> {
  readonly half: 'daemon';
  readonly manifest: M;
  /** Synchronous, in start order (§7.6 step 4). Async set-up belongs in a job. Absent on a skeleton. */
  readonly build?: (ctx: DaemonContext<M>) => DaemonHalf<M>;
  /** A day-1 skeleton: every declared route answers `503 plugin_unavailable`; allowed only while in ports-pending. */
  readonly skeleton?: true;
  /** Pure `fyd --check` lines, by declared id. */
  readonly preflight?: Readonly<Record<string, PreflightRun>>;
  /** Bounded probes only `fyd --check` runs, by declared id. */
  readonly selftest?: Readonly<Record<string, SelftestProbe>>;
  /** Embedded worker programs `fyd --check` starts and stops, by declared id. */
  readonly workers?: Readonly<Record<string, URL>>;
}

export function implementDaemon<const M extends Manifest>(
  manifest: M,
  spec: { readonly build: (ctx: DaemonContext<M>) => DaemonHalf<M> } & CheckSeams<M>,
): DaemonImplementation<M> {
  const { build, ...seams } = spec as typeof spec & Pick<DaemonImplementation, 'preflight' | 'selftest' | 'workers'>;
  return Object.freeze({ half: 'daemon', manifest, build, ...seams });
}

// ─── app half ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** One open socket route, from the plugin's side (the app shell's `TransportSocket`). */
export interface PluginSocket {
  send(frame: string | Uint8Array): void;
  /** Leave on purpose; the code and reason travel to the daemon. */
  close(code?: number, reason?: string): void;
}

/** The event feed's liveness, from the plugin's side (the app shell's `DaemonClient.feed`). */
export interface PluginFeed {
  isLive(): boolean;
  /** Told whenever the feed goes live or drops. Returns a cancel. */
  subscribeLive(listener: (live: boolean) => void): Cancel;
}

/** What a plugin hears on a socket route (the app shell's `SocketListeners`). */
export interface PluginSocketListeners {
  /** Only a person's explicit press may ask the shell to confirm a refused stream with its passkey. */
  readonly confirm?: true;
  /**
   * The page can do without this stream for a while: it is dialled last, and ends as a drop when the relay has no place for
   * it. Until its turn `wait` stays closed; `ask`, for a stream that is written to, ends at once.
   */
  readonly extra?: 'wait' | 'ask';
  /**
   * The stream can be taken up again on another session: when the page moves to a better way, `onOpen` is called AGAIN and
   * every frame from there is the new session's. Without it the stream stays on the way it was opened on until it ends.
   */
  readonly moves?: true;
  /** The daemon accepted the stream: from here a frame sent reaches it (a frame sent before is dropped). */
  readonly onOpen?: () => void;
  readonly onFrame: (frame: string | Uint8Array) => void;
  /** The stream ended; `code` is the close code it ended with (`1008` is a refusal, not a drop), absent if it never opened. */
  readonly onClose: (
    reason: string,
    code?: number,
    refusal?: { readonly status: number; readonly body: unknown },
  ) => void;
}

/**
 * The only headers a half may set on a call (lead decision 7): today's idempotency id for a move or a fork, the
 * agenda channel (`2`: an agenda list read asks for resolved records as headers), and `range` (one `bytes=a-b` range,
 * for the one route that serves a file in pieces). A closed list the shell checks; a channel value other than `2` and
 * a range of any other shape are dropped. Anything else is the shell's (credentials, the contract hash).
 */
export interface PluginCallHeaders {
  /**
   * Which ferret a start is made as, when it was typed in a terminal that ferret holds. Attribution the host's own token may give and a ferret's or
   * a device's may not: admission reads theirs from the credential alone.
   */
  readonly 'x-ferretry-session-id'?: string;
  readonly 'x-fy-request-id'?: string;
  readonly 'x-fy-agenda-channel'?: '2';
  readonly range?: string;
}

/** `PluginClient.conditional`'s request: the etag the caller holds, and the same allow-listed headers as `call`. */
export interface PluginConditionalInit {
  readonly ifNoneMatch?: string;
  /** The read's query string (a page's `limit` and `before`): part of what the held etag names. */
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: PluginCallHeaders;
  /** As `call`'s: a read the page makes on its own never opens a passkey prompt by itself. */
  readonly quiet?: boolean;
  /** As `call`'s: once it aborts the read ends at once (a screen that closed). */
  readonly signal?: AbortSignal;
}

/** A conditional read's answer: the body with its etag, or `304` when the held etag is still current. */
export type PluginConditionalAnswer =
  | { readonly status: 200; readonly etag?: string; readonly body: unknown }
  | { readonly status: 304; readonly etag?: string };

/** One read a {@link HeldStore} keeps: the body, the etag the daemon named it by, and when the store saved it (epoch ms). */
export interface HeldEntry {
  readonly etag: string;
  readonly body: unknown;
  readonly savedAt: number;
}

/**
 * Where `heldRead` keeps the body each read last answered, by a key it builds from the route, parameters, query and
 * headers. The STORE stamps `savedAt` when it saves (so no reader keeps a clock). A device store outlives the page; a
 * memory one does not. `drop` forgets one read, `wipe` forgets every read (an unpair, a refused session).
 *
 * One store instance per daemon: the key carries no daemon id, so a shared store would serve one machine's body to
 * another.
 */
export interface HeldStore {
  get(key: string): Promise<HeldEntry | undefined>;
  put(key: string, held: { readonly etag: string; readonly body: unknown }): Promise<void>;
  drop(key: string): Promise<void>;
  wipe(): Promise<void>;
}

/** The per-daemon generated client a half talks through (§9.6). It checks the plugin's inventory entry first. */
export interface PluginClient {
  call<Answer = unknown>(
    route: string,
    init?: {
      readonly params?: Readonly<Record<string, string>>;
      readonly query?: Readonly<Record<string, string>>;
      readonly body?: unknown;
      /** Allow-listed (`PluginCallHeaders`), through the same contract-hash guard as the call. */
      readonly headers?: PluginCallHeaders;
      /**
       * Set by a caller that may stop waiting (its deadline passed, its screen closed): once it aborts, the call
       * ends at once — a request in flight is cancelled, and a read parked behind an unlock prompt it does
       * not own gets the daemon’s original refusal back instead of staying parked (a step-up wait is not released). After
       * the answer it does nothing.
       */
      readonly signal?: AbortSignal;
      /**
       * How long the CLI waits for THIS answer, in milliseconds, instead of its default (60 s): for the one call the daemon
       * itself lets run longer (Ferretry's `gh pr checks --watch`, 5 minutes; a tool install, up to 30). Only the CLI transport reads it; a value
       * outside 1 s .. 30 min is ignored, and the default applies.
       */
      readonly timeoutMs?: number;
      /**
       * A READ THE PAGE MAKES ON ITS OWN (a panel mounting, a poll), not one a person asked for. If the daemon answers
       * that it wants a passkey STEP-UP for it, the refusal comes back as the answer and no prompt is raised: the
       * person is asked when they act on the panel (a press is never quiet), not merely for opening the page. An
       * UNLOCK (the owner's `unlockOnOpen`) still asks. Only a `GET`/`HEAD` can be quiet; any other call ignores it.
       */
      readonly quiet?: boolean;
      /**
       * This call helps OPEN the way to the machine (a WebRTC offer, where the tunnel is): the plugin list may be waiting for that very
       * way, so the call does not wait for the list. Only for a plugin's own route; the daemon still judges it like any call.
       */
      readonly introduces?: true;
    },
  ): Promise<Answer>;
  /**
   * The same guarded call as `call`, but the answer keeps the STATUS the daemon gave it: `call` hands back the body
   * alone, so a half that must tell a `202` (accepted, held for the owner) from a `200` cannot. A refusal still
   * rejects exactly as `call`'s does. Optional until every shell fills it in; a caller without it has only `call`.
   */
  callWithStatus?<Answer = unknown>(
    route: string,
    init?: Parameters<PluginClient['call']>[1],
  ): Promise<{ readonly status: number; readonly body: Answer }>;
  subscribe<Name extends string, Payload>(event: EventDef<Name, Payload>, listener: (payload: Payload) => void): Cancel;
  /**
   * A guarded duplex socket route (F2): `key` is a socket the manifest (or a contract it imports) declares, opened
   * through the same contract-hash guard as `call`. `params` fill only the path's `:placeholders`; `query` (optional,
   * last) is URL-encoded onto the opened path, for a socket that reads its scope from the query string. Optional
   * until the app shell and the CLI fill it in.
   */
  socket?(
    key: string,
    params: Readonly<Record<string, string>>,
    listeners: PluginSocketListeners,
    query?: Readonly<Record<string, string>>,
  ): PluginSocket;
  /**
   * Whether the daemon's event feed (what `subscribe` hears) is live, and when that changes. A screen that polls
   * beside the feed polls slowly while it is live and at its own pace when it is not. Optional until the app shell
   * fills it in.
   */
  feed?: PluginFeed;
  /**
   * A conditional GET (today's per-connection etag/304 list read, the held fleet list R502): sends `If-None-Match`
   * and answers `304` without a body when it still matches. The app shell offers it; a poller goes through
   * `heldRead`, which keeps the body each read last answered. Optional until the CLI fills it in.
   */
  conditional?(
    key: string,
    params: Readonly<Record<string, string>>,
    init?: PluginConditionalInit,
  ): Promise<PluginConditionalAnswer>;
  /**
   * The device's own store for held reads (outlives the page, is wiped on unpair). `heldRead` writes a route here only
   * when {@link PluginClient.keeps} says the route's manifest entry is `keep: true`; every other read stays in memory.
   * Optional until the app shell fills it in: a client without one holds every read in memory only.
   * One store instance per daemon: the key carries no daemon id, so a shared store would serve one machine's body to
   * another.
   */
  readonly heldStore?: HeldStore;
  /** Whether the manifest marks this route `keep: true` (may be written to `heldStore`). Absent = no route is. */
  readonly keeps?: (route: string) => boolean;
  /**
   * Runs a declared agent tool (`POST /v1/agent/tools`) as the caller this process is, guarded like `call`. The answer
   * is the tool's kernel `ToolResult` (text already masked). Optional until every shell fills it in.
   */
  tool?(name: string, input?: unknown): Promise<unknown>;
}

/** A UI component, framework-neutral here; the app shell narrows it to React. */
export type AppComponent<Props> = (props: Props) => unknown;

export interface ScreenProps {
  readonly params: Readonly<Record<string, string | undefined>>;
}
/**
 * A ONE-SHOT REQUEST from the host that draws a slot to the panels in it: "start a new terminal", "open a new page". The
 * host cannot reach a panel's state, and a panel never imports another's, so the request rides the panel's own props.
 * `id` changes with every request (a panel acts when it sees an id it has not handled, never on the one it mounted with);
 * `action` names the act. A panel answers the actions it owns and ignores the rest.
 */
export interface PanelIntent {
  readonly id: number;
  readonly action: string;
  /** What the act is about, when it is about one thing (`show-page`: the page id; `show-topic`: the topic's; `show-task`: the task's). */
  readonly target?: string;
}
/** Whether a thing a panel opened is still going (`running`) or has finished and only waits to be cleared (`ended`). */
export type PanelInstanceState = 'running' | 'ended';
/**
 * WHAT A RUNNING INSTANCE IS DOING, as its own panel reads it (never a guess of the shell's): `working` (a ferret or a job is
 * driving it), `idle`, `needs-you` (it waits for the person: a question, a check to pass), `error`, or `unsaved` (the person typed text no Save has written: closing it asks first). The tab draws each as
 * its own SHAPE as well as a colour, so the word never rests on colour alone.
 */
export type PanelInstanceStatus = 'working' | 'idle' | 'needs-you' | 'error' | 'unsaved';
/** The kind of thing an instance is, for the glyph its tab draws before the title when it has no icon of its own. */
export type PanelInstanceGlyph = 'terminal' | 'browser' | 'file' | 'job';
/**
 * ONE OPEN THING A PANEL OWNS (a terminal, a browser page, a file, a job view), registered with the host shell so the
 * shell draws it as a tab. The host never lists terminals or pages itself: it draws what panels register, and a panel
 * that stops registering an id removes that tab.
 */
export interface PanelInstance {
  /** Stable within the panel; the shell keys the tab as `<panel>:<id>`. */
  readonly id: string;
  /** The tab's name. */
  readonly label: string;
  /** Who opened it, by name (`Kit`, `You`). Shown on the tab and in the grid; absent when nobody is worth naming. */
  readonly opener?: string;
  /** Default `running`. An `ended` tab stays until it is cleared (✕), and clearing it never asks. */
  readonly state?: PanelInstanceState;
  /** True while a ferret or a job is using it: the tab says so, and the panel's `close` asks before ending it. */
  readonly inUse?: boolean;
  /** What it is doing now. Absent: the panel reports nothing, and the tab reads `idle`. */
  readonly status?: PanelInstanceStatus;
  /** What kind of thing it is. Absent: the glyph of the panel that registered it. */
  readonly glyph?: PanelInstanceGlyph;
  /**
   * The page's own icon as a `data:image/…;base64,` URL the daemon read for it (a remote icon would be blocked by the app's
   * content policy and would tell that site who looks). Absent: the tab draws a neutral globe.
   */
  readonly favicon?: string;
  /** Why the tab draws a stand-in icon and not the page's own, as one short sentence for its tooltip. Absent: nothing to say. */
  readonly iconNote?: string;
}
/** What the host tells a close: `asked` means the person already answered the host's one shared question for this tab, so the panel skips ITS OWN ask (and nothing else). */
export interface PanelInstanceCloseOptions {
  readonly asked?: boolean;
}
/**
 * What the shell calls on a registered instance. `close` is the panel's own close, ask included (the shell has no ask of
 * its own): it rejects, or resolves `false`, to keep the tab open (the person said "Keep it" or the close failed).
 */
export interface PanelInstanceActions {
  select(id: string): void;
  close(id: string, options?: PanelInstanceCloseOptions): unknown;
}
export interface PanelProps {
  readonly subject?: string;
  /** What the host just asked for, if anything. */
  readonly intent?: PanelIntent;
  /** Set only when the onboarding shell draws the panel as a step. */
  readonly step?: StepHost;
}
export type SettingsProps = {};
export interface RendererProps {
  readonly value: unknown;
}

export interface AppContext<M extends Manifest> {
  readonly manifest: M;
  readonly client: PluginClient;
}

export type AppHalf<M extends Manifest> = Section<
  'screens',
  { readonly [K in ScreenIdsOf<M>]: AppComponent<ScreenProps> }
> &
  Section<'panels', { readonly [K in PanelIdsOf<M>]: AppComponent<PanelProps> }> &
  Section<'settings', { readonly [K in SettingsIdsOf<M>]: AppComponent<SettingsProps> }> &
  Section<'renderers', { readonly [K in RendererKeysOf<M>]: AppComponent<RendererProps> }>;

export interface AppImplementation<M extends Manifest = Manifest> {
  readonly half: 'app';
  readonly manifest: M;
  readonly build?: (ctx: AppContext<M>) => AppHalf<M>;
  readonly skeleton?: true;
}

export function implementApp<const M extends Manifest>(
  manifest: M,
  spec: { readonly build: (ctx: AppContext<M>) => AppHalf<M> },
): AppImplementation<M> {
  return Object.freeze({ half: 'app', manifest, build: spec.build });
}

// ─── CLI half ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface TerminalIo {
  out(text: string): void;
  err(text: string): void;
  readonly isTty: boolean;
  /** stdin alone is a terminal (stdout may be redirected): a verb that would otherwise read a piped message must not wait on it. Absent: `isTty` decides. */
  readonly stdinIsTty?: boolean;
  /** stdout alone is a terminal (stdin may be a pipe): what a verb prints is only made safe for a person's eyes when this is true. Absent: `isTty` decides (a world that cannot say which is a terminal is judged safe-side). */
  readonly stdoutIsTty?: boolean;
  /**
   * Asks one question and returns the typed line. Present ONLY when stdin and stdout are both a terminal, so a script
   * is never asked anything. The answer is echoed as it is typed: NEVER use it for a password or any secret.
   */
  ask?(message: string): Promise<string>;
}

/** A word the shell read as an option's value, and how many positional words came before it. */
export interface SwallowedWord {
  readonly option: string;
  readonly word: string;
  /** The number of positional words written before this one, so a verb that declares the option a switch can put it back. */
  readonly at: number;
}

export interface VerbInvocation {
  /**
   * The words after the verb exactly as they were typed, `--` included, for the one verb whose grammar needs the boundary
   * the parser drops (`fy secret use --with A B -- cmd`: a list of names ends where `--` begins). Optional: a caller that
   * does not supply it gets the parsed `args` and `options` alone.
   */
  readonly words?: readonly string[];
  readonly args: readonly string[];
  readonly options: Readonly<Record<string, string | boolean | readonly string[]>>;
  /**
   * The words after the verb exactly as typed, in order (`--` kept), for a verb whose grammar the shell cannot know:
   * `args` and `options` are the shell's fixed-rule reading of these (a switch followed by a word reads the word as
   * its value), so a verb that knows which of its flags are switches reads this instead of undoing that reading.
   */
  readonly raw?: readonly string[];
  /**
   * Every word taken as the value of `--name word`, in the order written. The shell knows no verb's options, so a
   * verb whose option is a switch reads these to give the word back its place among the arguments. Absent when none.
   */
  readonly swallowed?: readonly SwallowedWord[];
  /**
   * Every option name as it was written, in order, one entry per occurrence (`--session`, `-s`, `--no-color`, `--x=1`).
   * Present only when some name was written more than once: the options map then cannot say which of two spellings of
   * one flag came last, and a verb that reads a flag under several names needs the order. Absent otherwise.
   */
  readonly written?: readonly string[];
}

/**
 * The environment a CLI half may read (lead decision 21): `FY_SESSION_ID` and the names the fy shell allows, and
 * nothing else; a name the shell does not pass reads `undefined`.
 */
export type CliEnvironment = Readonly<Partial<Record<string, string>>>;

export interface CliContext<M extends Manifest> {
  readonly manifest: M;
  readonly client: PluginClient;
  readonly io: TerminalIo;
  /**
   * UTF-8 text from a path (relative to the CLI working directory); '-' reads stdin.
   * As today's readRecipe (Bun.file/Bun.stdin.text): no reader size cap unless the caller names one. The caller
   * validates length (a sign-in recipe, for example, must be 1–4000 characters).
   * `limitBytes`: read at most that many bytes and stop (the rest of the file or pipe is never read); a caller that must
   * know a text is over its cap asks for the cap plus one byte.
   */
  readText?(path: string, limitBytes?: number): Promise<string>;
  /**
   * The raw bytes of a path (an image, a PDF, a document), by the same rules as `readText`: relative to the CLI working
   * directory, '-' reads stdin, no reader size cap (the receiving route bounds what it takes). Nothing is decoded.
   */
  readBytes?(path: string): Promise<Uint8Array>;
  /**
   * Whether a path exists, resolved against the CLI working directory (never stdin: `-` is a file named `-`).
   * As today's `existsSync`: a directory counts, and so does a file that exists but cannot be read. It reads no
   * content, so a poll (`fy wait --until-marker`) costs one probe, not a whole-file read.
   */
  exists?(path: string): Promise<boolean>;
  /**
   * Standard input as it arrives, chunk by chunk (a server that answers each line as it comes, like `mcp serve`):
   * `readText('-')` waits for the end of input, this does not. Optional until the fy shell fills it in.
   */
  stdin?(): AsyncIterable<Uint8Array>;
  /** Own declared opaque defs only; private directory operations and stat require named trees. Optional until fy supplies it. */
  readonly ownState?: Pick<
    StatePort,
    'write' | 'pathOf' | 'stat' | 'remove' | 'list' | 'removeEmptyDirectory' | 'createPrivateDirectory'
  >;
  /** Whether another plugin is off on the machine this command talks to, so an answer says no word about it. Not known: false. */
  pluginOff?(plugin: string): Promise<boolean>;
  /** The time, for a verb that reports or waits. Optional until the fy shell fills it in. */
  readonly clock?: { now(): Instant; nowMs(): number };
  /** Waits, cancellable (a poll loop). */
  sleep?(delay: Duration, signal?: AbortSignal): Promise<void>;
  /** `FY_SESSION_ID` and the shell's allowed names only. */
  readonly env?: CliEnvironment;
  /**
   * The caller's shell variables among `names` that this plugin's manifest declares in `permissions.cliEnvReads` and
   * that are set. An undeclared name answers nothing, set or not. Optional until the fy shell fills it in.
   */
  readEnvironment?(names: readonly string[]): CliEnvironment;
  /** Asks a question at the terminal; `undefined` when there is no terminal to ask at. */
  prompt?(question: string): Promise<string | undefined>;
  /** A yes/no at the terminal; `false` when there is no terminal. */
  confirm?(question: string): Promise<boolean>;
  /**
   * Reads a secret typed at the terminal without echoing it (Vault's CLI): the answer goes straight to the caller, is
   * never logged, never kept, never in a transcript. `undefined` when there is no terminal.
   */
  promptHidden?(question: string): Promise<string | undefined>;
}

/** Answers the exit code. */
export type VerbHandler = (invocation: VerbInvocation) => Promise<number>;

export type CliHalf<M extends Manifest> = Section<'verbs', { readonly [K in VerbsOf<M>]: VerbHandler }>;

export interface CliImplementation<M extends Manifest = Manifest> {
  readonly half: 'cli';
  readonly manifest: M;
  readonly build?: (ctx: CliContext<M>) => CliHalf<M>;
  readonly skeleton?: true;
  /** What a skeleton half says in place of "… is not built yet": where the thing its commands are for can be done today. */
  readonly instead?: string;
}

export function implementCli<const M extends Manifest>(
  manifest: M,
  spec: { readonly build: (ctx: CliContext<M>) => CliHalf<M> },
): CliImplementation<M> {
  return Object.freeze({ half: 'cli', manifest, build: spec.build });
}

// ─── skeletons ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The day-1 skeleton halves (§10.3): they declare everything (the manifest) and implement nothing. The kernel answers
 * each declared route, socket and tool `503 plugin_unavailable`, treats each provide key as `unavailable`, each
 * decide/transform/observe/contribute take as a no-op the conformance suite marks `skeleton`; the CLI and app shells
 * show the skeleton sentence. `manifest-match` accepts a skeleton only while the plugin is in `ports-pending.json`.
 */
export function skeletonDaemon<const M extends Manifest>(manifest: M): DaemonImplementation<M> {
  return Object.freeze({ half: 'daemon', manifest, skeleton: true });
}
export function skeletonApp<const M extends Manifest>(manifest: M): AppImplementation<M> {
  return Object.freeze({ half: 'app', manifest, skeleton: true });
}
export function skeletonCli<const M extends Manifest>(manifest: M, instead?: string): CliImplementation<M> {
  return Object.freeze({ half: 'cli', manifest, skeleton: true, ...(instead === undefined ? {} : { instead }) });
}

export type { PortToken };
