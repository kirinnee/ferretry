import { KERNEL_REFUSALS, PluginsChanged, parseRouteKey } from '@ferretry/kernel/contract';
import { saysPlacesTaken } from '../session/session-error.ts';
import { RoutePlaces } from './route-places.ts';
import { RELAY_CLOSE_CODES } from '../session/wire/index.ts';
import type { EventDef, TestInstanceKind } from '@ferretry/kernel/contract';
import {
  allowedCallHeaders,
  type HeldStore,
  type PluginClient,
  type PluginConditionalAnswer,
  type PluginConditionalInit,
} from '@ferretry/kernel/manifest';
import { z } from 'zod';
import type { PairedDaemon } from '../daemons/daemon-list.ts';
import { isFetchedMethod, ownPath } from '../loading/path-guard.ts';
import type { FetchedPluginPort } from '../loading/wall.ts';
import { type PasskeyHandler, type PasskeyNeed, type PromptOrigin, requestOrigin } from '../passkey/passkey.ts';
import { FROZEN_ROUTES } from './frozen-routes.ts';
import { backoffKey, StepUpBackoff } from './step-up-backoff.ts';
import { confirmedSocket } from './confirmed-socket.ts';
import type { SurfaceEntry } from '../surfaces/registry.ts';
import { guardedHeldStore, keptRoutes } from './held-routes.ts';
import { currentLinkClass, LINK_BUDGETS, type LinkClass } from './link-class.ts';
import { fullJitter } from './link-patience.ts';
import { MachineDeadlineError, untilAborted } from './machine-deadline.ts';
import { DEVICE_NOT_ACCEPTED_SENTENCE } from './sentences.ts';
import {
  eventOwner,
  type Inventory,
  inventoryFromAnswer,
  type Standing,
  standings,
  saidNothing,
  unreadableBecause,
} from './inventory.ts';
import { isFerretryFour } from './sentences.ts';
import {
  CARRIER_OUTAGE_CODE,
  DaemonCallError,
  type DaemonTransport,
  DAEMON_REPLACED_CODE,
  DAEMON_REPLACED_SENTENCE,
  DEVICE_REFUSED_CLOSE_CODE,
  DEVICE_REFUSED_CODE,
  carrierFateOf,
  isCarrierGone,
  isDaemonReplaced,
  isDeviceRefusal,
  isVersionUnsupported,
  type SocketListeners,
  type TransportAnswer,
  type TransportSocket,
} from './transport.ts';

/**
 * THE GENERATED PER-DAEMON CLIENT (§9.6). The app talks to a daemon only through this, so the hash guard is here and
 * not at the view: it also blocks calls, subscriptions and sockets.
 *
 * 1. **The safe bootstrap read.** After the session principal exists, the first and only call is `GET /v1/plugins`;
 *    until it answers nothing else is sent and no plugin code starts (calls made meanwhile WAIT, unsent).
 *    `GET /v1/health` is sent beside it and tells which side is newer, for the sentence; it never holds a call.
 * 2. **Before every route call, event subscription and socket open** the owning package's entry is checked: present,
 *    `on`, and effective hash equal to the compiled one. Anything else fails `plugin_paused` without sending, the
 *    subscription is never made, and no decoder for that package is installed: an event for a package the client did
 *    not subscribe to, or one that is blocked, is dropped unparsed.
 * 3. **Re-checked on change.** On a plain reconnect to the same daemon the inventory is re-read while the held LIVE one
 *    keeps admitting CALLS (the daemon still decides every call); the answer replaces it, closes the sockets of every
 *    package now blocked, and a refused or replaced daemon is never admitted on it. A SOCKET opened meanwhile waits for
 *    that answer: a reconnect is how a restarted daemon of another build is met, and a socket's first frame goes straight
 *    to that build's parser, so the hash is checked against the list read AFTER the reconnect before anything is sent. On `kernel.plugins-changed` the list is
 *    known stale: it is dropped and calls wait for the new one, and subscriptions of packages now allowed resume (their
 *    listeners simply start hearing again).
 * 4. **A passkey refusal is a pause, not a failure** (G105). A call the daemon refused for want of an unlock or a
 *    step-up is shown to Access's passkey handler (`passkey/passkey.ts`); once the person has confirmed it is sent
 *    again ONCE, through the same guard. Every plugin's call takes this path, so none of them asks for itself.
 */

const HealthEnvelopeSchema = z.object({
  // Optional: a Ferretry 4 daemon's health has a `version` and no `protocol`, and that version is what says it is one.
  protocol: z.number().int().optional(),
  version: z.string().max(64),
  build: z.number().int().nonnegative().optional(),
  tryInstance: z.number().int().positive().optional(),
  testInstance: z.enum(['try', 'preview']).optional(),
});

export const INVENTORY_ROUTE = 'GET /v1/plugins';
const EARLY_ROUTE = 'GET /v1/ferrets/:ferretId/conversation-rows';
export const HEALTH_ROUTE = 'GET /v1/health';
/** Gate's grants read (`GET /v1/grants`): authenticated, not capability-gated, behind the unlock. */
const GRANTS_PATH = '/v1/grants';
/** The package that owns the grants read: the shell's own read admits as it, caller and owner alike. */
const GATE_PACKAGE = 'gate';

/** Said when a call died on the carrier, before any answer. */
const CARRIER_OUTAGE_SENTENCE = 'The connection to this machine was lost before it answered.';
/** The same when nothing was lost: the relay had no place for this page. */
const PLACES_TAKEN_SENTENCE = 'Too many pages of this machine are open, so this could not be asked.';

/** Why this client stopped dialling the machine: it ended a session with `4403`, or the walk proved the daemon is another one. */
export type RefusedWhy = 'refused' | 'replaced';
const REFUSED: RefusedWhy = 'refused';
const REPLACED: RefusedWhy = 'replaced';

/**
 * What this client tells the shell's grants cache (shell contract S1) about the answers it sees, so a stale control
 * heals: a confirm the person gave, a machine that wants its unlock, a capability refusal. Each answer-borne signal
 * carries the GENERATION its request was sent under; a confirm bumps the generation, so an answer to a request sent
 * before the unlock can be told apart and ignored.
 */
export type AuthoritySignal =
  | { readonly kind: 'confirmed' }
  | { readonly kind: 'locked'; readonly generation: number }
  | { readonly kind: 'refused'; readonly generation: number };

/** The shell's own grants read: the answer (none when nothing came back), the handler's reading, its generation. */
export interface GrantsRead {
  readonly generation: number;
  readonly answer: TransportAnswer | undefined;
  readonly need: PasskeyNeed | undefined;
}

