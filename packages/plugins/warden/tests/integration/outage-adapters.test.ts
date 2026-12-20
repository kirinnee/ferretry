import { describe, it } from 'bun:test';
import should from 'should';
import type { FetchPort } from '@ferretry/kernel/contract';
import { StateOutageStore } from '../../daemon/adapters/outage-store.ts';
import { ProviderProbe } from '../../daemon/adapters/provider-probe.ts';
import { markPickedUp, OUTAGES_KEPT } from '../../daemon/lib/outage.ts';
import { wardenState } from '../support/kernel.ts';

describe('the outage ledger', () => {
  it('should read nothing before any outage, and keep what an update wrote', async () => {
    const store = new StateOutageStore(wardenState());
    should(await store.read()).eql([]);
    await store.update(() => [{ since: 5, until: 9, pickedUp: ['f1'] }]);
    should(await store.read()).eql([{ since: 5, until: 9, pickedUp: ['f1'] }]);
  });

  it('should keep only the newest outages', async () => {
    const store = new StateOutageStore(wardenState());
    await store.update(() =>
      Array.from({ length: OUTAGES_KEPT + 3 }, (_, i) => ({ since: i, until: i + 1, pickedUp: [] })),
    );
    const kept = await store.read();
    should(kept.length).equal(OUTAGES_KEPT);
    should(kept[0]?.since).equal(3);
    await store.update(outages => [...outages, { since: 99, pickedUp: [] }]);
    should((await store.read()).length).equal(OUTAGES_KEPT);
  });

  it('should write nothing when the change answers the array it was given', async () => {
    const store = new StateOutageStore(wardenState());
    await store.update(() => [{ since: 1, until: 2, pickedUp: [] }]);
    should(await store.update(outages => outages)).eql([{ since: 1, until: 2, pickedUp: [] }]);
    should(await store.read()).eql([{ since: 1, until: 2, pickedUp: [] }]);
  });

  it('should lose neither a new outage nor a mark when both are written at once', async () => {
    const store = new StateOutageStore(wardenState());
    await store.update(() => [{ since: 1, until: 2, pickedUp: [] }]);
    // A pick-up marking a ferret of the old outage while a second outage opens, in both orders and many times.
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => [
        store.update(outages => markPickedUp(outages, 1, `f${String(i)}`)),
        store.update(outages => (i === 5 ? [...outages, { since: 50, pickedUp: [] }] : outages)),
      ]).flat(),
    );
    const stored = await store.read();
    should(stored.map(o => o.since)).eql([1, 50]);
    should([...(stored[0]?.pickedUp ?? [])].sort()).eql(Array.from({ length: 10 }, (_, i) => `f${String(i)}`).sort());
  });

  it('should say so when the state port refuses to read or to write', async () => {
    const failing = {
      read: async () => ({ ok: false, error: { sentence: 'no' } }),
      update: async () => ({ ok: false, error: { sentence: 'no' } }),
    };
    const store = new StateOutageStore(failing as never);
    await should(store.read()).rejectedWith(/could not be read/u);
    await should(store.update(() => [])).rejectedWith(/could not be written/u);
  });
});

const clock = {
  after: (_ms: unknown, action: () => void) => {
    const timer = setTimeout(action, 20);
    return () => clearTimeout(timer);
  },
};

const fetching = (request: FetchPort['request']): FetchPort => ({ request });
const failing = (code: string) =>
  fetching(async () => {
    throw Object.assign(new Error('nope'), { code });
  });

describe('the provider probe', () => {
  it('should count any HTTP answer as answered, a 401 included, and send only a HEAD to the host root', async () => {
    const seen: { url: string; method: string | undefined; headers: unknown; body: unknown; redirect: unknown }[] = [];
    const probe = new ProviderProbe(
      fetching(async (url, init) => {
        seen.push({
          url: String(url),
          method: init?.method,
          headers: init?.headers,
          body: init?.body,
          redirect: init?.redirect,
        });
        return new Response('nope', { status: 401 });
      }),
      clock,
    );
    should(await probe.reaches('api.example.com')).equal('answered');
    should(seen).eql([
      { url: 'https://api.example.com/', method: 'HEAD', headers: undefined, body: undefined, redirect: 'manual' },
    ]);
  });

  it('should count a refusal or a name that does not resolve as failed', async () => {
    for (const code of ['ConnectionRefused', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'])
      should(await new ProviderProbe(failing(code), clock).reaches('api.example.com')).equal('failed');
  });

  it('should count a timeout, a reset or an error with no code as UNCLEAR, never as an outage', async () => {
    for (const code of ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'ConnectionClosed'])
      should(await new ProviderProbe(failing(code), clock).reaches('api.example.com')).equal('unclear');
    const plain = fetching(async () => {
      throw new Error('host not allowed');
    });
    should(await new ProviderProbe(plain, clock).reaches('api.example.com')).equal('unclear');
  });

  it('should count no answer in time as UNCLEAR: a slow provider is not an outage', async () => {
    const probe = new ProviderProbe(
      fetching(
        async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
      clock,
    );
    should(await probe.reaches('api.example.com')).equal('unclear');
  });
});
