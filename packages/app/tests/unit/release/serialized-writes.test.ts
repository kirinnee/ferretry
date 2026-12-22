import { describe, it } from 'bun:test';
import should from 'should';

import {
  type KeeperState,
  type ReleaseCaches,
  ReleaseKeeper,
  type ReleaseNetwork,
  type ReleaseStateStore,
} from '../../../src/release/keeper.ts';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import { FetchReleaseNetwork } from '../../../src/release/storage.ts';
import { RELEASE_MANIFEST_FILE, RELEASE_SIGNATURE_FILE, RELEASE_WORKER_FILE } from '../../../src/release/manifest.ts';
import { type BuiltRelease, buildRelease, bytesOf, releaseSigner } from '../../support/release.ts';

/**
 * Round 1 of PR 2767. Two properties of the release keeper that a slow link breaks:
 *
 * - EVERY write of the release record is serialized: the page's `noWait` write cannot undo an install that lands while it
 *   is in flight (a raw network, or an older release, after the swap);
 * - a check ends at its FIRST terminal failure and aborts the requests still in flight, so one stalled request cannot pin
 *   it, and a later check on a recovered link starts fresh.
 */

const NOW = 1_000_000_000_000;
const signerOnce = releaseSigner();
const BASE_FILES = {
  'index.html': '<!doctype html>',
  'app/index.html': '<!doctype html><title>app</title>',
  [RELEASE_WORKER_FILE]: 'w',
};

const later = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

const servedFrom = (release: BuiltRelease | null, overrides: Record<string, string> = {}) => {
  const served = new Map<string, Uint8Array>();
  if (release !== null) {
    served.set(RELEASE_MANIFEST_FILE, release.manifestBytes);
    served.set(RELEASE_SIGNATURE_FILE, bytesOf(release.signatureText));
    for (const [path, body] of Object.entries(release.files)) served.set(path, bytesOf(body));
  }
  for (const [path, body] of Object.entries(overrides)) served.set(path, bytesOf(body));
  return served;
};

const memoryCaches = (): ReleaseCaches => {
  const caches = new Map<string, Map<string, Uint8Array>>();
  return {
    put: async (name, path, bytes) => {
      const cache = caches.get(name) ?? new Map();
      cache.set(path, bytes);
      caches.set(name, cache);
    },
    get: async (name, path) => caches.get(name)?.get(path) ?? null,
    names: async () => [...caches.keys()],
    remove: async name => {
      caches.delete(name);
    },
  };
};

/** A record store whose NEXT load can be held: it reads the record when called (as IndexedDB does) and answers later. */
const heldState = () => {
  let stored: unknown = null;
  let hold: Promise<void> | null = null;
  let live = 0;
  let peak = 0;
  const port: ReleaseStateStore = {
    load: async () => {
      const snapshot = stored;
      const gate = hold;
      hold = null;
      if (gate !== null) await gate;
      return snapshot;
    },
    save: async (state: KeeperState) => {
      live += 1;
      peak = Math.max(peak, live);
      await later(1);
      stored = state;
      live -= 1;
    },
  };
  return {
    port,
    current: () => stored as (KeeperState & Record<string, unknown>) | null,
    holdNextLoad: (): (() => void) => {
      let release = (): void => undefined;
      hold = new Promise<void>(resolve => {
        release = resolve;
      });
      return release;
    },
    peakSaves: () => peak,
  };
};

const keeperFor = async (network: ReleaseNetwork, state: ReleaseStateStore) => {
  const signer = await signerOnce;
  return {
    signer,
    keeper: new ReleaseKeeper({
      network,
      caches: memoryCaches(),
      state,
      compiledKey: signer.publicKey,
      allowUnsigned: false,
      rewrites: [],
      headers: [],
      now: () => NOW,
    }),
  };
};

