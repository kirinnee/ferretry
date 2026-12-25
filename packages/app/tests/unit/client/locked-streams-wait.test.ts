import { afterEach, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import type { PairedDaemon } from '../../../src/daemons/daemon-list.ts';
import type { PasskeyHandler } from '../../../src/passkey/passkey.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from './fixtures.ts';

/**
 * A chat on a locked machine kept dialling its two streams for as long as the page was open, about 14 times a minute. Now
 * a stream waits in the client while the machine wants its unlock, and opens at once when it is given.
 */
const compiled = [
  ...CORE.filter(entry => entry.id !== 'kernel'),
  surface('kernel', { core: true, sockets: ['GET /v1/sync'] }),
  surface('board', { sockets: ['GET /v1/board/stream'] }),
];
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
  const open = (confirm?: true) =>
    client.forPackage('board').socket(
      'GET /v1/board/stream',
      {},
      {
        onFrame: () => {},
        onClose: (_reason, code) => closes.push(code),
        ...(confirm === undefined ? {} : { confirm }),
      },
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
      .socket('GET /v1/board/stream', {}, { onFrame: () => {}, onClose: () => queueMicrotask(dial) });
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

test('a stream a person pressed for goes at once, so that its refusal brings the prompt', async () => {
  const { transport, open, lock, asked } = await locked(true);
  await lock();
  open(true);
  await settled();
  expect(transport.sockets).toHaveLength(1);
  transport.sockets[0]?.listeners.onClose('the stream was refused', undefined, REFUSAL);
  await settled();
  expect(asked).toEqual(['unlock']);
  expect(transport.sockets).toHaveLength(2);
});

test('Device Sync is not held: its keeper rests by itself, and its one dial when the page wakes finds the unlock', async () => {
  const { transport, client, lock } = await locked();
  await lock();
  client.forPackage('kernel').socket('GET /v1/sync', {}, { onFrame: () => {}, onClose: () => {} });
  await settled();
  expect(transport.sockets.map(socket => socket.path)).toEqual(['/v1/sync']);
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
