import { describe, it } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import should from 'should';
import { MAX_SIGN_IN_WAYS, SignInWaysDocumentSchema } from '../../../daemon/lib/ways/document.ts';
import { SignInWays } from '../../../daemon/lib/ways/service.ts';
import { StateSignInWaysStore } from '../../../daemon/lib/ways/store.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';

/** The ways file at rest: addresses and kinds and two dates, one way per start, 200 at most, a damaged file never written over. */

const STEPS = [
  { origin: 'https://login.example.com', kind: 'username' },
  { origin: 'https://login.example.com', kind: 'password' },
  { origin: 'https://login.example.com', kind: 'code', codeFrom: 'app' },
] as const;
const way = (host: string, steps: readonly unknown[] = STEPS) => ({ start: `https://${host}`, steps }) as never;

class MemoryState {
  value: unknown = undefined;
  failure: string | undefined;
  writes = 0;
  async read(_file: StateFileDef) {
    return this.failure === undefined
      ? ({ ok: true, value: this.value } as const)
      : ({ ok: false, error: { sentence: this.failure } } as const);
  }
  async write(_file: StateFileDef, body: unknown) {
    this.writes += 1;
    this.value = body;
  }
}

const world = () => {
  const state = new MemoryState();
  let tick = 0;
  const ways = new SignInWays({
    store: new StateSignInWaysStore(state as never, {} as StateFileDef),
    // Every call is a later second: the order of "worked" is the order of the calls.
    clock: { now: () => new Date(Date.UTC(2026, 11, 27, 0, 0, tick++)).toISOString() },
  });
  return { state, ways };
};

const failure = async (work: Promise<unknown>): Promise<Error> =>
  await work.then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) => error as Error,
  );

describe('the ways Accounts keeps for the Vault', () => {
  it('should keep a way and answer it for exactly its start, with names only and no dates', async () => {
    const w = world();
    await w.ways.keep(way('login.example.com'));
    should(await w.ways.way('https://login.example.com')).eql(way('login.example.com'));
    should(await w.ways.way('https://other.example.com')).equal(undefined);
    should(await w.ways.way('https://login.example.com/path')).equal(undefined);
    should(await w.ways.way('not an address')).equal(undefined);
  });

  it('should keep one way per start: a new one replaces it, its learned date stays while the steps stay', async () => {
    const w = world();
    await w.ways.keep(way('login.example.com'));
    const first = (w.state.value as { ways: { learnedAt: string; workedAt: string }[] }).ways[0];
    await w.ways.keep(way('login.example.com'));
    const again = (w.state.value as { ways: { learnedAt: string; workedAt: string }[] }).ways;
    should(again).have.length(1);
    should(again[0]?.learnedAt).equal(first?.learnedAt);
    should(Date.parse(again[0]?.workedAt ?? '')).be.above(Date.parse(first?.workedAt ?? ''));
    await w.ways.keep(way('login.example.com', [STEPS[0]]));
    const changed = (w.state.value as { ways: { learnedAt: string; steps: unknown[] }[] }).ways;
    should(changed).have.length(1);
    should(changed[0]?.steps).have.length(1);
    should(Date.parse(changed[0]?.learnedAt ?? '')).be.above(Date.parse(first?.learnedAt ?? ''));
  });

  it('should drop the one that worked longest ago when the 201st site comes', async () => {
    const w = world();
    for (let n = 0; n < MAX_SIGN_IN_WAYS; n += 1) await w.ways.keep(way(`site${n}.example.com`));
    // Site 0 worked again: it is now the newest, so site 1 is the oldest.
    await w.ways.keep(way('site0.example.com'));
    await w.ways.keep(way('extra.example.com'));
    const starts = (w.state.value as { ways: { start: string }[] }).ways.map(each => each.start);
    should(starts).have.length(MAX_SIGN_IN_WAYS);
    should(starts).containEql('https://site0.example.com');
    should(starts).containEql('https://extra.example.com');
    should(starts).not.containEql('https://site1.example.com');
  });

  it('should refuse a way of 13 steps, a path in an address, a username or a note, and write nothing', async () => {
    const w = world();
    const step = { origin: 'https://login.example.com', kind: 'username' };
    await failure(
      w.ways.keep(
        way(
          'login.example.com',
          Array.from({ length: 13 }, () => step),
        ),
      ),
    );
    await failure(w.ways.keep({ start: 'https://login.example.com/login', steps: [step] }));
    await failure(w.ways.keep({ start: 'https://login.example.com', steps: [{ ...step, username: 'a@example.com' }] }));
    await failure(w.ways.keep({ start: 'https://login.example.com', steps: [step], note: 'x' }));
    should(w.state.writes).equal(0);
  });

  it('should forget a way, and forgetting a site with none writes nothing', async () => {
    const w = world();
    await w.ways.keep(way('login.example.com'));
    const writes = w.state.writes;
    await w.ways.forget('https://other.example.com');
    should(w.state.writes).equal(writes);
    await w.ways.forget('https://login.example.com');
    should(await w.ways.way('https://login.example.com')).equal(undefined);
  });

  it('should answer no way for a damaged file, and never write over it', async () => {
    const w = world();
    await w.ways.keep(way('login.example.com'));
    const damaged = { ways: [{ start: 'https://login.example.com', steps: 'junk' }] };
    w.state.value = damaged;
    should(await w.ways.way('https://login.example.com')).equal(undefined);
    const writes = w.state.writes;
    await failure(w.ways.keep(way('other.example.com')));
    await failure(w.ways.forget('https://login.example.com'));
    should(w.state.writes).equal(writes);
    should(w.state.value).equal(damaged);
    // The kernel reading it as damaged is the same.
    w.state.value = undefined;
    w.state.failure = 'the file is damaged';
    should(await w.ways.way('https://login.example.com')).equal(undefined);
    const refusal = await failure(w.ways.keep(way('other.example.com')));
    should(refusal.message).not.match(/example\.com/);
  });

  it('should not lose a way when two sign-ins end together', async () => {
    const w = world();
    await Promise.all([w.ways.keep(way('a.example.com')), w.ways.keep(way('b.example.com'))]);
    should((w.state.value as { ways: unknown[] }).ways).have.length(2);
  });

  it('should read a document with two ways of one start, or an extra key, as damaged', () => {
    const base = {
      start: 'https://a.example.com',
      steps: [STEPS[0]],
      learnedAt: '2026-12-27T00:00:00.000Z',
      workedAt: '2026-12-27T00:00:00.000Z',
    };
    should(SignInWaysDocumentSchema.safeParse({ ways: [base] }).success).equal(true);
    should(SignInWaysDocumentSchema.safeParse({ ways: [base, base] }).success).equal(false);
    should(SignInWaysDocumentSchema.safeParse({ ways: [{ ...base, username: 'a' }] }).success).equal(false);
  });

  it('should answer through the hook the Vault reads, and say nothing when Accounts keeps no ways', async () => {
    const w = world();
    const hook = new AccountsSavedLogins({ ways: w.ways, choice: { of: async () => ({}) } } as never);
    await hook.keepWay(way('login.example.com'));
    should(await hook.way('https://login.example.com')).eql(way('login.example.com'));
    await hook.forgetWay('https://login.example.com');
    should(await hook.way('https://login.example.com')).equal(undefined);
    const bare = new AccountsSavedLogins({ choice: { of: async () => ({}) } } as never);
    await bare.keepWay(way('login.example.com'));
    should(await bare.way('https://login.example.com')).equal(undefined);
  });
});

