/**
 * THE BROWSER'S CARRIER CHOICE FOR EVERY PAIRED DAEMON (§15 "The choice") — today's `DaemonCarrierRouter` (PWA
 * `lib/relay-carrier.ts`), moved into Connections' app half as the shell's {@link CarrierDialer}.
 *
 * The shell owns the sealed session and the generated client; this owns which carrier each session's socket crosses:
 *
 * - **The walk** is the preference's order (`carrierOrder`; the unchosen default's is `DEFAULT_ORDER`, tunnel then relay): the daemon's own addresses of each kind in the daemon's
 *   order, WebRTC through its dialer, a published tunnel, and the hosted relay last — reached only by exhaustion, and
 *   only when the daemon authored no rendezvous, so the directory never delays a direct-first attempt.
 * - **A published tunnel and the relay after it are RACED ONCE PER PAGE** (the default, and Auto): the first walk dials
 *   the tunnel now and the relay after {@link raceHeadStartMs} (at once if the tunnel fails first), and the first socket
 *   to carry a frame wins. Walks that start while that race runs wait for it.
 * - **That winner is sticky**: every later walk for the machine on this page (every panel, session and reconnect) dials
 *   it ALONE, with no new race, so one carrier is on screen. It is forgotten only when it FAILS (a leg that cannot open
 *   or fails before the daemon accepts), when the preference changes, the pairing is cleared or the page reloads — never
 *   by a clean close or a cut session whose redial works.
 * - **The last winner of any kind is remembered** per daemon once the daemon ACCEPTS a session over it, and tried first;
 *   when it stops carrying it is forgotten and the walk runs again.
 * - **Carrier control** (`GET`/`PUT /v1/tunnel`, R634) rides the introducers only — the daemon's direct address or a
 *   rendezvous, never the tunnel or WebRTC — and decides nothing: no winner is remembered from it.
 *
 * Every carrier is a socket below a session that proves the daemon against the fingerprint the pairing pinned, so a
 * carrier can delay or drop a session, never read one.
 */
import {
  type CarrierDial,
  type CarrierControl,
  type CarrierDialer,
  CONTROL_UNREACHABLE,
  DaemonIdSchema,
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  isCarrierDrop,
  PAIRING_CLEARED_REASON,
  PREFERENCE_CHANGED_REASON,
  STALE_WALK_REASON,
  type PairedDaemon,
  DAEMON_REPLACED_CLOSE_CODE,
  RELAY_CLOSE_CODES,
  RELAY_PLACES_TAKEN,
} from '@ferretry/app';
import {
  PublishedCarrierSchema,
  TUNNEL_PATH,
  TunnelStatusViewSchema,
  WEBRTC_CONNECT_DEADLINE_MS,
  WEBRTC_GATHER_CAP_MS,
} from '../../contract/index.ts';
import { type BrowserSocket, createBrowserRelayDial, type RelayCarrierSocket } from '../adapters/browser-relay-dial.ts';
import { DIRECT_BLOCKED, opensFromHere } from '../lib/direct-address.ts';
import { rendezvousRefusal } from '../lib/rendezvous-refusal.ts';
import { Ascent, type LookOutcome } from './ascent.ts';
import {
  type IntroducerLock,
  type IntroducerRequest,
  NobodyToAskError,
  UNLOCK_REQUIRED_CODE,
} from '../lib/introducers.ts';
import { DIRECT_ACCEPT_CAP_MS, directAcceptDeadlineMs } from '../lib/keepalive-timing.ts';
import type { ConnectionStatsLog } from '../lib/connection-stats.ts';
import type { MachineRtt } from '../lib/machine-rtt.ts';
import { keptTunnel, type TunnelCarrier } from '../lib/tunnel-switch.ts';
import type { WebRtcDialer } from '../lib/webrtc-carrier.ts';
import { deferredSocket } from './deferred-socket.ts';
import { type GateClose, type GateTurn, OutageGate, TUNNEL_TRY_EVERY_MS, type WalkPurpose } from './outage-gate.ts';
import { ProvingPlaces } from './proving-places.ts';
import type { CarrierDropLog } from '../lib/carrier-drops.ts';
import {
  type CarriedChoice,
  decidedChoice,
  racesAgainstTheRelay,
  type StickyWinner,
  type StoppedCarrier,
  switchedChoice,
} from '../lib/carrier-sticky.ts';
import type { ClockTimeFormat } from '../lib/relay-allowance.ts';
import {
  type CarrierPreference,
  CARRIER_PREFERENCE_LABEL,
  carrierOrder,
  DEFAULT_ORDER,
  DEFAULT_CARRIER_PREFERENCE,
} from '../lib/carrier-preference.ts';
import { ATTEMPT_LASTS_MS, type CarrierOutage, type ConnectionHealth } from '../lib/connection-health.ts';
import {
  carrierProbe,
  chooseConnection,
  type ConnectionChoice,
  type ConnectionMethod,
  ConnectionMethodSchema,
  type ConnectionProbe,
  type ConnectionSkip,
  describeConnectionMethod,
  publishedConnectionMethods,
  sameCarrier,
} from '../lib/connection.ts';
import { hostedAllowanceSentence } from '../lib/relay-allowance.ts';
import { tunnelCannotOpen } from '../lib/tunnel-blocked.ts';
import { noTunnelReason, TUNNEL_SWITCHED_OFF, type TunnelServiceState } from '../lib/tunnel-service.ts';
import {
  type CarrierSocketDependencies,
  DIRECT_SESSION_DEADLINE_MS,
  type LegFailure,
  RELAY_SESSION_DEADLINE_MS,
  type ScopedSocket,
  walkingDial,
  type WalkLeg,
  type WalkScope,
  type WalkStep,
} from './carrier-socket.ts';

/** Said when WebRTC is passed over because this build has no dialer for it. */
const WEBRTC_UNAVAILABLE = 'WebRTC isn’t available in this build yet';
/** Said when a walk that wanted a relay found none. */
const RELAY_UNAVAILABLE = 'there is no relay for this machine right now';
/**
 * Said on screen while the DEFAULT preference (Relay, which nobody chose) is carried by the direct address this device
 * paired over, because the relay could not be reached. It goes away when the relay answers again.
 */
export const RELAY_FALLBACK_LINE = 'Couldn’t reach it through the relay, using the direct connection.';
/**
 * Said (quietly) when the relay is ON but this page could not find out where it is — the directory read failed — so the
 * paired direct address carries instead. It names the consequence and the remedy; a relay that is off by choice (or a
 * build with no directory) says nothing, because nothing was offered.
 */
export const RELAY_UNDETERMINED_LINE =
  'Couldn’t look up the relay, so this is using the direct connection. Reload the page to try the relay again.';
/** The three fence sentences are owned by the app (its transport reads them to never resend a fenced request). */
export { PAIRING_CLEARED_REASON, PREFERENCE_CHANGED_REASON };
/** Said to a session on a carrier the daemon's republished set no longer names (today's `#refreshed` sentence). */
export const WITHDRAWN_CARRIER_REASON = 'this rendezvous is not named in the carriers this daemon publishes';
/**
 * The request paths that are carrier control (§15): they ride {@link CarrierRouter.control}, the introducers only.
 * `/v1/tunnel` is the tunnel's switch and where it is now (the tunnel lookup reads it); `/v1/webrtc/offer` is
 * WebRTC's signalling (§16) — an offer that rode the WebRTC or tunnel path it asks for would have nothing to ride.
 */
const CONTROL_PATHS: readonly string[] = Object.freeze(['/v1/tunnel', '/v1/webrtc/offer']);

/**
 * EVERY REQUEST AN UNLOCK NEEDS, and nothing else: Access's `unlockCeremony`, what its prompt reads, and the plugin list. A locked
 * machine refuses the WebRTC offer and the tunnel lookup, so under "WebRTC only" and "Tunnel only" the unlock would wait
 * for the carrier that waits for the unlock. While that is so these ride {@link CarrierRouter.control}, the way the
 * offer went. Each is a route the machine already answers before an unlock.
 */
const UNLOCK_REQUESTS: ReadonlySet<string> = new Set([
  // The shell lends the prompt no client before it has read which plugins run there: without it no press sends anything.
  'GET /v1/plugins',
  // How long the unlock lasts, and whether this device holds a passkey or may add its first one.
  'GET /v1/security',
  'GET /v1/passkeys',
  // The unlock, and the report of a passkey sheet that failed.
  'POST /v1/unlock/options',
  'POST /v1/unlock',
  'POST /v1/passkeys/failure',
  // A device with no passkey adds its first one in the same press.
  'POST /v1/passkeys/options',
  'POST /v1/passkeys',
]);

/**
 * How long one tunnel lookup's answer stands before a walk may ask again (R636).
 *
 * Every panel of an open page walks on its own, and under "Tunnel only" with the tunnel down each of them would ask the
 * same question of the same machine at the same moment; one answer is shared for this long.
 */
export const TUNNEL_LOOKUP_REUSE_MS = 30_000;
/** How long a tunnel lookup may wait for the introducer's answer: a lookup that hangs is a lookup that found nothing. */
const TUNNEL_LOOKUP_TIMEOUT_MS = 10_000;
/**
 * A WebRTC leg's own deadline: the gathering cap, the ICE deadline from the answer, and the session's handshake. The
 * leg is abandoned (and the walk moves on to the relay) at the latest then; ICE's own 8 s sentence usually comes first.
 */
const WEBRTC_LEG_DEADLINE_MS = WEBRTC_GATHER_CAP_MS + WEBRTC_CONNECT_DEADLINE_MS + DIRECT_SESSION_DEADLINE_MS;
/** How long a better way may take to say `ready` and answer one ping before it counts as none. */
export const BETTER_WAY_ANSWERS_MS = 5_000;
/** A way whose own answer takes longer than this is never moved to: a line that slow ends WebRTC, and a session opened anew on it takes minutes. */
const TOO_SLOW_TO_MOVE_MS = 1_000;
/**
 * Whether a way that answered one ping in `ms` is worth the move from a relay whose last round trip was `relayMs`: not when it takes
 * seconds, whatever the relay needs, and not when it is clearly slower than the relay. Nothing known about the relay speaks for the move.
 */
const worthMoving = (ms: number, relayMs: number | undefined): boolean =>
  ms <= TOO_SLOW_TO_MOVE_MS && (relayMs === undefined || ms <= 1.5 * relayMs + 100);
/** Sessions still on the relay this long after the page moved are asked once more to follow. */
export const STRAGGLERS_MS = 30_000;
/** Said when WebRTC opened a channel and the machine said nothing on it. */
const WEBRTC_SILENT = 'the peer-to-peer connection opened and the machine did not answer on it';
/** Said when WebRTC answered, and not soon enough to be worth the move. */
const WEBRTC_SLOWER = 'the peer-to-peer connection answered, and too slowly to move to';
/** What the panel says after a page moved from a relay to the machine's tunnel. */
const MOVED_TO_TUNNEL =
  'Connected over Cloudflare tunnel — it answered while a relay carried this page, so the page moved.';
/** What a socket that was only asked whether it answers is closed with. */
const ONLY_ASKED = 'this was only a question whether it answers';

/** Said when WebRTC has no introducer to signal through. */
const NO_WEBRTC_INTRODUCER = 'no carrier can introduce WebRTC to this machine';

const WEBRTC: ConnectionMethod = { kind: 'webrtc' };

/**
 * How long a relay's "no daemon here" (`4404`) is believed without asking again: long enough for the WebRTC offer and the
 * relay leg of ONE walk to share one arrival, and shorter than the first retry of an outage, which must really dial.
 */
export const ABSENT_BELIEVED_MS = 200;

const NO_DAEMON_HERE = 'no daemon holds this rendezvous';

/** A leg that is known to be absent: it ends as the relay's own answer did, with nothing dialled. */
const knownAbsent = (): RelayCarrierSocket => {
  const socket: RelayCarrierSocket = {
    onOpen: null,
    onText: null,
    onBinary: null,
    onClose: null,
    send: () => undefined,
    sendText: () => undefined,
    close: () => undefined,
  };
  // After the walk has installed its handlers.
  queueMicrotask(() => socket.onClose?.(RELAY_CLOSE_CODES.daemonAbsent, NO_DAEMON_HERE));
  return socket;
};

/** The connection model's half of the health reporter (`connection-health.ts`). */
interface CarrierHealthReporter {
  answered(daemonId: string): void;
  outage(daemonId: string, outage: CarrierOutage): void;
}

