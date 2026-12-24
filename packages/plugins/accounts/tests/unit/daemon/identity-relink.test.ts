import { describe, it } from 'bun:test';
import { type AnswerInput, type ApplyingAnswer, AskRefusedError } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { StateFileDef } from '@ferretry/kernel/contract';
import should from 'should';
import { AccountListSchema, type Place } from '../../../contract/routes/index.ts';
import { StateIdentityLinksStore } from '../../../daemon/adapters/state-identity-links-store.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { signInApprovalRefOfKey } from '../../../contract/index.ts';
import { IdentityRelink } from '../../../daemon/lib/identity-relink.ts';
import { SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';

/**
 * FORGET STICKS (G4 U8 follow-up): a forgotten account<->identity link stays forgotten until the owner links it again
 * on purpose. A fresh saved fill ASKS instead; yes links it, no keeps it forgotten, and a restart changes neither.
 * Accounts, hosts and times are synthetic; no secret is involved.
 */

const T0 = Date.parse('2026-11-27T09:00:00.000Z');
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const WORLD = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    {
      kind: 'login',
      id: 'PLAIN',
      label: 'PLAIN',
      fields: { password: true },
      factors: [],
      signIns: [SI(3)],
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    },
  ],
  signIns: [
    {
      id: SI(3),
      account: 'PLAIN',
      place: site('plain.test'),
      method: { kind: 'password' },
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    },
  ],
});

class MemoryState {
  value: unknown = undefined;
  async read(_file: StateFileDef) {
    return { ok: true, value: this.value } as const;
  }
  async write(_file: StateFileDef, body: unknown) {
    this.value = body;
  }
}

/** One "daemon run": everything but the state file is rebuilt, as a restart does. */
const boot = (state: MemoryState, clock: { ms: number }, listing = WORLD) => {
  const raised: {
    key: string;
    kind: string;
    subject?: string | undefined;
    why: string;
    context: string;
    howToResolve: string;
  }[] = [];
  const links = new IdentityLinks({
    store: new StateIdentityLinksStore(state as never, {} as StateFileDef),
    accounts: { listing: async () => listing },
    clock: { now: () => new Date(clock.ms).toISOString() },
    redact: async text => text,
  });
  const relink = new IdentityRelink({
    asks: {
      raise: async (_ferret, raise) => {
        raised.push(raise);
        return { ok: true, id: 'A1', ferret: 'owner-ferret' };
      },
    },
    board: async () => 'owner-ferret',
    links,
  });
  const observer = new IdentityObserver({
    links,
    relink,
    accounts: { list: async () => listing },
    nowMs: () => clock.ms,
  });
  let n = 0;
  /** A saved fill on plain.test in identity `work`, then the page moving on: what noticed an edge before. */
  const freshFill = async () => {
    n += 1;
    const page = `work-pg-${String(n)}`;
    const at = new Date(clock.ms).toISOString();
    await observer.noticed({ kind: 'filled', account: 'PLAIN', page, lifetime: 'l1', host: 'plain.test', at });
    await observer.noticed({
      page,
      lifetime: 'l1',
      identity: 'work',
      host: 'plain.test',
      trail: ['plain.test'],
      moved: true,
      at,
    });
  };
  const answer = (raiseKey: string, effect: AnswerInput['effect'], by = 'host'): ApplyingAnswer =>
    ({
      answerId: 'an_000000000000000000000000',
      ask: 'A1',
      by,
      answer: { effect },
      at: new Date(clock.ms).toISOString(),
      raiseKey,
    }) as never;
  return { links, relink, raised, freshFill, answer };
};

const forgotten = async (state: MemoryState, clock: { ms: number }) => {
  const first = boot(state, clock);
  await first.freshFill();
  should((await first.links.links()).map(each => each.identity)).eql(['work']);
  should(await first.links.forget(SI(3) as never, 'work')).be.true();
  clock.ms += 60_000;
};

