import { expect, test } from 'bun:test';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { instantFromEpochMs } from '@ferretry/std';
import type { Log } from '@ferretry/kernel/contract';
import type { HeldFeed } from '../../contract/index.ts';
import { FeedService } from '../../daemon/lib/service.ts';
import { NOW, signed, testKey } from './support.ts';

const quiet: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet } as never;

test('callers that arrive while the held feed is still being read from disk all see it, never "nothing held"', async () => {
  const key = await testKey();
  const held: HeldFeed = { envelope: await signed(key), readAt: instantFromEpochMs(NOW - 1000) };
  let release = () => {};
  const gate = new Promise<void>(resolve => (release = resolve));
  const service = new FeedService({
    source: { read: async () => ({ kind: 'failed', reason: 'offline' }) },
    documents: {
      read: async () => {
        await gate;
        return held;
      },
      write: async () => {},
    },
    crypto: new WebCryptoCloneCrypto(),
    keys: [key.spki],
    nowMs: () => NOW,
    log: quiet,
    onChanged: () => {},
  });
  const reads = [service.status(), service.models('openai'), service.refresh()];
  release();
  const [status, models, read] = await Promise.all(reads);
  expect(status).toMatchObject({ state: 'fresh', sequence: 5 });
  expect(models).toEqual(['gpt-6.2-sol', 'gpt-6.1-sol']);
  expect(read).toMatchObject({ outcome: 'unreachable' });
});

test('a feed that cannot be saved stays in effect and is said once in the log', async () => {
  const key = await testKey();
  const warned: string[] = [];
  const log = { ...quiet, warn: (message: string) => void warned.push(message) } as Log;
  const envelope = await signed(key);
  const service = new FeedService({
    source: { read: async () => ({ kind: 'ok', text: JSON.stringify(envelope) }) },
    documents: { read: async () => undefined, write: async () => Promise.reject(new Error('disk full')) },
    crypto: new WebCryptoCloneCrypto(),
    keys: [key.spki],
    nowMs: () => NOW,
    log,
    onChanged: () => {},
  });
  expect(await service.refresh()).toMatchObject({ outcome: 'updated' });
  expect((await service.status()).state).toBe('fresh');
  expect(warned).toEqual(['the model feed could not be saved; it stays in effect until restart']);
});
