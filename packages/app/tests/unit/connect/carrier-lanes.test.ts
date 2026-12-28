/**
 * The connect additions Connections' app half rides: the carrier-control lane (R634), the pairing walk port (R582),
 * the leg deadline, the directory read (R580) and which daemon a half's client talks to (lead decision 22).
 */
import { describe, expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import {
  CONTROL_LANE_IDLE_MS,
  UNLOCK_LANE_IDLE_MS,
  CONTROL_UNREACHABLE,
  ControlLaneTransport,
  connector,
  pairOnLeg,
  pairOverCarriers,
} from '../../../src/connect/connector.ts';
import { daemonOfClient, noteClientDaemon } from '../../../src/connect/daemon-of.ts';
import { directoryFetch } from '../../../src/connect/directory.ts';
import type { PairDirectInput, PairingCarriers } from '../../../src/connect/provides.ts';
import { fakeCarrier, fakeDeviceClaims } from '../../../src/connect/testing.ts';
import type { PairedDaemon } from '../../../src/daemons/daemon-list.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { type CarrierDial, SessionTransport } from '../../../src/session/session-transport.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';

const daemon: PairedDaemon = {
  daemon: 'fy_daemon_one',
  machine: 'laptop',
  deviceId: 'dev_1',
  address: 'https://laptop.example.test',
  carriers: [],
  pairedAt: 1,
  lastSelectedAt: 1,
};
const claim = { deviceId: 'dev_1', key: { algorithm: 'Ed25519' as const }, appSession: 'app-1' };
const idle: CarrierDial = () => ({ send() {}, sendText() {}, close() {} });

/** A transport that records the paths it carried. */
const recording = (name: string, carried: string[]) =>
  ({
    request: async (request: TransportRequest) => {
      carried.push(`${name} ${request.method} ${request.path}`);
      return { status: 200, headers: {}, body: undefined };
    },
    events: () => () => {},
    socket: () => ({ send() {}, close() {} }),
    onReconnect: () => () => {},
    close: () => carried.push(`${name} closed`),
  }) as unknown as SessionTransport;

describe('the carrier-control lane', () => {
  test('R634 GET/PUT /v1/tunnel ride the control lane; every other request rides the carrier the walk chose', async () => {
    const carried: string[] = [];
    let opened = 0;
    const lanes = new ControlLaneTransport(recording('main', carried), new Set(['/v1/tunnel']), () => {
      opened += 1;
      return recording('control', carried);
    });
    await lanes.request({ method: 'GET', path: '/v1/tunnel' });
    await lanes.request({ method: 'PUT', path: '/v1/tunnel', body: { enabled: true } });
    await lanes.request({ method: 'GET', path: '/v1/carriers' });
    await lanes.request({ method: 'GET', path: '/v1/tunnel/extra' });
    expect(carried).toEqual([
      'control GET /v1/tunnel',
      'control PUT /v1/tunnel',
      'main GET /v1/carriers',
      'main GET /v1/tunnel/extra',
    ]);
    expect(opened).toBe(1);
    lanes.close();
    expect(carried.slice(-2)).toEqual(['main closed', 'control closed']);
  });

  test('a request the carrier says rides the lane now does, asked per request; a later one rides the main lane again', async () => {
    const carried: string[] = [];
    let locked = true;
    const lanes = new ControlLaneTransport(
      recording('main', carried),
      new Set(['/v1/tunnel']),
      () => recording('control', carried),
      { rides: (method, path) => locked && method === 'POST' && path === '/v1/unlock', answered: () => undefined },
    );
    await lanes.request({ method: 'POST', path: '/v1/unlock' });
    await lanes.request({ method: 'GET', path: '/v1/unlock' });
    locked = false;
    await lanes.request({ method: 'POST', path: '/v1/unlock' });
    expect(carried).toEqual(['control POST /v1/unlock', 'main GET /v1/unlock', 'main POST /v1/unlock']);
  });

  test('the carrier is told every answer, whichever lane it came on', async () => {
    const told: string[] = [];
    const lanes = new ControlLaneTransport(
      recording('main', []),
      new Set(['/v1/tunnel']),
      () => recording('control', []),
      { rides: () => false, answered: (method, path, status) => void told.push(`${method} ${path} ${status}`) },
    );
    await lanes.request({ method: 'GET', path: '/v1/tunnel' });
    await lanes.request({ method: 'POST', path: '/v1/unlock' });
    expect(told).toEqual(['GET /v1/tunnel 200', 'POST /v1/unlock 200']);
  });

  test('R634 a control request with no introducer to ride is refused with today’s sentence, never sent elsewhere', async () => {
    const carried: string[] = [];
    const lanes = new ControlLaneTransport(recording('main', carried), new Set(['/v1/tunnel']), () => undefined);
    await expect(lanes.request({ method: 'GET', path: '/v1/tunnel' })).rejects.toThrow(CONTROL_UNREACHABLE);
    expect(carried).toEqual([]);
  });

  test('a quiet control lane gives its session back; the next request opens a new one, and one still running keeps it', async () => {
    const carried: string[] = [];
    const timers: { readonly ms: number; readonly run: () => void }[] = [];
    const pass = (): void => {
      for (const timer of timers.splice(0)) timer.run();
    };
    let finish: () => void = () => undefined;
    let slow = false;
    let opened = 0;
    const lanes = new ControlLaneTransport(
      recording('main', carried),
      new Set(['/v1/tunnel']),
      () => {
        opened += 1;
        const lane = recording('control', carried);
        const request = lane.request.bind(lane);
        lane.request = async given => {
          if (slow)
            await new Promise<void>(resolve => {
              finish = resolve;
            });
          return await request(given);
        };
        return lane;
      },
      undefined,
      (ms, run) => void timers.push({ ms, run }),
    );
    const ask = () => lanes.request({ method: 'GET', path: '/v1/tunnel' });
    await ask();
    expect(timers.map(timer => timer.ms)).toEqual([CONTROL_LANE_IDLE_MS]);
    const first = timers.splice(0);
    // Asked again in the meantime: the first quiet spell is over and closes nothing.
    await ask();
    for (const timer of first) timer.run();
    expect(carried).not.toContain('control closed');
    // A request still on its way holds the lane, however long it takes.
    slow = true;
    const running = ask();
    pass();
    expect(carried).not.toContain('control closed');
    finish();
    await running;
    slow = false;
    pass();
    expect(carried.filter(line => line === 'control closed')).toHaveLength(1);
    expect(opened).toBe(1);
    await ask();
    expect(opened).toBe(2);
    expect(carried).not.toContain('main closed');
  });

  test('an unlock keeps the control lane while the person looks for the passkey, whatever is asked beside it', async () => {
    const carried: string[] = [];
    const timers: { readonly ms: number; readonly run: () => void }[] = [];
    const lanes = new ControlLaneTransport(
      recording('main', carried),
      new Set(['/v1/tunnel']),
      () => recording('control', carried),
      { rides: (_method, path) => path.startsWith('/v1/unlock'), answered: () => undefined },
      (ms, run) => void timers.push({ ms, run }),
    );
    await lanes.request({ method: 'POST', path: '/v1/unlock/options' });
    await lanes.request({ method: 'GET', path: '/v1/tunnel' });
    expect(timers.map(timer => timer.ms)).toEqual([UNLOCK_LANE_IDLE_MS, CONTROL_LANE_IDLE_MS]);
    timers[1]?.run();
    expect(carried).not.toContain('control closed');
    timers[0]?.run();
    expect(carried).toContain('control closed');
  });

  test('a carrier with a control lane gets the lane; one without gets the plain session transport', async () => {
    const claims = fakeDeviceClaims({ claims: { [daemon.daemon]: claim } });
    const asked: string[] = [];
    const lane = {
      ...fakeCarrier({ id: 'connections', order: 0, dial: idle }),
      control: { paths: ['/v1/tunnel'], dial: (d: PairedDaemon) => (asked.push(d.daemon), idle) },
    };
    const direct = () => idle;
    const withLane = await connector({ crypto: {} as never, claims, carriers: [lane], direct })(daemon);
    expect(withLane).toBeInstanceOf(ControlLaneTransport);
    expect(asked).toEqual([]);
    const plain = fakeCarrier({ id: 'connections', order: 0, dial: idle });
    const without = await connector({ crypto: {} as never, claims, carriers: [plain], direct })(daemon);
    expect(without).toBeInstanceOf(SessionTransport);
    expect(without).not.toBeInstanceOf(ControlLaneTransport);
    expect(plain.dialed).toEqual([daemon.daemon]);
  });
});

const input: PairDirectInput = {
  address: 'https://laptop.example.test',
  daemonId: 'fy_daemon_one',
  code: 'ABCD-EFGH',
  key: { deviceName: 'phone', publicKey: 'spki', key: { algorithm: 'Ed25519' } as never, save: async () => {} },
};

describe('the pairing port', () => {
  test('R582 with Connections’ walk registered, the pair port walks it and answers the carrier that carried it', async () => {
    const legs: string[] = [];
    const walk: PairingCarriers = {
      pair: async (_input, attempt) => {
        legs.push('walked');
        expect(typeof attempt).toBe('function');
        return { kind: 'paired', response: {}, via: { kind: 'relay', address: 'https://relay.example' } };
      },
    };
    const pair = pairOverCarriers(
      {} as never,
      () => idle,
      () => {},
      () => walk,
    );
    expect(await pair(input)).toMatchObject({ kind: 'paired', via: { kind: 'relay' } });
    expect(legs).toEqual(['walked']);
  });

  test('a leg that answers nothing within its deadline ends as a heartbeat timeout and its socket is closed', async () => {
    const closed: number[] = [];
    const dial: CarrierDial = () => ({ send() {}, sendText() {}, close: code => closed.push(code ?? 0) });
    const timers: (() => void)[] = [];
    const attempt = pairOnLeg({} as never, (_ms, run) => timers.push(run));
    const pending = attempt(input, { kind: 'direct', address: input.address, dial, deadlineMs: 4_000 });
    for (const run of timers) run();
    const reason = await pending.catch((error: unknown) => error);
    expect(reason).toBeInstanceOf(RelaySessionError);
    expect((reason as RelaySessionError).code).toBe(RELAY_CLOSE_CODES.heartbeatTimeout);
    expect(closed).toContain(RELAY_CLOSE_CODES.heartbeatTimeout);
  });
});

describe('the relay directory read', () => {
  test('R580 a build with no directory gets no port; one with a directory reaches only its origin, by GET', async () => {
    expect(directoryFetch(undefined)).toBeUndefined();
    expect(directoryFetch('')).toBeUndefined();
    expect(directoryFetch('off')).toBeUndefined();
    const read = directoryFetch('https://directory.example')!;
    await expect(read('https://elsewhere.example/v1/default-relay')).rejects.toThrow('directory origin');
    await expect(read('https://directory.example/v1/default-relay', { method: 'POST' })).rejects.toThrow('GET');
    await expect(read('not a url')).rejects.toThrow('not a URL');
  });
});

describe('which daemon a half’s client talks to', () => {
  test('the shell records the daemon of each client it hands out; any other object names none', () => {
    const client = {};
    noteClientDaemon(client, 'fy_daemon_one');
    expect(daemonOfClient(client)).toBe('fy_daemon_one');
    expect(daemonOfClient({})).toBeUndefined();
  });
});