describe('a forgotten link stays forgotten', () => {
  it('should name the matched delivery host, rather than the other hosts configured for the sign-in', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const listing = {
      ...WORLD,
      signIns: WORLD.signIns.map(each => ({ ...each, place: site('unmatched.test', 'plain.test') })),
    };
    const run = boot(state, clock, listing);
    await run.freshFill();
    should(run.raised[0]?.why).containEql('plain.test').and.not.containEql('unmatched.test');
  });

  it('should bound the sentence for a long host and never join every configured host into it', async () => {
    const drafts: { why: string; context: string }[] = [];
    const relink = new IdentityRelink({
      asks: {
        raise: async (_ferret, ask) => {
          drafts.push(ask);
          return { ok: true, id: 'A1', ferret: 'owner-ferret' };
        },
      },
      board: async () => 'owner-ferret',
      links: { forgotten: async () => [] },
    });
    await relink.ask(
      [{ signIn: SI(3) as never, identity: 'work', forgottenAt: new Date(T0).toISOString() as never }],
      () => [`${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.test`, 'other.test'],
    );
    should(drafts).have.length(1);
    should((drafts[0]?.why.length ?? 0) <= 160).be.true();
    should(drafts[0]?.why).not.containEql('other.test');
    should(drafts[0]?.context).containEql(`${'c'.repeat(63)}.test`);
  });

  it('should word a hostless ask and refuse approval when its state cannot be read', async () => {
    const raised: string[] = [];
    const relink = new IdentityRelink({
      asks: {
        raise: async (_ferret, ask) => {
          raised.push(ask.why);
          return { ok: true, id: 'A1', ferret: 'owner-ferret' };
        },
      },
      board: async () => 'owner-ferret',
      links: {
        forgotten: async () => {
          throw new Error('damaged state');
        },
      },
    });
    await relink.ask(
      [{ signIn: SI(3) as never, identity: 'work', forgottenAt: new Date(T0).toISOString() as never }],
      () => [],
    );
    should(raised[0]).containEql('a site');
    const run = boot(new MemoryState(), { ms: T0 });
    should(
      await relink.apply(run.answer(`accounts.identity-relink:${SI(3)}:work:${new Date(T0).toISOString()}`, 'approve')),
    ).match({ refused: /could not be checked/u });
  });

  it('should add no edge and raise one ask for a fresh fill after Forget', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    should(await run.links.links()).eql([]);
    should(run.raised).have.length(1);
    should(run.raised[0]?.kind).equal('permission');
    should(run.raised[0]?.howToResolve).containEql('Settings > Accounts').and.containEql('Link again');
    should(signInApprovalRefOfKey(run.raised[0]?.key)).eql({
      kind: 'identity-relink',
      signIn: SI(3),
      identity: 'work',
    });
    // The words name the place and the identity, never the account.
    should(`${run.raised[0]?.why} ${run.raised[0]?.context}`).containEql('plain.test').and.not.containEql('PLAIN');
  });

  it('should ask once per forgetting however many fills follow, and keep the account, sign-in and listing', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    await run.freshFill();
    should(await run.links.links()).eql([]);
    should(new Set(run.raised.map(each => each.key)).size).equal(1);
  });

  it('should leave it forgotten on an ask approval until Accounts explicitly links it again', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    should(await run.relink.apply(run.answer(run.raised[0]?.key as string, 'approve'))).equal('applied');
    should(await run.links.links()).eql([]);
    should(await run.links.relink(SI(3) as never, 'work', new Date(T0).toISOString())).be.true();
    const restarted = boot(state, clock);
    const back = await restarted.links.links();
    should(back.map(each => [each.signIn, each.identity, each.how])).eql([[SI(3), 'work', 'owner']]);
    // Noticing it again later is the graph working as before.
    await restarted.freshFill();
    should(restarted.raised).eql([]);
  });

  it('should keep it forgotten on the owner’s no, across a restart, and add nothing on a later fill', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    should(await run.relink.apply(run.answer(run.raised[0]?.key as string, 'reject'))).equal('applied');
    const restarted = boot(state, clock);
    should(await restarted.links.links()).eql([]);
    await restarted.freshFill();
    should(await restarted.links.links()).eql([]);
  });

  it('should refuse a stale yes in words and ignore foreign entries', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    const key = run.raised[0]?.key as string;
    should(
      await run.relink.apply(run.answer(key.replace(/:[^:]+:[^:]+:[^:]+$/u, ':2020-01-01T00:00:00.000Z'), 'approve')),
    ).match({ refused: /no longer current/u });
    should(await run.relink.apply(run.answer('accounts.identity-relink:bad:work:time', 'approve'))).equal('applied');
    should(await run.relink.apply(run.answer('accounts.something-else', 'approve'))).equal('applied');
    should(await run.links.links()).eql([]);
  });

  it('should leave the link forgotten, and say nothing, when no ferret board can hold the ask', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const lone = new IdentityRelink({
      asks: { raise: async () => ({ ok: true, id: 'A1', ferret: 'x' }) },
      board: async () => undefined,
      links: { forgotten: async () => [] },
    });
    await lone.ask(
      [{ signIn: SI(3) as never, identity: 'work', forgottenAt: new Date(T0).toISOString() as never }],
      () => [],
    );
    should(await boot(state, clock).links.links()).eql([]);
    await lone.ask([], () => []);
  });
});

