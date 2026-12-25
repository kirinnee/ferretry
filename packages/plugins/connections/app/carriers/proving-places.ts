/**
 * AT MOST TWO SESSIONS OF THIS PAGE PROVE THEMSELVES AT ONCE on one direct or tunnel address.
 *
 * The daemon lets one remote address hold two sockets that have not proved a device yet (`docs/relay-protocol.md` §4) and
 * refuses the next upgrade with a `429`. A browser is never told that code: the refusal looks like an address that is not
 * there. A page opens four or five sessions together, so the others read a tunnel that works as dead, forgot it as the
 * page's winner and went to the relay. Here a dial waits for a place instead, and the next one goes the moment a session
 * is accepted or its socket ends.
 *
 * WHO HOLDS A PLACE. A socket that opened holds it until it proves itself or ends, however slow the link: the daemon counts
 * it, so passing its place on would only have the next one refused. One that has not even opened after
 * {@link PLACE_HELD_MS} passes it on (an address that swallows the dial), and takes it back if it opens after all.
 *
 * ON A SLOW LINK ONE SOCKET OPENS AT A TIME: where the last one took longer than {@link SLOW_OPEN_MS} to open and a session of
 * this page is open. A browser holds one connecting WebSocket per address and queues the rest (RFC 6455 §4.1), so a second dial
 * made beside it gets nowhere and only runs out its own deadline in that queue. Waiting here, its time begins when it goes.
 *
 * ANOTHER DEVICE BEHIND THE SAME ADDRESS shares the daemon's two places and this page cannot see it. So a dial that is
 * refused, while another socket of this page is open on that very address, is dialled again shortly, several times: the address
 * answers, it is only busy. With nothing open there it fails at once, as an address that is not there.
 */
import type { RelayCarrierSocket } from '../adapters/browser-relay-dial.ts';

/** The daemon's own bound per remote address (`MAX_DIRECT_UNPROVEN_PER_PEER`). */
export const PROVING_AT_ONCE = 2;
/** How long a socket that does not open keeps the next one waiting. */
export const PLACE_HELD_MS = 3_000;
/** A socket that takes longer than this to open is on a slow link: a connect and an upgrade are two round trips. */
export const SLOW_OPEN_MS = 1_250;
/** {@link PLACE_HELD_MS} on such a link, where one lost packet costs seconds. No longer: an address that died holds up the rest. */
export const PLACE_HELD_SLOW_MS = 10_000;
/**
 * How long a dial waits on an address where nothing moves before it fails, so the walk can try another carrier. A socket that
 * opened or proved itself there meanwhile begins it anew: on a slow link the turn comes, only later. The queue is served in
 * order and each socket before it has a deadline of its own, so this ends.
 */
export const PLACE_WAIT_MAX_MS = 15_000;
/**
 * How often a dial refused by an address that is known to answer goes again, and after how long (half of it jitter): about
 * two and a half seconds in all, for another device needs that long to open its own sessions, two at a time. Three
 * redials lost one session in fifty to the relay when two devices opened the page at once.
 */
export const REFUSED_REDIALS_MAX = 8;
export const REFUSED_REDIAL_MS = 400;

/**
 * No redial begins, or goes on waiting, later than this after the first dial: an address that really went away under a page
 * that still holds a session there hands over to the next carrier. Not shorter: a browser was seen to report a refusal up
 * to 4.6 s after it was given.
 */
export const REDIALS_END_MS = 8_000;

/** How a browser reports a socket that never opened. */
const ABNORMAL_CLOSURE = 1006;

export interface ProvingPlacesDependencies {
  readonly after: (delayMs: number, run: () => void) => void;
  /** A number in [0, 1) for the jitter of a redial; absent: `Math.random`. */
  readonly random?: () => number;
}

/** What this page has on one address. */
interface Address {
  proving: number;
  /** Those of them whose socket is not open yet. */
  opening: number;
  /** Sockets that opened and have not ended: the address answers. */
  open: number;
  /** How many sockets have opened or proved themselves here so far. */
  moved: number;
  /** The last socket that opened here took long. */
  slow: boolean;
  readonly waiting: (() => void)[];
}

const oneByOne = (held: Address): boolean => held.slow && held.open > 0;
/** Whether one more may dial there now. */
const free = (held: Address): boolean => held.proving < PROVING_AT_ONCE && (held.opening === 0 || !oneByOne(held));

export class ProvingPlaces {
  readonly #addresses = new Map<string, Address>();

  constructor(private readonly deps: ProvingPlacesDependencies) {}

