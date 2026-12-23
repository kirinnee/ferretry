/**
 * Two sessions of a page prove themselves at once on one address (`app/carriers/proving-places.ts`): the gate alone, and
 * then through the page's real transports against a machine that refuses a third unproven socket, as the daemon does.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { BrowserSocket, RelayCarrierSocket } from '../../../app/adapters/browser-relay-dial.ts';
import {
  PLACE_HELD_MS,
  PROVING_AT_ONCE,
  ProvingPlaces,
  REFUSED_REDIAL_MS,
  REFUSED_REDIALS_MAX,
} from '../../../app/carriers/proving-places.ts';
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
    expect(third?.timed()).toBe(0);
    first?.socket.proved?.();
    expect(dialled.length).toBe(3);
    expect(third?.timed()).toBe(1);
    // Another address has its own places.
    dial('wss://b.tunnels.example.com/x');
    expect(dialled.length).toBe(4);
  });

  test('a socket that ends, or is closed here, passes its place on; one given up while it waited is never dialled', () => {
    const { dialled, dial } = gate();
    const [first, second, third] = [dial(), dial(), dial()];
    dial();
    third?.socket.close();
    dialled[0]?.onClose?.(1006, '');
    expect(first?.closes).toEqual([1006]);
    expect(dialled.length).toBe(3);
    dial();
    second?.socket.close();
    expect(dialled.length).toBe(4);
    expect(third?.closes).toEqual([]);
  });

  test('a silent socket holds its place for three seconds only, and still counts once when it is accepted late', () => {
    const { timers, dialled, dial } = gate();
    const [first] = [dial(), dial(), dial(), dial(), dial()];
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(4);
    first?.socket.proved?.();
    expect(dialled.length).toBe(4);
    timers.fireExactly(PLACE_HELD_MS);
    expect(dialled.length).toBe(5);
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

/** The daemon's bound in front of the tunnel: a third socket that has proved nothing is refused before it opens. */
function boundedTunnel(host: string, most: { proving: number; refused: number }) {
  let proving = 0;
  return (inner: (url: string) => BrowserSocket) =>
    (url: string): BrowserSocket => {
      if (new URL(url).host !== host) return inner(url);
      if (proving >= MAX_DIRECT_UNPROVEN_PER_PEER) {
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
              frames += 1;
              if (frames === FRAMES_UNTIL_PROVED) free();
              value(event);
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

  test('has them all on the tunnel, and the machine refuses none', async () => {
    const most = { proving: 0, refused: 0 };
    const tunnel = boundedTunnel('k3x9.tunnels.example.com', most);
    r = await rig(
      {
        'k3x9.tunnels.example.com': { kind: 'carries', carrier: 'tunnel' },
        'relay.example.test': { kind: 'carries', carrier: 'relay' },
      },
      [
        { kind: 'tunnel', url: 'https://k3x9.tunnels.example.com' },
        { kind: 'relay', url: 'wss://relay.example.test' },
      ],
      'auto',
      null,
      network => tunnel(network.openSocket),
    );
    const request = { method: 'GET', path: '/v1/carriers' };
    // The first one finds the page's carrier; the others are what the page opens beside it.
    expect((await (await r.connect())?.request(request))?.status).toBe(200);
    const pages = await Promise.all(Array.from({ length: 5 }, () => r?.connect()));
    const answers = await Promise.all(pages.map(page => page?.request(request)));
    expect(answers.map(answer => answer?.status)).toEqual([200, 200, 200, 200, 200]);
    expect(carriedOver(r.fx)).toEqual(Array.from({ length: 6 }, () => '/v1/carriers tunnel'));
    expect(most.refused).toBe(0);
    expect(most.proving).toBe(2);
  });
});
