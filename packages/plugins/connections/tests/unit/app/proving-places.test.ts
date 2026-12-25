/**
 * Two sessions of a page prove themselves at once on one address (`app/carriers/proving-places.ts`): the gate alone, and
 * then through the page's real transports against a machine that refuses a third unproven socket, as the daemon does.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { BrowserSocket, RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import {
  PLACE_HELD_MS,
  PLACE_HELD_SLOW_MS,
  PLACE_WAIT_MAX_MS,
  PROVING_AT_ONCE,
  ProvingPlaces,
  REDIALS_END_MS,
  REFUSED_REDIAL_MS,
  REFUSED_REDIALS_MAX,
  SLOW_OPEN_MS,
} from '../../../app/carriers/proving-places.ts';
import { RACE_JOIN_CAP_MS } from '../../../app/carriers/router.ts';
import { MAX_DIRECT_UNPROVEN_PER_PEER } from '../../../daemon/lib/relay/direct-carrier.ts';
import { HandTimers } from '../../support/browser-network.ts';
import { carriedOver, type Rig, rig } from '../../support/router-rig.ts';

const ADDRESS = 'wss://a.tunnels.example.com/x';

/** The gate over sockets the test ends, opens and proves by hand. */
function gate() {
  const timers = new HandTimers();
  const places = new ProvingPlaces({ after: timers.after, random: () => 0 });
  const dialled: RelayCarrierSocket[] = [];
  const dial = (address = ADDRESS) => {
    const closes: number[] = [];
    let timed = 0;
    const socket = places.dial(address, () => {
      const raw: RelayCarrierSocket = {
        onOpen: null,
        onText: null,
        onBinary: null,
        onClose: null,
        send: () => undefined,
        sendText: () => undefined,
        close: () => undefined,
      };
      dialled.push(raw);
      return raw;
    });
    socket.onClose = code => void closes.push(code);
    socket.onDial = () => {
      timed += 1;
    };
    return { socket, closes, timed: () => timed };
  };
  return { timers, dialled, dial };
}