describe('every write of the release record is serialized', () => {
  it('a noWait write held mid-read cannot undo the install that lands meanwhile (red on base: active goes back)', async () => {
    const signer = await signerOnce;
    const first = await buildRelease(signer, { sequence: 1, files: { ...BASE_FILES, 'assets/a.js': 'one' } });
    const second = await buildRelease(signer, { sequence: 2, files: { ...BASE_FILES, 'assets/a.js': 'two' } });
    let served = servedFrom(first);
    const network: ReleaseNetwork = { get: async path => served.get(path) ?? null };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    should(await keeper.update()).eql({ status: 'updated' });

    served = servedFrom(second);
    const release = state.holdNextLoad(); // the page's write has read the record (release 1) and is held there
    const noWait = keeper.setNoWait(true);
    await later(5);
    const install = keeper.update(); // release 2 is fetched, verified and swapped in meanwhile
    await later(30);
    release();
    await Promise.all([noWait, install]);

    const stored = state.current();
    should(stored?.noWait).equal(true);
    const active = stored?.active as { manifestBytes: Uint8Array } | null | undefined;
    should(Buffer.from(active?.manifestBytes ?? new Uint8Array())).eql(Buffer.from(second.manifestBytes));
    const answer = await keeper.respond({ pathname: '/assets/a.js', navigate: false });
    should(answer?.status).equal(200);
    should(new TextDecoder().decode(answer?.bytes)).equal('two');
    should(state.peakSaves()).equal(1); // no two writes of the record ever overlapped
  });

  it('a noWait write never leaves the record with no active release (red on base: raw network after the swap)', async () => {
    const signer = await signerOnce;
    const only = await buildRelease(signer, { sequence: 1 });
    const served = servedFrom(only);
    const network: ReleaseNetwork = { get: async path => served.get(path) ?? null };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    const release = state.holdNextLoad(); // the page's write reads the EMPTY record, and is held
    const noWait = keeper.setNoWait(true);
    await later(5);
    const install = keeper.update();
    await later(30);
    release();
    await Promise.all([noWait, install]);
    should((state.current()?.active as unknown) ?? null).not.be.null();
    should((await keeper.respond({ pathname: '/app/', navigate: true }))?.status).equal(200);
  });

  it('setNoWait patches only that field of the record as it is, and false turns it off', async () => {
    const signer = await signerOnce;
    const only = await buildRelease(signer, { sequence: 1 });
    const served = servedFrom(only);
    const state = heldState();
    const { keeper } = await keeperFor({ get: async path => served.get(path) ?? null }, state.port);
    await keeper.update();
    const before = state.current() as Record<string, unknown>;
    await keeper.setNoWait(true);
    should(state.current()).eql({ ...before, noWait: true });
    await keeper.setNoWait(false);
    should(state.current()).eql({ ...before, noWait: false }); // off is still just a field; only `true` counts
  });

  it('a write that fails does not jam the writes after it', async () => {
    const signer = await signerOnce;
    let fail = true;
    let stored: unknown = null;
    const port: ReleaseStateStore = {
      load: async () => stored,
      save: async state => {
        if (fail) throw new Error('quota');
        stored = state;
      },
    };
    const { keeper } = await keeperFor({ get: async () => null }, port);
    await should(keeper.setNoWait(true)).be.rejectedWith('quota');
    fail = false;
    await keeper.setNoWait(true);
    should((stored as { noWait?: boolean }).noWait).equal(true);
    void signer;
  });
});

describe('a check ends at its first terminal failure', () => {
  const files = { ...BASE_FILES, 'assets/a.js': 'a', 'assets/b.js': 'b', 'assets/c.js': 'c' };

  it('does not wait for a stalled sibling, aborts it, and stamps triedAt (red on base: the check never ends)', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 1, files });
    const served = servedFrom(release);
    const signals = new Map<string, AbortSignal | undefined>();
    const network: ReleaseNetwork = {
      get: async (path, signal) => {
        signals.set(path, signal);
        if (path === 'assets/a.js') return null; // this one fails at once: the site did not answer it
        if (path === 'assets/b.js') return await new Promise<never>(() => undefined); // this one never answers
        return served.get(path) ?? null;
      },
    };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    const outcome = await Promise.race([keeper.update(), later(500).then(() => 'pinned' as const)]);
    should(outcome).eql({ status: 'unreachable' });
    should(state.current()?.triedAt).equal(NOW);
    should(signals.get('assets/b.js')?.aborted).equal(true); // the request still in flight was told to stop
  });

  it('a later check installs a valid release although one request of the failed check would have hung', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 1, files });
    let served = servedFrom(release);
    let hangs = true;
    const network: ReleaseNetwork = {
      get: async path => {
        if (hangs && path === 'assets/a.js') return null;
        if (hangs && path === 'assets/b.js') return await new Promise<never>(() => undefined);
        return served.get(path) ?? null;
      },
    };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    should(await Promise.race([keeper.update(), later(500).then(() => 'pinned' as const)])).eql({
      status: 'unreachable',
    });
    // The link recovers; the person opens the app again. The new check is its own, not the failed one's.
    hangs = false;
    served = servedFrom(release);
    should(await Promise.race([keeper.update(), later(500).then(() => 'pinned' as const)])).eql({ status: 'updated' });
    should((await keeper.respond({ pathname: '/assets/b.js', navigate: false }))?.status).equal(200);
    should('triedAt' in (state.current() ?? {})).be.false();
  });

  it('keeps the four-request cap and the all-or-nothing swap when a file does not hash', async () => {
    const signer = await signerOnce;
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`assets/m-${i}.js`, `m${i}`]));
    const release = await buildRelease(signer, { sequence: 1, files: { ...BASE_FILES, ...many } });
    const served = servedFrom(release, { 'assets/m-5.js': 'tampered' });
    let live = 0;
    let peak = 0;
    const network: ReleaseNetwork = {
      get: async path => {
        live += 1;
        peak = Math.max(peak, live);
        await later(2);
        live -= 1;
        return served.get(path) ?? null;
      },
    };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    should(await keeper.update()).eql({ status: 'refused', refusal: 'hash-mismatch', hadRelease: false });
    should(peak).be.belowOrEqual(4);
    should(state.current()?.active ?? null).be.null();
  });
});

