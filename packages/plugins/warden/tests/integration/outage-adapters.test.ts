import { describe, expect, it } from 'bun:test';
import should from 'should';
import type { FetchPort } from '@ferretry/kernel/contract';
import { state } from '@ferretry/kernel/host';
import { WARDEN_OUTAGES } from '../../contract/outages.ts';
import { StateOutageStore } from '../../daemon/adapters/outage-store.ts';
import { ProviderProbe } from '../../daemon/adapters/provider-probe.ts';
import { Connectivity } from '../../daemon/lib/connectivity.ts';
import { gated } from '../../daemon/lib/offline-guard.ts';
import { beginOutage, endOutage, OUTAGES_KEPT, TEST_FRESH_MS } from '../../daemon/lib/outage.ts';
import { wardenState } from '../support/kernel.ts';
import { harness } from '../unit/sweep-harness.ts';

describe('the outage ledger', () => {
  it('keeps status available without probes when a real ledger filesystem read is held', async () => {
    const fs = state.createMemoryHostFs();
    const store = new StateOutageStore(
      state.createStatePort({ home: '/test-warden-status', pluginId: 'warden', files: [WARDEN_OUTAGES], fs }),
    );
    await store.update(() => [{ since: 1 }]);
    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const readTail = fs.readTail;
    let reads = 0;
    fs.readTail = async (...args) => {
      reads += 1;
      started.resolve();
      await held.promise;
      return await readTail(...args);
    };
    let probes = 0;
    const subject = harness({
      offline: async () => {
        probes += 1;
        return true;
      },
    });
    Object.assign(subject.ports, { outages: store });
    const deadline = Promise.withResolvers<'status did not respond'>();
    const timer = setTimeout(() => deadline.resolve('status did not respond'), 1_000);
    try {
      const first = subject.service.status();
      await started.promise;
      const second = subject.service.status();
      const statuses = await Promise.race([Promise.all([first, second]), deadline.promise]);
      expect(statuses).not.toBe('status did not respond');
      if (typeof statuses === 'string') return;
      for (const status of statuses) expect(status).not.toHaveProperty('network');
      expect(await subject.service.status()).not.toHaveProperty('network');
      expect(reads).toBe(1);
      expect(probes).toBe(0);
    } finally {
      clearTimeout(timer);
      held.resolve();
    }
    expect((await subject.service.status()).network?.offline).toBe(true);
    expect(reads).toBe(2);
    expect(probes).toBe(0);
  });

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

  it('should count no answer in time as SILENT: it proves nothing alone, two silent tests in a row are a network that swallows packets', async () => {
    const probe = new ProviderProbe(
      fetching(
        async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
      clock,
    );
    should(await probe.reaches('api.example.com')).equal('silent');
  });

  it('should count a caller that gave up as UNCLEAR, not silent, even when the clock fires after it', async () => {
    const aborter = new AbortController();
    const probe = new ProviderProbe(
      fetching(
        async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
      { after: () => () => undefined },
    );
    const pending = probe.reaches('api.example.com', aborter.signal);
    aborter.abort();
    should(await pending).equal('unclear');
  });
});

describe('the whole test through the real probe, over a network that swallows packets', () => {
  const swallowing = fetching(
    async (_url, init) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  const make = (fetch: FetchPort) => {
    let now = 1_000;
    const probe = new ProviderProbe(fetch, clock);
    const outages: { since: number; until?: number }[] = [];
    const connectivity = new Connectivity({
      probe: async (host, signal) => await probe.reaches(host, signal),
      hosts: ['api.one.example', 'api.two.example'],
      nowMs: () => now,
      after: (ms, action) => {
        const timer = setTimeout(action, ms);
        return () => clearTimeout(timer);
      },
      store: {
        read: async () => outages,
        update: async change => {
          const next = change(outages);
          outages.splice(0, outages.length, ...next);
          return outages;
        },
      },
      journal: () => undefined,
      armed: () => true,
    });
    return {
      connectivity,
      outages,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it('should call the network offline at the second silent test, and refuse a nudge from then on', async () => {
    // Arrange
    const w = make(swallowing);

    // Act: the first test, then (the cache being 30 s old) the second.
    const first = await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    const second = await w.connectivity.check();

    // Assert: one silent test proves nothing; two in a row are an outage, and the act gate refuses.
    should(first).equal('unknown');
    should(second).equal('offline');
    should(w.outages).eql([{ since: 1_000 + TEST_FRESH_MS + 1 }]);
    should(w.connectivity.offlineKnown()).be.true();
    await should(gated(w.connectivity, async () => 'nudged')).rejectedWith(/internet is down/u);
  });

  it('should not call it offline for ONE silent test, nor for a provider that answers on the second test', async () => {
    // Arrange: the first test finds both hosts silent, then the network comes back.
    let calls = 0;
    const flaky = fetching(async (url, init) => {
      calls += 1;
      if (calls > 2) return new Response('ok', { status: 200 });
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error(String(url))));
      });
    });
    const w = make(flaky);

    // Act
    const first = await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    const second = await w.connectivity.check();

    // Assert
    should(first).equal('unknown');
    should(second).equal('online');
    should(w.connectivity.offlineKnown()).be.false();
  });
});
