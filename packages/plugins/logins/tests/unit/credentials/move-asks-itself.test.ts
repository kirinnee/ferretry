/**
 * A MOVE HAS THE NUMBER READ ITSELF. Somebody else asked the maker a moment ago, a working ferret's status line has written a newer number
 * since, and now a ferret at its limit wants to go to this login: the maker is asked again. Only another move's read holds it, for a minute.
 * A driven clock and a stand-in maker; no network.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { StoredCredentialResolution } from '../../../daemon/lib/credentials/credentials.ts';
import {
  CredentialStatusService,
  InMemoryCredentialStatusStore,
  localCredentialFacts,
} from '../../../daemon/lib/credentials/credential-status.ts';

const NOW = 1_786_000_000_000;
const HOUR = 3_600_000;
const SECOND = 1_000;
const RESOLUTION: StoredCredentialResolution = {
  harness: 'claude',
  store: 'ferretry',
  secureStorage: '/fy/fleet/credentials/work',
  storageDirectory: '/fy/fleet/credentials/work',
  credentialFile: '/fy/fleet/credentials/work/.credentials.json',
  ownedDirectory: '/fy/fleet/credentials/work',
};
const SUBJECT = { id: 'work', resolution: RESOLUTION };
const BLOB = JSON.stringify({
  claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: NOW + 48 * HOUR },
});

function world() {
  const now = {
    at: NOW,
    maker: 12 as number | undefined,
    statusLine: undefined as { at: number; used: number } | undefined,
  };
  let requests = 0;
  const facts = () => localCredentialFacts('claude', { outcome: 'found', blob: BLOB }, 'fp');
  const status = new CredentialStatusService({
    local: async () => facts(),
    passiveUsage: async () =>
      now.statusLine === undefined
        ? undefined
        : {
            version: 1,
            source: 'claude-statusline',
            at: now.statusLine.at,
            fiveHour: { usedPercent: now.statusLine.used, resetAt: NOW + HOUR },
          },
    activeUsage: async () => {
      requests += 1;
      return {
        result:
          now.maker === undefined
            ? { usageBased: true, ok: false, credentialSignal: 'inconclusive' }
            : { usageBased: true, ok: true, shortWindow: { usedPercent: now.maker, resetAt: NOW + HOUR } },
        local: facts(),
      };
    },
    refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
    heads: new InMemoryCredentialStatusStore(),
    now: () => now.at,
    usageIntervalMs: 60_000,
  });
  return { now, status, requests: () => requests };
}

const others = {
  'the clock': async (status: CredentialStatusService) => void (await status.readByClock?.(SUBJECT)),
  'a Check now': async (status: CredentialStatusService) => void (await status.checkNow(SUBJECT)),
} as const;

describe('a move has the number read itself', () => {
  for (const [who, asks] of Object.entries(others))
    it(`ten seconds after ${who} asked, with a newer number of a status line in between`, async () => {
      const w = world();
      await asks(w.status);
      const before = w.requests();
      w.now.statusLine = { at: NOW + 5 * SECOND, used: 96 };
      w.now.maker = 10;
      w.now.at = NOW + 10 * SECOND;
      const read = await w.status.readForMove(SUBJECT);
      should(w.requests()).equal(before + 1);
      should(read.usage.fiveHour.usedPercent).equal(10);
      should(read.held).be.undefined();
    });

  it('is held by another move alone, for a minute, and says that nobody was asked', async () => {
    const w = world();
    should((await w.status.readForMove(SUBJECT)).held).be.undefined();
    w.now.at = NOW + 59 * SECOND;
    should((await w.status.readForMove(SUBJECT)).held).equal(true);
    should(w.requests()).equal(1);
    w.now.at = NOW + 60 * SECOND;
    should((await w.status.readForMove(SUBJECT)).held).be.undefined();
    should(w.requests()).equal(2);
  });

  it('is not held when the last move’s read brought no number, and never by a clock that was set back', async () => {
    const w = world();
    w.now.maker = undefined;
    await w.status.readForMove(SUBJECT);
    w.now.at = NOW + SECOND;
    should((await w.status.readForMove(SUBJECT)).held).be.undefined();
    should(w.requests()).equal(2);

    const back = world();
    await back.status.readForMove(SUBJECT);
    back.now.at = NOW - HOUR;
    should((await back.status.readForMove(SUBJECT)).held).be.undefined();
    should(back.requests()).equal(2);
  });

  it('asks at once about a login that was signed in again', async () => {
    const w = world();
    await w.status.readForMove(SUBJECT);
    await w.status.forgetRecord('work');
    should((await w.status.readForMove(SUBJECT)).held).be.undefined();
    should(w.requests()).equal(2);
  });
});
