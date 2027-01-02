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

describe('the read the clock asks for', () => {
  /** A login whose sign-in file says `file`; `renewals` counts every refresh anybody started. */
  const clocked = (harness: 'claude' | 'codex', file: () => string, limited?: { readonly retryAfterMs?: number }) => {
    const clock = { now: NOW };
    const counts = { requests: 0, renewals: 0 };
    /** Holds the maker's answers back until it is opened. */
    const gate = { wait: Promise.resolve() };
    const heads = new InMemoryCredentialStatusStore();
    const facts = () => localCredentialFacts(harness, { outcome: 'found', blob: file() }, 'fp');
    const status = new CredentialStatusService({
      local: async () => facts(),
      passiveUsage: async () => undefined,
      activeUsage: async () => {
        counts.requests += 1;
        await gate.wait;
        return {
          result:
            limited === undefined
              ? { usageBased: true, ok: true, shortWindow: { usedPercent: 10, resetAt: NOW + HOUR } }
              : { usageBased: true, ok: false, limited },
          local: facts(),
        };
      },
      refresh: {
        refresh: async () => {
          counts.renewals += 1;
          return { outcome: 'unavailable', reason: 'no' };
        },
      },
      heads,
      now: () => clock.now,
      usageIntervalMs: 60_000,
    });
    const resolution: StoredCredentialResolution =
      harness === 'claude'
        ? RESOLUTION
        : {
            harness,
            store: 'ferretry',
            canonicalFile: '/fy/fleet/credentials/work/auth.json',
            ownedDirectory: '/fy/fleet/credentials/work',
          };
    const subject = { id: 'work', resolution };
    return { clock, counts, gate, heads, status, subject, read: () => status.readByClock(subject) };
  };
  const claudeKey = (expiresAt: number) => () =>
    JSON.stringify({ claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt } });
  const codexKey = (expiresAt: number) => () => {
    const segment = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
    return JSON.stringify({
      last_refresh: new Date(NOW).toISOString(),
      tokens: {
        access_token: `${segment({ alg: 'none' })}.${segment({ exp: expiresAt / 1_000 })}.sig`,
        refresh_token: 'fake',
        account_id: 'fake',
      },
    });
  };

  for (const [harness, key] of [
    ['claude', claudeKey],
    ['codex', codexKey],
  ] as const) {
    it(`${harness}: asks with a key that is good, and with one that has run out asks nobody and renews nothing`, async () => {
      const good = clocked(harness, key(NOW + HOUR));
      should(await good.read()).deepEqual({ kind: 'asked' });
      should(good.counts).deepEqual({ requests: 1, renewals: 0 });

      const out = clocked(harness, key(NOW - 1_000));
      should(await out.read()).deepEqual({ kind: 'run-out' });
      // So close to its end that it may run out on the way.
      const nearly = clocked(harness, key(NOW + 30_000));
      should(await nearly.read()).deepEqual({ kind: 'run-out' });
      should([out.counts, nearly.counts]).deepEqual([
        { requests: 0, renewals: 0 },
        { requests: 0, renewals: 0 },
      ]);
    });
  }

  /** The clock's read under way and not answered; `open` lets the maker answer. */
  const underWay = async (harness: 'claude' | 'codex', file: () => string) => {
    const w = clocked(harness, file);
    const held = Promise.withResolvers<void>();
    w.gate.wait = held.promise;
    const reading = w.read();
    while (w.counts.requests === 0) await Bun.sleep(1);
    w.gate.wait = Promise.resolve();
    return { ...w, reading, open: held.resolve };
  };

  it('a login the clock is reading never looks as if it were being checked', async () => {
    const w = await underWay('claude', claudeKey(NOW + HOUR));
    should((await w.status.view(w.subject)).status.word).equal('ready');
    w.open();
    should(await w.reading).deepEqual({ kind: 'asked' });
  });

  it('a press, a move and a pass that meet the clock wait for its number, and nobody asks a second time', async () => {
    const w = await underWay('claude', claudeKey(NOW + HOUR));
    const others = [w.status.checkNow(w.subject), w.status.readForMove(w.subject), w.status.observe(w.subject)];
    w.open();
    for (const view of await Promise.all(others)) should(view.usage.fiveHour.usedPercent).equal(10);
    should(w.counts).deepEqual({ requests: 1, renewals: 0 });
  });

  it('a Codex key that is due is still renewed by a press and by a start that meet the clock', async () => {
    const nearlyDue = codexKey(NOW + 2 * 60_000);
    const pressed = await underWay('codex', nearlyDue);
    const press = pressed.status.checkNow(pressed.subject);
    pressed.open();
    await press;
    should(pressed.counts.renewals).equal(1);

    const started = await underWay('codex', nearlyDue);
    const renewing = started.status.renewCodex(started.subject, new AbortController().signal);
    started.open();
    await renewing;
    should(started.counts.renewals).equal(1);
  });

  it('a read of the clock that breaks does not break the press that waited for it, and the next one works', async () => {
    const w = await underWay('claude', claudeKey(NOW + HOUR));
    const write = w.heads.write.bind(w.heads);
    w.heads.write = async () => {
      w.heads.write = write;
      throw new Error('the disk is full');
    };
    const press = w.status.checkNow(w.subject);
    const broke = w.reading.then(
      () => 'read',
      (error: Error) => error.message,
    );
    w.open();
    should(await broke).equal('the disk is full');
    should((await press).status.word).equal('ready');
    w.clock.now += 31_000;
    should(await w.read()).deepEqual({ kind: 'asked' });
    should((await w.status.view(w.subject)).usage.fiveHour.usedPercent).equal(10);
  });

  it('comes back later when somebody is at the login already', async () => {
    const w = clocked('claude', claudeKey(NOW + HOUR));
    const held = Promise.withResolvers<void>();
    w.gate.wait = held.promise;
    const press = w.status.checkNow(w.subject);
    while (w.counts.requests === 0) await Bun.sleep(1);
    should(await w.read()).deepEqual({ kind: 'not-asked' });
    held.resolve();
    await press;
    should(w.counts.requests).equal(1);
  });

  it('shares the half minute with everybody, and says so', async () => {
    const w = clocked('claude', claudeKey(NOW + HOUR));
    await w.status.checkNow(w.subject);
    should(await w.read()).deepEqual({ kind: 'not-asked' });
    w.clock.now += ASK_AGAIN_MS;
    should(await w.read()).deepEqual({ kind: 'asked' });
    should(w.counts.requests).equal(2);
  });

  it('hands on that the maker was asked too often, with the wait it named', async () => {
    const file = claudeKey(NOW + HOUR);
    should(await clocked('claude', file, { retryAfterMs: 9_000 }).read()).deepEqual({
      kind: 'too-often',
      retryAfterMs: 9_000,
    });
    should(await clocked('claude', file, {}).read()).deepEqual({ kind: 'too-often' });
  });

  it('never reads the sign-in of the person’s own terminal, nor a login with no sign-in file', async () => {
    const w = clocked('claude', claudeKey(NOW + HOUR));
    const host = { id: 'own', resolution: { ...RESOLUTION, store: 'host' as const } };
    const keyed = { id: 'keyed', resolution: { harness: 'claude' as const, store: 'environment' as const, env: {} } };
    should(await w.status.readByClock(host as never)).deepEqual({ kind: 'not-asked' });
    should(await w.status.readByClock(keyed as never)).deepEqual({ kind: 'not-asked' });
    should(w.counts.requests).equal(0);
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
