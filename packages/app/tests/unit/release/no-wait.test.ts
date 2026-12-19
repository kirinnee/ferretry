import { describe, it } from 'bun:test';
import should from 'should';

import {
  answerReleaseRequest,
  type KeeperState,
  parseReleaseRequest,
  RELEASE_RECENT_CHECK_MS,
  RELEASE_RECENT_TRY_MS,
  type ReleaseCaches,
  ReleaseKeeper,
  type ReleaseNetwork,
  type ReleaseStateStore,
} from '../../../src/release/keeper.ts';
import { RELEASE_MANIFEST_FILE, RELEASE_SIGNATURE_FILE, RELEASE_WORKER_FILE } from '../../../src/release/manifest.ts';
import { type BuiltRelease, buildRelease, bytesOf, releaseSigner } from '../../support/release.ts';

/**
 * D1 of the bad-network plan: a page that says "slow link" (`noWait`), and a check that failed (`triedAt`), only REMOVE
 * the wait before a page load. Nothing here may change what is verified, installed or served.
 */

const NOW = 1_000_000_000_000;
/** One key for the file: a keeper trusts the release key compiled into it. */
const signerOnce = releaseSigner();
const BASE_FILES = {
  'index.html': '<!doctype html>',
  'app/index.html': '<!doctype html>',
  [RELEASE_WORKER_FILE]: 'worker',
};

const siteOf = (release: BuiltRelease | null, log: { gets: string[]; live: number; peak: number } | null = null) => {
  let served = new Map<string, Uint8Array>();
  const serve = (next: BuiltRelease | null, overrides: Record<string, string> = {}): void => {
    served = new Map();
    if (next !== null) {
      served.set(RELEASE_MANIFEST_FILE, next.manifestBytes);
      served.set(RELEASE_SIGNATURE_FILE, bytesOf(next.signatureText));
      for (const [path, body] of Object.entries(next.files)) served.set(path, bytesOf(body));
    }
    for (const [path, body] of Object.entries(overrides)) served.set(path, bytesOf(body));
  };
  serve(release);
  const network: ReleaseNetwork = {
    get: async path => {
      log?.gets.push(path);
      if (log !== null) {
        log.live += 1;
        log.peak = Math.max(log.peak, log.live);
        await new Promise(done => setTimeout(done, 2));
        log.live -= 1;
      }
      return served.get(path) ?? null;
    },
  };
  return { network, serve };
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

const memoryState = (initial: unknown = null) => {
  let stored = initial;
  const port: ReleaseStateStore = {
    load: async () => stored,
    save: async state => {
      stored = state;
    },
  };
  return {
    port,
    current: () => stored as (KeeperState & Record<string, unknown>) | null,
    write: (v: unknown) => (stored = v),
  };
};

const keeperOver = async (network: ReleaseNetwork, stored: unknown = null, clock: { now: number } = { now: NOW }) => {
  const signer = await signerOnce;
  const state = memoryState(stored);
  const keeper = new ReleaseKeeper({
    network,
    caches: memoryCaches(),
    state: state.port,
    compiledKey: signer.publicKey,
    allowUnsigned: false,
    rewrites: [],
    headers: [],
    now: () => clock.now,
  });
  return { signer, keeper, state, clock };
};

describe('noWait: the page says it is on a slow link', () => {
  it('a load never waits, even when no check was ever answered (red on base: due)', async () => {
    const { keeper } = await keeperOver(siteOf(null).network, { noWait: true });
    should(await keeper.checkIsDue()).be.false();
  });

  it('only a real true counts; anything else a page wrote is the ordinary wait', async () => {
    for (const noWait of ['true', 1, {}, null, false]) {
      const { keeper } = await keeperOver(siteOf(null).network, { noWait });
      should(await keeper.checkIsDue()).be.true();
    }
  });

  it('is set and cleared by the page message, and the message needs a real boolean', async () => {
    should(parseReleaseRequest({ type: 'fy-release-no-wait', on: true })).eql({ type: 'fy-release-no-wait', on: true });
    should(parseReleaseRequest({ type: 'fy-release-no-wait', on: 'yes' })).be.null();
    should(parseReleaseRequest({ type: 'fy-release-no-wait' })).be.null();
    const { keeper, state } = await keeperOver(siteOf(null).network);
    await answerReleaseRequest(
      keeper,
      { type: 'fy-release-no-wait', on: true },
      'https://x.example',
      siteOf(null).network,
    );
    should(state.current()?.noWait).equal(true);
    await answerReleaseRequest(
      keeper,
      { type: 'fy-release-no-wait', on: false },
      'https://x.example',
      siteOf(null).network,
    );
    should(await keeper.checkIsDue()).be.true();
  });

  it('removes the wait only: the check still runs, installs a newer signed release and refuses a bad one', async () => {
    const signer = await signerOnce;
    const first = await buildRelease(signer, { sequence: 1 });
    const second = await buildRelease(signer, { sequence: 2 });
    const served = siteOf(first);
    const { keeper, state } = await keeperOver(served.network, { noWait: true });
    should(await keeper.update()).eql({ status: 'updated' });
    should(state.current()?.noWait).equal(true); // the install's own save never undoes the page's word
    served.serve(second);
    should(await keeper.update()).eql({ status: 'updated' });
    // A file that does not hash to the signed list is still refused, with noWait on.
    const third = await buildRelease(signer, { sequence: 3, files: { ...BASE_FILES, 'assets/new.js': 'new' } });
    served.serve(third, { 'assets/new.js': 'tampered' });
    should(await keeper.update()).eql({ status: 'refused', refusal: 'hash-mismatch', hadRelease: true });
  });

  it('does not make a forged stored release servable: the record is still re-verified', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 5 });
    const forged = { manifestBytes: release.manifestBytes, signatureText: 'AAAA' };
    const { keeper } = await keeperOver(siteOf(null).network, {
      noWait: true,
      triedAt: NOW,
      checkedAt: NOW,
      active: forged,
    });
    should(await keeper.respond({ pathname: '/app/', navigate: true })).be.null();
  });
});