  /** Dials `address` as soon as it has a place. The socket is handed back at once, as a dial is. `again`: a refusal is redialled. */
  dial(address: string, open: () => RelayCarrierSocket, again = true): RelayCarrierSocket {
    const held = this.#addresses.get(address) ?? {
      proving: 0,
      opening: 0,
      open: 0,
      moved: 0,
      slow: false,
      waiting: [],
    };
    this.#addresses.set(address, held);
    let inner: RelayCarrierSocket | undefined;
    /** `late`: not open yet, and its place has been passed on. */
    let state: 'waiting' | 'proving' | 'late' | 'live' | 'over' = 'waiting';
    let opened = false;
    let redials = 0;
    let redialsOver = false;
    /** Which wait is running: the limit of an earlier one says nothing about it. */
    let wait = 0;
    /** Gives back the place it proves itself in. */
    const pass = (): void => {
      if (state !== 'proving') return;
      held.proving -= 1;
      if (!opened) held.opening -= 1;
    };
    /** Gives back all this socket counts for; whoever calls it lets the next one dial. */
    const leave = (next: 'waiting' | 'over'): void => {
      pass();
      if (opened) held.open -= 1;
      opened = false;
      state = next;
    };
    const endRedials = (): void => {
      redialsOver = true;
      if (state !== 'waiting') return;
      leave('over');
      socket.onClose?.(ABNORMAL_CLOSURE, 'the address kept refusing this session');
    };
    const begin = (): void => {
      state = 'proving';
      held.proving += 1;
      held.opening += 1;
      let dialled: RelayCarrierSocket;
      try {
        dialled = open();
      } catch (error) {
        leave('over');
        admit(held);
        throw error;
      }
      inner = dialled;
      if (redials === 0) this.deps.after(REDIALS_END_MS, endRedials);
      const current = (): boolean => inner === dialled;
      let slow = false;
      this.deps.after(SLOW_OPEN_MS, () => {
        slow = true;
      });
      socket.onDial?.();
      const passOn = (): void => {
        if (!current() || state !== 'proving' || opened) return;
        pass();
        state = 'late';
        admit(held);
      };
      this.deps.after(PLACE_HELD_MS, () => {
        if (oneByOne(held)) this.deps.after(PLACE_HELD_SLOW_MS - PLACE_HELD_MS, passOn);
        else passOn();
      });
      dialled.onOpen = () => {
        if (!current() || opened) return;
        if (state === 'late') {
          state = 'proving';
          held.proving += 1;
        } else if (state === 'proving') held.opening -= 1;
        if (state === 'proving') {
          opened = true;
          held.open += 1;
          held.moved += 1;
          held.slow = slow;
        }
        socket.onOpen?.();
        admit(held);
      };
      dialled.onText = text => (current() ? socket.onText?.(text) : undefined);
      dialled.onBinary = bytes => (current() ? socket.onBinary?.(bytes) : undefined);
      dialled.onClose = (code, reason) => {
        if (!current()) return;
        const refused = (state === 'proving' || state === 'late') && !opened && code === ABNORMAL_CLOSURE;
        if (again && refused && held.open > 0 && !redialsOver && redials < REFUSED_REDIALS_MAX) {
          redials += 1;
          inner = undefined;
          leave('waiting');
          socket.onWait?.();
          admit(held);
          const random = this.deps.random ?? Math.random;
          this.deps.after(Math.round(REFUSED_REDIAL_MS / 2 + (REFUSED_REDIAL_MS / 2) * random()), () => {
            if (state !== 'waiting') return;
            enqueue();
            admit(held);
          });
          return;
        }
        if (state !== 'over') {
          leave('over');
          admit(held);
        }
        socket.onClose?.(code, reason);
      };
    };
    const enqueue = (): void => {
      wait += 1;
      const mine = wait;
      held.waiting.push(() => {
        // Given up while it waited: its turn goes to the next one.
        if (state !== 'waiting') return;
        if (socket.wanted?.() === false) {
          leave('over');
          socket.onClose?.(ABNORMAL_CLOSURE, 'no longer wanted');
          return;
        }
        try {
          begin();
        } catch (error) {
          socket.onClose?.(ABNORMAL_CLOSURE, error instanceof Error ? error.message : String(error));
        }
      });
      const limit = (): void => {
        const moved = held.moved;
        this.deps.after(PLACE_WAIT_MAX_MS, () => {
          if (state !== 'waiting' || wait !== mine) return;
          if (held.moved !== moved) return limit();
          leave('over');
          socket.onClose?.(ABNORMAL_CLOSURE, 'too many other sessions were still opening on this address');
        });
      };
      limit();
    };
    const socket: RelayCarrierSocket = {
      onOpen: null,
      onText: null,
      onBinary: null,
      onClose: null,
      onDial: null,
      onWait: null,
      wanted: null,
      waiting: () => state === 'waiting',
      send: bytes => inner?.send(bytes),
      sendText: text => inner?.sendText(text),
      close: (code, reason) => {
        const counted = state !== 'over';
        if (counted) leave('over');
        inner?.close(code, reason);
        // Not in this turn: an unpair closes every session of the page one by one, and the first must not have the
        // second dialled just before it is closed too.
        if (counted) queueMicrotask(() => admit(held));
      },
      proved: () => {
        if (state !== 'proving' && state !== 'late') return;
        pass();
        if (!opened) held.open += 1;
        opened = true;
        held.moved += 1;
        state = 'live';
        admit(held);
      },
    };
    // A dial with a place goes now, and one that cannot be made says so to its caller, exactly as before.
    if (free(held) && held.waiting.length === 0) begin();
    else enqueue();
    return socket;
  }
}

/** Hands free places to the dials that wait, in the order they came. */
function admit(held: Address): void {
  while (free(held)) {
    const next = held.waiting.shift();
    if (next === undefined) return;
    next();
  }
}