describe('the places of one address', () => {
  test('the page keeps to the very number the daemon allows', () => {
    expect(PROVING_AT_ONCE).toBe(MAX_DIRECT_UNPROVEN_PER_PEER);
  });

  test('a third dial waits, goes the moment one is accepted, and is timed from its own dial', () => {
    const { dialled, dial } = gate();
    const [first, , third] = [dial(), dial(), dial()];
    expect(dialled.length).toBe(2);
    dialled[0]?.onOpen?.();
    dialled[1]?.onOpen?.();
    expect(dialled.length).toBe(2);
    expect(third?.timed()).toBe(0);
    first?.socket.proved?.();
    expect(dialled.length).toBe(3);
    expect(third?.timed()).toBe(1);
    // Another address has its own places.
    dial('wss://b.tunnels.example.com/x');
    expect(dialled.length).toBe(4);
  });

  test('a socket that ends, or is closed here, passes its place on; one given up while it waited is never dialled', async () => {
    const { dialled, dial } = gate();
    const [first, second, third] = [dial(), dial(), dial()];
    dial();
    third?.socket.close();
    dialled[0]?.onClose?.(1006, '');
    expect(first?.closes).toEqual([1006]);
    expect(dialled.length).toBe(3);
    dial();
    second?.socket.close();
    // Not in the same turn: a page that closes all its sessions must not dial the next one just before it is closed too.
    expect(dialled.length).toBe(3);
    await Promise.resolve();
    expect(dialled.length).toBe(4);
    expect(third?.closes).toEqual([]);
  });

  test('a socket that does not open passes its place on after three seconds, and still counts once when it is accepted late', () => {
    const { timers, dialled, dial } = gate();
    const [first] = [dial(), dial(), dial(), dial(), dial()];
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(4);
    first?.socket.proved?.();
    expect(dialled.length).toBe(4);
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(5);
  });

  /** A page whose first session took long to open, and is in. */
  const slowPage = () => {
    const page = gate();
    const first = page.dial();
    page.timers.fireExactly(SLOW_OPEN_MS);
    page.dialled[0]?.onOpen?.();
    first.socket.proved?.();
    return page;
  };

  test('on a slow link one dial opens at a time, and the next is timed from its own', () => {
    const { timers, dialled, dial } = slowPage();
    const [, rows, news] = [dial(), dial(), dial()];
    expect(dialled.length).toBe(2);
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(2);
    expect(rows?.timed()).toBe(0);
    timers.fireExactly(SLOW_OPEN_MS);
    dialled[1]?.onOpen?.();
    expect(dialled.length).toBe(3);
    expect(rows?.timed()).toBe(1);
    // Two prove themselves now: the last one needs a place as well as its turn.
    timers.fireExactly(SLOW_OPEN_MS);
    dialled[2]?.onOpen?.();
    expect(dialled.length).toBe(3);
    rows?.socket.proved?.();
    expect(dialled.length).toBe(4);
    expect(news?.timed()).toBe(1);
  });

  test('a link that opens quickly, and one that has become quick again, has two opening at once', () => {
    const quick = gate();
    const first = quick.dial();
    quick.dialled[0]?.onOpen?.();
    // The second passes after it opened: that says nothing about how long it took.
    quick.timers.fireExactly(SLOW_OPEN_MS);
    first.socket.proved?.();
    for (let more = 0; more < 3; more += 1) quick.dial();
    expect(quick.dialled.length).toBe(3);
    const again = slowPage();
    for (let more = 0; more < 3; more += 1) again.dial();
    expect(again.dialled.length).toBe(2);
    again.dialled[1]?.onOpen?.();
    expect(again.dialled.length).toBe(3);
    again.dialled[1]?.onClose?.(1006, '');
    expect(again.dialled.length).toBe(4);
  });

  test('the session that showed the address answers is gone: the next no longer waits for the one that is opening', () => {
    const { dialled, dial } = slowPage();
    dial();
    dial();
    expect(dialled.length).toBe(2);
    dialled[0]?.onClose?.(1006, '');
    expect(dialled.length).toBe(3);
  });

  test('on a slow link, too, an address that swallows a dial does not hold up the rest for long: ten seconds', () => {
    const { timers, dialled, dial } = slowPage();
    dial();
    dial();
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(2);
    timers.fireExactly(PLACE_HELD_SLOW_MS - PLACE_HELD_MS);
    expect(dialled.length).toBe(3);
  });

  test('a socket that opened keeps its place however slowly it proves itself, for the machine counts it', () => {
    const { timers, dialled, dial } = gate();
    const [first] = [dial(), dial(), dial(), dial()];
    dialled[0]?.onOpen?.();
    dialled[1]?.onOpen?.();
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(2);
    first?.socket.proved?.();
    expect(dialled.length).toBe(3);
  });

  test('one that opens after all takes its place back', () => {
    const { timers, dialled, dial } = gate();
    const sockets = Array.from({ length: 6 }, () => dial());
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(4);
    dialled[0]?.onOpen?.();
    sockets[2]?.socket.proved?.();
    // The first and the fourth are proving: no third beside them.
    expect(dialled.length).toBe(4);
    sockets[0]?.socket.proved?.();
    expect(dialled.length).toBe(5);
  });

  test('a dial that waits fifteen seconds while nothing moves there fails, so the walk can try another carrier', () => {
    const { timers, dialled, dial } = gate();
    dial();
    dial();
    dialled[0]?.onOpen?.();
    dialled[1]?.onOpen?.();
    const third = dial();
    timers.fireExactly(PLACE_WAIT_MAX_MS);
    expect(third.closes).toEqual([1006]);
    expect(dialled.length).toBe(2);
  });

  test('the fifth of a page on a very slow link still gets its turn: whoever opens or proves itself before it renews its wait', () => {
    const { timers, dialled, dial } = slowPage();
    const [second, third, , fifth] = [dial(), dial(), dial(), dial()];
    dialled[1]?.onOpen?.();
    timers.fireExactly(PLACE_WAIT_MAX_MS);
    expect(fifth?.closes).toEqual([]);
    dialled[2]?.onOpen?.();
    second?.socket.proved?.();
    timers.fireExactly(PLACE_WAIT_MAX_MS);
    expect(fifth?.closes).toEqual([]);
    expect(dialled.length).toBe(4);
    dialled[3]?.onOpen?.();
    third?.socket.proved?.();
    expect(dialled.length).toBe(5);
    expect(fifth?.timed()).toBe(1);
    timers.fireExactly(PLACE_WAIT_MAX_MS);
    expect(fifth?.closes).toEqual([]);
  });

  test('what an ended socket still says after a redial touches nothing', () => {
    const { timers, dialled, dial } = gate();
    dial().socket.proved?.();
    const other = dial();
    const refused = dialled[1];
    refused?.onClose?.(1006, '');
    timers.fireExactly(REFUSED_REDIAL_MS / 2);
    refused?.onClose?.(1006, '');
    refused?.onOpen?.();
    expect(other.closes).toEqual([]);
    expect(dialled.length).toBe(3);
  });

  test('a refusal while a session is live there is "busy": dialled again a few times, then said', () => {
    const { timers, dialled, dial } = gate();
    dial().socket.proved?.();
    const other = dial();
    for (let redial = 0; redial < REFUSED_REDIALS_MAX; redial += 1) {
      dialled.at(-1)?.onClose?.(1006, '');
      expect(other.closes).toEqual([]);
      timers.fireExactly(REFUSED_REDIAL_MS / 2);
      expect(dialled.length).toBe(3 + redial);
    }
    dialled.at(-1)?.onClose?.(1006, '');
    expect(other.closes).toEqual([1006]);
  });

  test('a refusal the browser reports late is dialled again too, but nothing goes on past eight seconds', () => {
    const { timers, dialled, dial } = gate();
    dial().socket.proved?.();
    const other = dial();
    timers.fireExactly(PLACE_HELD_MS);
    dialled.at(-1)?.onClose?.(1006, '');
    timers.fireExactly(REFUSED_REDIAL_MS / 2);
    expect(dialled.length).toBe(3);
    expect(other.closes).toEqual([]);
    // Refused once more, and the time is up while it waits.
    dialled.at(-1)?.onClose?.(1006, '');
    timers.fireExactly(REDIALS_END_MS);
    expect(other.closes).toEqual([1006]);
    timers.fireExactly(REFUSED_REDIAL_MS / 2);
    expect(dialled.length).toBe(3);
    // Up while it is being dialled: that dial is the last.
    const last = dial();
    timers.fireExactly(REDIALS_END_MS);
    dialled.at(-1)?.onClose?.(1006, '');
    expect(last.closes).toEqual([1006]);
  });

  test('with nothing live there, or once it had opened, an end is said at once', () => {
    const { dialled, dial } = gate();
    const alone = dial();
    dialled[0]?.onClose?.(1006, '');
    expect(alone.closes).toEqual([1006]);
    dial().socket.proved?.();
    const opened = dial();
    dialled.at(-1)?.onOpen?.();
    dialled.at(-1)?.onClose?.(1006, '');
    expect(opened.closes).toEqual([1006]);
    expect(dialled.length).toBe(3);
  });

  test('a redial given up while it waits is never dialled', () => {
    const { timers, dialled, dial } = gate();
    dial().socket.proved?.();
    const other = dial();
    dialled.at(-1)?.onClose?.(1006, '');
    other.socket.close();
    timers.fireExactly(REFUSED_REDIAL_MS / 2);
    expect(dialled.length).toBe(2);
  });
});

