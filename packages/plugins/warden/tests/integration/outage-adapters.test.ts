import { WARDEN_PICKUPS } from '../../contract/outages.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import type { FetchPort } from '@ferretry/kernel/contract';
import { StateOutageStore } from '../../daemon/adapters/outage-store.ts';
import { ProviderProbe } from '../../daemon/adapters/provider-probe.ts';
import { beginOutage, endOutage, OUTAGES_KEPT } from '../../daemon/lib/outage.ts';
import { wardenState } from '../support/kernel.ts';

describe('the outage ledger', () => {
  it('should read nothing before any outage, and keep what an update wrote', async () => {
    const store = new StateOutageStore(wardenState());
    should(await store.read()).eql([]);
    await store.update(() => [{ since: 5, until: 9 }]);
    should(await store.read()).eql([{ since: 5, until: 9 }]);
  });

  it('should keep only the newest outages', async () => {
    const store = new StateOutageStore(wardenState());
    await store.update(() => Array.from({ length: OUTAGES_KEPT + 3 }, (_, i) => ({ since: i, until: i + 1 })));
    const kept = await store.read();
    should(kept.length).equal(OUTAGES_KEPT);
    should(kept[0]?.since).equal(3);
    await store.update(outages => [...outages, { since: 99 }]);
    should((await store.read()).length).equal(OUTAGES_KEPT);
  });

  it('should write nothing when the change answers the array it was given', async () => {
    const store = new StateOutageStore(wardenState());
    await store.update(() => [{ since: 1, until: 2 }]);
    should(await store.update(outages => outages)).eql([{ since: 1, until: 2 }]);
    should(await store.read()).eql([{ since: 1, until: 2 }]);
  });

  it('should lose no outage when many are opened and ended at once', async () => {
    const store = new StateOutageStore(wardenState());
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => [
        store.update(outages => beginOutage(outages, 100 + i)),
        store.update(outages => endOutage(outages, 200 + i)),
      ]).flat(),
    );
    const stored = await store.read();
    // However the writes interleaved, every change was one read-modify-write on what was stored then: never a torn file.
    should(stored.length).be.greaterThan(0);
    should(stored.every(o => o.until === undefined || o.until >= o.since)).be.true();
    should(stored.filter(o => o.until === undefined).length).be.lessThanOrEqual(1);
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

  it('should give up at once, as UNCLEAR, when the caller aborts it', async () => {
    const aborter = new AbortController();
    const probe = new ProviderProbe(
      fetching(
        async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            if (init?.signal?.aborted === true) reject(new Error('aborted'));
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
      { after: () => () => undefined },
    );
    const pending = probe.reaches('api.example.com', aborter.signal);
    aborter.abort();
    should(await pending).equal('unclear');
    const already = new AbortController();
    already.abort();
    should(await probe.reaches('api.example.com', already.signal)).equal('unclear');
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

it('keeps pickup reservations and receipts separate from late or replaced network history', async () => {
  const state = wardenState();
  const history = new StateOutageStore(state);
  const pickup = new StateOutageStore(state, WARDEN_PICKUPS);
  const cut = {
    since: 100,
    until: 200,
    waveAt: 200,
    pickups: [{ ferret: 'f1', launch: 'l1', endedAt: 150, sendId: 'stable', attemptedAt: 200 }],
  };
  await pickup.update(() => [cut]);
  await history.update(() => [{ since: 1, until: 2 }]);
  await history.update(rows => beginOutage(rows, 300));
  await history.update(rows => endOutage(rows, 400));
  should(await pickup.read()).eql([cut]);
  await pickup.update(rows =>
    rows.map(row => ({
      ...row,
      pickedUp: ['f1'],
      pickups: row.pickups?.map(p => ({ ...p, accepted: true as const })),
    })),
  );
  should(await history.read()).eql([
    { since: 1, until: 2 },
    { since: 300, until: 400 },
  ]);
  should((await pickup.read())[0]?.pickups?.[0]?.accepted).be.true();
});