describe('triedAt: a check the site did not answer', () => {
  it('is stamped when the site is unreachable, and a load inside the window does not wait (red on base: no stamp)', async () => {
    const { keeper, state, clock } = await keeperOver(siteOf(null).network);
    should(await keeper.checkIsDue()).be.true();
    should(await keeper.update()).eql({ status: 'unreachable' });
    should(state.current()?.triedAt).equal(NOW);
    should(state.current()?.checkedAt).equal(null); // an unreachable site never counts as an answer
    should(await keeper.checkIsDue()).be.false();
    clock.now = NOW + RELEASE_RECENT_TRY_MS - 1;
    should(await keeper.checkIsDue()).be.false();
    clock.now = NOW + RELEASE_RECENT_TRY_MS;
    should(await keeper.checkIsDue()).be.true();
  });

  it('is bounded and short: no longer than the answered-check window, and a future stamp is not recent', async () => {
    should(RELEASE_RECENT_TRY_MS).be.belowOrEqual(RELEASE_RECENT_CHECK_MS);
    should(RELEASE_RECENT_TRY_MS).be.belowOrEqual(2 * 60_000);
    for (const triedAt of [NOW + 1, 'now', Number.NaN, NOW - RELEASE_RECENT_TRY_MS]) {
      const { keeper } = await keeperOver(siteOf(null).network, { triedAt });
      should(await keeper.checkIsDue()).be.true();
    }
  });

  it('is cleared the moment the site answers, so a recovered link picks up a release at once', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 2 });
    const served = siteOf(null);
    const { keeper, state, clock } = await keeperOver(served.network);
    await keeper.update();
    should(state.current()?.triedAt).equal(NOW);
    clock.now = NOW + 1000;
    served.serve(release);
    should(await keeper.update()).eql({ status: 'updated' });
    should('triedAt' in (state.current() ?? {})).be.false();
    should(state.current()?.checkedAt).equal(NOW + 1000);
    // And again after a check that answered with "current".
    served.serve(null);
    await keeper.update();
    should(state.current()?.triedAt).equal(NOW + 1000);
    served.serve(release);
    should(await keeper.update()).eql({ status: 'current' });
    should('triedAt' in (state.current() ?? {})).be.false();
  });
});

