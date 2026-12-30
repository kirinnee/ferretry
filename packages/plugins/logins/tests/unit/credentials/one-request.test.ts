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
function world() {
  const clock = { now: NOW };
  let requests = 0;
  const status = new CredentialStatusService({
    local: async stored => localCredentialFacts(stored.harness, { outcome: 'found', blob: BLOB }, 'fp'),
    passiveUsage: async () => undefined,
    activeUsage: async resolution => {
      requests += 1;
      await Bun.sleep(5);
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
