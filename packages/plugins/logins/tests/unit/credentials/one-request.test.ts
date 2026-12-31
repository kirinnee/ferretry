/**
 * ONE REQUEST: however many wishes a login has for its number (a move, Check now, a pass, a new sign-in), the maker is asked once
 * in a moment and not again for half a minute. A stand-in maker counts every request. Fake tokens, no network.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { StoredCredentialResolution } from '../../../daemon/lib/credentials/credentials.ts';
import {
  ASK_AGAIN_MS,
  CredentialStatusService,
  InMemoryCredentialStatusStore,
  localCredentialFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';

const NOW = 1_786_000_000_000;
const HOUR = 3_600_000;
const RESOLUTION: StoredCredentialResolution = {
  harness: 'claude',
  store: 'ferretry',
  secureStorage: '/fy/fleet/credentials/work',
  storageDirectory: '/fy/fleet/credentials/work',
  credentialFile: '/fy/fleet/credentials/work/.credentials.json',
  ownedDirectory: '/fy/fleet/credentials/work',
};
const BLOB = JSON.stringify({
  claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: NOW + 48 * HOUR },
});
const SUBJECT = { id: 'work', resolution: RESOLUTION };

/** A status service over a maker that counts: `requests()` is how many times it was asked, in all. */
function world(options: { readonly failFirst?: number } = {}) {
  const clock = { now: NOW };
  let requests = 0;
  const status = new CredentialStatusService({
    local: async stored => localCredentialFacts(stored.harness, { outcome: 'found', blob: BLOB }, 'fp'),
    passiveUsage: async () => undefined,
    activeUsage: async resolution => {
      requests += 1;
      await Bun.sleep(5);
      // A read that fails says nothing: no window at all.
      if (requests <= (options.failFirst ?? 0))
        return {
          result: { usageBased: true, ok: false, credentialSignal: 'inconclusive' },
          local: localCredentialFacts(resolution.harness, { outcome: 'found', blob: BLOB }, 'fp'),
        };
      return {
        result: { usageBased: true, ok: true, shortWindow: { usedPercent: 10 + requests, resetAt: NOW + HOUR } },
        local: localCredentialFacts(resolution.harness, { outcome: 'found', blob: BLOB }, 'fp'),
      };
    },
    refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
    heads: new InMemoryCredentialStatusStore(),
    now: () => clock.now,
    usageIntervalMs: 60_000,
  });
  return { status, clock, requests: () => requests };
}

describe('one request for many wishes', () => {
  it('ten wishes of every kind in one moment are one request', async () => {
    const w = world();
    await Promise.all([
      ...Array.from({ length: 4 }, () => w.status.readForMove(SUBJECT)),
      ...Array.from({ length: 3 }, () => w.status.observe(SUBJECT)),
      ...Array.from({ length: 3 }, () => w.status.checkNow(SUBJECT)),
    ]);
    should(w.requests()).equal(1);
  });

  it('a login just asked about is not asked again for half a minute, by anybody, and is asked again after', async () => {
    const w = world();
    await w.status.readForMove(SUBJECT);
    w.clock.now += ASK_AGAIN_MS - 1;
    const answer = await w.status.checkNow(SUBJECT);
    await w.status.readForMove(SUBJECT);
    should(w.requests()).equal(1);
    should(answer.usage.fiveHour.usedPercent).equal(11);

    w.clock.now += 1;
    await w.status.checkNow(SUBJECT);
    should(w.requests()).equal(2);
  });

  it('a login that was signed in again is asked at once', async () => {
    const w = world();
    await w.status.readForMove(SUBJECT);
    await w.status.forgetRecord('work');
    await w.status.readForMove(SUBJECT);
    should(w.requests()).equal(2);
  });

  it('asks each login on its own', async () => {
    const w = world();
    await Promise.all([w.status.readForMove(SUBJECT), w.status.readForMove({ ...SUBJECT, id: 'other' })]);
    should(w.requests()).equal(2);
  });
});

describe('the hold never stops the press that was for it', () => {
  it('a read that brought nothing does not hold back a Check now, and a second press finds the number', async () => {
    const w = world({ failFirst: 1 });
    const moved = await w.status.readForMove(SUBJECT);
    should(moved.usage.fiveHour.usedPercent).equal(undefined);
    w.clock.now += 10_000;
    const pressed = await w.status.checkNow(SUBJECT);
    should(w.requests()).equal(2);
    should(pressed.usage.fiveHour.usedPercent).equal(12);
    // A read that brought a number holds again.
    w.clock.now += 10_000;
    await w.status.checkNow(SUBJECT);
    should(w.requests()).equal(2);
  });

  it('a move is let through as a Check now is: after a read that brought nothing, the next ask is a second request', async () => {
    const w = world({ failFirst: 1 });
    await w.status.readForMove(SUBJECT);
    w.clock.now += 10_000;
    const moved = await w.status.readForMove(SUBJECT);
    should(w.requests()).equal(2);
    should(moved.usage.fiveHour.usedPercent).equal(12);
    w.clock.now += 10_000;
    await w.status.readForMove(SUBJECT);
    should(w.requests()).equal(2);
  });

  it('a clock set back never holds a login', async () => {
    const w = world();
    await w.status.readForMove(SUBJECT);
    w.clock.now -= HOUR;
    await w.status.checkNow(SUBJECT);
    should(w.requests()).equal(2);
  });

  it('a Codex token that Check now just renewed is read at once, even right after a read that failed', async () => {
    const segment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
    const jwt = (payload: unknown): string => `${segment({ alg: 'none' })}.${segment(payload)}.sig`;
    const blob = JSON.stringify({
      last_refresh: new Date(NOW).toISOString(),
      tokens: {
        access_token: jwt({ exp: (NOW + 60 * 60_000) / 1000 }),
        refresh_token: 'fake',
        id_token: jwt({}),
      },
    });
    let digest = 'before';
    let requests = 0;
    const codex: StoredCredentialResolution = {
      harness: 'codex',
      store: 'ferretry',
      canonicalFile: '/fy/fleet/credentials/cx/auth.json',
      ownedDirectory: '/fy/fleet/credentials/cx',
    };
    const status = new CredentialStatusService({
      local: async stored => localCredentialFacts(stored.harness, { outcome: 'found', blob }, digest),
      passiveUsage: async () => undefined,
      activeUsage: async stored => {
        requests += 1;
        const local = localCredentialFacts(stored.harness, { outcome: 'found', blob }, digest);
        // The old token is refused; the renewed one is answered.
        return digest === 'before'
          ? { result: { usageBased: true, ok: false, credentialSignal: 'inconclusive' }, local }
          : { result: { usageBased: true, ok: true, shortWindow: { usedPercent: 37 } }, local };
      },
      refresh: {
        refresh: async () => {
          digest = 'after';
          return { outcome: 'ran' };
        },
      },
      heads: new InMemoryCredentialStatusStore(),
      now: () => NOW,
      usageIntervalMs: 60_000,
    });
    const subject = { id: 'cx', resolution: codex };
    should((await status.readForMove(subject)).usage.fiveHour.usedPercent).equal(undefined);
    const pressed = await status.checkNow(subject);
    should(requests).equal(2);
    should(pressed.usage.fiveHour.usedPercent).equal(37);
  });
});
