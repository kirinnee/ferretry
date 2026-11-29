import { describe, it } from 'bun:test';
import type { AskAnswer } from '@ferretry/core-asks/contract';
import type { StateFileDef } from '@ferretry/kernel/contract';
import should from 'should';
import { AccountListSchema, type Place } from '../../../contract/routes/index.ts';
import { StateIdentityLinksStore } from '../../../daemon/adapters/state-identity-links-store.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { IdentityRelink } from '../../../daemon/lib/identity-relink.ts';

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
const boot = (state: MemoryState, clock: { ms: number }) => {
  const raised: { ref: unknown; entry: string; kind: string; subject: string; context: string }[] = [];
  const links = new IdentityLinks({
    store: new StateIdentityLinksStore(state as never, {} as StateFileDef),
    accounts: { listing: async () => WORLD },
    clock: { now: () => new Date(clock.ms).toISOString() },
    redact: async text => text,
  });
  const relink = new IdentityRelink({
    asks: {
      raise: async (_ferret, raise) => {
        raised.push(raise);
        return { ok: true, id: 'a1', ferret: 'owner-ferret' };
      },
    },
    board: async () => 'owner-ferret',
    links,
  });
  const observer = new IdentityObserver({
    links,
    relink,
    accounts: { list: async () => WORLD },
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
  const answer = (entry: string, effect: AskAnswer['effect']): AskAnswer =>
    ({
      id: 'an_000000000000000000000000',
      ferret: 'owner-ferret',
      ask: 'a1',
      source: 'sign-in-approval',
      entry,
      effect,
      by: { kind: 'host' },
      at: new Date(clock.ms).toISOString(),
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
  it('should add no edge and raise one ask for a fresh fill after Forget', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    should(await run.links.links()).eql([]);
    should(run.raised).have.length(1);
    should(run.raised[0]?.kind).equal('permission');
    should(run.raised[0]?.ref).eql({ kind: 'identity-relink', signIn: SI(3), identity: 'work' });
    // The words name the place and the identity, never the account.
    should(`${run.raised[0]?.subject} ${run.raised[0]?.context}`).containEql('plain.test').and.not.containEql('PLAIN');
  });

  it('should ask once per forgetting however many fills follow, and keep the account, sign-in and listing', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    await run.freshFill();
    should(await run.links.links()).eql([]);
    should(new Set(run.raised.map(each => each.entry)).size).equal(1);
  });

  it('should link it again on the owner’s yes, with the owner as how, and survive a restart', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    should(await run.relink.apply(run.answer(run.raised[0]?.entry as string, 'approve'))).equal('applied');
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
    should(await run.relink.apply(run.answer(run.raised[0]?.entry as string, 'reject'))).equal('applied');
    const restarted = boot(state, clock);
    should(await restarted.links.links()).eql([]);
    await restarted.freshFill();
    should(await restarted.links.links()).eql([]);
  });

  it('should ignore a yes for a forgetting that is no longer current, and an entry it did not write', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const run = boot(state, clock);
    await run.freshFill();
    const entry = run.raised[0]?.entry as string;
    should(
      await run.relink.apply(run.answer(entry.replace(/:[^:]+:[^:]+:[^:]+$/u, ':2020-01-01T00:00:00.000Z'), 'approve')),
    ).equal('applied');
    should(await run.relink.apply(run.answer('something-else', 'approve'))).equal('applied');
    should(await run.links.links()).eql([]);
  });

  it('should leave the link forgotten, and say nothing, when no ferret board can hold the ask', async () => {
    const state = new MemoryState();
    const clock = { ms: T0 };
    await forgotten(state, clock);
    const lone = new IdentityRelink({
      asks: { raise: async () => ({ ok: true, id: 'a', ferret: 'x' }) },
      board: async () => undefined,
      links: { relink: async () => true },
    });
    await lone.ask(
      [{ signIn: SI(3) as never, identity: 'work', forgottenAt: new Date(T0).toISOString() as never }],
      () => [],
    );
    should(await boot(state, clock).links.links()).eql([]);
  });
});