/** A capability refusal from Gate's admission (`grant_not_granted`, `grant_step_up_required`, …). */
const isCapabilityRefusal = (answer: TransportAnswer): boolean => {
  if (answer.status !== 403 || typeof answer.body !== 'object' || answer.body === null) return false;
  const code = (answer.body as { readonly code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('grant_');
};

export interface DaemonClientOptions {
  readonly transport: DaemonTransport;
  readonly surfaces: readonly SurfaceEntry[];
  /**
   * Waits (ms) between the reads of the plugin list that follow a failed one, the last repeating. A failed read leaves
   * the whole machine on "could not read what this daemon offers", so it is asked again until it answers (a carrier
   * that dropped, a daemon still starting) instead of staying that way until the app is reopened. Default: 1 s doubling
   * to 30 s. An empty list reads once.
   */
  readonly rereadAfterMs?: readonly number[];
  /**
   * How long (ms) from the first ask a plugin list that fails ON THE WAY (a session closed, a carrier that dropped, no
   * answer) is told as nothing yet: the app stays "loading" and asks again at once. Only then is it unreadable. What the
   * daemon ANSWERED is told at once: a refusal, another protocol, any status, a damaged list. Default: 10 s; 0 tells the
   * first failure.
   */
  readonly openingGraceMs?: number;
  /**
   * The waits (ms) before the live event feed is dialled again after it closed or did not open in time, one per failed
   * dial in a row (the last repeats), each a jittered part of its step. The feed is the machine's "Online": it must come
   * back by itself, not wait for a request that happens to open a new session. Default: 1 s doubling to 15 s. An empty
   * list never redials by itself.
   */
  readonly feedRedialMs?: readonly number[];
  /** How long (ms) a feed dial may take to open before it is given up and dialled again. Default: the link class's deadline. */
  readonly feedOpenDeadlineMs?: number;
  /**
   * How long (ms) each bootstrap read (the plugin list, then the health read) may wait for its answer. A carrier that is
   * healthy but never answers one would otherwise leave every call and socket waiting on the list for ever. On timeout the
   * plugin list is told as unreadable (and asked again by the same re-read plan as any failed read) and the health read as
   * absent. Default: the link class's deadline (10 s clean, 30 s A, 60 s B).
   */
  readonly bootstrapDeadlineMs?: number;
  /**
   * The daemon this client reaches and Access's passkey handler (`passkey/passkey.ts`): a refusal for want of an
   * unlock or a step-up is shown to it, and the call is sent again ONCE when the person confirmed. Absent, nothing can
   * ask and every refusal is returned as it came.
   */
  readonly passkey?: { readonly daemon: PairedDaemon; readonly handler: PasskeyHandler };
  /**
   * The identity (the fingerprint the pairing pinned) of the daemon this client reaches. What the health answer said about
   * its test-instance kind is kept ONLY for that identity: {@link DaemonClient.testInstanceFor} says nothing for another,
   * so a different daemon never inherits a machine's warning. Absent, the client claims no identity and answers for any.
   */
  readonly identity?: string;
  /**
   * The plugin list this device remembered from the last LIVE read of this machine (`shell/shape-memory.ts`). It is only
   * what to DRAW until the live read answers: no route, tool, subscription or socket is admitted on it, and the live
   * answer replaces it whatever it says. Absent (or unusable by this build), the client starts unread as it always did.
   */
  readonly remembered?: Extract<Inventory, { kind: 'read' }>;
  /** Told every LIVE plugin list, whatever it says, so the device can remember a good one and forget a bad one. */
  readonly onRead?: (inventory: Inventory) => void;
  /** Told what the daemon calls its machine, every time the plugin list is read: a rename reaches this device by it. */
  readonly learnName?: (name: string) => void;
  /**
   * This daemon's sealed device store (`storage/held-store.ts`), given to every package's client with the routes that may
   * be held in it (`held-routes.ts`). Absent, every held read lives in memory for the page alone.
   */
  readonly heldStore?: HeldStore;
  /** The clock a background read's step-up backoff runs on ({@link StepUpBackoff}); the wall clock when absent. */
  readonly now?: () => number;
  /**
   * Whether a person is PRESSING something on this page right now: the browser's own transient user activation
   * (`navigator.userActivation.isActive`, a few seconds after a click or a key) when absent; the shell narrows it to "and
   * the page did not just change" (`ShellRuntime`). A read sent while it holds is the person's own — a Retry, the
   * machine they chose — and asks for its passkey at once like a press; a read sent without it — a page opening, a
   * poll, an effect re-run by a re-render — never opens the prompt (A555 r7).
   */
  readonly personActing?: () => boolean;
  /** The class of this device's link, which sets the bootstrap deadline when none is given. The device's own (`currentLinkClass`) when absent. */
  readonly linkClass?: () => LinkClass;
  /** The draw behind the re-read's jitter ({@link fullJitter}), in [0, 1). `Math.random` when absent. */
  readonly random?: () => number;
}

/** The browser's transient user activation; `false` where there is none to read (a test, a worker). */
export const browserActivation = (): boolean =>
  (globalThis.navigator as { readonly userActivation?: { readonly isActive?: boolean } } | undefined)?.userActivation
    ?.isActive === true;

/**
 * Who a package client's calls are on behalf of, for the passkey (S2): `ordinary` asks as the request's method says
 * (a read waits for its machine to be on screen, and asks for a step-up only while a person is acting; a press asks at
 * once); `background` makes EVERY call a background read, whatever its method, so a background view never raises a
 * step-up prompt.
 */
export type ClientOrigin = 'ordinary' | 'background';

/** The shell's widening of the leaf's `PluginClient`: the same guard over sockets. */
export interface ShellPluginClient extends PluginClient {
  socket(
    key: string,
    params: Readonly<Record<string, string>>,
    listeners: SocketListeners,
    query?: Readonly<Record<string, string>>,
  ): TransportSocket;
}

interface Subscription {
  readonly def: EventDef;
  readonly listeners: Set<(payload: unknown) => void>;
}

interface OpenSocket {
  /** The caller and the owner: both must stay allowed. */
  readonly ids: readonly string[];
  readonly socket: TransportSocket;
  readonly listeners: SocketListeners;
}

/** `/v1/board/:id` + `{ id: 'F 1' }` → `/v1/board/F%201`. A missing parameter, `.`, `..` or one holding a `/` is refused. */
export function fillPath(template: string, params: Readonly<Record<string, string>> = {}): string {
  return template.replace(/:([A-Za-z][A-Za-z0-9_]*)/gu, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new TypeError(`route ${template} needs the parameter "${name}"`);
    if (value === '.' || value === '..' || value.includes('/'))
      throw new TypeError(`route ${template}: the parameter "${name}" cannot be "." or ".." or hold a "/"`);
    return encodeURIComponent(value);
  });
}

function deviceRefused(): DaemonCallError {
  return new DaemonCallError(0, DEVICE_REFUSED_CODE, DEVICE_NOT_ACCEPTED_SENTENCE);
}

function paused(owner: string, standing: Standing): DaemonCallError {
  const reason = standing.state === 'blocked' ? standing.reason : 'allowed';
  return new DaemonCallError(0, KERNEL_REFUSALS.pluginPaused.code, `${owner} is paused on this daemon (${reason}).`);
}

function stopped(): DaemonCallError {
  return new DaemonCallError(0, KERNEL_REFUSALS.pluginPaused.code, 'This connection was closed.');
}

function refusal(answer: TransportAnswer): DaemonCallError {
  const body = typeof answer.body === 'object' && answer.body !== null ? (answer.body as Record<string, unknown>) : {};
  const code = typeof body.code === 'string' ? body.code : `http_${answer.status}`;
  const message = typeof body.error === 'string' ? body.error : `The daemon answered ${answer.status}.`;
  return new DaemonCallError(answer.status, code, message, answer.body);
}

/** 1 s doubling to 30 s: a read that failed is asked again until it answers. */
const DEFAULT_REREAD_AFTER_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/** How long a list that fails on the way stays "loading" (`openingGraceMs`). */
const OPENING_GRACE_MS = 10_000;

/** The waits between those quick asks: at once, then up to one in 2 s, so a daemon that is off is not hammered. */
const OPENING_ASK_MS: readonly number[] = [0, 250, 500, 1_000, 2_000];

/**
 * 1 s doubling to 15 s: a feed that closed or never opened is dialled again until it opens. The cap is what a machine
 * that is truly down costs (one dial per ~8 s on average, full jitter); a link that came back is not waited for, because
 * the browser's own `online` signal asks at once (`retryNow`).
 */
const DEFAULT_FEED_REDIAL_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

/** A link signal replaces a dial in flight only when that dial is at least this old. */
const FEED_SIGNAL_SPACING_MS = 1_000;

/** The shortest and the longest {@link DaemonClient.firstAnswers} waits; between them, four times what the inventory took. */
const FIRST_ANSWERS_FLOOR_MS = 500;
const FIRST_ANSWERS_CAP_MS = 15_000;

/** A stream that may not be dialled now, told so after its handle was given back, as every other end of a stream is. */
function deniedSocket(listeners: SocketListeners): TransportSocket {
  const told = setTimeout(
    () => listeners.onClose('This machine wants its unlock first.', RELAY_CLOSE_CODES.rendezvousBusy),
    0,
  );
  return { send: () => {}, close: () => clearTimeout(told) };
}

/** `work`, or a rejection once `ms` has passed without it: the bootstrap reads never wait for ever. */
async function within<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      // Named, so that a machine that hangs is an absence like one that is gone (`isCarrierGone`), never a missing key.
      reject(new MachineDeadlineError(ms, `the daemon did not answer within ${Math.round(ms / 1000)} s`));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

export class DaemonClient {
  readonly #transport: DaemonTransport;
  readonly #surfaces: readonly SurfaceEntry[];
  readonly #passkey: DaemonClientOptions['passkey'];
  readonly #learnName: DaemonClientOptions['learnName'];
  /** Which package declares each route and socket key, across every compiled manifest. */
  readonly #routeOwner = new Map<string, string>();
  readonly #places = new RoutePlaces();
  readonly #socketOwner = new Map<string, string>();
  readonly #subscriptions = new Map<string, Subscription>();
  readonly #sockets = new Set<OpenSocket>();
  readonly #changeListeners = new Set<() => void>();
  readonly #versionListeners = new Set<() => void>();
  /** Every request sent and not answered yet. */
  readonly #underway = new Set<Promise<unknown>>();
  /** How long the last inventory read took, its dial included: what this link needs for one answer. */
  #inventoryTookMs = 0;
  readonly #awayListeners = new Set<() => void>();
  #inventory: Inventory | undefined;
  /** The inventory above is the one this device REMEMBERED, to draw from; no call is admitted until a live read replaces it. */
  #provisional = false;
  /** The relay refused this page while only that list is there: it stays drawn, reads go on waiting, a write gets its answer ({@link #told}). */
  #turnedAway = false;
  /** Nobody answers while only that list is there: it stays drawn, and a write nobody pressed for is told "not sent" without a dial. */
  #away = false;
  readonly #onRead: DaemonClientOptions['onRead'];
  readonly #heldStore: HeldStore | undefined;
  readonly #kept: ReadonlySet<string>;
  #standings: ReadonlyMap<string, Standing>;
  #daemonVersion: string | undefined;
  #daemonBuild: number | undefined;
  #daemonTryInstance: number | undefined;
  #daemonTestInstance: TestInstanceKind | undefined;
  readonly #identity: string | undefined;
  /** Which read is the latest, so a health answer that arrives after a newer read began is dropped. */
  #readCount = 0;
  #ready: Promise<void>;
  #settle: () => void = () => {};
  #reading: Promise<void> | undefined;
  /**
   * Set by a reconnect: no socket opens until a read numbered ABOVE this one has answered (a read already in flight was
   * sent before the reconnect and may describe the daemon that was there). Calls are not held by it.
   */
  #socketsAfterRead: number | undefined;
  /** A reconnect arrived while a read was in flight: one more read follows it. */
  #rereadAfterRead = false;
  #stopEvents: (() => void) | undefined;
  #feedLive = false;
  readonly #liveListeners = new Set<(live: boolean) => void>();
  #stopReconnect: (() => void) | undefined;
  #stopped = false;
  /** Bumped by every passkey confirm the shell hears of (S1, R3 m2). */
  #generation = 0;
  readonly #authorityListeners = new Set<(signal: AuthoritySignal) => void>();
  readonly #refusedListeners = new Set<(why: RefusedWhy) => void>();
  #refused = false;
  readonly #rereadAfterMs: readonly number[];
  readonly #feedRedialMs: readonly number[];
  readonly #feedOpenDeadlineMs: number | undefined;
  /** Feed dials that failed in a row (a close, or no open in time); reset when the feed opens. */
  #feedFailures = 0;
  /** Which dial is current: a stream this client cancelled can still report its close, and must not touch the dial that replaced it. */
  #feedDial = 0;
  /** The list has just answered, and who waited for it dials first ({@link #told}). */
  #feedWaits = false;
  /** When the feed was last dialled (`options.now`): a burst of link signals is one redial, not one per signal. */
  #feedDialledAt = Number.NEGATIVE_INFINITY;
  readonly #clock: () => number;
  /** The pending redial, and the deadline of the dial in flight. */
  #feedTimer: ReturnType<typeof setTimeout> | undefined;
  #feedDeadline: ReturnType<typeof setTimeout> | undefined;
  readonly #bootstrapDeadlineMs: number | undefined;
  readonly #linkClass: () => LinkClass;
  readonly #random: () => number;
  /** Sockets handed out before the live list answered: each is told once if this client stops first. */
  readonly #waitingSockets = new Set<() => void>();
  /** Failed reads in a row, and the pending re-read's timer; both reset by an answered read. */
  #failedReads = 0;
  #rereadTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #openingGraceMs: number;
  /** The asks since the first one with no answer yet: how many failed on the way, what the last one failed with, and the end of the grace. */
  #opening:
    | { readonly timer: ReturnType<typeof setTimeout>; failures: number; failed?: Inventory; absent?: boolean }
    | undefined;
  /** The read in flight was started by a recovery signal (`retryNow`): a further signal is the same news. */
  #recovering = false;
  /** A recovery signal that arrived while another read was in flight: asked once when that read settles. */
  #latched = false;
  /** This backoff step has had its one immediate retry. Cleared when a read that was not a retry fails (a new step). */
  #earlyUsed = false;
  /** Background reads refused for a step-up, answered with that refusal for a while rather than sent again. */
  readonly #backoff: StepUpBackoff;
  /** The daemon's machine-wide unlock refusal; other passive routes wait on it without sending. */
  #lockedAnswer: TransportAnswer | undefined;
  readonly #personActing: () => boolean;
  /** The passkey a read nobody caused was last refused for, until a confirm: what the shell offers a press for. */
  #unasked: PasskeyNeed | undefined;
  readonly #unaskedListeners = new Set<() => void>();
  /**
   * The ADDED plugins whose client half this app is running for this daemon (set by the plugin loader from the verified
   * list), and who listens to each one's raw events. An added plugin is in no compiled manifest, so its standing here is
   * "the daemon's signed list says it runs", never the contract-hash inventory's.
   */
  readonly #fetched = new Set<string>();
  readonly #rawListeners = new Map<string, Set<(event: string, payload: unknown) => void>>();

  constructor(options: DaemonClientOptions) {
    this.#backoff = new StepUpBackoff(options.now);
    this.#personActing = options.personActing ?? browserActivation;
    this.#identity = options.identity;
    this.#transport = options.transport;
    this.#surfaces = options.surfaces;
    this.#rereadAfterMs = options.rereadAfterMs ?? DEFAULT_REREAD_AFTER_MS;
    this.#openingGraceMs = options.openingGraceMs ?? OPENING_GRACE_MS;
    this.#bootstrapDeadlineMs = options.bootstrapDeadlineMs;
    this.#feedRedialMs = options.feedRedialMs ?? DEFAULT_FEED_REDIAL_MS;
    this.#feedOpenDeadlineMs = options.feedOpenDeadlineMs;
    this.#clock = options.now ?? Date.now;
    this.#linkClass = options.linkClass ?? currentLinkClass;
    this.#random = options.random ?? Math.random;
    this.#passkey = options.passkey;
    this.#learnName = options.learnName;
    this.#onRead = options.onRead;
    this.#heldStore = options.heldStore;
    this.#kept = keptRoutes(options.surfaces);
    for (const entry of options.surfaces) {
      for (const route of entry.manifest.actions?.routes ?? []) this.#routeOwner.set(route.key, entry.id);
      for (const socket of entry.manifest.actions?.sockets ?? []) this.#socketOwner.set(socket.key, entry.id);
    }
    this.#standings = standings(undefined, this.#surfaces);
    // A remembered list that this build can still use whole (no contract moved, nothing needs an update) is drawn from at
    // once; anything else is not used (it would flash "needs an update" and then go).
    const remembered = options.remembered;
    if (remembered !== undefined) {
      const drawn = standings(remembered, this.#surfaces);
      const usable = [...drawn.values()].every(
        s => s.state === 'allowed' || s.reason === 'off' || s.reason === 'missing',
      );
      if (usable) {
        this.#inventory = remembered;
        this.#standings = drawn;
        this.#provisional = true;
      }
    }
    this.#ready = this.#pending();
  }

  /** The bootstrap read; resolves once the inventory answered (whatever it said). */
  start(): Promise<void> {
    this.#stopReconnect ??= this.#transport.onReconnect(() => void this.#reread(true));
    this.#subscribeInternal(PluginsChanged, () => void this.refresh());
    return this.refresh();
  }

  stop(): void {
    this.#stopped = true;
    // Whatever waits for the inventory (an admission, a deferred socket) is woken to find the client stopped.
    this.#settle();
    // A socket still waiting for the live list is told once that it will never open.
    for (const abandon of [...this.#waitingSockets]) abandon();
    this.#waitingSockets.clear();
    this.#stopEvents?.();
    this.#stopEvents = undefined;
    this.#clearFeedTimers();
    this.#setFeedLive(false);
    this.#stopReconnect?.();
    if (this.#rereadTimer !== undefined) clearTimeout(this.#rereadTimer);
    this.#rereadTimer = undefined;
    this.#endOpening();
    for (const open of this.#sockets) open.socket.close();
    this.#sockets.clear();
  }

  /** Re-reads the inventory. Calls made meanwhile wait; nothing else is sent until it answers. */
  refresh(): Promise<void> {
    return this.#reread(false);
  }

  /**
   * The re-read. A plain reconnect to the SAME daemon keeps the held LIVE list admitting while the new one is read (the
   * daemon still decides every call, and a standing the answer narrows closes what it covered); the list is dropped, and
   * calls wait for the new answer, when it is known stale (`kernel.plugins-changed`), was not a readable list, or this
   * client was refused (`4403`) or found the daemon replaced.
   */
  #reread(reconnect: boolean): Promise<void> {
    if (this.#reading !== undefined) {
      if (reconnect) {
        this.#holdSockets();
        this.#rereadAfterRead = true;
      }
      return this.#reading;
    }
    const keep = reconnect && !this.#refused && this.#inventory?.kind === 'read' && !this.#provisional;
    if (this.#inventory !== undefined && !this.#provisional && !keep) {
      this.#inventory = undefined;
      this.#standings = standings(undefined, this.#surfaces);
      // Sockets that already wait go on waiting on the same promise: a new one would leave them unanswered for ever.
      if (this.#socketsAfterRead === undefined) this.#ready = this.#pending();
    }
    if (reconnect) this.#holdSockets();
    return this.#startRead(false);
  }

  /** Sockets wait for a read sent after now. Only a SETTLED wait is replaced, so nobody already waiting is orphaned. */
  #holdSockets(): void {
    if (this.#stopped) return;
    if (this.#socketsAfterRead === undefined && this.#inventory !== undefined && !this.#provisional)
      this.#ready = this.#pending();
    this.#socketsAfterRead = this.#readCount;
  }

  /** Starts the one read in flight. Whatever signal arrived while it ran is answered the moment it settles. */
  #startRead(recovery: boolean): Promise<void> {
    this.#recovering = recovery;
    this.#reading = this.#read().finally(() => {
      this.#reading = undefined;
      this.#recovering = false;
      if (this.#rereadAfterRead && !this.#stopped) {
        this.#rereadAfterRead = false;
        this.#latched = false;
        void this.#reread(true);
      } else if (this.#latched) {
        this.#latched = false;
        this.retryNow();
      }
    });
    return this.#reading;
  }

  /**
   * The device came back online or the feed reopened: asks again NOW if the last read of the plugin list failed, instead of waiting
   * out the rest of the backoff. Bounded, so a burst of signals cannot become a burst of requests:
   *
   * - at most ONE immediate retry per backoff step (`#earlyUsed`); a retry that fails waits out the same step's
   *   backoff again, and only a read the timer started moves to the next step;
   * - a signal while a read is in flight is not lost: ONE is latched and answered when that read settles, if the list is
   *   still failing. A signal while a retry is in flight is that retry's own news and is dropped;
   * - a read that answers clears the pending retry (`#planReread`) and the latch (the list was read).
   *
   * The same signal also dials the LIVE FEED now when it is not live ({@link #redialFeed}), and replaces a dial that may be
   * half-open on the old link; two signals within a second are one dial.
   *
   * A list whose last read was answered and a stopped or refused client are left alone.
   */
  retryNow(): void {
    if (this.#stopped || this.#refused) return;
    this.#redialFeed();
    if (this.#reading !== undefined) {
      if (!this.#recovering) this.#latched = true;
      return;
    }
    const failing = this.#inventory?.kind === 'unreadable' || this.#failedReads > 0;
    if (!failing || this.#earlyUsed || this.isFerretryFour) return;
    this.#earlyUsed = true;
    if (this.#rereadTimer !== undefined) clearTimeout(this.#rereadTimer);
    this.#rereadTimer = undefined;
    void this.#startRead(true);
  }

  get inventory(): Inventory | undefined {
    return this.#inventory;
  }

  /**
   * The daemon is Ferretry 4: it has no plugin list (`404 unknown_route`) and its health says version `4.x`. Asking
   * again never helps, so no re-read is planned for it.
   */
  get isFerretryFour(): boolean {
    return isFerretryFour(this.#inventory, this.#daemonVersion);
  }

  get daemonVersion(): string | undefined {
    return this.#daemonVersion;
  }

  /** The commit time the daemon says it was built from; `undefined` when it says none. */
  get daemonBuild(): number | undefined {
    return this.#daemonBuild;
  }

  /** The pull request the daemon says it is a TRY build for (`GET /v1/health`); `undefined` for every other daemon. */
  get daemonTryInstance(): number | undefined {
    return this.#daemonTryInstance;
  }

  /** Which kind of TEST instance the daemon says it is (`GET /v1/health`); `undefined` for every other daemon. */
  get daemonTestInstance(): TestInstanceKind | undefined {
    return this.#daemonTestInstance;
  }

  /** The test-instance kind this client learned for the daemon with this identity; nothing for any other identity. */
  testInstanceFor(identity: string): TestInstanceKind | undefined {
    return this.#identity === undefined || this.#identity === identity ? this.#daemonTestInstance : undefined;
  }

  /** The pull request this client learned for the daemon with this identity; nothing for any other identity. */
  tryInstanceFor(identity: string): number | undefined {
    return this.#identity === undefined || this.#identity === identity ? this.#daemonTryInstance : undefined;
  }

  standing(id: string): Standing {
    return this.#standings.get(id) ?? { state: 'blocked', reason: 'missing' };
  }

  /** The generation requests are sent under now; bumped by every confirm (S1). */
  get generation(): number {
    return this.#generation;
  }

  /** Whether the daemon's event feed is live right now (the view place's `online`). */
  get feedLive(): boolean {
    return this.#feedLive;
  }

  /** Fires on every change of {@link feedLive}. */
  onFeedLive(listener: (live: boolean) => void): () => void {
    this.#liveListeners.add(listener);
    return () => this.#liveListeners.delete(listener);
  }

  /**
   * The passkey this machine refused a read NOBODY CAUSED for (A555 r7), until a confirm: the unlock before a step-up.
   * No prompt opened for it, so the shell offers one press for it instead (`shell/passkey-bar.tsx`); a page is never
   * left with a refusal and no way to answer it.
   */
  unaskedNeed(): PasskeyNeed | undefined {
    return this.#unasked;
  }

  /** Fires when {@link unaskedNeed} changes. */
  onUnasked(listener: () => void): () => void {
    this.#unaskedListeners.add(listener);
    return () => this.#unaskedListeners.delete(listener);
  }

  /**
   * A stream refused for want of the unlock (Device Sync's): nobody pressed anything, so it is told to the shell like any read
   * nobody caused, and the shell's one Unlock line appears. The same word the stream's keeper waits on.
   */
  streamLocked(refusal: { readonly status: number; readonly body: unknown }): boolean {
    const need = this.#passkey?.handler.need(refusal, this.#passkey.daemon.daemon);
    if (need?.kind !== 'unlock') return false;
    this.#setUnasked(need);
    return true;
  }

  #setUnasked(need: PasskeyNeed | undefined): void {
    // The unlock comes first: while it is wanted nothing else can be read, so a step-up never replaces it.
    if (need !== undefined && this.#unasked?.kind === 'unlock') return;
    if (need === this.#unasked || (need?.kind === 'step-up' && this.#unasked?.kind === 'step-up')) return;
    this.#unasked = need;
    for (const listener of [...this.#unaskedListeners]) listener();
  }

  /** Fires on every {@link AuthoritySignal}: the grants cache's re-read triggers. */
  onAuthority(listener: (signal: AuthoritySignal) => void): () => void {
    this.#authorityListeners.add(listener);
    return () => this.#authorityListeners.delete(listener);
  }

  /**
   * A confirm the person gave for this machine OUTSIDE this client's own pause (the shell's explicit unlock, a
   * press's asked step-up): the generation moves on, and the grants are re-read.
   */
  noteConfirmed(): void {
    this.#backoff.clear();
    this.#lockedAnswer = undefined;
    this.#setUnasked(undefined);
    this.#generation += 1;
    this.#signal({ kind: 'confirmed' });
    // A locked machine refused its live feed until now: open it again, so the machine is live, not merely reachable.
    this.#ensureEvents();
  }

  /**
   * THE SHELL'S OWN GRANTS READ (S1, R3 m3), NEVER PAUSED. A method of this class only — `forPackage` hands no plugin
   * a way to it — so no plugin can send a request that skips the passkey's pause. It admits as Gate, caller and owner
   * both, so a paused plugin never hides it; a `401 unlock_required` comes back at once with the handler's reading of
   * it (the machine is `locked`), never held for a prompt. It lets nothing through: it only reads.
   */
  async readGrants(_options: { readonly noPause: true }): Promise<GrantsRead> {
    await this.#admit(GATE_PACKAGE, GATE_PACKAGE, `GET ${GRANTS_PATH}`);
    const generation = this.#generation;
    let answer: TransportAnswer | undefined;
    try {
      answer = await this.#transport.request({ method: 'GET', path: GRANTS_PATH });
    } catch {
      answer = undefined;
    }
    if (generation === this.#generation && answer !== undefined) {
      if (this.#need(answer)?.kind === 'unlock') this.#lockedAnswer = answer;
      else if (answer.status < 400 && (this.#lockedAnswer !== undefined || this.#unasked?.kind === 'unlock')) {
        this.#lockedAnswer = undefined;
        this.#backoff.clear();
        if (this.#unasked?.kind === 'unlock') this.#setUnasked(undefined);
        // The lock is over with no confirm told here (the first passkey after pairing), and nothing dials a feed the lock refused.
        this.#ensureEvents();
      }
    }
    return { generation, answer, need: answer === undefined ? undefined : this.#need(answer) };
  }

  /**
   * Fires ONCE, when a session ended with the device-refused close (`4403`) on this machine (S12). That close is a
   * cleartext word a relay can forge (`docs/relay-protocol.md`), so it is NOT proof the pairing is gone: the shell
   * stops dialling this machine for this page and says so, and deletes nothing. Only the person's own removal unpairs.
   */
  onRefused(listener: (why: RefusedWhy) => void): () => void {
    this.#refusedListeners.add(listener);
    return () => this.#refusedListeners.delete(listener);
  }

  /**
   * Fires when the health read lands a different version or build, which is after the plugin list in the usual case: it
   * is told apart from {@link onChange} because a version moving is no change of any package's standing, so nothing that
   * follows a standing (the grants re-read, held pages) should run for it.
   */
  onVersion(listener: () => void): () => void {
    this.#versionListeners.add(listener);
    return () => this.#versionListeners.delete(listener);
  }

  /** Nobody answers, and what is drawn is only what this device remembers: reads wait, so the page must say why nothing more comes. */
  get away(): boolean {
    return this.#away;
  }

  /** Fires when {@link away} becomes true or false without a live list: no standing moved, so it is not {@link onChange}. */
  onAway(listener: () => void): () => void {
    this.#awayListeners.add(listener);
    return () => this.#awayListeners.delete(listener);
  }

  /** Fires after every inventory change; the shell re-renders from {@link standing}. */
  onChange(listener: () => void): () => void {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }

  /**
   * WHICH ADDED PLUGINS RUN HERE: the ids the verified plugin list says are running and whose client half the app loaded.
   * Only these may send a request or hear an event through {@link fetchedPort}.
   */
  setFetched(ids: Iterable<string>): void {
    this.#fetched.clear();
    for (const id of ids) this.#fetched.add(id);
  }

  /**
   * Resolves once everything the page has asked by now is answered. One session answers in the order the answers are ready and
   * never sends two at once, so what is heavy and can wait (the signed plugin list) goes after what a person is looking at.
   * One slow answer holds it no longer than this link explains.
   */
  async firstAnswers(): Promise<void> {
    // The calls that waited for the inventory leave in this turn of the page, some after whoever heard of it first.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    const longest = Math.min(FIRST_ANSWERS_CAP_MS, Math.max(FIRST_ANSWERS_FLOOR_MS, 4 * this.#inventoryTookMs));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>(resolve => {
      timer = setTimeout(resolve, longest);
    });
    await Promise.race([Promise.allSettled([...this.#underway]), late]);
    clearTimeout(timer);
  }

  /** The body of `GET /v1/plugins/list` (the signed list), unparsed: the loader verifies it. Rejects on a refusal. */
  async readPluginList(signal?: AbortSignal): Promise<unknown> {
    const answer = await this.#sent({
      method: 'GET',
      path: '/v1/plugins/list',
      ...(signal === undefined ? {} : { signal }),
    });
    if (answer.status >= 400) throw refusal(answer);
    return answer.body;
  }

  /** One client half's bytes by its address on this daemon; `undefined` when it answered no. */
  async readClientHalf(url: string, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    const answer = await this.#sent({ method: 'GET', path: url, ...(signal === undefined ? {} : { signal }) });
    if (answer.status >= 400) return undefined;
    if (answer.body instanceof Uint8Array) return answer.body;
    return typeof answer.body === 'string' ? new TextEncoder().encode(answer.body) : undefined;
  }

  /**
   * THE ONE DOOR A WALLED FRAME'S GATE USES to this daemon (`loading/wall.ts`). A request is sent only for a plugin the
   * loader marked running here, only under that plugin's own `/v1/<id>/` prefix, and goes through the same unlock /
   * step-up path as any call: the person is asked as for any other act, and a read nobody caused never opens a prompt.
   */
  fetchedPort(): FetchedPluginPort {
    return {
      request: async (pluginId, request) => {
        const path = ownPath(pluginId, request.path);
        if (path === undefined || !isFetchedMethod(request.method) || !this.#fetched.has(pluginId))
          throw new DaemonCallError(0, KERNEL_REFUSALS.pluginPaused.code, `${pluginId} is not running on this daemon.`);
        request.signal?.throwIfAborted();
        while ((this.#inventory === undefined || this.#provisional) && !this.#stopped) {
          await untilAborted(this.#ready, request.signal, undefined);
          request.signal?.throwIfAborted();
        }
        if (this.#stopped) throw stopped();
        if (this.#refused) throw deviceRefused();
        const headers = allowedCallHeaders(request.headers);
        const sent = {
          method: request.method,
          path,
          ...(request.query === undefined ? {} : { query: request.query }),
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(headers === undefined ? {} : { headers }),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        };
        // A frame is sealed code the person did not write, and a hidden describe frame can send a write nobody caused.
        // A write counts as the person's own act ('explicit') only while a person is acting on the page; otherwise it
        // is a background request, and no passkey prompt opens for it — its step-up refusal is its answer.
        const acting = this.#personActing();
        const origin: PromptOrigin =
          requestOrigin(request.method) === 'background' || !acting ? 'background' : 'explicit';
        const unasked = !acting || (request.quiet === true && requestOrigin(request.method) === 'background');
        const answer = await this.#confirmed(
          origin,
          await this.#sent(sent),
          async () => await this.#sent(sent),
          request.signal,
          unasked,
          unasked,
        );
        return { status: answer.status, body: answer.body };
      },
      listen: (pluginId, listener) => {
        let listeners = this.#rawListeners.get(pluginId);
        if (listeners === undefined) {
          listeners = new Set();
          this.#rawListeners.set(pluginId, listeners);
        }
        listeners.add(listener);
        this.#ensureEvents();
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) this.#rawListeners.delete(pluginId);
        };
      },
    };
  }

  /**
   * The client one package's half talks through. Every call is guarded by the OWNER of the route it names. With
   * `origin: 'background'` every call it sends is a background read for the passkey ({@link ClientOrigin}).
   */
  forPackage(caller: string, options: { readonly origin?: ClientOrigin } = {}): ShellPluginClient {
    const background = options.origin === 'background';
    return {
      call: (route, init) => this.#call(caller, route, init, background),
      callWithStatus: (route, init) => this.#callWithStatus(caller, route, init, background),
      conditional: (route, params, init) => this.#conditional(caller, route, params, init, background),
      ...(this.#heldStore === undefined
        ? {}
        : {
            heldStore: guardedHeldStore(this.#heldStore, this.#kept),
            keeps: (route: string) => this.#kept.has(route),
          }),
      subscribe: (event, listener) => this.#subscribe(caller, event, listener),
      socket: (key, params, listeners, query) =>
        this.#socket(caller, key, params, background ? { ...listeners, confirm: undefined } : listeners, query),
      feed: {
        isLive: () => this.#feedLive,
        subscribeLive: listener => {
          this.#liveListeners.add(listener);
          return () => this.#liveListeners.delete(listener);
        },
      },
    };
  }

  #setFeedLive(live: boolean): void {
    if (this.#feedLive === live) return;
    this.#feedLive = live;
    if (live) this.retryNow(); // the feed is back: an unreadable list need not wait out its backoff
    for (const listener of [...this.#liveListeners]) listener(live);
  }

  // ─── internals ──────────────────────────────────────────────────────────────────────────────────────────────────

  #pending(): Promise<void> {
    return new Promise<void>(resolve => {
      this.#settle = resolve;
    });
  }

  #bootstrapDeadline(): number {
    return this.#bootstrapDeadlineMs ?? LINK_BUDGETS[this.#linkClass()].deadlineMs;
  }

  /**
   * The health read, started beside the plugin list: what it learns lands when it answers and never gates a call.
   *
   * Only a VALID answer changes what the client knows. A read that failed on the way (a 503, a dropped carrier, a
   * deadline) or answered something this client cannot read says nothing about the daemon's mode, so the last known
   * version, build and test-instance kind stay: a known test machine never loses its warning to a hiccup. A daemon that
   * answers validly without a field does say it has none (an ordinary daemon), and a replaced daemon is a new client.
   */
  async #readHealth(read: number): Promise<void> {
    let answer: z.infer<typeof HealthEnvelopeSchema> | undefined;
    try {
      const health = await within(
        signal => this.#transport.request({ method: 'GET', path: parseRouteKey(HEALTH_ROUTE).path, signal }),
        this.#bootstrapDeadline(),
      );
      const parsed = HealthEnvelopeSchema.safeParse(health.body);
      if (parsed.success) answer = parsed.data;
    } catch {
      // no answer: what was known stays, and the sentence for which side is newer is said only when it was
    }
    // A later read owns the answer; an earlier one that arrives late never replaces it.
    if (this.#stopped || read !== this.#readCount || answer === undefined) return;
    if (
      answer.version === this.#daemonVersion &&
      answer.build === this.#daemonBuild &&
      answer.tryInstance === this.#daemonTryInstance &&
      answer.testInstance === this.#daemonTestInstance
    )
      return;
    this.#daemonVersion = answer.version;
    this.#daemonBuild = answer.build;
    this.#daemonTryInstance = answer.tryInstance;
    this.#daemonTestInstance = answer.testInstance;
    // The version can land after the list did: a re-read already planned for a Ferretry 4 daemon is cancelled.
    if (isFerretryFour(this.#inventory, answer.version) && this.#rereadTimer !== undefined) {
      clearTimeout(this.#rereadTimer);
      this.#rereadTimer = undefined;
    }
    for (const listener of [...this.#versionListeners]) listener();
  }

  async #read(): Promise<void> {
    const read = ++this.#readCount;
    const began = this.#clock();
    this.#beginOpening();
    const listing = within(
      signal => this.#transport.request({ method: 'GET', path: parseRouteKey(INVENTORY_ROUTE).path, signal }),
      this.#bootstrapDeadline(),
    );
    // Beside the plugin list, not after it: no call waits for it (`#admit` never reads it).
    void this.#readHealth(read);
    let inventory: Inventory;
    let unanswered: boolean;
    let absent: boolean;
    try {
      const answer = await listing;
      this.#inventoryTookMs = this.#clock() - began;
      inventory = inventoryFromAnswer(answer);
      // A daemon that is starting, or stopping: it says nothing about its plugins yet.
      unanswered = answer.status >= 500;
      absent = unanswered;
    } catch (error) {
      if (isDeviceRefusal(error)) this.#refuse();
      else if (isDaemonReplaced(error)) this.#refuse(REPLACED);
      inventory = unreadableBecause(error);
      // Nobody there. A device with no key for the machine, or no way to dial at all, is no absence: waiting does not cure it.
      absent = isCarrierGone(error);
      if (this.#stillOpening(inventory, absent)) return;
      unanswered = !this.#refused && !isVersionUnsupported(error);
    }
    this.#told(inventory, read, unanswered, absent);
  }

  /**
   * The grace of an ask nothing worse than "loading" is on the screen for. At its end the last failure is told, even while
   * an ask still waits for its answer (one that comes later replaces it like any re-read); with none yet, that ask tells its own.
   */
  #beginOpening(): void {
    if (this.#opening !== undefined || this.#inventory?.kind === 'unreadable') return;
    // A live list is on the screen and its re-read has already failed once: nothing is opening, so the slow pace goes on.
    if (this.#inventory?.kind === 'read' && this.#failedReads > 0) return;
    if (this.#stopped || this.#openingGraceMs <= 0 || this.#rereadAfterMs.length === 0) return;
    const timer = setTimeout(() => {
      const { failed, absent = false } = this.#opening ?? {};
      this.#endOpening();
      if (failed !== undefined) this.#told(failed, this.#readCount, true, absent);
    }, this.#openingGraceMs);
    this.#opening = { timer, failures: 0 };
  }

  /**
   * Whether a read that failed on the way is no verdict yet: then nothing is told, and the list is asked again at once.
   * The session closing as the page opens (a reload, a tab opened again) is the ordinary case; the next ask gets a
   * session of its own.
   */
  #stillOpening(failed: Inventory, absent: boolean): boolean {
    const opening = this.#opening;
    if (opening === undefined || this.#stopped || this.#refused) return false;
    if (failed.kind === 'unreadable' && failed.versionUnsupported === true) return false;
    this.#rereadIn(OPENING_ASK_MS[Math.min(opening.failures, OPENING_ASK_MS.length - 1)] as number);
    opening.failures += 1;
    opening.failed = failed;
    opening.absent = absent;
    return true;
  }

  #endOpening(): void {
    if (this.#opening !== undefined) clearTimeout(this.#opening.timer);
    this.#opening = undefined;
  }

  /**
   * What the client knows of the daemon's plugins from now on, and everyone who waits for it hears it.
   *
   * A LIVE LIST OUTLIVES A RE-READ NOBODY ANSWERED (`unanswered`). A machine that goes away just after a new session was
   * opened to it leaves a reconnect's re-read without an answer for as long as it is away: that is an absence like any
   * other, and the page keeps what it draws. The list is asked again until something answers, and sockets wait for that
   * answer as they do during any re-read ({@link #holdSockets}).
   */
  #told(inventory: Inventory, read: number, unanswered: boolean, absent: boolean): void {
    this.#endOpening();
    if (this.#stopped) return;
    // The relay refused this page for one of its counts: that says nothing about the machine, so the remembered list stays
    // drawn, and the rows with it. Reads and sockets go on waiting for the live list: one that failed now would show its error
    // for good, since nothing asks it again. A write that waits is woken, to be sent and get the refusal as its answer.
    const refused = this.#turnedAway || (inventory.kind === 'unreadable' && inventory.relayRefused === true);
    // A machine nobody can reach says nothing about its plugins either: the same holds, or a page opened while it is off would
    // lose what the device kept of it.
    if (this.#provisional && unanswered && (refused || absent)) {
      const wasWoken = this.#turnedAway || this.#away;
      const wasAway = this.#away;
      this.#turnedAway = refused;
      this.#away = !refused;
      if (!wasWoken) {
        this.#settle();
        this.#ready = this.#pending();
      }
      if (this.#away !== wasAway) for (const listener of [...this.#awayListeners]) listener();
      this.#planReread(inventory);
      return;
    }
    if (unanswered && this.#inventory?.kind === 'read' && !this.#provisional) {
      this.#planReread(inventory);
      return;
    }
    this.#provisional = false;
    this.#turnedAway = false;
    this.#away = false;
    this.#inventory = inventory;
    if (this.#socketsAfterRead !== undefined && read > this.#socketsAfterRead) this.#socketsAfterRead = undefined;
    try {
      this.#onRead?.(inventory);
    } catch {
      // what a device remembers is a convenience; its failure never costs the read
    }
    if (inventory.kind === 'read' && inventory.daemonName !== undefined) this.#learnName?.(inventory.daemonName);
    this.#standings = standings(inventory, this.#surfaces);
    this.#closeBlockedSockets();
    // THE ROWS BEFORE THE NEWS. Whoever waits for this list goes first, a chat's rows among them, and the feed right after: on
    // a slow link one connection opens at a time, and the message a person came back for is not to stand behind the news.
    // `#ready` can only resolve (`#pending`), and the next line resolves it.
    this.#feedWaits = true;
    void this.#ready.then(() => {
      this.#feedWaits = false;
      this.#ensureEvents();
    });
    this.#settle();
    // A read sent before the reconnect answered: sockets still wait, now for the read that follows it.
    if (this.#socketsAfterRead !== undefined) this.#ready = this.#pending();
    for (const listener of this.#changeListeners) listener();
    this.#planReread(inventory);
  }

  /**
   * An unreadable plugin list is asked again, after a growing wait, until it answers: a read that failed on the way
   * (a carrier that dropped, a daemon still starting) is not a verdict, and reloading the app would only repeat it. A
   * device the daemon refused is not asked again (pairing is the repair), and a protocol mismatch IS an answer.
   */
  #planReread(inventory: Inventory): void {
    if (this.#rereadTimer !== undefined) clearTimeout(this.#rereadTimer);
    this.#rereadTimer = undefined;
    if (inventory.kind !== 'unreadable') {
      this.#failedReads = 0;
      this.#earlyUsed = false;
      this.#latched = false;
      return;
    }
    const waits = this.#rereadAfterMs;
    if (this.#stopped || this.#refused || waits.length === 0) return;
    if (isFerretryFour(inventory, this.#daemonVersion)) return;
    // An immediate retry that failed does not move to the next step: it waits this step's backoff again.
    const step = this.#recovering ? Math.max(this.#failedReads - 1, 0) : this.#failedReads;
    const wait = fullJitter(waits[Math.min(step, waits.length - 1)] as number, this.#random);
    if (!this.#recovering) {
      this.#failedReads += 1;
      this.#earlyUsed = false;
    }
    this.#rereadIn(wait);
  }

  #rereadIn(wait: number): void {
    if (this.#rereadTimer !== undefined) clearTimeout(this.#rereadTimer);
    this.#rereadTimer = setTimeout(() => {
      this.#rereadTimer = undefined;
      if (this.#reading !== undefined || this.#stopped) return;
      void this.#startRead(false);
    }, wait);
  }

  /** Blocked only because the two sides are different builds: the plugin is there and on. */
  #otherBuild(id: string): boolean {
    const standing = this.standing(id);
    return standing.state === 'blocked' && (standing.reason === 'different' || standing.reason === 'core');
  }

  #allowed(id: string): boolean {
    return this.standing(id).state === 'allowed';
  }

  /**
   * Waits for the inventory, then checks the caller and the owner. Throws `plugin_paused` without sending. A plugin's own
   * call that INTRODUCES a carrier never waits: the inventory may be waiting for the carrier it opens. A call `atOnce` does not
   * wait for a relay that turned the page away, or for a machine that is away: it is sent, and meets that answer.
   *
   * THE SCREEN BEFORE THE REST. Everything that waited for the list leaves in one turn, and one session answers in the order it
   * was asked. The screen mounts after the background views, so its own read stood behind all of theirs, and on a slow link each
   * of them can hold it up. A background read that waited steps back until the others have been sent; it is checked after that.
   * A background WRITE keeps its place: a press that came after a kept message must not reach the machine before it.
   */
  async #admit(
    caller: string,
    owner: string,
    route: string,
    introduces = false,
    atOnce = false,
    stepsBack = false,
  ): Promise<void> {
    const listed = (): boolean => this.#inventory !== undefined && !this.#provisional;
    // A list that could not be read says nothing either: its next read may need the same carrier.
    const early = introduces && caller === owner && (!listed() || saidNothing(this.#inventory));
    while (!early && !listed() && !this.#stopped && !(atOnce && (this.#turnedAway || this.#away))) {
      await this.#ready;
      // One step is enough: the others woke with this one and are one step from being sent. No timer: it is the same turn of the page.
      if (stepsBack) await Promise.resolve();
    }
    // A stopped client admits nothing, whatever it remembers: a kept reference never reads from the cache alone.
    if (this.#stopped) throw stopped();
    // A machine that refused this device, or is not the one paired, is not asked again, whatever list was held.
    if (this.#refused) throw deviceRefused();
    if (early) return;
    for (const id of new Set([caller, owner]))
      if (!this.#allowed(id) && !(FROZEN_ROUTES.has(route) && this.#otherBuild(id)))
        throw paused(id, this.standing(id));
  }

  async #call<Answer>(
    caller: string,
    route: string,
    init: Parameters<PluginClient['call']>[1] = {},
    background = false,
  ): Promise<Answer> {
    // Only the allow-listed headers cross (`allowedCallHeaders`); any other key a half passes is dropped.
    return (await this.#callWithStatus<Answer>(caller, route, init, background)).body;
  }

  /** {@link #call}, keeping the status the daemon answered with (a `202` held for the owner is not a `200`). */
  async #callWithStatus<Answer>(
    caller: string,
    route: string,
    init: Parameters<PluginClient['call']>[1] = {},
    background = false,
  ): Promise<{ readonly status: number; readonly body: Answer }> {
    const answer = await this.#answered(caller, route, init, allowedCallHeaders(init.headers), background);
    if (answer.status >= 400) throw refusal(answer);
    return { status: answer.status, body: answer.body as Answer };
  }

  /**
   * A CONDITIONAL GET (`PluginClient.conditional`): the same guarded, passkey-confirmed round trip as a call, with the
   * held tag in `If-None-Match`. A `304` is told as one (it has no body of its own: the caller holds it); a `200` carries
   * the tag the daemon named it by, when it named one. The tag is the shell's to send, so it is never a half's header.
   */
  async #conditional(
    caller: string,
    route: string,
    params: Readonly<Record<string, string>>,
    init: PluginConditionalInit = {},
    background = false,
  ): Promise<PluginConditionalAnswer> {
    const allowed = allowedCallHeaders(init.headers);
    const headers = init.ifNoneMatch === undefined ? allowed : { ...allowed, 'if-none-match': init.ifNoneMatch };
    const answer = await this.#answered(
      caller,
      route,
      {
        params,
        ...(init.query === undefined ? {} : { query: init.query }),
        ...(init.quiet === undefined ? {} : { quiet: init.quiet }),
        ...(init.signal === undefined ? {} : { signal: init.signal }),
      },
      headers,
      background,
    );
    if (answer.status >= 400) throw refusal(answer);
    const etag = Object.entries(answer.headers).find(([name]) => name.toLowerCase() === 'etag')?.[1];
    if (answer.status === 304) return etag === undefined ? { status: 304 } : { status: 304, etag };
    return etag === undefined ? { status: 200, body: answer.body } : { status: 200, etag, body: answer.body };
  }

  /** One guarded round trip: admitted by the caller and the route's owner, sent, and confirmed once if a passkey is wanted. */
  async #answered(
    caller: string,
    route: string,
    init: Parameters<PluginClient['call']>[1] = {},
    headers: Record<string, string> | undefined,
    background = false,
  ): Promise<TransportAnswer> {
    const owner = this.#routeOwner.get(route);
    if (owner === undefined) throw new TypeError(`${caller} called ${route}, which no compiled manifest declares`);
    const { method, path } = parseRouteKey(route);
    // Every write, a background one too: its sender knows that it failed and tries again (the chat's outbox), and one that hung
    // could not be taken back. And a read a person pressed for.
    const atOnce = requestOrigin(method) !== 'background' || (!background && init.quiet === false);
    const ahead =
      route === EARLY_ROUTE && !this.#earlyOver && this.#provisional && this.#inventory !== undefined && !this.#stopped && !this.#refused
        ? this.#transport.request({
            method,
            path: fillPath(path, init.params),
            ...(init.query === undefined ? {} : { query: init.query }),
            ...(headers === undefined ? {} : { headers }),
            ...(init.signal === undefined ? {} : { signal: init.signal }),
          })
        : undefined;
    if (ahead !== undefined) {
      this.#earlyOver = true;
      performance.mark('fy-early-asked');
      void ahead.then(() => performance.mark('fy-early-answered'), () => undefined);
    }
    await this.#admit(caller, owner, route, init.introduces, atOnce, background && !atOnce);
    let first = ahead;
    // The outbox tries again by its own clock, up to once a second: a dial each time would spend the relay's count for this page.
    if (atOnce && background && this.#away)
      throw new DaemonCallError(0, CARRIER_OUTAGE_CODE, CARRIER_OUTAGE_SENTENCE, undefined, true, undefined, 'unsent');
    const request = {
      method,
      path: fillPath(path, init.params),
      ...(init.query === undefined ? {} : { query: init.query }),
      ...(init.body === undefined ? {} : { body: init.body }),
      ...(headers === undefined ? {} : { headers }),
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    };
    // A resend is the same request, its request id included: the daemon sees one act asked twice, never two acts.
    // A read a person PRESSED for — sent with `quiet: false` (a Retry, the unlock press after a cancelled prompt) — is
    // theirs: it asks at once and clears the machine's "cancel stays cancelled", like any press. TRANSIENT ACTIVATION
    // ALONE NEVER MAKES A READ A PRESS: the Cancel click itself grants a few seconds of it, and a poll tick inside them
    // would clear the cancel and open the prompt again, and a poll of a machine that is off screen would open its prompt
    // while the person clicks elsewhere. Only a caller that knows it was pressed says so, with `quiet: false`.
    const read = requestOrigin(method) === 'background';
    const pressed = !background && read && init.quiet === false;
    const origin: PromptOrigin = background ? 'background' : pressed ? 'explicit' : requestOrigin(method);
    // A read sent while a person is acting on the page (not quiet, not just after a navigation) may SHOW the prompt as
    // a background read does: for the machine on screen only, never over a cancel (the gate refuses it at once while
    // that machine is dismissed) and never for a machine that is off screen (it waits, `StepUpGate.require`).
    const acting = !background && read && !pressed && init.quiet !== true && this.#personActing();
    // EVERY OTHER READ IS ONE NOBODY CAUSED (A555 r7): a page opening (a reload, a deep link, a navigation), a poll, an
    // effect a re-render re-ran, a background view's call. It never opens the prompt — its step-up refusal is its answer
    // and its unlock waits silently (`unasked`) while the shell offers one press — and the same read is answered from
    // that refusal for a while rather than sent again (`step-up-backoff.ts`).
    const unasked = origin === 'background' && !acting;
    const key = unasked ? backoffKey(request) : undefined;
    const held = key === undefined ? undefined : this.#backoff.held(key);
    if (held !== undefined) return held;
    const send = async (): Promise<TransportAnswer> => {
      const held = first;
      first = undefined;
      if (held !== undefined) {
        const answer = await held.catch(() => undefined);
        if (answer !== undefined) return await this.#sent(request, Promise.resolve(answer));
      }
      return read && !pressed
        ? await this.#places.run(route, () => this.#sent(request), init.signal)
        : await this.#sent(request);
    };
    const exempt = this.#surfaces.some(surface =>
      surface.manifest.actions?.routes?.some(def => def.key === route && def.unlockExempt === true),
    );
    const answer = await this.#confirmed(
      origin,
      unasked && read && !exempt && this.#lockedAnswer !== undefined ? this.#lockedAnswer : await send(),
      async () => {
        await this.#admit(caller, owner, route, init.introduces, atOnce);
        return await send();
      },
      init.signal,
      // Only a read can be quiet: a press asks for its step-up at once, whatever the caller said.
      init.quiet === true && requestOrigin(method) === 'background',
      unasked,
      init.introduces,
    );
    if (key !== undefined) {
      if (answer.status >= 400 && this.#need(answer) !== undefined) this.#backoff.refused(key, answer);
      else this.#backoff.forget(key);
    }
    // A locked machine answers nothing but its exempt routes, so this one was unlocked elsewhere (another window).
    // A late answer to a request from before the lock looks the same and costs one refused dial.
    if (answer.status < 400 && !exempt && this.#locked()) this.noteConfirmed();
    return answer;
  }

  /**
   * ONE REQUEST, SENT AGAIN ONCE AFTER THE PERSON GIVES THE PASSKEY THE DAEMON WANTED (G105) — an unlock on opening,
   * then a step-up for the act, each at most once. Copied from today's `DaemonCarrierRouter.#confirmed`: PRESENCE COMES
   * FIRST (while the machine wants an unlock it answers everything `401 unlock_required`, so nothing else it says can
   * be read yet); a dismissed prompt returns the refusal unchanged, and a second refusal of the same kind is the answer.
   */
  async #confirmed(
    origin: PromptOrigin,
    first: TransportAnswer,
    resend: () => Promise<TransportAnswer>,
    signal?: AbortSignal,
    quiet = false,
    unasked = false,
    introduces = false,
  ): Promise<TransportAnswer> {
    const passkey = this.#passkey;
    // G95: a read is the page's own work, so its unlock waits for its machine to be on screen; a press asks at once.
    if (passkey === undefined || first.status < 400) return first;
    let answer = first;
    let need = this.#need(answer);
    if (need?.kind === 'unlock') {
      // Nobody caused this read: it waits for the unlock as every background read does, but its prompt never pops over
      // the page (the pair-success screen's unasked modal); the shell offers the press, and the read goes once confirmed.
      if (unasked) this.#setUnasked(need);
      // The way to the machine never waits for the person: refused at once, the walk goes on to the next carrier.
      if (unasked && introduces) return answer;
      if (!(await this.#confirm(need, unasked ? 'unasked' : origin, signal))) return answer;
      answer = await resend();
      if (answer.status < 400) return answer;
      need = this.#need(answer);
    }
    if (need?.kind !== 'step-up') return answer;
    // A quiet read (a panel mounting, a poll, a read nobody caused) is not the person acting: the refusal is the answer
    // and no prompt opens — the page offers its own "Confirm it's you" press. The daemon's refusal still stands, so
    // nothing is read or done without the step-up.
    if (unasked) this.#setUnasked(need);
    if (quiet || unasked) return answer;
    // The step-up wait honours the caller's signal too: a caller that left (a page that went, a step skipped) is not waited for, and a
    // prompt nobody waits for closes. (It was parity with the old router, which aborted only the unlock wait; no owner's word wanted it.)
    if (!(await this.#confirm(need, origin, signal))) return answer;
    answer = await resend();
    const bound = this.#need(answer);
    // Admission may ask for the act before its handler can name the staged change. Confirm that stricter subject once.
    if (
      need.subject === undefined &&
      need.actId !== undefined &&
      bound?.kind === 'step-up' &&
      bound.actId === need.actId &&
      bound.subject !== undefined &&
      (await this.#confirm(bound, origin, signal))
    )
      return await resend();
    return answer;
  }

  /** One request, its answer told to the grants cache under the generation it was sent in. */
  #earlyOver = false;
  async #sent(
    request: Parameters<DaemonTransport['request']>[0],
    early?: Promise<TransportAnswer>,
  ): Promise<TransportAnswer> {
    // Once this machine has refused this device (`4403`) nothing more is dialled on this client: a call that captured
    // the client before the refusal gets the same answer without asking the daemon again.
    if (this.#refused) throw deviceRefused();
    const generation = this.#generation;
    let answer: TransportAnswer;
    let asked: Promise<TransportAnswer> | undefined;
    try {
      asked = early ?? this.#transport.request(request);
      this.#underway.add(asked);
      answer = await asked;
    } catch (error) {
      throw this.#failed(error, request.signal);
    } finally {
      if (asked !== undefined) this.#underway.delete(asked);
    }
    if (answer.status === 401 && this.#need(answer)?.kind === 'unlock') {
      if (generation === this.#generation) this.#lockedAnswer = answer;
      this.#signal({ kind: 'locked', generation });
    } else if (isCapabilityRefusal(answer)) this.#signal({ kind: 'refused', generation });
    return answer;
  }

  /**
   * A transport failure, told apart (S12). The caller's own abort is its own. A device-refused close (`4403`) is
   * `device_refused` (and the shell is told once, to stop dialling). A failure that says the CARRIER went away
   * ({@link isCarrierGone}) is a CARRIER OUTAGE, marked `carrier`, so a screen keeps its last good content instead of
   * saying the daemon refused. Every other failure (the daemon's own `4426` "update this app", a protocol error, no
   * device key, a plain `Error`) passes through unmarked with its own words, so it is shown, never retried silently.
   * The original is kept as `cause`.
   */
  #failed(error: unknown, signal: AbortSignal | undefined): unknown {
    if (error instanceof DaemonCallError || signal?.aborted === true) return error;
    if (isDeviceRefusal(error)) {
      this.#refuse();
      return new DaemonCallError(0, DEVICE_REFUSED_CODE, DEVICE_NOT_ACCEPTED_SENTENCE, undefined, undefined, error);
    }
    if (isDaemonReplaced(error)) {
      this.#refuse(REPLACED);
      return new DaemonCallError(0, DAEMON_REPLACED_CODE, DAEMON_REPLACED_SENTENCE, undefined, undefined, error);
    }
    if (isCarrierGone(error))
      return new DaemonCallError(
        0,
        CARRIER_OUTAGE_CODE,
        saysPlacesTaken(error) ? PLACES_TAKEN_SENTENCE : CARRIER_OUTAGE_SENTENCE,
        undefined,
        true,
        error,
        carrierFateOf(error),
      );
    return error;
  }

  #refuse(why: RefusedWhy = REFUSED): void {
    if (this.#refused || this.#stopped) return;
    this.#refused = true;
    for (const listener of [...this.#refusedListeners]) listener(why);
  }

  #signal(signal: AuthoritySignal): void {
    for (const listener of [...this.#authorityListeners]) listener(signal);
  }

  /** The handler's reading of a refusal; a handler that throws reads it as no passkey need at all. */
  #need(answer: TransportAnswer): PasskeyNeed | undefined {
    try {
      return this.#passkey?.handler.need({ status: answer.status, body: answer.body }, this.#passkey.daemon.daemon);
    } catch {
      return undefined;
    }
  }

  /**
   * The one prompt; a prompt that fails to open is a prompt not confirmed. The wait honours the caller's own signal (`untilAborted`,
   * `relay-carrier.ts`): a request whose caller stopped waiting (its deadline, an unmount, a step skipped) gets its refusal back as
   * "not confirmed" rather than staying parked behind a prompt nobody is going to answer for it. The handler is told the signal too: a
   * STEP-UP prompt lets that request leave and closes when none is left; the unlock's list of locked machines keeps its entry.
   * A send limit that aborts a request leaves the step-up prompt the same way; the unlock keeps its window (it is given no signal).
   */
  async #confirm(need: PasskeyNeed, origin: PromptOrigin, signal?: AbortSignal): Promise<boolean> {
    const passkey = this.#passkey;
    if (passkey === undefined || this.#stopped) return false;
    let confirmed: boolean;
    try {
      confirmed =
        (await untilAborted(passkey.handler.confirm(passkey.daemon, need, origin, signal), signal, false)) === true;
    } catch {
      confirmed = false;
    }
    if (confirmed) this.noteConfirmed();
    return confirmed;
  }

  #subscribe<Name extends string, Payload>(
    caller: string,
    event: EventDef<Name, Payload>,
    listener: (payload: Payload) => void,
  ): () => void {
    const owner = eventOwner(event.name);
    // Registered at once; HEARD only while the caller and the owner are allowed (checked per frame).
    return this.#register(event, payload => {
      if (this.#allowed(caller) && this.#allowed(owner)) listener(payload as Payload);
    });
  }

  #subscribeInternal<Name extends string, Payload>(
    event: EventDef<Name, Payload>,
    listener: (p: Payload) => void,
  ): void {
    this.#register(event, listener as (payload: unknown) => void);
  }

  #register(event: EventDef, listener: (payload: unknown) => void): () => void {
    let subscription = this.#subscriptions.get(event.name);
    if (subscription === undefined) {
      subscription = { def: event, listeners: new Set() };
      this.#subscriptions.set(event.name, subscription);
    }
    subscription.listeners.add(listener);
    this.#ensureEvents();
    return () => {
      subscription.listeners.delete(listener);
      if (subscription.listeners.size === 0) this.#subscriptions.delete(event.name);
    };
  }

  /** The event stream opens only after the bootstrap read, and only while something listens. */
  #ensureEvents(): void {
    if (this.#stopEvents !== undefined || this.#inventory === undefined || this.#provisional || this.#stopped) return;
    if (this.#feedWaits) return;
    if (this.#subscriptions.size === 0 && this.#rawListeners.size === 0) return;
    this.#clearFeedTimers();
    const dial = ++this.#feedDial;
    this.#feedDialledAt = this.#clock();
    const generation = this.#generation;
    const current = (): boolean => dial === this.#feedDial;
    const deadline = this.#feedOpenDeadlineMs ?? this.#bootstrapDeadline();
    this.#stopEvents = this.#transport.events(
      raw => {
        const owner = eventOwner(raw.name);
        const heard = this.#rawListeners.get(owner);
        if (heard !== undefined && this.#fetched.has(owner))
          for (const listener of [...heard]) listener(raw.name, raw.payload);
        const subscription = this.#subscriptions.get(raw.name);
        // No decoder for an event nobody subscribed to, or whose package is blocked: dropped UNPARSED.
        if (subscription === undefined) return;
        if (owner !== 'kernel' && !this.#allowed(owner)) return;
        const parsed = subscription.def.schema.safeParse(raw.payload);
        if (!parsed.success) return;
        for (const listener of subscription.listeners) listener(parsed.data);
      },
      (_reason, code, refusal) => {
        if (!current()) return;
        this.#stopEvents = undefined;
        this.#clearFeedTimers();
        this.#setFeedLive(false);
        // The daemon ends the live feed with `4403` the moment it removes this device. A page that only LISTENS (the setup
        // rail holding the machine's page) sends no request that would meet the refusal, so the feed's own close says it.
        if (code === DEVICE_REFUSED_CLOSE_CODE) this.#refuse();
        else {
          // A locked machine refuses its feed, and a page that only LISTENS (Settings on a phone) meets the lock nowhere
          // else: without this it reads "Offline" and offers no Unlock. A refusal of a dial from before the confirm is old news.
          if (refusal !== undefined && generation === this.#generation) this.streamLocked(refusal);
          this.#planFeedRedial();
        }
      },
      () => {
        if (!current()) return;
        this.#feedFailures = 0;
        this.#clearFeedTimers();
        this.#setFeedLive(true);
        // A machine that wants its unlock refuses the feed, so an open one says the unlock was given elsewhere (another tab).
        if (this.#unasked?.kind === 'unlock') this.noteConfirmed();
      },
    );
    // A dial that neither opens nor closes (a socket left half-open on a throttled link) is a failed dial, not a wait.
    this.#feedDeadline = setTimeout(() => {
      this.#feedDeadline = undefined;
      if (!current() || this.#feedLive) return;
      this.#feedDial += 1;
      this.#stopEvents?.();
      this.#stopEvents = undefined;
      this.#planFeedRedial();
    }, deadline);
  }

  #clearFeedTimers(): void {
    if (this.#feedTimer !== undefined) clearTimeout(this.#feedTimer);
    if (this.#feedDeadline !== undefined) clearTimeout(this.#feedDeadline);
    this.#feedTimer = undefined;
    this.#feedDeadline = undefined;
  }

  /**
   * The feed is not live and nothing dials it: dial it again after this step's jittered wait. A refused device (`4403`)
   * and a stopped client are never redialled; the steps grow with each failure in a row and start over once it opens.
   */
  #planFeedRedial(): void {
    if (this.#feedTimer !== undefined) clearTimeout(this.#feedTimer);
    this.#feedTimer = undefined;
    const steps = this.#feedRedialMs;
    if (this.#stopped || this.#refused || steps.length === 0 || this.#subscriptions.size === 0) return;
    // A machine that wants its unlock refuses the feed until it is given: dialling it again would only be refused again,
    // and `noteConfirmed` opens the feed the moment the unlock is confirmed.
    if (this.#unasked?.kind === 'unlock') return;
    const wait = fullJitter(steps[Math.min(this.#feedFailures, steps.length - 1)] as number, this.#random);
    this.#feedFailures += 1;
    this.#feedTimer = setTimeout(() => {
      this.#feedTimer = undefined;
      this.#ensureEvents();
    }, wait);
  }

  /**
   * The device says its link may have changed (`online`, `retryNow`): a feed that is not live is dialled NOW, and one
   * still dialling (possibly half-open on the old link) is replaced. A live feed is left alone.
   */
  #redialFeed(): void {
    if (this.#stopped || this.#refused || this.#feedLive) return;
    // The same news from several signals at once (`online`, then the page coming back) is ONE dial.
    if (this.#stopEvents !== undefined && this.#clock() - this.#feedDialledAt < FEED_SIGNAL_SPACING_MS) return;
    this.#feedDial += 1;
    this.#stopEvents?.();
    this.#stopEvents = undefined;
    this.#clearFeedTimers();
    this.#ensureEvents();
  }

  #socket(
    caller: string,
    key: string,
    params: Readonly<Record<string, string>>,
    listeners: SocketListeners,
    query?: Readonly<Record<string, string>>,
  ): TransportSocket {
    if (listeners.confirm === true)
      return confirmedSocket(
        next => this.#socket(caller, key, params, next, query),
        (first, resend, signal) => this.#confirmed('explicit', first, resend, signal),
        listeners,
      );
    const owner = this.#socketOwner.get(key);
    if (owner === undefined) throw new TypeError(`${caller} opened ${key}, which no compiled manifest declares`);
    if (this.#stopped) throw stopped();
    // A remembered list only DRAWS: no socket opens on it. The handle is returned at once and the socket opens only when
    // the LIVE list has answered (or closes as paused if that list says no), so a view that opens its socket in an
    // effect on a reload is never thrown at while the live read is still on its way.
    // A reconnect's re-read is waited for too (§3 above): the held list says nothing about the build now answering.
    // A machine that wants its unlock refuses every stream, and an EXTRA one dialled again on its own clock for as long as the
    // page was open. So it rests here: `ask` is told at once that there is no place now (its owner sends again what it had
    // sent), and `wait` opens the moment the unlock is given. Every other stream goes: its refusal is how its view, its
    // prompt or Device Sync's keeper learns of the lock.
    if (listeners.extra === 'ask' && this.#locked()) return deniedSocket(listeners);
    if (this.#socketsHeld() || this.#inventory?.kind === 'unreadable' || (listeners.extra === 'wait' && this.#locked()))
      return this.#deferSocket(caller, owner, key, params, listeners, query);
    return this.#openSocket(caller, owner, key, params, listeners, query);
  }

  #deferSocket(
    caller: string,
    owner: string,
    key: string,
    params: Readonly<Record<string, string>>,
    listeners: SocketListeners,
    query?: Readonly<Record<string, string>>,
  ): TransportSocket {
    let inner: TransportSocket | undefined;
    let closed = false;
    let stopWaiting: (() => void) | undefined;
    const abandon = (): void => {
      if (closed) return;
      closed = true;
      listeners.onClose('This connection was closed.', 1008);
    };
    this.#waitingSockets.add(abandon);
    void (async () => {
      while (!closed && !this.#stopped) {
        if (this.#socketsHeld()) await this.#ready;
        else if (listeners.extra === 'wait' && this.#locked())
          await new Promise<void>(heard => {
            stopWaiting = this.#onceUnasked(heard);
          });
        else break;
      }
      this.#waitingSockets.delete(abandon);
      if (closed || this.#stopped) return;
      try {
        inner = this.#openSocket(caller, owner, key, params, listeners, query);
      } catch {
        closed = true;
        // A list that could not be read is no verdict: the close is retryable (no code), and the re-read plan answers by
        // the time the view dials again. A live list that says no is a refusal (1008), which a view does not dial again.
        if (this.#inventory?.kind === 'unreadable') listeners.onClose(KERNEL_REFUSALS.pluginPaused.code);
        else listeners.onClose(KERNEL_REFUSALS.pluginPaused.code, 1008);
      }
    })();
    return {
      send: frame => {
        if (closed) return;
        // Before the live answer nothing is open: a frame sent now is dropped, as the transport drops one sent before open.
        inner?.send(frame);
      },
      close: (code, reason) => {
        if (closed) return;
        closed = true;
        stopWaiting?.();
        inner?.close(code, reason);
      },
    };
  }

  /** The machine refused something for want of the unlock, and nobody has given it since. */
  #locked(): boolean {
    return this.#unasked?.kind === 'unlock';
  }

  /** Tells `heard` once: when {@link #unasked} changes next, when the client stops, or when the returned function is called. */
  #onceUnasked(heard: () => void): () => void {
    const over = (): void => {
      this.#unaskedListeners.delete(over);
      this.#waitingSockets.delete(over);
      heard();
    };
    this.#unaskedListeners.add(over);
    this.#waitingSockets.add(over);
    return over;
  }

  /** No live list yet, or a reconnect's re-read has not answered. */
  #socketsHeld(): boolean {
    return this.#inventory === undefined || this.#provisional || this.#socketsAfterRead !== undefined;
  }

  #openSocket(
    caller: string,
    owner: string,
    key: string,
    params: Readonly<Record<string, string>>,
    listeners: SocketListeners,
    query?: Readonly<Record<string, string>>,
  ): TransportSocket {
    if (this.#refused) throw deviceRefused();
    for (const id of new Set([caller, owner])) if (!this.#allowed(id)) throw paused(id, this.standing(id));
    const { path } = parseRouteKey(key);
    const entry: { open?: OpenSocket } = {};
    const queryString = new URLSearchParams(query ?? {}).toString();
    const opened = fillPath(path, params);
    const socket = this.#transport.socket(queryString === '' ? opened : `${opened}?${queryString}`, {
      ...(listeners.extra === undefined ? {} : { extra: listeners.extra }),
      ...(listeners.moves === undefined ? {} : { moves: listeners.moves }),
      ...(listeners.onOpen === undefined ? {} : { onOpen: listeners.onOpen }),
      onFrame: listeners.onFrame,
      onClose: (reason, code, refusal) => {
        if (entry.open !== undefined) this.#sockets.delete(entry.open);
        listeners.onClose(reason, code, refusal);
      },
    });
    entry.open = { ids: [caller, owner], socket, listeners };
    this.#sockets.add(entry.open);
    return {
      send: frame => socket.send(frame),
      close: (code, reason) => {
        if (entry.open !== undefined) this.#sockets.delete(entry.open);
        socket.close(code, reason);
      },
    };
  }

  #closeBlockedSockets(): void {
    for (const open of [...this.#sockets]) {
      if (open.ids.every(id => this.#allowed(id))) continue;
      this.#sockets.delete(open);
      open.socket.close();
      open.listeners.onClose(KERNEL_REFUSALS.pluginPaused.code);
    }
  }
}
