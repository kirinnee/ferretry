import { describe, expect, test } from 'bun:test';
import type { LinkRelayDirectory } from '../../../contract/host-link.ts';
import { HostLink, type LinkState } from '../../../host/link/lib/host-link.ts';
import {
  relayAddress,
  relayDial,
  RELAY_REFUSED_HOLD_MS,
  type RelayDialOptions,
} from '../../../host/link/lib/relay-dial.ts';
import type { CarrierEnd, ClientCarrier } from '../../../host/session/client/lib/client.ts';
import { SESSION_CLOSE_CODES } from '../../../host/session/index.ts';
import { milliseconds } from '@ferretry/std';
import { fixedClock } from '../../../testing/clock.ts';
import { relayCrypto } from '../host-session/identities.ts';
import { makeLinkRig, until } from './rig.ts';

const CARRIER = {
  send: () => undefined,
  onFrame: () => () => undefined,
  onEnd: () => () => undefined,
  close: () => undefined,
};
const advertised: LinkRelayDirectory = async () => ({ kind: 'available', relayUrl: 'wss://relay.test' });

/** A relay dial over a scripted socket: every address dialled is kept, and `end` plays the rendezvous closing. */
function scripted(more: Partial<RelayDialOptions> = {}) {
  const dialled: string[] = [];
  const state = { now: 0, carrier: CARRIER as ClientCarrier | undefined, end: undefined as CarrierEnd | undefined };
  let ended: (end: CarrierEnd) => void = () => undefined;
  const dial = relayDial({
    daemonId: 'daemon',
    directory: advertised,
    connect: async (address, _daemonId, _signal, say) => {
      dialled.push(address);
      ended = say;
      if (state.end !== undefined) say(state.end);
      return state.carrier;
    },
    nowMs: () => state.now,
    ...more,
  });
  return { dial, dialled, state, end: (end: CarrierEnd) => ended(end) };
}

describe('a relay address a host may dial', () => {
  test.each([
    ['wss://relay.test', 'wss://relay.test/'],
    ['https://relay.test', 'https://relay.test/'],
    ['ws://127.0.0.1:8787', 'ws://127.0.0.1:8787/'],
    ['http://localhost:8787', 'http://localhost:8787/'],
    ['http://[::1]:8787', 'http://[::1]:8787/'],
  ])('takes %s', (value, taken) => {
    expect(relayAddress(value)).toBe(taken);
  });

  test.each([
    'not a url',
    'http://relay.test',
    'ws://10.0.0.5',
    'ftp://relay.test',
    'wss://relay.test/?token=1',
    'wss://relay.test/#x',
    'wss://user@relay.test',
    'wss://:secret@relay.test',
  ])('refuses %s', value => {
    expect(relayAddress(value)).toBeUndefined();
  });
});

describe("an address the directory gave, which is not the owner's own word", () => {
  const offered = async (relayUrl: string) => {
    const { dial, dialled } = scripted({ directory: async () => ({ kind: 'available', relayUrl }) });
    await dial.dial(new AbortController().signal);
    return { dialled, why: dial.why?.() };
  };

  test.each([
    'ws://127.0.0.1:8787',
    'http://localhost:8787',
    'wss://127.0.0.1',
    'wss://10.1.2.3',
    'wss://2130706433',
    'wss://[::1]',
    'wss://[fd00::2]',
    'wss://localhost',
    'wss://router',
    'wss://box.localhost',
    'wss://nas.local',
    'wss://db.internal.',
    'ws://relay.test',
  ])('is not dialled: %s', async relayUrl => {
    const { dialled, why } = await offered(relayUrl);
    expect(dialled).toEqual([]);
    expect(why).toBe('relay: the advertised relay address is not one this machine may dial');
  });

  test('is dialled when it is TLS to a public host name', async () => {
    expect((await offered('wss://relay.example.test/base')).dialled).toEqual(['wss://relay.example.test/base']);
  });

  test("leaves the owner's own --relay as it was: this machine's loopback is theirs to name", async () => {
    const { dial, dialled } = scripted({ explicit: 'ws://127.0.0.1:8787' });
    await dial.dial(new AbortController().signal);
    expect(dialled).toEqual(['ws://127.0.0.1:8787/']);
  });

  test('cannot make a log line read as another: no separators, direction marks or control characters', async () => {
    const { dial, end } = scripted();
    await dial.dial(new AbortController().signal);
    end({ code: 4400, reason: 'a\u2028b\u2029c\u202ed\u200be\nf' });
    expect(dial.why?.()).toBe('relay: it closed the connection (4400 a b c d e f)');
  });
});