export interface CarrierRouterDependencies extends CarrierSocketDependencies {
  readonly openSocket: (url: string) => BrowserSocket;
  /** This browser's preference for one machine, read at the start of every walk. Absent: Relay (the default). */
  readonly preference?: (daemonId: string) => CarrierPreference;
  /**
   * Whether the person CHOSE this machine's preference. Relay that nobody chose is the default, and a default that
   * cannot reach its relay may use the direct address the device paired over; a chosen "Relay only" never does.
   * Absent: every preference counts as chosen, so nothing falls back.
   */
  readonly chosen?: (daemonId: string) => boolean;
  /** The one advertisement read this document performed (`hosted-relay.ts`): a last-resort address, never stored. */
  readonly hostedRelay: () => Promise<string | undefined>;
  /**
   * Whether that read FAILED to determine an answer (network, 5xx) while a directory was asked — as opposed to a relay
   * switched off or a build with no directory, where there is simply no relay. Absent: never undetermined.
   */
  readonly relayUndetermined?: () => Promise<boolean>;
  /** The hosted tunnel service's one read, awaited only when "Tunnel only" finds no tunnel, to say why. */
  readonly tunnelService?: () => Promise<TunnelServiceState>;
  readonly health?: CarrierHealthReporter;
  /** The same model, read: while it says a machine is reconnecting, new walks wait their turn (`outage-gate.ts`). */
  readonly outages?: Pick<ConnectionHealth, 'state' | 'subscribe' | 'retryNow'>;
  readonly drops?: Pick<CarrierDropLog, 'dropped' | 'reconnected'>;
  /** Told the round trip (ms) of every answered ping on any held session: the link-quality signal's one measurement. */
  readonly rtt?: (ms: number) => void;
  /** Told every ping a held session sends and every byte count it carries: the live connection stats' inputs. */
  readonly stats?: Pick<ConnectionStatsLog, 'pinged' | 'ponged' | 'carried'>;
  /**
   * The last round trip measured to each machine, kept across reloads. It sets how long a direct leg may take to be
   * accepted (a slow link needs several round trips) and what a new session's keepalive assumes. Absent: nothing is
   * known, and a direct leg keeps its 4 s.
   */
  readonly machineRtt?: MachineRtt;
  /**
   * This browser's WebRTC dialer (R677). Absent where the browser has no `RTCPeerConnection`: WebRTC is then passed
   * over untried, and the choice says so.
   */
  readonly webrtc?: Pick<WebRtcDialer, 'busy' | 'dial' | 'release' | 'standing'>;
  /** Whether somebody looks at the page; absent: always. A page in the background looks for no better way. */
  readonly seen?: () => boolean;
  /**
   * One request about how this device reaches a machine, over the introducers (the control lane): the tunnel lookup
   * and WebRTC's signalling. `undefined` while no half of Connections holds a client for that machine; the same function
   * for as long as it holds the same one.
   */
  readonly introduce?: (daemonId: string) => IntroducerRequest | undefined;
  /** The pairing's record as it is stored now: a transport is made once per page, and a rewalk reads it again. */
  readonly stored?: (daemonId: string) => PairedDaemon | undefined;
  /** The machine's lock as its introducer requests met it, for the pairing it is asked in. Absent: never in the way. */
  readonly introducerLock?: (daemonId: string) => IntroducerLock;
  /** Told a tunnel a lookup found, so the stored set keeps it for the next load (R635). */
  readonly learned?: (daemonId: string, tunnel: TunnelCarrier) => void;
  /** Whether the machine itself said its tunnel is switched off — the reason "Tunnel only" names first. */
  readonly tunnelSwitchedOff?: (daemonId: string) => boolean;
  /** How a time of day is written in the sentence that says a carrier stopped answering. Absent: this device's local time. */
  readonly clockTime?: ClockTimeFormat;
}

/** The session URL for one carrier, or `null` for a fingerprint no session can check (today's `connectionSocketUrl`). */
export function carrierSocketUrl(method: ConnectionMethod, daemonId: string): string | null {
  if (!DaemonIdSchema.safeParse(daemonId).success) return null;
  if (method.kind === 'webrtc') return null;
  const base =
    method.kind === 'direct' ? method.daemonUrl : method.kind === 'tunnel' ? method.tunnelUrl : method.relayUrl;
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/u, '')}/v1/rendezvous/${encodeURIComponent(daemonId)}/client`;
  return url.toString();
}

/**
 * A paired daemon's published carriers, as carriers this browser will dial (`publishedConnectionMethods`). The shell
 * keeps the set opaque; one entry this build will not dial is dropped, not the set. A daemon that published nothing
 * is reached at the address it was paired over (today's `pairedDaemonConnection`). A fingerprint no session can check
 * gets its direct addresses only (today's `daemonCarriers`).
 */
export function daemonCarriers(daemon: PairedDaemon, hostedRelayUrl?: string): readonly ConnectionMethod[] {
  const entries = daemon.carriers.flatMap(entry => {
    const parsed = PublishedCarrierSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  const published = publishedConnectionMethods(entries, hostedRelayUrl);
  const set = published.length === 0 ? [{ kind: 'direct' as const, daemonUrl: daemon.address }] : published;
  return DaemonIdSchema.safeParse(daemon.daemon).success ? set : set.filter(method => method.kind === 'direct');
}

/** Did this daemon publish that its relay is switched OFF? Then no relay — hosted included — is ever dialled for it. */
const relaySwitchedOff = (daemon: PairedDaemon): boolean =>
  daemon.carriers.some(entry => (entry as { kind?: unknown } | null)?.kind === 'relay-off');

/** The hosted rendezvous for a daemon that authored none — dialled, never stored (`hostedRelayFallbackCarrier`). */
function hostedRelayFallback(daemon: PairedDaemon, hostedRelayUrl: string | undefined): ConnectionMethod | undefined {
  if (hostedRelayUrl === undefined) return undefined;
  if (relaySwitchedOff(daemon)) return undefined;
  if (!DaemonIdSchema.safeParse(daemon.daemon).success) return undefined;
  if (daemonCarriers(daemon).some(carrier => carrier.kind === 'relay')) return undefined;
  const parsed = ConnectionMethodSchema.safeParse({ kind: 'relay', relayUrl: hostedRelayUrl, operator: 'hosted' });
  return parsed.success ? parsed.data : undefined;
}

/**
 * The direct address this device paired over — what the pairing recorded for this daemon, nothing discovered or guessed
 * — as a carrier. Only a record carrying the POSITIVE mark (`pairedOver: 'direct'`, written by the pairing that crossed
 * it) has one: a record without it (every record made before the mark, relayed or not) only holds the link's address,
 * which this device never proved it reached, so it has none and behaves as Relay only did before. `undefined` too when
 * the address is not one this build will dial.
 */
function pairedDirect(daemon: PairedDaemon): ConnectionMethod | undefined {
  if (daemon.pairedOver !== 'direct') return undefined;
  const parsed = ConnectionMethodSchema.safeParse({ kind: 'direct', daemonUrl: daemon.address });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Every address of the machine itself, for "Direct only": the ones it published, or else the one in this device's pairing. That
 * last one is tried although nothing proves that this device ever reached it, because the person asked for exactly that.
 */
export function directAddresses(daemon: PairedDaemon): readonly string[] {
  const published = daemonCarriers(daemon).flatMap(method => (method.kind === 'direct' ? [method.daemonUrl] : []));
  return published.length > 0 ? published : [daemon.address];
}

/** A winner the daemon's republished set can never name, and so is not withdrawn by omitting it. */
const outlivesRepublish = (method: ConnectionMethod): boolean => method.kind === 'direct' || method.kind === 'webrtc';

/** The carriers that may introduce: everything addressed except a tunnel. */
const introducer = (method: ConnectionMethod): boolean => method.kind === 'direct' || method.kind === 'relay';

/** The tunnel's head start over the relay is at least this long (RFC 8305 §5: the recommended connection attempt delay). */
const RACE_HEAD_START_FLOOR_MS = 250;
/** ... and at most this long, so a stalled tunnel costs a connect no more than this (RFC 8305 §5's upper limit). */
const RACE_HEAD_START_CAP_MS = 2_000;
/** ... and this long when no round trip to the machine is known yet. */
const RACE_HEAD_START_UNKNOWN_MS = 1_000;

/**
 * How long the tunnel runs alone before the relay is dialled alongside it (§15, "the race"): four round trips of the
 * machine's last known one — a new WebSocket reaches the daemon's first frame in about three or four — clamped to
 * 250 ms–2 s, and 1 s when nothing is known. A healthy tunnel answers inside it and the relay is never dialled.
 */
export const raceHeadStartMs = (lastRtt: number | undefined): number =>
  lastRtt === undefined
    ? RACE_HEAD_START_UNKNOWN_MS
    : Math.min(RACE_HEAD_START_CAP_MS, Math.max(RACE_HEAD_START_FLOOR_MS, 4 * lastRtt));

/**
 * How long a walk waits on another walk's race for the same machine before it races for itself. It exceeds one race
 * attempt — the longest head start, then the relay leg's own deadline (the follower is dialled after the head start
 * and may run its whole deadline), plus one more head start for the follower to be found and dialled — so a slow but
 * live relay is normally waited on without racing again. A lead walking a second relay or retrying a 4429 busy refusal
 * can outlast the cap, so a waiter may rarely race again. A race that ends undecided settles at once instead
 * ({@link CarrierRouter}'s `ended` hook), so this is the last resort, not the usual wait.
 */
export const RACE_JOIN_CAP_MS = RACE_HEAD_START_CAP_MS + RELAY_SESSION_DEADLINE_MS + RACE_HEAD_START_CAP_MS;

const untriedProbe = (method: ConnectionMethod, detail: string): ConnectionProbe => ({
  method,
  reachable: false,
  detail,
  untried: true,
});

/** One walk's preference, and — when the preference leaves nothing to try — why. */
interface WalkPlan {
  readonly preference: CarrierPreference;
  /** The unchosen default: after the relay, the direct address this device paired over may carry the session. */
  readonly fallsBackToPairedDirect: boolean;
  /** Auto's own: a page that opened on a relay moves ONCE to the tunnel or WebRTC when that answers. Auto, and nothing chosen. */
  readonly moves: boolean;
  why?: string;
  /** The relay is on but its address could not be determined (distinct from "no relay is offered"). */
  relayUndetermined?: boolean;
  /** This walk's tunnel is followed by a relay, so the page's race decides what carries it (§15). */
  raceable?: boolean;
  /** The race this walk is running for its machine, until it commits or gives up. */
  leads?: RaceFlight;
  /** When it was let through to dial. */
  letAt?: number;
  /** It looked at the tunnel beside a silent relay ({@link CarrierRouter.#lookingOut}). */
  lookedOut?: boolean;
  /** This walk's place at the gate, and — when it waited there for nothing — the close it ends with. */
  turn?: GateTurn | undefined;
  waitedOut?: GateClose | undefined;
  /** A link had no place left for this walk: true for whoever waits behind it as well. */
  full?: GateClose;
  /** The era ({@link CarrierRouter.#era}) its last leg was dialled in: what it says counts only while that one runs. */
  era?: number;
  /** It was let dial; until then it waits at the gate, which lets it go by itself. */
  entered?: boolean;
  /** The session it is walking for now. */
  socket?: ScopedSocket;
  /** The current socket ended: it cannot lead a race. A replacement session re-arms the same walk. */
  over?: true;
}

const purposeOf = (events: Parameters<CarrierDial>[0]): WalkPurpose =>
  events.stream === true ? 'stream' : events.act === true ? 'act' : 'read';

/** One walk's race, which the walks that start behind it for the same machine wait on. */
interface RaceFlight {
  readonly settled: Promise<void>;
  /** The race is decided (or abandoned): the walks waiting on it go on. */
  readonly settle: () => void;
}

/**
 * A carrier that won AFTER WebRTC was tried and failed carries WebRTC's own sentence as the reason a faster one is not
 * carrying (`docs/relay-protocol.md` §16, "What the browser shows") — "no direct path found in 8 s…", the daemon's
 * refusal, or a daemon too old to offer it. A WebRTC that was never tried (no dialer in this build, a preference that
 * left it out) is no fallback at all, and nothing outranked by WebRTC (direct, or WebRTC itself) has one to give.
 */
const withWebRtcFallbackReason = (chosen: ConnectionChoice & { readonly ok: true }): ConnectionChoice => {
  const missed = chosen.passedOver.find(skip => skip.method.kind === 'webrtc' && skip.untried !== true);
  return missed === undefined ? chosen : notFaster(chosen, missed.detail);
};

/** The carrier in use, with why WebRTC is not: said only of one that WebRTC would be better than. */
const notFaster = (chosen: CarriedChoice, why: string): CarriedChoice =>
  chosen.method.kind === 'direct' || chosen.method.kind === 'webrtc' ? chosen : { ...chosen, fallbackReason: why };

const choiceFor = (probes: readonly ConnectionProbe[], plan: WalkPlan): ConnectionChoice => {
  const chosen = chooseConnection(probes);
  if (chosen.ok) return withWebRtcFallbackReason(chosen);
  const nothingTried = probes.every(probe => probe.untried === true);
  if (plan.why === undefined || plan.preference === 'auto' || !nothingTried) return chosen;
  const passedOver: readonly ConnectionSkip[] = chosen.passedOver;
  // Nobody chose Relay here, so it is not called "Relay only": the sentence must not claim a choice that was not made.
  const label = plan.fallsBackToPairedDirect ? 'Relay' : CARRIER_PREFERENCE_LABEL[plan.preference];
  return { ok: false, reason: `${label} — ${plan.why.replace(/\.$/u, '')}.`, passedOver };
};

const HOSTED_ONLY_CODES: ReadonlySet<number> = new Set([
  RELAY_CLOSE_CODES.hostedDisabled,
  RELAY_CLOSE_CODES.hostedCapacity,
  RELAY_CLOSE_CODES.hostedBandwidth,
]);

/**
 * The line one failed leg is reported as. A spent hosted data allowance is said in the person's words, with its reset
 * in this device's local time (R159); every other failure keeps the words the carrier gave, and its close code.
 */
const legDetail = (failure: LegFailure): string =>
  // A tunnel the browser could not even open says which side fails and which address (`lib/tunnel-blocked.ts`): the
  // browser reports a block, a missing name and a refusal alike (1006, no reason), so the words claim no cause.
  (failure.method.kind === 'tunnel' && !failure.opened ? tunnelCannotOpen(failure.method.tunnelUrl) : undefined) ??
  (failure.code === RELAY_CLOSE_CODES.hostedBandwidth ? hostedAllowanceSentence(failure.reason) : undefined) ??
  `${failure.reason} (${String(failure.code)})`;

/**
 * THE PROOF THAT THE DAEMON AT THIS ADDRESS IS NOT THE ONE PAIRED: a DIRECT or TUNNEL leg OPENED and the daemon behind it
 * answered `4404` over the socket ("this daemon does not answer for that fingerprint"). Nothing else counts. A relay's
 * `4404` says no daemon holds the rendezvous, which an asleep or restarting machine says too; a refused or unopened
 * connection, a timeout and every other close prove nothing, so those keep the backoff.
 */
const replacedProof = (seen: readonly LegFailure[]): boolean =>
  seen.some(
    failure =>
      (failure.method.kind === 'direct' || failure.method.kind === 'tunnel') &&
      failure.opened &&
      failure.code === RELAY_CLOSE_CODES.daemonAbsent,
  );

/** The relay had no place left for a session of this machine. */
const placesTaken = (failure: LegFailure): boolean =>
  failure.code === RELAY_CLOSE_CODES.rendezvousBusy && failure.reason.includes(RELAY_PLACES_TAKEN);

/**
 * The code a walk that carried nothing ends with: its last leg's. Only a relay with no place left goes before a later
 * leg that could not be reached; one that ANSWERED (this app is too old for the machine) keeps its own word.
 */
const endCode = (seen: readonly LegFailure[]): number => {
  const last = seen.at(-1)?.code ?? RELAY_CLOSE_CODES.daemonAbsent;
  return isCarrierDrop(last) && seen.some(placesTaken) ? RELAY_CLOSE_CODES.rendezvousBusy : last;
};

const REPLACED_CLOSE = {
  code: DAEMON_REPLACED_CLOSE_CODE,
  identityReplaced: true,
  reason: 'the daemon at this address is not the one this device paired with',
} as const;

/** What a walk observed, in the terms the connection model reads (today's `carrierOutage`). */
const carrierOutage = (seen: readonly LegFailure[]): CarrierOutage => {
  const relays = seen.filter(failure => failure.method.kind === 'relay');
  return {
    failures: seen.map(failure => ({
      label: describeConnectionMethod(
        failure.method.kind === 'relay' && HOSTED_ONLY_CODES.has(failure.code)
          ? { ...failure.method, operator: 'hosted' }
          : failure.method,
      ).label,
      detail: legDetail(failure),
    })),
    daemonAbsent: seen.some(failure => failure.code === RELAY_CLOSE_CODES.daemonAbsent),
    relaysNeverOpened: relays.length > 0 && relays.every(failure => !failure.opened),
    ...(replacedProof(seen) ? { identityReplaced: true as const } : {}),
  };
};

/**
 * One pairing under one preference: what every session for it belongs to (today's entry abort controller and its
 * `sessions`). `rewalk` and `clearDaemon` end it — every session it holds is closed, saying why, and every walk still
 * in flight stops before its next dial and decides nothing. A republish keeps it, closing only the sessions on a
 * carrier the new set no longer names ({@link Generation.withdraw}).
 */
class Generation {
  #endedWith: string | undefined;
  readonly #sockets = new Set<ScopedSocket>();

  track(socket: ScopedSocket): () => void {
    this.#sockets.add(socket);
    return () => this.#sockets.delete(socket);
  }

  /** Why this generation ended, or `undefined` while it is the pairing's. */
  endedWith(): string | undefined {
    return this.#endedWith;
  }

  end(reason: string): void {
    if (this.#endedWith !== undefined) return;
    this.#endedWith = reason;
    for (const socket of [...this.#sockets]) socket.cancel(reason);
    this.#sockets.clear();
  }

  /** Every session this generation holds proves it is alive now (the browser's foreground, online or network-change signal). */
  checkLiveness(): void {
    for (const socket of [...this.#sockets]) socket.checkLiveness();
  }

  /** Every session is asked for a sign of life now, and given the time its own link always has. */
  askForLife(): void {
    for (const socket of [...this.#sockets]) socket.askForLife();
  }

  /** A republish: close every session dialling or bound to a carrier `kept` refuses, saying why (today's `#refreshed`). */
  withdraw(kept: (method: ConnectionMethod) => boolean, reason: string): void {
    for (const socket of [...this.#sockets]) {
      const carrier = socket.carrier();
      if (carrier !== undefined && !kept(carrier)) socket.cancel(reason);
    }
  }
}