/**
 * C5's exactly-once test, through the real store: an answer to a relink ask runs Accounts' `apply` once, only the owner's
 * counts (a lead's is refused and the ask stays open), and the same answer delivered again — as a replay, and as the
 * answers feed would hand it back — changes nothing: a generic answer never writes an edge.
 */
describe('an answer to a relink ask is applied once, and only the owner counts', () => {
  const setup = async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    const store = new StubAsksV2Store();
    const relink = new IdentityRelink({
      asks: new SignInApprovalAsks(store.view('accounts')),
      board: async () => 'owner-ferret',
      links: run.links,
    });
    store.view('accounts').registerSource({ apply: relink.apply });
    store.leads.set('owner-ferret', 'lead-1');
    await relink.ask(await run.links.forgotten(), () => ['plain.test']);
    const [ask] = [...store.asks.keys()];
    if (ask === undefined) throw new Error('no ask raised');
    return { store, run, relink, ask: ask as never };
  };

  it('should refuse a lead’s approve and leave the ask open and the link forgotten', async () => {
    const { store, run, ask } = await setup();
    await should(store.view('lead-1').answer(ask, { effect: 'approve' }, { requestId: 'lead-1:r1' })).rejectedWith(
      AskRefusedError,
    );
    should(store.asks.get(ask)?.full.state).equal('open');
    should(store.answers).have.length(0);
    should(await run.links.links()).eql([]);
  });

  it('should apply the owner’s approve once, however often the same answer is delivered', async () => {
    const { store, run, relink, ask } = await setup();
    const owner = store.view('agenda');
    const meta = { requestId: 'agenda:r1', by: 'host' };

    await owner.answer(ask, { effect: 'approve' }, meta);
    await owner.answer(ask, { effect: 'approve' }, meta);

    should(store.asks.get(ask)?.full.state).equal('answered');
    should(store.answers).have.length(1);
    // The feed hands the same answer back; applying it again is a no-op that writes no edge.
    const feed = await store.view('accounts').answers({});
    should(feed.rows).have.length(1);
    const answer = feed.rows[0];
    if (answer === undefined) throw new Error('the feed holds no answer');
    should(await relink.apply(answer)).equal('applied');
    should(await relink.apply(answer)).equal('applied');
    should(await run.links.links()).eql([]);
    should((await run.links.forgotten()).length).equal(1);
  });
});