describe('the relay as a second carrier', () => {
  test('asks the directory at every dial, so a moved relay is followed', async () => {
    let at = 'wss://one.test';
    const { dial, dialled } = scripted({ directory: async () => ({ kind: 'available', relayUrl: at }) });
    await dial.dial();
    at = 'wss://two.test';
    await dial.dial();
    expect(dialled).toEqual(['wss://one.test/', 'wss://two.test/']);
    expect(dial.carrier).toBe('relay');
    expect(dial.why?.()).toBeUndefined();
  });

  test('a named relay wins, and the directory is never read', async () => {
    const { dial, dialled } = scripted({
      explicit: 'https://own.test',
      directory: async () => {
        throw new Error('not asked');
      },
    });
    expect(await dial.dial()).toBeDefined();
    expect(dialled).toEqual(['https://own.test/']);
  });

  test.each([
    ['no directory in the build', { directory: undefined }, 'name your own with --relay'],
    [
      'no advertisement',
      { directory: async () => ({ kind: 'none', sentence: 'switched off' }) as const },
      'relay: switched off',
    ],
    [
      'an advertised address this machine may not dial',
      { directory: async () => ({ kind: 'available', relayUrl: 'http://relay.test' }) as const },
      'not one this machine may dial',
    ],
  ])('offers nothing for %s, and says why', async (_name, options, sentence) => {
    const { dial, dialled } = scripted(options);
    expect(await dial.dial()).toBeUndefined();
    expect(dialled).toEqual([]);
    expect(dial.why?.()).toContain(sentence);
  });

  test('a socket that never opens says it could not be reached', async () => {
    const { dial, state } = scripted();
    state.carrier = undefined;
    await dial.dial();
    expect(dial.why?.()).toBe('relay: it could not be reached');
  });

  test('says the daemon is not on the relay', async () => {
    const { dial, state } = scripted();
    state.carrier = undefined;
    state.end = { code: SESSION_CLOSE_CODES.daemonAbsent, reason: 'no daemon holds this rendezvous' };
    await dial.dial();
    expect(dial.why?.()).toBe('relay: the daemon is not on this relay right now');
  });

  test.each([
    SESSION_CLOSE_CODES.hostedDisabled,
    SESSION_CLOSE_CODES.hostedCapacity,
    SESSION_CLOSE_CODES.hostedBandwidth,
  ])('a %i refusal leaves the relay alone for a while, then tries it again', async code => {
    // Arrange: a link that was up is closed by the relay.
    const { dial, dialled, state, end } = scripted();
    await dial.dial();
    end({ code, reason: 'daily byte ceiling\u0007 reached' });

    // Act
    const held = await dial.dial();
    const why = dial.why?.();
    state.now = RELAY_REFUSED_HOLD_MS;
    await dial.dial();

    // Assert: one line, no control characters, and no socket while held.
    expect(held).toBeUndefined();
    expect(why).toBe(`relay: it closed the connection (${String(code)} daily byte ceiling  reached)`);
    expect(dialled).toHaveLength(2);
  });

  test('a busy relay is asked again at the next walk', async () => {
    const { dial, dialled, end } = scripted();
    await dial.dial();
    end({ code: SESSION_CLOSE_CODES.rendezvousBusy, reason: 'session limit reached' });
    await dial.dial();
    expect(dialled).toHaveLength(2);
  });

  test('a stop while the directory is being read opens no socket, and blames no one', async () => {
    const controller = new AbortController();
    const { dial, dialled } = scripted({
      directory: async () => {
        controller.abort();
        return { kind: 'available', relayUrl: 'wss://relay.test' };
      },
    });
    expect(await dial.dial(controller.signal)).toBeUndefined();
    expect(dialled).toEqual([]);
    expect(dial.why?.()).toBe('relay: it did not answer in time');
  });

  test('an end this walk caused is not reported as something the relay said', async () => {
    const controller = new AbortController();
    const dial = relayDial({
      daemonId: 'daemon',
      directory: advertised,
      connect: async (_address, _daemonId, _signal, say) => {
        controller.abort();
        say({ code: SESSION_CLOSE_CODES.hostedCapacity, reason: 'ours' });
        return undefined;
      },
      nowMs: () => 0,
    });
    await dial.dial(controller.signal);
    expect(dial.why?.()).toBe('relay: it did not answer in time');
  });
});

