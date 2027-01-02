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

const CODEX_SUBJECT = {
  id: 'work',
  resolution: {
    harness: 'codex',
    store: 'ferretry',
    canonicalFile: '/fy/fleet/credentials/work/auth.json',
    ownedDirectory: '/fy/fleet/credentials/work',
  } as StoredCredentialResolution,
};
const segment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const CODEX_BLOB = JSON.stringify({
  last_refresh: new Date(NOW).toISOString(),
  tokens: {
    access_token: `${segment({ alg: 'none' })}.${segment({ exp: NOW / 1_000 + 120 })}.sig`,
    refresh_token: 'fake',
    account_id: 'fake',
  },
});

function world(harness: 'claude' | 'codex' = 'claude') {
  const renewed = Promise.withResolvers<void>();
  const now = {
    at: NOW,
    maker: 12 as number | undefined,
    statusLine: undefined as { at: number; used: number } | undefined,
  };
  let requests = 0;
  const facts = () =>
    localCredentialFacts(harness, { outcome: 'found', blob: harness === 'codex' ? CODEX_BLOB : BLOB }, 'fp');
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
    refresh: {
      refresh: async () => {
        await renewed.promise;
        return { outcome: 'unavailable', reason: 'no' };
      },
    },
    heads: new InMemoryCredentialStatusStore(),
    now: () => now.at,
    usageIntervalMs: 60_000,
  });
  return { now, status, renewed, subject: harness === 'codex' ? CODEX_SUBJECT : SUBJECT, requests: () => requests };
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

  it('asks itself after work that asked nobody: the clock’s pass inside the half minute of a Check now, and a second Check now', async () => {
    for (const joined of ['the clock', 'a Check now'] as const) {
      const w = world();
      await w.status.checkNow(SUBJECT);
      w.now.at = NOW + 10 * SECOND;
      w.now.maker = 55;
      const before = w.requests();
      const running = others[joined](w.status);
      const read = await w.status.readForMove(SUBJECT);
      await running;
      should(w.requests()).equal(before + 1);
      should(read.usage.fiveHour.usedPercent).equal(55);
      should(read.held).be.undefined();
    }
  });

  it('asks itself after a renewal that was under way', async () => {
    const codex = world('codex');
    const renewing = codex.status.renewCodex(codex.subject, new AbortController().signal);
    const read = codex.status.readForMove(codex.subject);
    should(codex.requests()).equal(0);
    codex.renewed.resolve();
    await renewing;
    should((await read).usage.fiveHour.usedPercent).equal(12);
    should(codex.requests()).equal(1);
  });

  it('takes a read that was under way for its own, and many moves that waited are one request', async () => {
    const w = world();
    const check = w.status.checkNow(SUBJECT);
    const moves = await Promise.all(Array.from({ length: 5 }, () => w.status.readForMove(SUBJECT)));
    await check;
    should(w.requests()).equal(1);
    for (const move of moves) should([move.usage.fiveHour.usedPercent, move.held]).eql([12, undefined]);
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
