import { afterEach, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import type { PairedDaemon } from '../../../src/daemons/daemon-list.ts';
import type { PasskeyHandler } from '../../../src/passkey/passkey.ts';
import type { SocketListeners } from '../../../src/client/transport.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

/**
 * A chat on a locked machine kept dialling its two extra streams for as long as the page was open, 14 times a minute. Now
 * they rest in the client while the machine wants its unlock: the one that only listens opens at once when it is given, the
 * one that is written to is told "no place now", so its owner sends again what was typed meanwhile.
 */
const compiled = [...CORE, surface('board', { routes: ['POST /v1/board'], sockets: ['GET /v1/board/stream'] })];
const REFUSAL = { status: 401, body: { error: 'Unlock this machine first.', code: 'unlock_required' } };
const DAEMON: PairedDaemon = {
  daemon: 'd1',
  machine: 'laptop',
  deviceId: 'device-1',
  address: 'http://127.0.0.1:40245',
  carriers: [],
  pairedAt: 1,
  lastSelectedAt: 1,
};
const clients: DaemonClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.stop();
});

const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

async function locked(answer = false) {
  const asked: string[] = [];
  const handler: PasskeyHandler = {
    need: refusal => (refusal.status === 401 ? { kind: 'unlock' } : undefined),
    confirm: async (_daemon, need) => {
      asked.push(need.kind);
      return answer;
    },
    ask: async () => false,
    focus: () => {},
    locked: () => [],
    subscribe: () => () => {},
  };
  const transport = new FakeTransport(request =>
    request.path === '/v1/plugins' ? json(inventoryOf(compiled)) : json({ protocol: 1, version: '5.0.0' }),
  );
  const client = new DaemonClient({
    transport,
    surfaces: compiled,
    passkey: { daemon: DAEMON, handler },
    personActing: () => false,
  });
  clients.push(client);
  await client.start();
  const closes: (number | undefined)[] = [];
  const open = (options: Pick<SocketListeners, 'extra' | 'confirm'> = { extra: 'wait' }) =>
    client
      .forPackage('board')
      .socket(
        'GET /v1/board/stream',
        {},
        { onFrame: () => {}, onClose: (_reason, code) => closes.push(code), ...options },
      );
  const lock = async (): Promise<void> => {
    transport.refuseFeed(REFUSAL);
    await settled();
    expect(client.unaskedNeed()?.kind).toBe('unlock');
  };
  return { transport, client, open, lock, closes, asked };
}

test('a view that dials again after every refusal dials a locked machine no more, and once at the unlock', async () => {
  const { transport, client, lock } = await locked();
  const dial = (): void => {
    client
      .forPackage('board')
      .socket('GET /v1/board/stream', {}, { extra: 'wait', onFrame: () => {}, onClose: () => queueMicrotask(dial) });
  };
  dial();
  expect(transport.sockets).toHaveLength(1);
  await lock();
  transport.sockets[0]?.listeners.onClose('the stream was refused', undefined, REFUSAL);
  await settled();
  expect(transport.sockets).toHaveLength(1);
  client.noteConfirmed();
  await settled();
  expect(transport.sockets).toHaveLength(2);
});

test('an unlock given elsewhere opens the waiting stream too: the feed that opens says so', async () => {
  const { transport, client, open, lock } = await locked();
  await lock();
  open();
  await settled();
  expect(transport.sockets).toHaveLength(0);
  // What the page does when it comes back to the front.
  client.retryNow();
  transport.openFeed();
  await settled();
  expect(transport.sockets).toHaveLength(1);
});

test('an answer from the machine says so too: a send in this window after the unlock in another', async () => {
  const { transport, client, open, lock } = await locked();
  await lock();
  open();
  await client.forPackage('board').call('POST /v1/board', { body: {} });
  await settled();
  expect(client.unaskedNeed()).toBeUndefined();
  expect(transport.sockets).toHaveLength(1);
});

test('a stream that is written to is told "no place now" without a dial, so what was typed is sent again', async () => {
  const { transport, client, open, lock, closes } = await locked();
  await lock();
  open({ extra: 'ask' });
  open({ extra: 'ask' })?.close(1000, 'leaving');
  expect(closes).toEqual([]);
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(closes).toEqual([4429]);
  expect(transport.sockets).toHaveLength(0);
  client.noteConfirmed();
  open({ extra: 'ask' });
  expect(transport.sockets).toHaveLength(1);
});

test('every other stream goes: its refusal is how its view and its prompt learn of the lock', async () => {
  const { transport, open, lock, asked } = await locked(true);
  await lock();
  open({});
  expect(transport.sockets).toHaveLength(1);
  open({ confirm: true });
  await settled();
  expect(transport.sockets).toHaveLength(2);
  transport.sockets[1]?.listeners.onClose('the stream was refused', undefined, REFUSAL);
  await settled();
  expect(asked).toEqual(['unlock']);
  expect(transport.sockets).toHaveLength(3);
});

test('a stream closed while it waits never opens, and one still waiting is told once when the client stops', async () => {
  const { transport, client, open, lock, closes } = await locked();
  await lock();
  open()?.close(1000, 'leaving');
  open();
  client.stop();
  await settled();
  client.noteConfirmed();
  await settled();
  expect(transport.sockets).toHaveLength(0);
  expect(closes).toEqual([1008]);
});
