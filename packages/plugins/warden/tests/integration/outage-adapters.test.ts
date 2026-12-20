import { describe, it } from 'bun:test';
import should from 'should';
import type { FetchPort } from '@ferretry/kernel/contract';
import { StateOutageStore } from '../../daemon/adapters/outage-store.ts';
import { ProviderProbe } from '../../daemon/adapters/provider-probe.ts';
import { OUTAGES_KEPT } from '../../daemon/lib/outage.ts';
import { wardenState } from '../support/kernel.ts';

describe('the outage ledger', () => {
  it('should read nothing before any outage, and keep what was written', async () => {
    const store = new StateOutageStore(wardenState());
    should(await store.read()).eql([]);
    await store.write([{ since: 5, until: 9, pickedUp: ['f1'] }]);
    should(await store.read()).eql([{ since: 5, until: 9, pickedUp: ['f1'] }]);
  });

  it('should keep only the newest outages', async () => {
    const store = new StateOutageStore(wardenState());
    await store.write(Array.from({ length: OUTAGES_KEPT + 3 }, (_, i) => ({ since: i, until: i + 1, pickedUp: [] })));
    const kept = await store.read();
    should(kept.length).equal(OUTAGES_KEPT);
    should(kept[0]?.since).equal(3);
  });

  it('should say so when the state port refuses to read or to write', async () => {
    const failing = {
      read: async () => ({ ok: false, error: { sentence: 'no' } }),
      update: async () => ({ ok: false, error: { sentence: 'no' } }),
    };
    const store = new StateOutageStore(failing as never);
    await should(store.read()).rejectedWith(/could not be read/u);
    await should(store.write([])).rejectedWith(/could not be written/u);
  });
});

const clock = {
  after: (_ms: unknown, action: () => void) => {
    const timer = setTimeout(action, 20);
    return () => clearTimeout(timer);
  },
};

const fetching = (request: FetchPort['request']): FetchPort => ({ request });

describe('the provider probe', () => {
  it('should count any HTTP answer as online, a 401 included, and send only a HEAD to the host root', async () => {
    const seen: { url: string; method: string | undefined; headers: unknown; body: unknown }[] = [];
    const probe = new ProviderProbe(
      fetching(async (url, init) => {
        seen.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body });
        return new Response('nope', { status: 401 });
      }),
      clock,
    );
    should(await probe.reaches('api.example.com')).be.true();
    should(seen).eql([{ url: 'https://api.example.com/', method: 'HEAD', headers: undefined, body: undefined }]);
  });

  it('should count a failure at the connection as failed', async () => {
    const probe = new ProviderProbe(
      fetching(async () => {
        throw Object.assign(new Error('Unable to connect'), { code: 'ConnectionRefused' });
      }),
      clock,
    );
    should(await probe.reaches('api.example.com')).be.false();
  });

  it('should count no answer in time as failed', async () => {
    const probe = new ProviderProbe(
      fetching(
        async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
      clock,
    );
    should(await probe.reaches('api.example.com')).be.false();
  });

  it('should NOT call a refusal that is not about the connection an outage: it throws, so the test is unclear', async () => {
    const probe = new ProviderProbe(
      fetching(async () => {
        throw new Error('host not allowed');
      }),
      clock,
    );
    await should(probe.reaches('api.example.com')).rejectedWith(/host not allowed/u);
  });
});