describe('FetchReleaseNetwork bounds every request', () => {
  const ORIGIN = 'https://ferretry.example';
  /** A fetch that never answers on its own, and ends (rejects) only when told to. */
  const stalled = () => {
    const seen: AbortSignal[] = [];
    const fetcher = (_url: string, init: RequestInit): Promise<Response> =>
      new Promise((_, reject) => {
        const signal = init.signal as AbortSignal;
        seen.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    return { fetcher, seen };
  };

  it('gives up on a request that never answers, at its own deadline (red on base: it waits for ever)', async () => {
    const { fetcher, seen } = stalled();
    const network = new FetchReleaseNetwork(fetcher, ORIGIN, 25);
    const check = new AbortController(); // a request with a check's signal is a background one: only it is bounded
    should(
      await Promise.race([network.get('assets/a.js', check.signal), later(1_000).then(() => 'pinned' as const)]),
    ).be.null();
    should(seen[0]?.aborted).equal(true);
  });

  it('ends at once when the check that asked has failed', async () => {
    const { fetcher } = stalled();
    const network = new FetchReleaseNetwork(fetcher, ORIGIN, 60_000);
    const check = new AbortController();
    const reading = network.get('assets/a.js', check.signal);
    check.abort();
    should(await Promise.race([reading, later(500).then(() => 'pinned' as const)])).be.null();
  });
});

/**
 * Round 2 of PR 2767. The signed list and its signature are read as a pair: the first miss ends the check; and the
 * absolute request deadline belongs to a background check's requests only, never to a page's.
 */
describe('the list and its signature: the first miss is the answer', () => {
  it('one 503 beside one stalled request ends the check now, stamps triedAt, and aborts the sibling (red on base: pinned)', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 1, files: BASE_FILES });
    let served = servedFrom(null);
    let broken = true;
    const signals = new Map<string, AbortSignal | undefined>();
    const network: ReleaseNetwork = {
      get: async (path, signal) => {
        signals.set(path, signal);
        if (broken && path === RELEASE_MANIFEST_FILE) return null; // the 503
        if (broken && path === RELEASE_SIGNATURE_FILE) return await new Promise<never>(() => undefined); // the stall
        return served.get(path) ?? null;
      },
    };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    should(await Promise.race([keeper.update(), later(500).then(() => 'pinned' as const)])).eql({
      status: 'unreachable',
    });
    should(state.current()?.triedAt).equal(NOW);
    should(signals.get(RELEASE_SIGNATURE_FILE)?.aborted).equal(true);
    // The link recovers: a later check starts and installs (it is not stuck behind the failed one).
    broken = false;
    served = servedFrom(release);
    should(await Promise.race([keeper.update(), later(500).then(() => 'pinned' as const)])).eql({ status: 'updated' });
  });

  it('the signature missing first ends the check just the same', async () => {
    const network: ReleaseNetwork = {
      get: async path => (path === RELEASE_SIGNATURE_FILE ? null : await new Promise<never>(() => undefined)),
    };
    const state = heldState();
    const { keeper } = await keeperFor(network, state.port);
    should(await Promise.race([keeper.update(), later(500).then(() => 'pinned' as const)])).eql({
      status: 'unreachable',
    });
    should(state.current()?.triedAt).equal(NOW);
  });
});

describe('the absolute deadline is for background-check requests only', () => {
  const ORIGIN = 'https://ferretry.example';
  /** A fetch that answers after `afterMs` unless it is aborted first. */
  const slow = (afterMs: number) => {
    const seen: AbortSignal[] = [];
    const fetcher = (_url: string, init: RequestInit): Promise<Response> =>
      new Promise((resolve, reject) => {
        const signal = init.signal as AbortSignal;
        seen.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        setTimeout(() => resolve(new Response('speech engine')), afterMs);
      });
    return { fetcher, seen };
  };

  it('a slow page fetch that outlives the deadline still succeeds (red on base: it was aborted at the deadline)', async () => {
    const clock = installManualClock(); // the slow answer comes due on the page clock, nothing really waits
    const { fetcher, seen } = slow(80);
    const network = new FetchReleaseNetwork(fetcher, ORIGIN, 20);
    const reading = network.get('assets/voice/engine.wasm');
    await new Promise(resolve => setImmediate(resolve));
    clock.advance(80);
    const bytes = await reading.finally(() => clock.restore());
    should(new TextDecoder().decode(bytes ?? new Uint8Array())).equal('speech engine');
    should(seen[0]?.aborted).equal(false);
  });

  it('a background-check fetch that outlives the deadline is aborted', async () => {
    const clock = installManualClock(); // the slow answer never comes due: the 20 ms deadline (a native signal) aborts first
    const { fetcher, seen } = slow(80);
    const network = new FetchReleaseNetwork(fetcher, ORIGIN, 20);
    should(await network.get('assets/a.js', new AbortController().signal).finally(() => clock.restore())).be.null();
    should(seen[0]?.aborted).equal(true);
  });
});
