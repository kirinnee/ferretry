import type { DaemonTransport, MissingPlace, TransportAnswer, TransportRequest } from '../client/transport.ts';
import type { PairedDaemon } from '../daemons/daemon-list.ts';
import { RelayClientSession, RelayPairingRefusedError, type RelayPairingOutcome } from '../session/session-client.ts';
import { type CarrierDial, SessionTransport } from '../session/session-transport.ts';
import { HEARTBEAT_GRACE_SECONDS, RELAY_CLOSE_CODES, type RelayCrypto } from '../session/wire/index.ts';
import type {
  CarrierDialer,
  ControlLane,
  DeviceClaims,
  PairDirectInput,
  PairedOver,
  PairingCarriers,
  PairingLeg,
} from './provides.ts';

/**
 * PUTTING A SESSION TOGETHER: Access's claim + Connections' carrier + the shell's sealed session = the transport the
 * generated per-daemon client runs on. Nothing here sends: the client's bootstrap read is still the first call.
 */

/** The shell's direct carrier to one address: a WebSocket to the daemon's own listener (`session/direct-dial.ts`). */
export type DirectDial = (target: { readonly address: string; readonly daemon: string }) => CarrierDial;

export interface ConnectorOptions {
  readonly crypto: RelayCrypto;
  /** Access's claims, or `undefined` when Access is off or not built: then no daemon can be reached yet. */
  readonly claims: DeviceClaims | undefined;
  /** Connections' carriers, lowest `order` first. */
  readonly carriers: readonly CarrierDialer[];
  /**
   * The shell's own direct carrier (a WebSocket to the pairing's address). Used when NO carrier is registered
   * (Connections off or not built), so a device on the daemon's network still reaches it; once Connections registers
   * carriers the choice is wholly Connections'.
   */
  readonly direct: DirectDial;
  /** Waits; a test's own clock. */
  readonly wait?: (ms: number) => Promise<void>;
}

/** The carrier for one daemon: the first registered one that can reach it, else the shell's direct one. */
export function chooseDial(
  daemon: PairedDaemon,
  carriers: readonly CarrierDialer[],
  direct: DirectDial,
): CarrierDial | undefined {
  return chooseCarrier(daemon, carriers, direct)?.dial;
}

/** {@link chooseDial} and the carrier that answered it (`undefined` for the shell's own direct one). */
function chooseCarrier(
  daemon: PairedDaemon,
  carriers: readonly CarrierDialer[],
  direct: DirectDial,
): { readonly dial: CarrierDial; readonly carrier: CarrierDialer | undefined } | undefined {
  if (carriers.length === 0) return { dial: direct(daemon), carrier: undefined };
  for (const carrier of carriers) {
    let dial: CarrierDial | undefined;
    try {
      dial = carrier.dial(daemon);
    } catch {
      dial = undefined;
    }
    if (dial !== undefined) return { dial, carrier };
  }
  return undefined;
}

/** Said when a carrier-control request has neither a direct address nor a relay to travel (today's sentence). */
export const CONTROL_UNREACHABLE =
  'neither this machine’s own address nor a relay reaches it, so its tunnel can only be switched at the machine';

/** How long the control lane stays open unused: longer than the slowest repeated question a screen asks over it (10 s). */
export const CONTROL_LANE_IDLE_MS = 15_000;

/** And after a request of an unlock: the person may still be looking for the passkey, and the machine's question lives as long. */
export const UNLOCK_LANE_IDLE_MS = 120_000;

/**
 * THE CARRIER-CONTROL LANE (R634): every request whose path the carrier names as control rides a session of its own,
 * opened through the carrier's introducer-only dial, so `GET`/`PUT /v1/tunnel` never ride the tunnel or WebRTC and the
 * walk that carried them decides nothing. Everything else — requests, the event stream, sockets — rides `main`.
 *
 * It is asked one thing, seldom, so it closes once it has been quiet for {@link CONTROL_LANE_IDLE_MS}
 * ({@link UNLOCK_LANE_IDLE_MS} where the lane rides an unlock): held, it took one
 * of the relay's few places from this machine's other pages for as long as the page lived. The next request opens a new one.
 * And while the page's own requests already travel an introducing carrier it borrows that very session (`shares`): on a full
 * relay there is no place for a second one, and the page could not say that its tunnel can be turned on. When the borrowed
 * session ends under a request, what may be sent again goes over the lane's own dial, never over the page's next carrier.
 */
export class ControlLaneTransport implements DaemonTransport {
  #control: SessionTransport | undefined;
  #running = 0;
  /** The answered requests whose quiet time still runs: the lane closes with the last one's. */
  #quieting = 0;