/** Server frames until the daemon has accepted a session: the rendezvous `ready`, its hello, its verdict. */
const FRAMES_UNTIL_PROVED = 3;

/** What the machine saw, and the frames a slow link keeps back while `held` is set. */
interface Seen {
  proving: number;
  refused: number;
  dialled: number;
  /** How many dials to come are refused because another device of the same home holds the places. */
  busy?: number;
  held?: (() => void)[] | undefined;
}

/** The daemon's bound in front of the tunnel: a third socket that has proved nothing is refused before it opens. */
function boundedTunnel(host: string, most: Seen) {
  let proving = 0;
  return (inner: (url: string) => BrowserSocket) =>
    (url: string): BrowserSocket => {
      if (new URL(url).host !== host) return inner(url);
      most.dialled += 1;
      const busy = (most.busy ?? 0) > 0;
      if (busy) most.busy = (most.busy ?? 0) - 1;
      if (busy || proving >= MAX_DIRECT_UNPROVEN_PER_PEER) {
        most.refused += 1;
        return inner('wss://refused.example.test/');
      }
      proving += 1;
      most.proving = Math.max(most.proving, proving);
      const socket = inner(url);
      let frames = 0;
      let counted = true;
      const free = (): void => {
        if (counted) proving -= 1;
        counted = false;
      };
      return new Proxy(socket, {
        get: (target, key) => {
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
        set: (target, key, value: unknown) => {
          if (key === 'onmessage' && typeof value === 'function')
            return Reflect.set(target, key, (event: unknown) => {
              const arrive = (): void => {
                frames += 1;
                if (frames === FRAMES_UNTIL_PROVED) free();
                value(event);
              };
              if (most.held === undefined) arrive();
              else most.held.push(arrive);
            });
          if (key === 'onclose' && typeof value === 'function')
            return Reflect.set(target, key, (event: unknown) => {
              free();
              value(event);
            });
          return Reflect.set(target, key, value);
        },
      });
    };
}

describe('a page that opens five sessions at once', () => {
  let r: Rig | undefined;
  afterEach(() => r?.fx.layer.close());
  const request = { method: 'GET', path: '/v1/carriers' };
  const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

  /** A page whose first session found the carrier; the five are what it opens beside it. */
  const page = async (kind: 'tunnel' | 'direct', most: Seen): Promise<Rig> => {
    const host = `k3x9.${kind}.example.com`;
    const bounded = boundedTunnel(host, most);
    const made = await rig(
      { [host]: { kind: 'carries', carrier: kind }, 'relay.example.test': { kind: 'carries', carrier: 'relay' } },
      [
        { kind, url: `https://${host}` },
        { kind: 'relay', url: 'wss://relay.example.test' },
      ],
      'auto',
      null,
      network => bounded(network.openSocket),
    );
    r = made;
    expect((await (await made.connect())?.request(request))?.status).toBe(200);
    return made;
  };
  const five = async (made: Rig): Promise<(number | string | undefined)[]> => {
    const pages = await Promise.all(Array.from({ length: 5 }, () => made.connect()));
    return await Promise.all(
      pages.map(opened =>
        opened?.request(request).then(
          answer => answer.status,
          () => 'ended',
        ),
      ),
    );
  };

  test('has them all on the tunnel, and the machine refuses none', async () => {
    const most: Seen = { proving: 0, refused: 0, dialled: 0 };
    const made = await page('tunnel', most);
    expect(await five(made)).toEqual([200, 200, 200, 200, 200]);
    expect(carriedOver(made.fx)).toEqual(Array.from({ length: 6 }, () => '/v1/carriers tunnel'));
    expect(most).toMatchObject({ refused: 0, proving: 2 });
  });

  test('on a slow link too: the others wait for the two that are proving, and their own deadline has not begun', async () => {
    const most: Seen = { proving: 0, refused: 0, dialled: 0 };
    const made = await page('direct', most);
    const deadlines = (): number => made.timers.pending.filter(timer => timer.ms === 4_000).length;
    const before = deadlines();
    const held: (() => void)[] = [];
    most.held = held;
    const answers = five(made);
    await settle();
    made.timers.fireExactly(PLACE_HELD_MS);
    await settle();
    expect(most).toMatchObject({ dialled: 3, refused: 0 });
    expect(deadlines() - before).toBe(2);
    most.held = undefined;
    for (const arrive of held) arrive();
    expect(await answers).toEqual([200, 200, 200, 200, 200]);
    expect(carriedOver(made.fx)).toEqual(Array.from({ length: 6 }, () => '/v1/carriers direct'));
    expect(most.refused).toBe(0);
  });

  test('one refused because another device holds the places waits outside its deadline and ends on the same address', async () => {
    const most: Seen = { proving: 0, refused: 0, dialled: 0 };
    const made = await page('direct', most);
    most.busy = 1;
    const answer = (await made.connect())?.request(request);
    await settle();
    expect(most).toMatchObject({ dialled: 2, refused: 1 });
    // The deadline of the refused dial runs out before the redial: it says nothing about the next one.
    made.timers.fireExactly(4_000);
    for (const { ms } of [...made.timers.pending]) if (ms >= 200 && ms <= 400) made.timers.fireExactly(ms);
    expect((await answer)?.status).toBe(200);
    expect(carriedOver(made.fx)).toEqual(['/v1/carriers direct', '/v1/carriers direct']);
  });

  test('a tunnel withdrawn while a race waits for its place is not dialled again', async () => {
    const most: Seen = { proving: 0, refused: 0, dialled: 0, held: [] };
    const host = 'k3x9.tunnel.example.com';
    const bounded = boundedTunnel(host, most);
    const made = await rig(
      { [host]: { kind: 'carries', carrier: 'tunnel' }, 'relay.example.test': { kind: 'carries', carrier: 'relay' } },
      [
        { kind: 'tunnel', url: `https://${host}` },
        { kind: 'relay', url: 'wss://relay.example.test' },
      ],
      'auto',
      null,
      network => bounded(network.openSocket),
    );
    r = made;
    const answers = five(made);
    await settle();
    // Nobody has won: one after another they stop waiting for the race before theirs and run their own.
    for (let more = 0; more < 4; more += 1) {
      made.timers.fireExactly(RACE_JOIN_CAP_MS);
      await settle();
    }
    expect(most.dialled).toBe(2);
    const relayOnly = { ...made.daemon, carriers: [{ kind: 'relay', url: 'wss://relay.example.test' }] };
    const next = (await made.connect(relayOnly))?.request(request);
    await settle();
    const held = most.held ?? [];
    most.held = undefined;
    for (const arrive of held) arrive();
    expect((await next)?.status).toBe(200);
    await answers;
    expect(most.dialled).toBe(2);
  });

  test('a pairing that ends while three of them wait dials none of the three', async () => {
    const most: Seen = { proving: 0, refused: 0, dialled: 0 };
    const made = await page('tunnel', most);
    most.held = [];
    const answers = five(made);
    await settle();
    expect(most.dialled).toBe(3);
    made.router.clearDaemon(made.fx.daemonId);
    await settle();
    expect(await answers).toEqual(['ended', 'ended', 'ended', 'ended', 'ended']);
    expect(most.dialled).toBe(3);
  });
});
