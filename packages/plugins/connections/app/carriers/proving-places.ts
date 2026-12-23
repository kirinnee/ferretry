/**
 * AT MOST TWO SESSIONS OF THIS PAGE PROVE THEMSELVES AT ONCE on one direct or tunnel address.
 *
 * The daemon lets one remote address hold two sockets that have not proved a device yet (`docs/relay-protocol.md` §3) and
 * refuses the next upgrade with a `429`. A browser is never told that code: the refusal looks like an address that is not
 * there. A page opens four or five sessions together, so the others read a tunnel that works as dead, forgot it as the
 * page's winner and went to the relay. Here a dial waits for a place instead, and the next one goes the moment a session
 * is accepted or its socket ends.
 *
 * ANOTHER DEVICE BEHIND THE SAME ADDRESS shares the daemon's two places and this page cannot see it. So a dial that is
 * refused before it opened, while a session of this page is live on that very address, is dialled again shortly, a few
 * times: the address answers, it is only busy. With nothing live there it fails at once, as an address that is not there.
 *
 * A socket that is silent, or hangs in its handshake, passes its place on after {@link PLACE_HELD_MS}: the daemon may still
 * count it, and then the next dial is refused as it was before this existed, never worse.
 */
import type { RelayCarrierSocket } from '../adapters/browser-relay-dial.ts';

/** The daemon's own bound per remote address (`MAX_DIRECT_UNPROVEN_PER_PEER`). */
export const PROVING_AT_ONCE = 2;
/** How long a session may take to prove itself before the next one is dialled beside it. */
export const PLACE_HELD_MS = 3_000;
/** How often a dial refused by an address that is known to answer goes again, and after how long (half of it jitter). */
export const REFUSED_REDIALS_MAX = 3;
export const REFUSED_REDIAL_MS = 400;

/** How a browser reports a socket that never opened. */
const ABNORMAL_CLOSURE = 1006;

export interface ProvingPlacesDependencies {
  readonly after: (delayMs: number, run: () => void) => void;
  /** A number in [0, 1) for the jitter of a redial; absent: `Math.random`. */
  readonly random?: () => number;
}

/** What this page has open on one address. */
interface Address {
  proving: number;
  live: number;
  readonly waiting: (() => void)[];
}

export class ProvingPlaces {
  readonly #addresses = new Map<string, Address>();

  constructor(private readonly deps: ProvingPlacesDependencies) {}

  /** Dials `address` as soon as it has a place. The socket is handed back at once, as a dial is. */
  dial(address: string, open: () => RelayCarrierSocket): RelayCarrierSocket {
    const held = this.#addresses.get(address) ?? { proving: 0, live: 0, waiting: [] };
    this.#addresses.set(address, held);
    let inner: RelayCarrierSocket | undefined;
    /** `late`: still proving, but its place has been passed on. */
    let state: 'waiting' | 'proving' | 'late' | 'live' | 'over' = 'waiting';
    let redials = 0;
    /** Gives this socket's place back and lets the next one dial. */
    const leave = (next: 'waiting' | 'over'): void => {
      if (state === 'proving') held.proving -= 1;
      if (state === 'live') held.live -= 1;
      state = next;
      admit(held);
    };
    const begin = (): void => {
      state = 'proving';
      held.proving += 1;
      let opened = false;
      let dialled: RelayCarrierSocket;
      try {
        dialled = open();
      } catch (error) {
        leave('over');
        throw error;
      }
      inner = dialled;
      socket.onDial?.();
      this.deps.after(PLACE_HELD_MS, () => {
        if (state !== 'proving' || inner !== dialled) return;
        state = 'late';
        held.proving -= 1;
        admit(held);
      });
      dialled.onOpen = () => {
        opened = true;
        socket.onOpen?.();
      };
      dialled.onText = text => socket.onText?.(text);
      dialled.onBinary = bytes => socket.onBinary?.(bytes);
      dialled.onClose = (code, reason) => {
        const connecting = (state === 'proving' || state === 'late') && !opened;
        if (connecting && code === ABNORMAL_CLOSURE && held.live > 0 && redials < REFUSED_REDIALS_MAX) {
          redials += 1;
          inner = undefined;
          leave('waiting');
          const random = this.deps.random ?? Math.random;
          this.deps.after(Math.round(REFUSED_REDIAL_MS / 2 + (REFUSED_REDIAL_MS / 2) * random()), queue);
          return;
        }
        if (state !== 'over') leave('over');
        socket.onClose?.(code, reason);
      };
    };
    const queued = (): void => {
      // Given up while it waited: its turn goes to the next one.
      if (state !== 'waiting') return;
      try {
        begin();
      } catch (error) {
        socket.onClose?.(ABNORMAL_CLOSURE, error instanceof Error ? error.message : String(error));
      }
    };
    const queue = (): void => {
      if (state !== 'waiting') return;
      held.waiting.push(queued);
      admit(held);
    };
    const socket: RelayCarrierSocket = {
      onOpen: null,
      onText: null,
      onBinary: null,
      onClose: null,
      onDial: null,
      send: bytes => inner?.send(bytes),
      sendText: text => inner?.sendText(text),
      close: (code, reason) => {
        if (state !== 'over') leave('over');
        inner?.close(code, reason);
      },
      proved: () => {
        if (state !== 'proving' && state !== 'late') return;
        if (state === 'proving') held.proving -= 1;
        held.live += 1;
        state = 'live';
        admit(held);
      },
    };
    // A dial with a place goes now, and one that cannot be made says so to its caller, exactly as before.
    if (held.proving < PROVING_AT_ONCE && held.waiting.length === 0) begin();
    else held.waiting.push(queued);
    return socket;
  }
}

/** Hands free places to the dials that wait, in the order they came. */
function admit(held: Address): void {
  while (held.proving < PROVING_AT_ONCE) {
    const next = held.waiting.shift();
    if (next === undefined) return;
    next();
  }
}