describe('the walk: direct, then the relay', () => {
  async function walking(directory: LinkRelayDirectory) {
    const rig = await makeLinkRig();
    const host = await (async () => {
      const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
        'sign',
        'verify',
      ])) as unknown as CryptoKeyPair;
      rig.mode.keys.set(
        'host-a',
        Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64url'),
      );
      return {
        linkId: 'host-a',
        sign: async (message: Uint8Array) =>
          new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
      };
    })();
    const clock = fixedClock();
    const open = { direct: false };
    const tried: string[] = [];
    const connections: ReturnType<typeof rig.connect>[] = [];
    const carried: string[] = [];
    const states: LinkState[] = [];
    const connect = () => {
      const connection = rig.connect();
      connections.push(connection);
      return connection.carrier;
    };
    const link = new HostLink({
      crypto: relayCrypto,
      clock,
      daemonId: rig.daemonId,
      signer: host,
      dials: [
        {
          carrier: 'direct',
          dial: async () => {
            tried.push('direct');
            return open.direct ? connect() : undefined;
          },
        },
        relayDial({
          daemonId: rig.daemonId,
          directory,
          connect: async () => {
            tried.push('relay');
            return connect();
          },
          nowMs: () => clock.nowMs(),
        }),
      ],
      onConnected: (_transport, carrier) => void carried.push(carrier),
      onState: state => void states.push(state),
    });
    const step = async (done: () => boolean) => {
      for (let at = 0; at < 200 && !done(); at += 1) {
        await clock.advance(milliseconds(500));
        await new Promise(resolve => setTimeout(resolve, 2));
      }
    };
    return { link, open, tried, connections, carried, states, step };
  }

  test('falls to the relay when direct fails, and goes back to direct at the next drop once it answers', async () => {
    // Arrange
    const { link, open, tried, connections, carried, step } = await walking(advertised);

    // Act
    link.start();
    await until(() => carried.length === 1, 'linked over the relay');
    open.direct = true;
    connections.at(-1)?.drop();
    await step(() => carried.length === 2);
    link.stop();

    // Assert
    expect(carried).toEqual(['relay', 'direct']);
    expect(tried).toEqual(['direct', 'relay', 'direct']);
  });

  test('with no directory it says why each way is shut, and keeps walking on the backoff', async () => {
    const { link, tried, states, step } = await walking(async () => ({ kind: 'none', sentence: 'switched off' }));
    link.start();
    await step(() => tried.filter(one => one === 'direct').length >= 3);
    link.stop();
    const waits = states.flatMap(state => (state.state === 'waiting' ? [state] : []));
    expect(waits[0]?.sentence).toBe('no way to reach the daemon is open right now: relay: switched off');
    expect(waits.map(wait => wait.retryInMs).slice(0, 2)).toEqual([500, 1_000]);
  });

  test('a stop in the middle of the walk ends it: no later carrier is dialled', async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => (release = resolve));
    const { link, tried, carried } = await walking(async () => {
      await slow;
      return { kind: 'available', relayUrl: 'wss://relay.test' };
    });
    link.start();
    await until(() => tried.length === 1, 'direct tried');
    await new Promise(resolve => setTimeout(resolve, 10));
    link.stop();
    release();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(tried).toEqual(['direct']);
    expect(carried).toEqual([]);
    expect(link.state).toEqual({ state: 'idle' });
  });
});