  constructor(
    private readonly main: SessionTransport,
    private readonly paths: ReadonlySet<string>,
    private readonly openControl: () => SessionTransport | undefined,
    private readonly lane?: ControlLane,
    private readonly after: (delayMs: number, run: () => void) => void = (delayMs, run) =>
      void setTimeout(run, delayMs),
  ) {}

  async request(request: TransportRequest): Promise<TransportAnswer> {
    const answer = await this.#carry(request);
    this.lane?.answered(request.method, request.path, answer.status);
    return answer;
  }

  async #carry(request: TransportRequest): Promise<TransportAnswer> {
    const control = this.paths.has(request.path);
    if (!control && this.lane?.rides(request.method, request.path) !== true) return await this.main.request(request);
    this.#control ??= this.openControl();
    if (this.#control === undefined) throw new Error(CONTROL_UNREACHABLE);
    this.#running += 1;
    try {
      return await this.#control.request(request);
    } finally {
      this.#running -= 1;
      this.#quieting += 1;
      this.after(control ? CONTROL_LANE_IDLE_MS : UNLOCK_LANE_IDLE_MS, () => {
        this.#quieting -= 1;
        if (this.#running === 0 && this.#quieting === 0) this.#endControl();
      });
    }
  }

  events: DaemonTransport['events'] = (listener, onClose, onOpen) => this.main.events(listener, onClose, onOpen);
  socket: DaemonTransport['socket'] = (path, listeners) => this.main.socket(path, listeners);
  onReconnect: DaemonTransport['onReconnect'] = listener => this.main.onReconnect(listener);
  crowded = (): boolean => this.main.crowded();
  missing = (): MissingPlace | undefined => this.main.missing();
  onCrowded = (listener: () => void): (() => void) => this.main.onCrowded(listener);

  close(): void {
    this.main.close();
    this.#endControl();
  }

  #endControl(): void {
    this.#control?.close();
    this.#control = undefined;
  }
}

/**
 * The shell runtime's `connect`: a transport for a paired daemon, or `undefined` when this device cannot open a
 * session to it yet (no claims provider, no key for it, or no carrier that reaches it). The shell then says so.
 */
export function connector(options: ConnectorOptions): (daemon: PairedDaemon) => Promise<DaemonTransport | undefined> {
  return async daemon => {
    if (options.claims === undefined) return undefined;
    const device = await options.claims.claim(daemon);
    if (device === undefined) return undefined;
    const chosen = chooseCarrier(daemon, options.carriers, options.direct);
    if (chosen === undefined) return undefined;
    const claims = options.claims;
    // Every session reads the claim again (today's `#claim`), so the key a rotation promoted is the next session's key
    // on both lanes, and the rotation rides with it (R248, R252).
    const keyed = {
      crypto: options.crypto,
      daemonId: daemon.daemon,
      device,
      claim: () => claims.claim(daemon),
      ...(claims.rotation === undefined ? {} : { rotation: claims.rotation }),
      ...(options.wait === undefined ? {} : { wait: options.wait }),
    };
    const main = new SessionTransport({ ...keyed, dial: chosen.dial });
    const control = chosen.carrier?.control;
    if (control === undefined || control.paths.length === 0) return main;
    const openControl = (): SessionTransport | undefined => {
      let dial: CarrierDial | undefined;
      try {
        dial = control.dial(daemon);
      } catch {
        dial = undefined;
      }
      const borrow = () => (control.shares?.(daemon) === true ? main.held() : undefined);
      return dial === undefined ? undefined : new SessionTransport({ ...keyed, dial, borrow });
    };
    return new ControlLaneTransport(main, new Set(control.paths), openControl, control.lane?.(daemon));
  };
}

/**
 * Opens one `pair` session over the shell's direct carrier and answers its sealed outcome. A refusal inside the
 * channel rejects with `RelayPairingRefusedError` (a result, not a transport failure); the session closes either way.
 */
export function pairOverDirect(
  crypto: RelayCrypto,
  direct: DirectDial,
): (input: PairDirectInput) => Promise<RelayPairingOutcome> {
  return async input => {
    let session: RelayClientSession | undefined;
    const socket = direct({ address: input.address, daemon: input.daemonId })({
      onBinary: bytes => void session?.receiveBinary(bytes),
      onText: text => session?.receiveText(text),
      onClose: (code, reason) => session?.carrierClosed(code, reason),
    });
    session = new RelayClientSession({
      crypto,
      daemonId: input.daemonId,
      mode: {
        kind: 'pair',
        code: input.code,
        deviceName: input.key.deviceName,
        ...(input.key.machineName === undefined ? {} : { machineName: input.key.machineName }),
        publicKey: input.key.publicKey,
        key: input.key.key,
      },
      socket,
    });
    try {
      const outcome = await session.paired();
      // P28: a refused or unreachable attempt never asks Access to persist the fresh key.
      await input.key.save(outcome.response);
      return outcome;
    } finally {
      session.close('the pairing finished');
    }
  };
}