describe('the ways the owner sees and forgets', () => {
  it('should list the one that worked last first', async () => {
    const w = world();
    await w.ways.keep(way('a.example.com'));
    await w.ways.keep(way('b.example.com'));
    await w.ways.keep(way('c.example.com'));
    // a worked again: it is now the newest.
    await w.ways.keep(way('a.example.com'));
    should((await w.ways.list()).map(each => each.start)).eql([
      'https://a.example.com',
      'https://c.example.com',
      'https://b.example.com',
    ]);
    should(await world().ways.list()).eql([]);
  });

  it('should forget one exact address and not its sibling subdomain, its port or its parent', async () => {
    const w = world();
    for (const host of ['example.com', 'www.example.com', 'example.com:8443', 'login.example.com'])
      await w.ways.keep(way(host));
    should(await w.ways.remove('https://example.com')).equal(true);
    should((await w.ways.list()).map(each => each.start).sort()).eql([
      'https://example.com:8443',
      'https://login.example.com',
      'https://www.example.com',
    ]);
    should(await w.ways.remove('https://example.com')).equal(false);
    const writes = w.state.writes;
    await w.ways.remove('https://nothing.example.com');
    should(w.state.writes).equal(writes);
    should((await failure(w.ways.remove('https://example.com/login'))).message).match(/exact web address/u);
  });

  it('should say a file it cannot read, never an empty list, and change nothing', async () => {
    const w = world();
    await w.ways.keep(way('login.example.com'));
    const damaged = { ways: 'not a list' };
    w.state.value = damaged;
    const writes = w.state.writes;
    should((await failure(w.ways.list())).name).equal('SecretStoreError');
    should((await failure(w.ways.remove('https://login.example.com'))).name).equal('SecretStoreError');
    should(w.state.writes).equal(writes);
    should(w.state.value).equal(damaged);
  });
});