/** One accepted session that is still alive: whether it stands in for the relay, and the choice it made. */
interface LiveSession {
  readonly standsIn: boolean;
  /** The line this session's stand-in is told with (unreachable vs. undetermined); meaningful when it stands in. */
  readonly line: string;
  readonly choice: ConnectionChoice;
  /** Its place among the page's accepted sessions. */
  readonly order: number;
  readonly method: ConnectionMethod;
  /** Tells whoever holds it that the page has moved: it opens its next one there and ends this one when it is done. */
  readonly move: () => void;
}

/** One tunnel lookup: when it was asked, and what it found — a tunnel, or nothing. */
interface TunnelLookup {
  readonly at: number;
  readonly answer: Promise<TunnelCarrier | undefined>;
}

interface CarrierEntry {
  /** The published set this entry was walked against, to tell a republish from the same set. */
  readonly published: string;
  choice: ConnectionChoice | undefined;
  /** The choice is the paired direct address standing in for an unreachable relay (never a remembered winner). */
  fellBack: boolean;
  /** The relay Auto moved off: dialled first, and at once, when WebRTC falls. */
  ground?: ConnectionMethod | undefined;
  /** Which line the fallback is told with while {@link fellBack}. */
  fellBackLine: string;
  /**
   * Every ACCEPTED session of this pairing that is still alive, request lanes and streams alike (shared across a
   * republish, which keeps the sessions). The fallback is told for as long as any of them stands in for the relay.
   */
  readonly live: Set<LiveSession>;
  readonly generation: Generation;
  /** The last tunnel lookup for this daemon, reused for {@link TUNNEL_LOOKUP_REUSE_MS}. */
  lookup: TunnelLookup | undefined;
}

const orderOf = (plan: WalkPlan) => (plan.fallsBackToPairedDirect ? DEFAULT_ORDER : carrierOrder(plan.preference));

export class CarrierRouter {
  readonly #entries = new Map<string, CarrierEntry>();
  /** The winner of each machine's race on this page: what every later walk for it dials alone. */
  readonly #sticky = new Map<string, StickyWinner>();
  /** The sticky winner that stopped answering, until the carrier that took over is told why. */
  readonly #stopped = new Map<string, StoppedCarrier>();
  /** The race being run for each machine now. */
  readonly #racing = new Map<string, RaceFlight>();
  /** The walks each machine's own sessions are on that no carrier has answered yet: what "Connecting…" is said from. */
  readonly #searching = new Map<string, Set<WalkPlan>>();
  /**
   * WHO MAY DECIDE (docs/relay-protocol.md, "Who may decide after an absence", says why). The first session that gets in
   * after an absence, whenever it was dialled, is the page's winner and starts a new era:
   *
   * 1. What a walk says counts only if its leg was dialled in the era that runs. An older walk keeps its own session and its
   *    own error, and changes nothing else.
   * 2. At that moment every other walk that is not in takes the winner as its next step, whatever it waits for: legs that
   *    heard nothing are closed, one that heard a word goes on and takes that way if it fails. Every race is settled.
   * 3. No absence, no new era: a page whose machine is there never comes here.
   */
  readonly #era = new Map<string, number>();
  /** Machines a session was dialled to while they were away, until one gets in. */
  readonly #away = new Set<string>();
  /** Counts accepted sessions: {@link LiveSession.order}. */
  #accepted = 0;
  /** Per machine: the newest one's count. */
  readonly #newest = new Map<string, number>();
  /** When Auto looks for a better way than the relay a page opened on, and that it moves there once. */
  readonly #ascent: Ascent;
  /** The machines a page is on a relay to under Auto, as the walk that carried it held them. */
  readonly #climbing = new Map<string, PairedDaemon>();
  /** Machines whose tunnel was looked at beside a silent relay: when, and whether one look opened (then it was the last). */
  readonly #looks = new Map<string, { at: number; opened: boolean }>();
  readonly #listeners = new Set<() => void>();
  /** Each machine's record as it was stored at its last rewalk: a transport keeps the one it was made with. */
  readonly #records = new Map<string, PairedDaemon>();
  readonly #dial: (url: string) => ReturnType<ReturnType<typeof createBrowserRelayDial>>;
  readonly #gate: OutageGate | undefined;
  /** Per machine: when each relay last said it holds no daemon for a session URL ({@link ABSENT_BELIEVED_MS}). */
  readonly #absent = new Map<string, Map<string, number>>();
  readonly #places: ProvingPlaces;

  /**
   * The hosted address once the directory answered, only to LABEL a published relay as Ferretry's. The wire names no
   * operator, so this comparison is the only thing that says whose relay carries a session — and the words a walk's
   * choice is built from ("Connected over …") are fixed when it is made, so a relay dialled BEFORE the answer arrived
   * would be called "your own" for as long as it carried. A walk therefore waits for the one read ({@link #labelled})
   * before it dials a published relay, and not for anything else: direct, WebRTC and a tunnel never wait on it.
   */
  #hostedLabel: string | undefined;

  /** The directory read has answered (or failed): the label is as known as it will ever be, so nothing waits again. */
  #labelSettled = false;

  /** Settles once the directory read has; never rejects, and the read is itself bounded, so a walk waits at most that long. */
  readonly #labelled: Promise<void>;