/**
 * The `pair` record crossed, and the session ended before the daemon's sealed answer did.
 *
 * Not a transport failure in the usual sense: the daemon may have redeemed the code and registered this browser's key
 * with nobody left to hear the answer. The walk still tries the next carrier — the daemon may equally have received
 * nothing — but a refusal that follows THIS is not the whole story, and the caller says so. Copied from today's
 * `relay-pairing.ts`.
 */
export class PairingOutcomeUnknownError extends Error {
  constructor(override readonly cause: unknown) {
    super('the pairing code reached the daemon, but the session ended before its answer arrived');
    this.name = 'PairingOutcomeUnknownError';
  }
}

/**
 * ONE REDEMPTION ATTEMPT OVER ONE LEG (today's `redeemPairingInSession`), answered by the daemon's own sealed outcome.
 *
 * A session that has not settled within the leg's deadline is ended as a heartbeat timeout, so a direct address whose
 * packets are dropped (a private address from cellular) does not hold the walk for the full grace while the code's
 * two minutes run out. The daemon is proved against the QR's fingerprint inside the session before the code is sent,
 * on every leg.
 */
export function pairOnLeg(
  crypto: RelayCrypto,
  after: (delayMs: number, run: () => void) => void,
): (input: PairDirectInput, leg: PairingLeg) => Promise<RelayPairingOutcome> {
  return async (input, leg) => {
    let session: RelayClientSession | undefined;
    const socket = leg.dial({
      onBinary: bytes => void session?.receiveBinary(bytes),
      onText: text => session?.receiveText(text),
      onClose: (code, reason) => session?.carrierClosed(code, reason),
    });
    const opened = new RelayClientSession({
      crypto,
      daemonId: input.daemonId,
      mode: {
        kind: 'pair',
        code: input.code,
        deviceName: input.key.deviceName,
        ...(input.key.machineName === undefined ? {} : { machineName: input.key.machineName }),
        publicKey: input.key.publicKey,
        key: input.key.key,
      },
      socket,
    });
    session = opened;
    let settled = false;
    after(leg.deadlineMs ?? HEARTBEAT_GRACE_SECONDS * 1_000, () => {
      if (settled) return;
      opened.carrierClosed(RELAY_CLOSE_CODES.heartbeatTimeout, 'the rendezvous did not open a session in time');
      socket.close(RELAY_CLOSE_CODES.heartbeatTimeout, 'no session');
    });
    try {
      const outcome = await opened.paired();
      settled = true;
      // The daemon ends the session itself (§14), but a socket this side is finished with is a socket this side
      // closes: one left open would hold one of the sessions a rendezvous serves for no reason at all.
      socket.close(1000, 'this pairing attempt is complete');
      return outcome;
    } catch (reason) {
      settled = true;
      socket.close(1000, 'this pairing attempt is over');
      if (reason instanceof RelayPairingRefusedError || !opened.credentialSent()) throw reason;
      throw new PairingOutcomeUnknownError(reason);
    }
  };
}

/**
 * The `pair` port: Connections' walk over {@link pairOnLeg} when it registered one, else one direct attempt over the
 * pairing's address. `walk` is read per call, because the providers are built after the ports they receive.
 */
export function pairOverCarriers(
  crypto: RelayCrypto,
  direct: DirectDial,
  after: (delayMs: number, run: () => void) => void,
  walk: () => PairingCarriers | undefined,
): (input: PairDirectInput) => Promise<PairedOver> {
  const attempt = pairOnLeg(crypto, after);
  return async input => {
    const carriers = walk();
    if (carriers !== undefined) {
      const paired = await carriers.pair(input, leg => attempt(input, leg));
      // P28: saved after the walk, on whichever carrier carried it, and deliberately outside it. A save that fails
      // must reject the pairing, never advance the walk to a second carrier and mint a second grant.
      await input.key.save(paired.response);
      return paired;
    }
    const outcome = await pairOverDirect(crypto, direct)(input);
    return { ...outcome, via: { kind: 'direct', address: input.address } };
  };
}