describe('the install fetches four files at a time and stays all-or-nothing', () => {
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`assets/chunk-${i}.js`, `body ${i}`]));

  it('has several in flight, never more than four', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 1, files: { ...BASE_FILES, ...files } });
    const log = { gets: [] as string[], live: 0, peak: 0 };
    const { keeper } = await keeperOver(siteOf(release, log).network);
    should(await keeper.update()).eql({ status: 'updated' });
    should(log.peak).be.above(1);
    should(log.peak).be.belowOrEqual(4);
    for (let i = 0; i < 12; i += 1) should(log.gets).containEql(`assets/chunk-${i}.js`);
  });

  it('installs nothing when one file does not hash, whichever lane fetched it', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 1, files: { ...BASE_FILES, ...files } });
    const { keeper, state } = await keeperOver(siteOf(release).network);
    const served = siteOf(release);
    served.serve(release, { 'assets/chunk-7.js': 'tampered' });
    const bad = await keeperOver(served.network);
    should(await bad.keeper.update()).eql({ status: 'refused', refusal: 'hash-mismatch', hadRelease: false });
    should(bad.state.current()?.active).be.null();
    should(state.current()).be.null();
    void keeper;
  });

  it('is unreachable, installing nothing, when one file is missing', async () => {
    const signer = await signerOnce;
    const release = await buildRelease(signer, { sequence: 1, files: { ...BASE_FILES, ...files } });
    const served = siteOf(release);
    const network: ReleaseNetwork = {
      get: async path => (path === 'assets/chunk-3.js' ? null : await served.network.get(path)),
    };
    const { keeper, state } = await keeperOver(network);
    should(await keeper.update()).eql({ status: 'unreachable' });
    should(state.current()?.active).be.null();
  });
});

describe('waitForCheck: what a page load does about its own check', () => {
  const hung = new Promise<never>(() => undefined);
  const waits = async (stored: unknown): Promise<{ waits: number[]; settled: boolean }> => {
    const { keeper } = await keeperOver(siteOf(null).network, stored);
    const recorded: number[] = [];
    // A wait that never ends: if one is scheduled the load would sit on it, so `settled` stays false.
    const done = keeper
      .waitForCheck(keeper.checkIsDue(), hung, ms => (recorded.push(ms), new Promise(() => undefined)))
      .then(() => true);
    const settled = await Promise.race([done, new Promise<boolean>(r => setTimeout(() => r(false), 20))]);
    return { waits: recorded, settled };
  };

  it('schedules the 2.5 s wait when a check is due', async () => {
    should(await waits(null)).eql({ waits: [2_500], settled: false });
  });

  it('schedules no wait at all when the page said noWait, or a check was tried a moment ago', async () => {
    should(await waits({ noWait: true })).eql({ waits: [], settled: true });
    should(await waits({ triedAt: NOW - 1000 })).eql({ waits: [], settled: true });
    should(await waits({ checkedAt: NOW - 1000 })).eql({ waits: [], settled: true });
  });

  it('treats a due question that failed as due', async () => {
    const { keeper } = await keeperOver(siteOf(null).network);
    const recorded: number[] = [];
    void keeper.waitForCheck(
      Promise.reject(new Error('idb')),
      hung,
      ms => (recorded.push(ms), new Promise(() => undefined)),
    );
    await new Promise(r => setTimeout(r, 10));
    should(recorded).eql([2_500]);
  });
});