  constructor(private readonly deps: CarrierRouterDependencies) {
    this.#dial = createBrowserRelayDial({ openSocket: deps.openSocket, after: deps.after });
    this.#gate = deps.outages === undefined ? undefined : new OutageGate(deps.outages, deps.after, deps.now);
    this.#places = new ProvingPlaces(deps);
    this.#ascent = new Ascent({
      now: deps.now,
      after: deps.after,
      seen: () => deps.seen?.() !== false,
      wanted: daemonId => this.#wantsBetter(daemonId),
      look: (daemonId, signal) => this.#lookForBetter(daemonId, signal),
      move: (daemonId, to) => this.#moveUp(daemonId, to),
      homeAnswers: (daemonId, ms, signal) => this.#homeAnswers(daemonId, ms, signal),
      leave: daemonId => this.#moveBack(daemonId),
    });
    this.#labelled = deps.hostedRelay().then(
      url => {
        this.#hostedLabel = url;
        this.#labelSettled = true;
      },
      () => {
        this.#labelSettled = true;
      },
    );
  }

  /** The shell's carrier: every session to every daemon walks here; carrier control rides its own lane. */
  dialer(): CarrierDialer {
    return {
      id: 'connections',
      order: 0,
      dial: daemon => this.dial(daemon),
      control: {
        paths: CONTROL_PATHS,
        lane: daemon => this.#lane(daemon.daemon),
        dial: daemon => this.control(daemon),
        shares: daemon => this.#onIntroducersOnly(daemon.daemon),
      },
    };
  }

  /** One transport's view of the machine's lock, bound to the pairing the transport was made for. */
  #lane(daemonId: string): ReturnType<NonNullable<CarrierControl['lane']>> {
    const lock = this.deps.introducerLock?.(daemonId);
    return {
      // An unlock request, under a choice that has no way to the machine until the machine is unlocked.
      rides: (method, path) => {
        if (!UNLOCK_REQUESTS.has(`${method} ${path}`)) return false;
        const preference = this.#preference(daemonId);
        return (preference === 'webrtc' || preference === 'tunnel') && lock?.held() === true;
      },
      // Confirmed: the chosen carrier can be introduced again, so the very next request is its own.
      answered: (method, path, status) => {
        if (method !== 'POST' || path !== '/v1/unlock' || status < 200 || status >= 300) return;
        lock?.confirmed();
        this.#ascent.again(daemonId);
      },
    };
  }

  /** Whether this page holds sessions to the machine and each of them travels its own address or a relay. */
  #onIntroducersOnly(daemonId: string): boolean {
    const live = [...(this.#entries.get(daemonId)?.live ?? [])];
    return (
      live.length > 0 &&
      live.every(({ choice }) => choice.ok && (choice.method.kind === 'relay' || choice.method.kind === 'direct'))
    );
  }

  /**
   * PROVE EVERY HELD SESSION IS ALIVE, NOW (today's `DaemonCarrierRouter.checkLiveness`): a ping on each, a 4 s
   * deadline. For the moments the browser says the network may have changed under it; a dead session ends the way any
   * other dead session does (4408), and the next request redials.
   */
  checkLiveness(): void {
    for (const entry of this.#entries.values()) entry.generation.checkLiveness();
  }

  /** Somebody looks at the page again: a better way than the relay is looked for by a page that is seen, and by no other. */
  shown(): void {
    this.#ascent.shown();
  }

  /** The device is on another network: every WebRTC path of the one before is gone, and a better way is looked for anew. */
  networkChanged(): void {
    for (const daemonId of this.#entries.keys()) this.#ascent.anew(daemonId);
  }

  /** A ping on every held session, with the time its own link always has: a new guess about the line's speed is no new line. */
  askForLife(): void {
    for (const entry of this.#entries.values()) entry.generation.askForLife();
  }

  /**
   * The browser says the link changed or the page is shown again, or a person asked to retry: a walk stuck on the old
   * link holds nobody back, and what a relay said before this is not believed any more.
   */
  dialAgain(daemonId: string): void {
    this.#absent.delete(daemonId);
    this.#gate?.again(daemonId);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** What the walks measured for this daemon, or `undefined` before anything has been carried. */
  choice(daemonId: string): ConnectionChoice | undefined {
    return this.#entries.get(daemonId)?.choice;
  }

  /** Nothing has carried yet and a walk is looking: "connecting", as opposed to never having tried. */
  connecting(daemonId: string): boolean {
    return this.choice(daemonId) === undefined && this.#searching.has(daemonId);
  }

  #searches(daemonId: string, plan: WalkPlan, looking: boolean): void {
    const before = this.connecting(daemonId);
    if (looking) this.#searching.set(daemonId, (this.#searching.get(daemonId) ?? new Set<WalkPlan>()).add(plan));
    else this.#forgetSearch(daemonId, plan);
    if (this.connecting(daemonId) !== before) this.#announce();
  }

  #forgetSearch(daemonId: string, plan: WalkPlan): void {
    const walks = this.#searching.get(daemonId);
    if (walks?.delete(plan) === true && walks.size === 0) this.#searching.delete(daemonId);
  }

  /**
   * THE PREFERENCE CHANGED: forget the winner the old one chose, so the next session walks the new order.
   *
   * The entry is REPLACED rather than edited (today's `rewalk`): every session on it is closed, saying why, so no
   * request goes on crossing a carrier the person may just have excluded, and a walk still in flight finds its
   * generation ended and stops rather than deciding a winner under the old preference.
   */
  rewalk(daemonId: string): void {
    this.#renew(daemonId);
    // While the machine is away the new walk is tried now, not at the next retry: somebody has just asked for it.
    this.deps.outages?.retryNow(daemonId);
  }

  #renew(daemonId: string): void {
    const entry = this.#entries.get(daemonId);
    if (entry === undefined) return;
    this.#entries.set(daemonId, {
      published: entry.published,
      choice: undefined,
      fellBack: false,
      fellBackLine: RELAY_FALLBACK_LINE,
      live: new Set(),
      generation: new Generation(),
      lookup: entry.lookup,
    });
    this.#forgetWinner(daemonId);
    // A page that is open keeps the ways it was opened with; from here on it walks the ones stored now (a new tunnel).
    const stored = this.deps.stored?.(daemonId);
    if (stored !== undefined) this.#records.set(daemonId, stored);
    // Also said when a page moves to a new tunnel: the session layer knows its own fences by these exact words.
    entry.generation.end(PREFERENCE_CHANGED_REASON);
    // A peer connection found under the old preference is not kept open for a person who may have just excluded it.
    this.deps.webrtc?.release(daemonId);
    this.#announce();
  }

  /** The pairing went away: nothing about it is kept, and everything it holds or is still dialling ends. */
  clearDaemon(daemonId: string): void {
    this.#records.delete(daemonId);
    const entry = this.#entries.get(daemonId);
    if (entry === undefined) return;
    this.#entries.delete(daemonId);
    this.#away.delete(daemonId);
    this.#forgetWinner(daemonId);
    entry.generation.end(PAIRING_CLEARED_REASON);
    // Nothing keeps a peer-to-peer path open to a machine this browser no longer means to reach.
    this.deps.webrtc?.release(daemonId);
    this.#announce();
  }

  /** Whether Auto's page for this machine is on a relay, and there is something better to look for. */
  #wantsBetter(daemonId: string): boolean {
    const daemon = this.#climbing.get(daemonId);
    const entry = this.#entries.get(daemonId);
    if (daemon === undefined || entry === undefined || !this.#moves(daemonId)) return false;
    if (entry.live.size === 0 || entry.choice?.ok !== true || entry.choice.method.kind !== 'relay') return false;
    // It has just been told to go to the tunnel, and its first session there is on its way.
    if (this.#sticky.get(daemonId)?.method.kind === 'tunnel') return false;
    return this.deps.webrtc !== undefined || this.#tunnelOf(daemon) !== undefined;
  }

  #tunnelOf(daemon: PairedDaemon): ConnectionMethod | undefined {
    return daemonCarriers(this.#stored(daemon)).find(method => method.kind === 'tunnel');
  }

  /**
   * ONE LOOK FOR A BETTER WAY, beside the relay that carries: the machine's tunnel, and where it has none (or that one says
   * nothing) WebRTC. A way counts only once the machine itself said `ready` on it and answered a ping, soon enough to be worth it ({@link worthMoving}). Nothing of any
   * session crosses it yet, and why WebRTC did not come is told beside the relay's name.
   */
  async #lookForBetter(daemonId: string, signal: AbortSignal): Promise<LookOutcome> {
    const daemon = this.#climbing.get(daemonId);
    if (daemon === undefined) return 'nothing';
    const tunnel = this.#tunnelOf(daemon);
    const url = tunnel === undefined ? null : carrierSocketUrl(tunnel, daemonId);
    const worth = (ms: number): boolean => worthMoving(ms, this.deps.machineRtt?.last(daemonId));
    const overTunnel = url === null ? undefined : await this.#answers(this.#dial(url), signal);
    if (overTunnel !== undefined && worth(overTunnel)) return 'tunnel';
    const dialer = this.deps.webrtc;
    if (dialer === undefined || signal.aborted) return 'nothing';
    // Asked before the browser gathers anything: a page may have no client of Connections yet.
    if (this.deps.introduce?.(daemonId) === undefined) return 'nobody';
    try {
      const socket = await dialer.dial({ daemon: { daemonId }, request: this.#offer(daemonId), signal });
      const overWebRtc = await this.#answers(socket, signal);
      if (overWebRtc !== undefined && worth(overWebRtc)) return 'webrtc';
      throw new Error(overWebRtc === undefined ? WEBRTC_SILENT : WEBRTC_SLOWER);
    } catch (error) {
      if (signal.aborted) return 'nothing';
      // A terminal or a call may still be on the connection this page left for being slow: it ends with the last of them.
      if (!this.#carriedByWebRtc(daemonId)) dialer.release(daemonId);
      this.#sayWhyNot(daemonId, error instanceof Error ? error.message : String(error));
      return 'nothing';
    }
  }

  /**
   * Whether the machine speaks on this socket: its `ready` and its answer to one ping, within `withinMs`. How
   * long that answer took, or `undefined` when it does not.
   */
  #answers(
    socket: RelayCarrierSocket,
    signal: AbortSignal,
    withinMs = BETTER_WAY_ANSWERS_MS,
  ): Promise<number | undefined> {
    return new Promise<number | undefined>(resolve => {
      let over = false;
      let ready = false;
      let askedAt = 0;
      let took: number | undefined;
      const settle = (answers: number | undefined): void => {
        if (over) return;
        over = true;
        signal.removeEventListener('abort', abandoned);
        socket.close(1000, ONLY_ASKED);
        resolve(answers);
      };
      const abandoned = (): void => settle(undefined);
      signal.addEventListener('abort', abandoned);
      this.deps.after(withinMs, () => settle(undefined));
      socket.onOpen = () => {
        askedAt = this.deps.now();
        socket.sendText(HEARTBEAT_REQUEST);
      };
      socket.onText = text => {
        if (text === HEARTBEAT_RESPONSE) took ??= this.deps.now() - askedAt;
        if (ready && took !== undefined) settle(took);
      };
      socket.onBinary = bytes => {
        if (rendezvousRefusal(bytes) !== undefined) settle(undefined);
        ready = true;
        if (took !== undefined) settle(took);
      };
      socket.onClose = () => settle(undefined);
    });
  }

  /** The relay goes on carrying, and its line says why nothing faster does. */
  #sayWhyNot(daemonId: string, why: string): void {
    const entry = this.#entries.get(daemonId);
    const choice = entry?.choice;
    if (entry === undefined || choice?.ok !== true || choice.method.kind !== 'relay') return;
    if (choice.fallbackReason === why) return;
    entry.choice = notFaster(choice, why);
    const sticky = this.#sticky.get(daemonId);
    if (sticky !== undefined && sameCarrier(sticky.method, choice.method))
      this.#sticky.set(daemonId, { ...sticky, choice: notFaster(sticky.choice, why) });
    this.#announce();
  }

  /**
   * THE MOVE. Every new session is dialled over the better way from here on. The ones on the relay are told: whoever holds
   * one opens its next one first and ends the old one when nothing is under way on it. A session nobody can move without a
   * cut (a terminal, a call) stays where it is until it ends.
   */
  #moveUp(daemonId: string, to: 'webrtc' | 'tunnel'): void {
    const daemon = this.#climbing.get(daemonId);
    const entry = this.#entries.get(daemonId);
    if (daemon === undefined || entry?.choice?.ok !== true) return;
    entry.ground = entry.choice.method;
    if (to === 'tunnel') {
      const method = this.#tunnelOf(daemon);
      if (method === undefined) return;
      this.#sticky.set(daemonId, {
        method,
        choice: { ok: true, method, reason: MOVED_TO_TUNNEL, passedOver: [] },
      });
    }
    this.#tellRelayed(daemonId, entry);
    this.deps.after(STRAGGLERS_MS, () => this.#tellRelayed(daemonId, entry));
  }

  /** Whether the relay this page moved off speaks now, and no later than WebRTC does. It gets the time every relay session has. */
  async #homeAnswers(daemonId: string, webRtcMs: number, signal: AbortSignal): Promise<boolean> {
    const home = this.#entries.get(daemonId)?.ground;
    const url = home === undefined ? null : carrierSocketUrl(home, daemonId);
    if (url === null) return false;
    const took = await this.#answers(this.#dial(url), signal, RELAY_SESSION_DEADLINE_MS);
    return took !== undefined && took <= 1.5 * webRtcMs + 100;
  }

  /**
   * THE WAY BACK, while WebRTC still carries: new sessions are dialled over the relay again, and the ones on WebRTC are told, so
   * each opens its next one there before it ends. Waiting for WebRTC to die would leave the page with nothing while a slow line
   * opens a new connection.
   */
  #moveBack(daemonId: string): void {
    const entry = this.#entries.get(daemonId);
    if (entry === undefined || !this.#moves(daemonId)) return;
    const tell = (): void => {
      if (this.#holding(daemonId, entry.generation) === undefined || this.#ascent.onWebRtc(daemonId)) return;
      for (const session of [...entry.live]) if (session.method.kind === 'webrtc') session.move();
    };
    tell();
    this.deps.after(STRAGGLERS_MS, tell);
  }

  #carriedByWebRtc(daemonId: string): boolean {
    return [...(this.#entries.get(daemonId)?.live ?? [])].some(session => session.method.kind === 'webrtc');
  }

  /** The last session on a connection this page has left is over: so is the connection. A look that found it uses it, and ends it itself. */
  #letGo(daemonId: string): void {
    if (!this.#moves(daemonId) || this.#ascent.onWebRtc(daemonId) || this.#ascent.looking(daemonId)) return;
    if (!this.#carriedByWebRtc(daemonId)) this.deps.webrtc?.release(daemonId);
  }

  #tellRelayed(daemonId: string, entry: CarrierEntry): void {
    if (this.#holding(daemonId, entry.generation) === undefined) return;
    const better = this.#webRtcStands(daemonId) || this.#sticky.get(daemonId)?.method.kind === 'tunnel';
    if (!better || !this.#moves(daemonId)) return;
    for (const session of [...entry.live]) if (session.method.kind === 'relay') session.move();
  }

  /** Whether this page is on WebRTC under Auto and the connection is up; one that is not has fallen, and that is counted. */
  #webRtcStands(daemonId: string): boolean {
    if (!this.#ascent.onWebRtc(daemonId)) return false;
    if (this.deps.webrtc?.standing(daemonId) === true) return true;
    this.#ascent.fell(daemonId);
    return false;
  }

  /** Nothing the page learned about which carrier won is kept: the next walk races again. */
  #forgetWinner(daemonId: string): void {
    this.#absent.delete(daemonId);
    this.#ascent.forget(daemonId);
    this.#climbing.delete(daemonId);
    this.#looks.delete(daemonId);
    this.#sticky.delete(daemonId);
    this.#stopped.delete(daemonId);
    this.#racing.get(daemonId)?.settle();
  }

  /** A dial for one session to this daemon, over the preference's walk. */
  dial(paired: PairedDaemon): CarrierDial {
    return events => {
      const daemon = this.#stored(paired);
      // The preference is read once per session, so one walk never mixes two.
      const plan = this.#plan(daemon.daemon);
      const entry = this.#entry(daemon);
      return walkingDial(
        this.deps,
        failures => this.#gated(daemon, plan, entry, failures, purposeOf(events)),
        this.#observer(daemon, plan, true, entry),
        this.#scope(daemon.daemon, entry, plan),
      )(events);
    };
  }

  /** The walk, once the machine is thought to be there or this walk is the one that asks for it ({@link OutageGate}). */
  async *#gated(
    daemon: PairedDaemon,
    plan: WalkPlan,
    entry: CarrierEntry,
    failures: readonly LegFailure[],
    purpose: WalkPurpose,
  ): AsyncGenerator<WalkStep> {
    const races = this.#races(daemon, plan);
    const tunnel =
      races || plan.preference === 'tunnel'
        ? daemonCarriers(daemon).find(method => method.kind === 'tunnel')
        : undefined;
    plan.turn = this.#gate?.enter(daemon.daemon, purpose, entry.live.size > 0, tunnel !== undefined);
    let said = await plan.turn?.admitted();
    while (said === 'try' && tunnel !== undefined) {
      const look = this.#leg(daemon, tunnel, plan, true);
      plan.entered = true;
      plan.raceable = races;
      if (look.kind === 'leg')
        yield {
          kind: 'leg',
          leg: { ...look.leg, silentMs: TUNNEL_TRY_EVERY_MS, quiet: opened => plan.turn?.looked(opened) },
        };
      plan.entered = false;
      said = await plan.turn?.admitted();
    }
    if (said !== undefined && said !== 'try') {
      plan.waitedOut = said;
      return;
    }
    plan.entered = true;
    plan.letAt = this.deps.now();
    // The race of a walk before it, stuck for as long, holds nobody any more (up to 49 s): who waited on it joins this one's.
    if (plan.turn?.asks() === true) this.#racing.get(daemon.daemon)?.settle();
    for await (const step of this.#steps(daemon, plan, entry, failures))
      yield races && tunnel !== undefined ? this.#lookingOut(daemon, plan, step, tunnel) : step;
  }

  /**
   * A SILENT RELAY DOES NOT HIDE A TUNNEL THAT IS BACK. A relay that opens and says nothing is given 45 s, because a slow
   * link may need them, and until a walk has ended with nothing the page does not know that the machine is away
   * ({@link OutageGate}). So once a page that had a session and has none has waited {@link ATTEMPT_LASTS_MS}, the tunnel
   * is looked at beside the relay, as a gate's stream does: every {@link TUNNEL_TRY_EVERY_MS} for the whole page, no
   * relay dial, no failure anybody hears of, and one that opened and proved nothing is the last. The relay's own dial goes
   * on, and nobody calls the machine away: what speaks first carries the session.
   */
  #lookingOut(daemon: PairedDaemon, plan: WalkPlan, step: WalkStep, tunnel: ConnectionMethod): WalkStep {
    const daemonId = daemon.daemon;
    const relay = step.kind === 'race' || (step.kind === 'leg' && step.leg.method.kind === 'relay');
    if (!relay || !this.#newest.has(daemonId)) return step;
    const waited = this.deps.now() - (plan.letAt ?? this.deps.now());
    const look = {
      method: tunnel,
      afterMs: Math.max(ATTEMPT_LASTS_MS - waited, TUNNEL_TRY_EVERY_MS),
      everyMs: TUNNEL_TRY_EVERY_MS,
      leg: (): WalkLeg | undefined => {
        const held = this.#looks.get(daemonId);
        const now = this.deps.now();
        if (held !== undefined && (held.opened || now - held.at < TUNNEL_TRY_EVERY_MS)) return undefined;
        // Known to be away, the gate sees to it; and a page with a live session is missing nothing.
        if (this.#isAway(daemonId) || (this.#entries.get(daemonId)?.live.size ?? 0) > 0) return undefined;
        const found = this.#leg(daemon, tunnel, plan, true);
        if (found.kind !== 'leg') return undefined;
        const mine = { at: now, opened: false };
        this.#looks.set(daemonId, mine);
        plan.lookedOut = true;
        return {
          ...found.leg,
          silentMs: TUNNEL_TRY_EVERY_MS,
          quiet: (opened: boolean) => {
            if (opened) mine.opened = true;
          },
        };
      },
    };
    return step.kind === 'race'
      ? { ...step, look }
      : {
          kind: 'race',
          lead: (step as Extract<WalkStep, { readonly kind: 'leg' }>).leg,
          headStartMs: RELAY_SESSION_DEADLINE_MS,
          follower: () => Promise.resolve(undefined),
          alone: true,
          look,
        };
  }

  /** A dial for a carrier-control session: the introducers only, and no winner remembered (R634). */
  control(paired: PairedDaemon): CarrierDial {
    return events => {
      const daemon = this.#stored(paired);
      const plan = this.#plan(daemon.daemon);
      const entry = this.#entry(daemon);
      return walkingDial(
        this.deps,
        () => this.#introducers(daemon),
        this.#observer(daemon, plan, false, entry),
        this.#scope(daemon.daemon, entry, plan),
      )(events);
    };
  }

  /** Whether this walk's tunnel is followed by a relay: the race decides between them. */
  #races(daemon: PairedDaemon, plan: WalkPlan): boolean {
    const order = orderOf(plan);
    return (
      plan.preference !== 'tunnel' &&
      order.indexOf('tunnel') >= 0 &&
      order.indexOf('relay') > order.indexOf('tunnel') &&
      daemonCarriers(daemon).some(method => method.kind === 'tunnel')
    );
  }

  #eraOf(daemonId: string): number {
    return this.#era.get(daemonId) ?? 0;
  }

  /** Whether what was dialled in `era` still counts: no absence has ended since. Nothing dialled is as true as ever. */
  #speaks(daemonId: string, era: number | undefined): boolean {
    return era === undefined || era === this.#eraOf(daemonId);
  }

  /** A leg of `plan` is dialled now, in the era this answers. */
  #dialling(daemonId: string, plan: WalkPlan | undefined): number {
    const era = this.#eraOf(daemonId);
    if (plan === undefined) return era;
    plan.era = era;
    if (this.#isAway(daemonId)) this.#away.add(daemonId);
    return era;
  }

  /** An absence is what the connection model calls one: a session that has not noticed yet does not end it. */
  #isAway(daemonId: string): boolean {
    return this.deps.outages?.state(daemonId).kind === 'reconnecting';
  }

  /** The first session after an absence is in, over `winner`: {@link #era}, rule 2. */
  #newEra(daemon: PairedDaemon, winner: ConnectionMethod): void {
    for (const plan of [...(this.#searching.get(daemon.daemon) ?? [])]) {
      if (plan.entered !== true) continue;
      plan.leads?.settle();
      const step = this.#leg(daemon, winner, plan);
      if (step.kind === 'leg') plan.socket?.follow(step.leg);
    }
  }

  /** This walk's record: the one read at the last rewalk while it is still the same pairing, else the transport's own. */
  #stored(paired: PairedDaemon): PairedDaemon {
    const now = this.#records.get(paired.daemon);
    return now?.deviceId === paired.deviceId && now.address === paired.address ? now : paired;
  }

  #preference(daemonId: string): CarrierPreference {
    return this.deps.preference?.(daemonId) ?? DEFAULT_CARRIER_PREFERENCE;
  }

  #plan(daemonId: string): WalkPlan {
    const preference = this.#preference(daemonId);
    return {
      preference,
      fallsBackToPairedDirect: preference === 'relay' && this.deps.chosen?.(daemonId) === false,
      moves: this.#moves(daemonId),
    };
  }

  /**
   * Whether this machine's page may move off a relay once (Auto's ascent, §15): Auto chosen, or NOTHING chosen. Nothing chosen
   * opens exactly as it always did (the tunnel raced against the relay, the paired direct address last), so a first drawing is
   * no slower; only the move afterwards is Auto's.
   */
  #moves(daemonId: string): boolean {
    return this.#preference(daemonId) === 'auto' || this.deps.chosen?.(daemonId) === false;
  }

  /**
   * The line a surface says while this daemon is carried by the paired direct address because the relay could not be
   * reached — for as long as ANY live session of it (a request lane, a bulk lane, a stream) stands in for the relay —
   * or `undefined` once none does (the relay carries it, or nothing has been carried).
   */
  relayFallback(daemonId: string): string | undefined {
    const entry = this.#entries.get(daemonId);
    return entry?.fellBack === true ? entry.fellBackLine : undefined;
  }

  /**
   * Where one walk belongs: the ENTRY it started on (today's `#assertCurrent(entry)`). An unpair, a re-pair, a new
   * preference or a republish replaces that entry, and from then on the walk dials nothing more and decides nothing:
   * it carries the set the daemon has since corrected. Its sessions belong to the generation, so a republish leaves
   * those on a still-published carrier open.
   */
  #scope(daemonId: string, entry: CarrierEntry, plan: WalkPlan): WalkScope {
    return {
      stale: () =>
        entry.generation.endedWith() ?? (this.#entries.get(daemonId) === entry ? undefined : STALE_WALK_REASON),
      pairingEnded: () =>
        this.#holding(daemonId, entry.generation) === undefined
          ? (entry.generation.endedWith() ?? STALE_WALK_REASON)
          : undefined,
      track: socket => {
        plan.socket = socket;
        return entry.generation.track(socket);
      },
    };
  }

  #entry(daemon: PairedDaemon): CarrierEntry {
    const carriers = daemonCarriers(daemon);
    const published = JSON.stringify(carriers);
    const current = this.#entries.get(daemon.daemon);
    if (current !== undefined && current.published === published) return current;
    if (current === undefined) {
      const entry: CarrierEntry = {
        published,
        choice: undefined,
        fellBack: false,
        fellBackLine: RELAY_FALLBACK_LINE,
        live: new Set(),
        generation: new Generation(),
        lookup: undefined,
      };
      this.#entries.set(daemon.daemon, entry);
      return entry;
    }
    // A REPUBLISH IS NOT A RE-PAIR (today's `#refreshed`): what the new set still names is kept — its sessions and a
    // winner on it — and a direct or WebRTC winner no set can name keeps itself and its sessions. Everything else is
    // closed, saying so, and a walk on the replaced entry stops before its next dial.
    const chosen = current.choice;
    const winner = chosen?.ok === true ? chosen.method : undefined;
    const named = (method: ConnectionMethod): boolean => carriers.some(listed => sameCarrier(listed, method));
    // The live set belongs to the pairing, not to the entry, and is the one source of truth for the fallback: while any
    // accepted session still stands in for the relay, a republish keeps the disclosure, the direct choice it shows AND
    // the stand-in itself, whether or not the remembered winner survived (a lost request lane forgets it; a lane is not
    // every lane). What is kept follows the live set, not the winner: the paired direct address is positively marked and
    // no publication can revoke it, so omitting it is not a withdrawal — unless the person has since CHOSEN a carrier
    // (the unchosen default is the only fallback), which withdraws what that choice excludes.
    const standingIn = [...current.live].filter(live => live.standsIn);
    const paired = this.#plan(daemon.daemon).fallsBackToPairedDirect ? pairedDirect(daemon) : undefined;
    const standsInFor = (method: ConnectionMethod): boolean =>
      standingIn.length > 0 && paired !== undefined && sameCarrier(method, paired);
    const outlives = (method: ConnectionMethod): boolean =>
      (winner !== undefined && outlivesRepublish(winner) && sameCarrier(method, winner)) || standsInFor(method);
    const kept = winner !== undefined && (named(winner) || outlivesRepublish(winner));
    const entry: CarrierEntry = {
      published,
      choice: kept ? chosen : standingIn.at(-1)?.choice,
      fellBack: (current.fellBack && kept) || standingIn.length > 0,
      ground: current.ground,
      fellBackLine: standingIn.at(-1)?.line ?? current.fellBackLine,
      live: current.live,
      generation: current.generation,
      lookup: current.lookup,
    };
    this.#entries.set(daemon.daemon, entry);
    current.generation.withdraw(method => named(method) || outlives(method), WITHDRAWN_CARRIER_REASON);
    this.#announce();
    return entry;
  }

  /**
   * WebRTC as a leg (R677): one data channel on the connection to this daemon, signalled through an introducer. The
   * channel is a socket like any other, so the same session runs over it; a dial that fails or finds no path in 8 s
   * ends the leg with the sentence the dial gave, and the walk goes on to the relay.
   */
  #webrtcLeg(daemon: PairedDaemon, dialer: NonNullable<CarrierRouterDependencies['webrtc']>): WalkLeg {
    return {
      method: WEBRTC,
      deadlineMs: WEBRTC_LEG_DEADLINE_MS,
      open: () => {
        const abort = new AbortController();
        const request = this.#offer(daemon.daemon);
        return deferredSocket(dialer.dial({ daemon: { daemonId: daemon.daemon }, request, signal: abort.signal }), () =>
          abort.abort(),
        );
      },
    };
  }

  /**
   * How an offer to this machine is sent. Who to ask through is looked up per offer: the dialer keeps the request of its first
   * attempt for later ones, and a page's first walk may run before Connections has a client.
   */
  #offer(daemonId: string): IntroducerRequest {
    return async (path, init) => {
      const through = this.deps.introduce?.(daemonId);
      if (through === undefined) throw new NobodyToAskError(NO_WEBRTC_INTRODUCER);
      return await through(path, init);
    };
  }

  #saidAbsent(daemonId: string, url: string): boolean {
    const at = this.#absent.get(daemonId)?.get(url);
    return at !== undefined && this.deps.now() - at < ABSENT_BELIEVED_MS;
  }

  /** `plan`: the walk it is dialled for; absent on the carrier-control lane, which decides nothing. `look`: refused, it is not asked again. */
  #leg(daemon: PairedDaemon, method: ConnectionMethod, plan?: WalkPlan, look = false): WalkStep {
    let era: number | undefined;
    const dialling = (): void => {
      era = this.#dialling(daemon.daemon, plan);
    };
    const dated = (leg: WalkLeg): WalkStep => ({
      kind: 'leg',
      leg: {
        ...leg,
        era: () => era,
        open: () => {
          dialling();
          return leg.open();
        },
      },
    });
    if (method.kind === 'webrtc') {
      const dialer = this.deps.webrtc;
      return dialer === undefined
        ? { kind: 'untried', method, detail: WEBRTC_UNAVAILABLE }
        : dated(this.#webrtcLeg(daemon, dialer));
    }
    const url = carrierSocketUrl(method, daemon.daemon);
    if (url === null) return { kind: 'untried', method, detail: 'this daemon fingerprint cannot address a session' };
    return dated({
      method,
      // The relay counts by daemon, not by address, and refuses in words: only a direct or tunnel address has places.
      open: () => {
        if (this.#saidAbsent(daemon.daemon, url)) return knownAbsent();
        if (method.kind === 'relay') return this.#dial(url);
        const dial = (): RelayCarrierSocket => {
          // One that waited for its place is dialled now, whatever era it began to wait in.
          dialling();
          return this.#dial(url);
        };
        return this.#places.dial(url, dial, !look);
      },
      // A tunnel is a remote carrier like the relay, not a LAN address: it gets the direct cap, never the 4 s direct floor.
      deadlineMs:
        method.kind === 'relay'
          ? RELAY_SESSION_DEADLINE_MS
          : method.kind === 'tunnel'
            ? DIRECT_ACCEPT_CAP_MS
            : directAcceptDeadlineMs(this.deps.machineRtt?.last(daemon.daemon)),
    });
  }

  /**
   * The walk, plus one more chance for a direct address whose deadline was a guess: with no relay to fall back on, a
   * direct leg that missed a deadline shorter than {@link DIRECT_ACCEPT_CAP_MS} is dialled once more with the full cap,
   * because nothing else can carry the session. A remembered round trip is a guess too: it may have been measured over
   * another link (a clean LAN, then a 2 s mobile one), where it gives the 4 s floor to a handshake that needs 5-9 s. A
   * leg already given the cap is not dialled again, and a relay that follows is never kept waiting for it.
   */
  async *#steps(
    daemon: PairedDaemon,
    plan: WalkPlan,
    entry: CarrierEntry,
    failures: readonly LegFailure[],
  ): AsyncGenerator<WalkStep> {
    const remembers = this.deps.machineRtt !== undefined;
    const direct: WalkLeg[] = [];
    let relayed = false;
    for await (const step of this.#candidates(daemon, plan, entry)) {
      if (step.kind === 'race') {
        // Only a follower that resolves to a relay is a relay to fall back on.
        yield {
          ...step,
          follower: async () => {
            const leg = await step.follower();
            if (leg !== undefined) relayed = true;
            return leg;
          },
        };
        continue;
      }
      yield step;
      if (step.kind !== 'leg') continue;
      if (step.leg.method.kind === 'relay') relayed = true;
      else if (step.leg.method.kind === 'direct') direct.push(step.leg);
    }
    if (!remembers || relayed) return;
    // Only a leg that ran out its own deadline was a guess: a refusal (4429, 4403) is the daemon's answer, and asking
    // again with a fresh budget would multiply the dials the refusal already bounded.
    const timedOut = (leg: WalkLeg): boolean =>
      failures.some(failure => failure.acceptanceDeadline === true && sameCarrier(failure.method, leg.method));
    // `retryOf`: the busy budget the first dial spent is the same one this dial draws on.
    for (const leg of direct.filter(leg => leg.deadlineMs < DIRECT_ACCEPT_CAP_MS && timedOut(leg)))
      yield { kind: 'leg', leg: { ...leg, deadlineMs: DIRECT_ACCEPT_CAP_MS, retryOf: leg } };
  }

  /**
   * The walk: the page's winner first, then the preference's order (today's `#candidates`).
   *
   * WHERE A PUBLISHED TUNNEL IS FOLLOWED BY A RELAY (the unchosen default, and Auto) THE TWO ARE RACED ONCE PER PAGE
   * (§15): the first walk runs one `race` step, the tunnel dialled now and the relay after a head start
   * ({@link raceHeadStartMs}) or at once if the tunnel fails first, and the first socket to deliver a frame carries the
   * session. That winner is the page's ({@link StickyWinner}): every later walk dials it ALONE, and a walk that starts
   * while the race runs waits for it. The loser is dialled only after the winner fails. Never under "Tunnel only" or
   * "Relay only", which have nothing to race.
   */
  async *#candidates(daemon: PairedDaemon, plan: WalkPlan, entry: CarrierEntry): AsyncGenerator<WalkStep> {
    const authored = daemonCarriers(daemon);
    const order = orderOf(plan);
    const raceable = this.#races(daemon, plan);
    plan.raceable = raceable;
    // A direct address standing in for an unreachable relay is never the remembered winner: the relay is tried first
    // again, so the walk flips back the moment it answers. In a raced walk the tunnel and the relay are the page's
    // sticky winner's to decide, not the last choice's.
    const said = entry.choice?.ok === true && !entry.fellBack ? entry.choice.method : undefined;
    // Auto never waits for WebRTC: it is dialled only while it stands. Once it fell, the relay it moved off is dialled at once.
    const auto = plan.moves;
    const stands = auto && this.#webRtcStands(daemon.daemon);
    const remembered = auto && (said === undefined || said.kind === 'webrtc') ? (entry.ground ?? undefined) : said;
    const winner = raceable && remembered !== undefined && racesAgainstTheRelay(remembered) ? undefined : remembered;
    // The relays the walk would dial, resolved once: the published ones (labelled from the directory's answer, so awaited
    // here and only here — see #hostedLabel) or else the hosted fallback; `plan.why` says when there are none.
    let relays: Promise<readonly ConnectionMethod[]> | undefined;
    const relayMethods = (): Promise<readonly ConnectionMethod[]> =>
      (relays ??= (async (): Promise<readonly ConnectionMethod[]> => {
        if (!this.#labelSettled && authored.some(method => method.kind === 'relay')) await this.#labelled;
        const published = daemonCarriers(daemon, this.#hostedLabel).filter(method => method.kind === 'relay');
        if (published.length > 0) return published;
        if (relaySwitchedOff(daemon)) {
          // The machine said its relay is off: nothing is dialled, and nothing is undetermined about it.
          plan.why = RELAY_UNAVAILABLE;
          plan.relayUndetermined = false;
          return [];
        }
        const hosted = hostedRelayFallback(daemon, await this.deps.hostedRelay());
        if (hosted !== undefined) return [hosted];
        plan.why = RELAY_UNAVAILABLE;
        plan.relayUndetermined = (await this.deps.relayUndetermined?.()) === true;
        return [];
      })());
    // The page's winner of the race, tried first and alone: the race is not run again while it stands.
    const sticky = raceable ? await this.#stickyWinner(daemon, authored, relayMethods) : undefined;
    if (stands) yield this.#leg(daemon, WEBRTC, plan);
    const first = sticky?.method ?? winner;
    if (first !== undefined) yield this.#leg(daemon, first, plan);
    for (const kind of order) {
      if (kind === 'webrtc') {
        if (this.deps.webrtc === undefined) plan.why = WEBRTC_UNAVAILABLE;
        if (first === undefined || !sameCarrier(WEBRTC, first)) yield this.#leg(daemon, WEBRTC, plan);
        continue;
      }
      if (raceable && (kind === 'tunnel' || kind === 'relay')) {
        // The tunnel and the relay after it are one slot, run where the tunnel stands in the order.
        if (kind === 'tunnel') yield* this.#raced(daemon, plan, entry, authored, relayMethods, sticky);
        continue;
      }
      if (kind === 'relay') {
        for (const method of await relayMethods())
          if (first === undefined || !sameCarrier(method, first)) yield this.#leg(daemon, method, plan);
        continue;
      }
      if (plan.preference === 'direct') {
        const open = directAddresses(daemon).filter(address => opensFromHere(address));
        if (open.length === 0) plan.why = DIRECT_BLOCKED;
        for (const daemonUrl of open) {
          const method: ConnectionMethod = { kind: 'direct', daemonUrl };
          if (first === undefined || !sameCarrier(method, first)) yield this.#leg(daemon, method, plan);
        }
        continue;
      }
      const ofKind = authored.filter(method => method.kind === kind);
      for (const method of ofKind)
        if (first === undefined || !sameCarrier(method, first)) yield this.#leg(daemon, method, plan);
      if (kind === 'tunnel') {
        if (plan.preference !== 'tunnel') continue;
        // A tunnel is TRIED when the daemon published one (the kept one first). Under "Tunnel only", when there is none
        // or the one kept did not carry (the walk only gets here once it did not), the daemon is ASKED before the walk
        // gives up: a hostname re-provisioned since, or a tunnel this browser never heard of, is dialled straight away.
        const tried = first?.kind === 'tunnel' ? [...ofKind, first] : ofKind;
        const learned = await this.#lookupTunnel(daemon, entry);
        if (learned !== undefined && !tried.some(method => sameCarrier(method, learned))) {
          this.deps.learned?.(daemon.daemon, learned);
          yield this.#leg(daemon, learned, plan);
          continue;
        }
        if (tried.length === 0)
          plan.why = this.deps.tunnelSwitchedOff?.(daemon.daemon)
            ? TUNNEL_SWITCHED_OFF
            : noTunnelReason((await this.deps.tunnelService?.()) ?? 'unavailable');
      }
    }
    // The unchosen default, and the relay carried nothing: the direct address this device paired over (that exact one;
    // nothing discovered, published later or guessed) is the last leg. A device with no such address gets no leg.
    const paired = plan.fallsBackToPairedDirect ? pairedDirect(daemon) : undefined;
    if (paired !== undefined) yield this.#leg(daemon, paired, plan);
  }

  /**
   * THE TUNNEL AND THE RELAY AFTER IT, AS ONE SLOT OF THE WALK. With the page's winner known (`sticky`, or one a race
   * running on another walk decided while this one waited) the winner is dialled alone and the rest follow only when it
   * fails. Otherwise this walk runs the race ({@link raceHeadStartMs}) and every walk behind it waits for the answer.
   */
  async *#raced(
    daemon: PairedDaemon,
    plan: WalkPlan,
    entry: CarrierEntry,
    authored: readonly ConnectionMethod[],
    relayMethods: () => Promise<readonly ConnectionMethod[]>,
    known: StickyWinner | undefined,
  ): AsyncGenerator<WalkStep> {
    const tunnels = authored.filter(method => method.kind === 'tunnel');
    let sticky = known;
    if (sticky === undefined) {
      const joined = await this.#joinRace(daemon, plan, entry, authored, relayMethods);
      if (joined === 'stale') return;
      if (joined !== 'lead') {
        sticky = joined;
        yield this.#leg(daemon, joined.method, plan);
      }
    }
    if (sticky !== undefined) {
      // The winner went first; the others are what is left if it fails.
      const winner = sticky.method;
      for (const method of tunnels) if (!sameCarrier(method, winner)) yield this.#leg(daemon, method, plan);
      for (const method of await relayMethods())
        if (!sameCarrier(method, winner)) yield this.#leg(daemon, method, plan);
      return;
    }
    const lead = this.#leg(daemon, tunnels[0] as ConnectionMethod, plan);
    if (lead.kind === 'leg') {
      yield {
        kind: 'race',
        lead: lead.leg,
        headStartMs: raceHeadStartMs(this.deps.machineRtt?.last(daemon.daemon)),
        follower: async () => {
          const relay = (await relayMethods())[0];
          const leg = relay === undefined ? undefined : this.#leg(daemon, relay, plan);
          return leg?.kind === 'leg' ? leg.leg : undefined;
        },
      };
    } else yield lead;
    // The race's follower is the first relay (dialled in it, or owed by it): never a second time here.
    for (const method of tunnels.slice(1)) yield this.#leg(daemon, method, plan);
    for (const method of (await relayMethods()).slice(1)) yield this.#leg(daemon, method, plan);
  }

  /**
   * The page's winner for this machine, when the daemon still publishes its carrier. A winner the republished set no
   * longer names is forgotten (its sessions were closed with the carrier), so the next walk races again.
   */
  async #stickyWinner(
    daemon: PairedDaemon,
    authored: readonly ConnectionMethod[],
    relayMethods: () => Promise<readonly ConnectionMethod[]>,
  ): Promise<StickyWinner | undefined> {
    const sticky = this.#sticky.get(daemon.daemon);
    if (sticky === undefined) return undefined;
    const listed = sticky.method.kind === 'tunnel' ? authored : await relayMethods();
    if (listed.some(method => sameCarrier(method, sticky.method))) return sticky;
    if (this.#sticky.get(daemon.daemon) === sticky) this.#sticky.delete(daemon.daemon);
    return undefined;
  }

  /**
   * ONE RACE PER MACHINE AT A TIME. A walk with no winner to use either finds a race already running for the machine and
   * waits for its answer, or becomes the race (`plan.leads`). A race that is never answered (its walk was abandoned) is
   * waited on for {@link RACE_JOIN_CAP_MS} and then given up on, so one lost walk cannot hold the page.
   */
  async #joinRace(
    daemon: PairedDaemon,
    plan: WalkPlan,
    entry: CarrierEntry,
    authored: readonly ConnectionMethod[],
    relayMethods: () => Promise<readonly ConnectionMethod[]>,
  ): Promise<StickyWinner | 'lead' | 'stale'> {
    const daemonId = daemon.daemon;
    for (;;) {
      const decided = await this.#stickyWinner(daemon, authored, relayMethods);
      if (decided !== undefined) return decided;
      if (this.#current(daemonId, entry) === undefined) return 'stale';
      const running = this.#racing.get(daemonId);
      if (running === undefined) {
        if (plan.over === true) return 'stale';
        plan.leads = this.#startRace(daemonId);
        return 'lead';
      }
      let gaveUp = false;
      await Promise.race([
        running.settled,
        new Promise<void>(resolve =>
          this.deps.after(RACE_JOIN_CAP_MS, () => {
            gaveUp = true;
            resolve();
          }),
        ),
      ]);
      if (gaveUp && this.#racing.get(daemonId) === running) this.#racing.delete(daemonId);
    }
  }

  #startRace(daemonId: string): RaceFlight {
    let end: () => void = () => undefined;
    const settled = new Promise<void>(resolve => {
      end = resolve;
    });
    const flight: RaceFlight = {
      settled,
      settle: () => {
        end();
        if (this.#racing.get(daemonId) === flight) this.#racing.delete(daemonId);
      },
    };
    this.#racing.set(daemonId, flight);
    return flight;
  }

  /**
   * WHERE IS THIS DAEMON'S TUNNEL NOW? Asked of the daemon itself, over an introducer (R636, §15 "Tunnel only"): one
   * `GET /v1/tunnel` (carrier control, so it never rides the tunnel it asks about, whatever the preference), whose
   * answer says where the tunnel is when it is up. Under "Tunnel only" there is nothing else to ask: a tunnel this
   * browser lost, or one the daemon re-provisioned, is found here.
   *
   * Asked once per {@link TUNNEL_LOOKUP_REUSE_MS}, joined while in flight, and never thrown: a lookup that fails
   * answers nothing, and a tunnel this browser already keeps is not dropped because of it. With no client to ask
   * through yet nothing is asked and nothing is remembered, so the first walk after one arrives asks.
   */
  async #lookupTunnel(daemon: PairedDaemon, entry: CarrierEntry): Promise<TunnelCarrier | undefined> {
    const request = this.deps.introduce?.(daemon.daemon);
    if (request === undefined) return undefined;
    const now = this.deps.now();
    const held = entry.lookup;
    if (held !== undefined && now - held.at < TUNNEL_LOOKUP_REUSE_MS) return await held.answer;
    let refusedForLock = false;
    const answer = this.#readTunnel(request, () => {
      refusedForLock = true;
    }).catch(() => undefined);
    entry.lookup = { at: now, answer };
    const found = await answer;
    // A locked machine's refusal is not an answer about its tunnel: it is asked again as soon as it is unlocked.
    if (refusedForLock && entry.lookup?.answer === answer) entry.lookup = undefined;
    return found;
  }

  async #readTunnel(request: IntroducerRequest, refusedForLock: () => void): Promise<TunnelCarrier | undefined> {
    const timeout = new AbortController();
    this.deps.after(TUNNEL_LOOKUP_TIMEOUT_MS, () => timeout.abort());
    const response = await request(TUNNEL_PATH, { cache: 'no-store', signal: timeout.signal });
    if (!response.ok) {
      const said = (await response.json().catch(() => undefined)) as { readonly code?: unknown } | undefined;
      if (said?.code === UNLOCK_REQUIRED_CODE) refusedForLock();
      return undefined;
    }
    const view = TunnelStatusViewSchema.safeParse(await response.json().catch(() => undefined));
    // An answer that is not a tunnel status finds nothing, and keeps nothing.
    return view.success ? (keptTunnel(view.data) ?? undefined) : undefined;
  }

  /** The carriers that introduce (today's `#introducers`): direct and relay, the hosted one when none is published. */
  async *#introducers(daemon: PairedDaemon): AsyncGenerator<WalkStep> {
    const authored = daemonCarriers(daemon).filter(introducer);
    for (const method of authored) yield this.#leg(daemon, method);
    if (authored.some(method => method.kind === 'relay')) return;
    const hosted = hostedRelayFallback(daemon, await this.deps.hostedRelay());
    if (hosted !== undefined) yield this.#leg(daemon, hosted);
  }

  /** The walk's own entry while it is still the pairing's (today's `#assertCurrent`); `undefined` once replaced. */
  #current(daemonId: string, entry: CarrierEntry): CarrierEntry | undefined {
    if (entry.generation.endedWith() !== undefined) return undefined;
    return this.#entries.get(daemonId) === entry ? entry : undefined;
  }

  /**
   * The pairing's entry while `generation` is still its generation. An accepted session outlives a republish that
   * still names its carrier, so what it reports lands on the entry that holds it now, never on the replaced one.
   */
  #holding(daemonId: string, generation: Generation): CarrierEntry | undefined {
    if (generation.endedWith() !== undefined) return undefined;
    const entry = this.#entries.get(daemonId);
    return entry?.generation === generation ? entry : undefined;
  }

  /**
   * `decides` is false for the carrier-control lane, which rides the introducers (direct or relay) whatever the preference
   * and so is never the carrier the connection is on: it feeds the live stats nothing, or its relay pings would name
   * "Relay" beside a connection card that shows the tunnel the page's own sessions are on.
   */
  #observer(daemon: PairedDaemon, plan: WalkPlan, decides: boolean, walked: CarrierEntry) {
    const probes: ConnectionProbe[] = [];
    const daemonId = daemon.daemon;
    /** THE ONE CHECK of {@link CarrierRouter.#era}: what the page and other walks hear is told from these alone. */
    const speaks = (era: number | undefined): boolean => this.#speaks(daemonId, era);
    const met = new Map<ConnectionProbe, LegFailure>();
    /** The newest session of this machine when a failure was heard. */
    const heard = new Map<LegFailure, number | undefined>();
    /** And that the machine is away, or not ours, is told only by what was heard since the newest session got in. */
    const counts = (failure: LegFailure): boolean =>
      speaks(failure.era) && heard.get(failure) === this.#newest.get(daemonId);
    const told = (by: (failure: LegFailure) => boolean): ConnectionProbe[] =>
      probes.filter(probe => {
        const failure = met.get(probe);
        return failure === undefined || by(failure);
      });
    let accepted: LiveSession | undefined;
    /** The stopped carrier was the remembered winner: forget it, so this walk and the next start from the top. */
    const forget = (entry: CarrierEntry | undefined, method: ConnectionMethod): void => {
      if (!decides) return;
      if (entry?.ground !== undefined && sameCarrier(entry.ground, method)) entry.ground = undefined;
      if (entry?.choice?.ok !== true || !sameCarrier(entry.choice.method, method)) return;
      // One channel that would not open is not the end of a connection that carries the page's other sessions.
      if (method.kind === 'webrtc' && this.#webRtcStands(daemonId)) return;
      entry.choice = undefined;
      // A direct session that ended does not make the relay answer: the line stays until the relay carries a session or
      // a walk finds nothing at all to carry (`exhausted`), so it does not flicker with every session that closes.
      this.#announce();
    };
    /** A leg failed: what the page and the next walks know by it. */
    const stopped = (failure: LegFailure): void => {
      if (failure.method.kind === 'relay' && failure.code === RELAY_CLOSE_CODES.daemonAbsent) {
        const url = carrierSocketUrl(failure.method, daemonId);
        if (url !== null && !this.#saidAbsent(daemonId, url))
          this.#absent.set(
            daemonId,
            (this.#absent.get(daemonId) ?? new Map<string, number>()).set(url, this.deps.now()),
          );
      }
      forget(this.#current(daemonId, walked), failure.method);
      // The page's winner failed: it is forgotten (the carrier that takes over is told why), and the next walk races.
      const sticky = this.#sticky.get(daemonId);
      if (decides && sticky !== undefined && sameCarrier(sticky.method, failure.method)) {
        if (this.#holding(daemonId, walked.generation) !== undefined) {
          this.#sticky.delete(daemonId);
          this.#stopped.set(daemonId, { method: sticky.method, at: this.deps.now() });
        }
      }
    };
    /** A full link spends this walk's turn: whoever waits behind it would meet the same link. */
    const full = (code: number): void => {
      plan.full = { code, reason: choiceFor(probes, plan).reason };
      if (plan.over === true) plan.turn?.failed(plan.full);
    };
    return {
      refused: (failure: LegFailure) => {
        probes.push(carrierProbe(failure.method, { kind: 'transport-failure', detail: legDetail(failure) }));
        full(failure.code);
      },
      untried: (method: ConnectionMethod, detail: string) => probes.push(untriedProbe(method, detail)),
      // Slower, not failed: it is said so, and counts as no outage and no drop (it was closed unused).
      outraced: (method: ConnectionMethod, detail: string) =>
        probes.push({ method, reachable: false, detail, outraced: true }),
      failed: (failure: LegFailure) => {
        if (speaks(failure.era)) stopped(failure);
        const probe = carrierProbe(failure.method, {
          kind: 'transport-failure',
          detail: legDetail(failure),
          ...(failure.opened ? { connected: true as const } : {}),
        });
        met.set(probe, failure);
        heard.set(failure, this.#newest.get(daemonId));
        probes.push(probe);
        if (failure.code === RELAY_CLOSE_CODES.rendezvousBusy) full(failure.code);
      },
      committed: (method: ConnectionMethod) => {
        // The entry that holds the walk's pairing NOW: a session accepted after a republish, on a carrier the new set
        // still names, is counted on the new entry (the live set is shared); one of an ended pairing is counted nowhere.
        const entry = this.#holding(daemonId, walked.generation);
        // An ended pairing decides nothing, but the walks waiting on this race go on.
        if (entry === undefined) {
          plan.leads?.settle();
          return undefined;
        }
        const speaking = speaks(plan.era);
        const socket = plan.socket;
        // Before a new era begins: what failed in the absence that ends now is why this session is on its carrier.
        const passed = told(failure => speaks(failure.era));
        const wasAway = this.#isAway(daemonId);
        this.deps.health?.answered(daemonId);
        this.deps.drops?.reconnected(daemonId);
        if (!decides) return undefined;
        // Found by a look beside a silent relay: the machine was away after all, and every other walk goes this way now.
        // Unless another session got in meanwhile: then it was there.
        const found = plan.lookedOut === true && method.kind === 'tunnel' && entry.live.size === 0;
        delete plan.lookedOut;
        this.#looks.delete(daemonId);
        const endsAbsence = this.#away.delete(daemonId) || wasAway || found;
        if (endsAbsence) {
          this.#era.set(daemonId, this.#eraOf(daemonId) + 1);
          this.#absent.delete(daemonId);
        }
        const sticky = this.#sticky.get(daemonId);
        const winner = sticky?.method ?? (entry.choice?.ok === true ? entry.choice.method : undefined);
        // What the page decided gives way to a session that ended an absence, or that is older, only if nobody is on it.
        const giveWay =
          (endsAbsence || !speaking) &&
          winner !== undefined &&
          !sameCarrier(winner, method) &&
          ![...entry.live].some(other => other.choice.ok && sameCarrier(other.choice.method, winner));
        if (giveWay) {
          if (sticky !== undefined) {
            this.#sticky.delete(daemonId);
            this.#stopped.set(daemonId, { method: sticky.method, at: this.deps.now() });
          }
          entry.choice = undefined;
        }
        // This walk found its carrier. Not announced here: the choice below is what the screens read next.
        this.#forgetSearch(daemonId, plan);
        // Under the unchosen default the only direct leg is the fallback: the relay did not carry this session.
        // With no relay known at all (switched off, none advertised) the direct address is simply the connection: it
        // stands in for nothing that was ever offered, so no line says a relay failed. A relay that is ON but whose
        // address could not be read (the directory failed) IS a fallback, and says so with its own line.
        const noRelayOffered = plan.why === RELAY_UNAVAILABLE && plan.relayUndetermined !== true;
        const standsIn = plan.fallsBackToPairedDirect && method.kind === 'direct' && !noRelayOffered;
        const line = plan.relayUndetermined === true ? RELAY_UNDETERMINED_LINE : RELAY_FALLBACK_LINE;
        const answered = choiceFor([...passed, carrierProbe(method, { kind: 'answered', status: 101 })], plan);
        // The first race on the page decides, and every later walk shows what it decided (the walks waiting on it go on).
        const chosen =
          plan.raceable === true && answered.ok && racesAgainstTheRelay(method)
            ? this.#won(daemonId, method, answered, speaking || endsAbsence || giveWay)
            : answered;
        plan.leads?.settle();
        // The page has a winner: who waits on another walk's race takes it, however long that race still hangs.
        if (this.#sticky.has(daemonId)) this.#racing.get(daemonId)?.settle();
        this.#accepted += 1;
        this.#newest.set(daemonId, this.#accepted);
        const session: LiveSession = {
          standsIn: standsIn && chosen.ok,
          line,
          choice: standsIn && chosen.ok ? { ...chosen, reason: line } : chosen,
          order: this.#accepted,
          method,
          move: () => socket?.move(),
        };
        accepted = session;
        entry.live.add(session);
        // Auto's page left the relay, or WebRTC fell: this session is the first on what the connection is from now on.
        const was = plan.moves && entry.choice?.ok === true ? entry.choice.method.kind : undefined;
        const moved =
          was === 'relay'
            ? method.kind === 'webrtc' ||
              (method.kind === 'tunnel' && this.#sticky.get(daemonId)?.method.kind === 'tunnel')
            : was === 'webrtc' && method.kind !== 'webrtc' && !this.#webRtcStands(daemonId);
        if (session.standsIn) {
          // A session on the paired direct address is live: the connection says so, whatever else carries.
          entry.choice = session.choice;
          entry.fellBack = true;
          entry.fellBackLine = session.line;
          this.#announce();
        } else if (![...entry.live].some(live => live.standsIn)) {
          // Initial sessions may walk concurrently; once one has a winner, that is the connection's fact — except that
          // a relay answering again takes the place of a direct address that stood in for it and has since ended.
          if (!(entry.choice?.ok === true && !entry.fellBack) || moved) {
            entry.choice = session.choice;
            entry.fellBack = false;
            this.#announce();
          }
        }
        if (endsAbsence) {
          const won = this.#sticky.get(daemonId)?.method;
          const kept = entry.choice?.ok === true ? entry.choice.method : undefined;
          this.#newEra(daemon, won ?? kept ?? method);
        }
        if (plan.moves && method.kind === 'relay') {
          this.#climbing.set(daemonId, daemon);
          this.#ascent.consider(daemonId);
        }
        // Otherwise a relay session came up while another lane still sends direct: the disclosure stays until that
        // lane (or stream) ends, because the connection is not fully back on the relay.
        return () => this.#sessionEnded(daemonId, walked.generation, entry.live, session);
      },
      // The session ended without a decision (closed mid-race, its socket withdrawn, refused): the walks waiting on its
      // race go on at once rather than waiting out the cap. After a commit or exhaustion the flight is already settled.
      ended: () => {
        if (plan.full !== undefined) plan.turn?.failed(plan.full);
        plan.turn?.left();
        plan.over = true;
        plan.leads?.settle();
        if (decides) this.#searches(daemonId, plan, false);
      },
      started: () => {
        delete plan.over;
        delete plan.full;
        plan.turn?.back();
        if (decides) this.#searches(daemonId, plan, true);
      },
      exhausted: (failures: readonly LegFailure[]) => {
        // It dialled nothing: the walk it waited on already said what was tried and why it failed.
        if (plan.waitedOut !== undefined) return plan.waitedOut;
        plan.leads?.settle();
        const now = failures.filter(counts);
        if (!decides) {
          if (replacedProof(now)) return REPLACED_CLOSE;
          if (failures.length === 0) return { code: RELAY_CLOSE_CODES.daemonAbsent, reason: CONTROL_UNREACHABLE };
          const last = failures[failures.length - 1] as LegFailure;
          return { code: last.code, reason: last.reason };
        }
        // Its own end names all it met, of whatever era.
        const own = {
          code: endCode(failures),
          reason: choiceFor(probes, plan).reason,
        };
        const entry = this.#current(daemonId, walked);
        if (entry === undefined || (failures.length > 0 && now.length === 0)) return own;
        const chosen = choiceFor(told(counts), plan);
        if (entry.choice?.ok !== true) {
          entry.choice = chosen;
          // Nothing carried at all, the paired direct address included: no carrier is standing in for the relay.
          entry.fellBack = [...entry.live].some(live => live.standsIn);
          this.#announce();
        }
        // Nothing carried: an outage even when no leg was dialled (a choice that leaves the walk no carrier, such as
        // "Tunnel only" with no tunnel known) — that device is cut off, and the way out must be offered.
        this.deps.health?.outage(daemonId, carrierOutage(now));
        if (replacedProof(now)) return REPLACED_CLOSE;
        plan.turn?.failed({ code: endCode(now), reason: chosen.reason });
        return own;
      },
      // A request was lost with the carrier under an accepted session: it stopped carrying, so the winner it was is
      // forgotten and the change announced (today's request path). An idle drop never reaches here.
      lost: (method: ConnectionMethod) => {
        const entry = this.#holding(daemonId, walked.generation);
        const others = [...(entry?.live ?? [])].filter(other => other !== accepted);
        // A session accepted after this one, and alive on the same carrier, proves that carrier.
        const proven = others.some(
          other => other.order > (accepted?.order ?? 0) && other.choice.ok && sameCarrier(other.choice.method, method),
        );
        if (!proven) forget(entry, method);
        if (entry === undefined || !decides) return;
        // The machine is there for the page's other sessions. They are asked for a sign of life now, for if it is not, they
        // would notice only at their next ping; a slow link keeps the time it always has.
        if (others.length > 0) entry.generation.askForLife();
        else
          this.deps.health?.outage(
            daemonId,
            carrierOutage([{ method, code: 1006, reason: 'the connection was lost', opened: true }]),
          );
      },
      dropped: (
        method: ConnectionMethod,
        end: Parameters<NonNullable<CarrierRouterDependencies['drops']>['dropped']>[3],
      ) => {
        this.deps.drops?.dropped(daemonId, method.kind, 'requests', end);
      },
      rtt: (method: ConnectionMethod, ms: number) => {
        this.deps.rtt?.(ms);
        if (decides)
          this.deps.stats?.ponged(daemonId, method.kind, ms, method.kind === 'relay' ? method.relayUrl : undefined);
        this.deps.machineRtt?.record(daemonId, ms);
        if (method.kind === 'webrtc')
          this.#ascent.answered(daemonId, ms, this.deps.webrtc?.busy(daemonId, ms) === true);
      },
      pinged: (method: ConnectionMethod) => {
        if (decides)
          this.deps.stats?.pinged(daemonId, method.kind, method.kind === 'relay' ? method.relayUrl : undefined);
      },
      carried: (method: ConnectionMethod, direction: 'in' | 'out', bytes: number) => {
        if (decides)
          this.deps.stats?.carried(
            daemonId,
            method.kind,
            direction,
            bytes,
            method.kind === 'relay' ? method.relayUrl : undefined,
          );
      },
      knownRtt: () => this.deps.machineRtt?.last(daemonId),
      // A handshake slower than the remembered round trip says that number came from another link (a clean LAN, then a
      // 2 s mobile one): the next session's direct deadline and keepalive start from it instead of the 4 s floor. A
      // quicker one says nothing a pong will not say better, so only a pong lowers it.
      handshake: (_method: ConnectionMethod, ms: number) => {
        const known = this.deps.machineRtt?.last(daemonId);
        if (known === undefined || ms > known) this.deps.machineRtt?.record(daemonId, ms);
      },
    };
  }

  /**
   * A tunnel or a relay carried a session of a raced walk. With no winner on the page yet it is the winner (and is shown
   * with why); with one, a session on the winner shows what the winner was decided with, and a session on the other
   * carrier (a walk that gave up waiting) shows its own.
   */
  #won(daemonId: string, method: ConnectionMethod, chosen: CarriedChoice, decides: boolean): CarriedChoice {
    const sticky = this.#sticky.get(daemonId);
    if (sticky !== undefined) return sameCarrier(sticky.method, method) ? sticky.choice : chosen;
    if (!decides) return chosen;
    const stopped = this.#stopped.get(daemonId);
    this.#stopped.delete(daemonId);
    const choice =
      stopped !== undefined && !sameCarrier(stopped.method, method)
        ? switchedChoice(chosen, stopped, this.deps.clockTime)
        : decidedChoice(chosen);
    this.#sticky.set(daemonId, { method, choice });
    return choice;
  }

  /**
   * An accepted session ended. When it was the last one standing in for the relay, the fallback is over — provided a
   * session on the relay is still alive to take its place; with nothing live the line stays (it must not flicker with
   * every idle session that closes), and the next walk tries the relay first again.
   */
  #sessionEnded(daemonId: string, generation: Generation, live: Set<LiveSession>, session: LiveSession): void {
    live.delete(session);
    if (session.method.kind === 'webrtc') this.#letGo(daemonId);
    if (!session.standsIn) return;
    const entry = this.#holding(daemonId, generation);
    if (entry === undefined || [...live].some(other => other.standsIn)) return;
    const relayed = [...live].at(-1);
    if (relayed === undefined) return;
    entry.choice = relayed.choice;
    entry.fellBack = false;
    this.#announce();
  }

  #announce(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // An observer cannot turn a carried session into a failure.
      }
    }
  }
}
