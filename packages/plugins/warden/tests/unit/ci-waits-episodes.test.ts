import { describe, it } from 'bun:test';
import should from 'should';
import type { CiRunsRead } from '@ferretry/plugin-pulls/contract';
import { MAX_TOLD } from '../../daemon/lib/ci-waits.ts';
import { WardenCiWaits, type CiPull } from '../../daemon/lib/ci-waits-service.ts';
import { WardenLeadTeller, parseLeadToldMemory, receiptOf, type LeadToldMemory } from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { session } from './sweep-harness.ts';

/**
 * A told episode lives exactly as long as the episode: the REAL service and the REAL teller over one fake Mailbox ledger (a row per
 * recipient and send id), nothing else faked. Nothing here is a crash or a lost write: every write succeeds.
 */

const NOW = Date.parse('2026-12-21T18:00:00.000Z');
const HOUR = 60 * 60_000;
const SHA = 'a'.repeat(40);

type Status = 'running' | 'stopped';

const conflicting: CiRunsRead = {
  kind: 'read',
  sha: SHA,
  checks: [],
  pull: { mergeState: 'dirty', base: 'main', seen: false },
};

function world(options: { readonly mayNudge?: boolean } = {}) {
  let now = NOW;
  const status: Record<string, Status> = { chief: 'running', boss: 'running', worker: 'running', solo: 'running' };
  const parent: Record<string, string | undefined> = { boss: 'chief', worker: 'boss' };
  const views = (): WardenSessionView[] =>
    Object.keys(status).map(id => {
      const base = session({ id, mode: 'auto', status: status[id] ?? 'running' });
      const lead = parent[id];
      return { ...base, config: { ...base.config, ...(lead === undefined ? {} : { parent: lead }) } };
    });
  /** The Mailbox: one row per recipient and send id, exactly as its ledger keeps them. */
  const ledger = new Set<string>();
  const typed: { to: string; sendId: string }[] = [];
  let pulls: readonly CiPull[] = [];
  let ciMemory: Readonly<Record<string, readonly string[]>> = {};
  let leadMemory: unknown;
  const journal: string[] = [];
  const teller = new WardenLeadTeller({
    fleet: async () => views(),
    nudge: async (lead, _message, sendId) => {
      ledger.add(`${lead}|${sendId}`);
      typed.push({ to: lead, sendId: sendId ?? '' });
    },
    stillTrue: async still => still.kind === 'conflict' && status[still.holder] === 'stopped',
    received: async (lead, sendId) => receiptOf(ledger.has(`${lead}|${sendId}`) ? { fate: 'delivered' } : undefined),
    mask: async text => text,
    noteOwner: async () => 'created',
    memory: {
      read: async () => leadMemory,
      write: async (memory: LeadToldMemory) => {
        leadMemory = memory;
      },
    },
    journal: { record: type => journal.push(type) },
    nowMs: () => now,
  });
  const waits = new WardenCiWaits({
    config: async () => ({ enabled: true, mayNudge: options.mayNudge ?? true }),
    fresh: async () => views(),
    pulls: async () => ({ pulls, complete: true }),
    ciRuns: async () => conflicting,
    lead: async request => await teller.tell(request),
    reopen: async (sessionId, causeKey) => await teller.reopen(sessionId, 'ci_wait', causeKey),
    builder: async (id, _message, sendId) => {
      if (ledger.has(`${id}|${sendId}-1`)) return 'unsure';
      ledger.add(`${id}|${sendId}-1`);
      typed.push({ to: id, sendId });
      return 'sent';
    },
    builderTold: async (id, sendId) => ledger.has(`${id}|${sendId}-1`),
    leadTold: async (lead, sendId) => await teller.holds(lead, sendId),
    end: async causeKey => await teller.end('ci_wait', causeKey),
    memory: {
      read: async () => ciMemory,
      write: async next => {
        ciMemory = next;
      },
    },
    journal: { record: type => journal.push(type) },
  });
  const pull = (number: number, holder: string): CiPull => ({
    holder,
    project: 'p',
    repo: { owner: 'o', name: 'r' },
    number,
    url: `https://github.com/o/r/pull/${number}`,
    base: 'main',
  });
  return {
    pull,
    status,
    typed,
    journal,
    setPulls: (next: readonly CiPull[]) => {
      pulls = next;
    },
    look: async () => {
      await waits.look();
      await teller.reconcile();
    },
    advance: (ms: number) => {
      now += ms;
    },
    told: () => ciMemory.told ?? [],
    /** What the teller still holds, whatever its age. */
    rows: () => Object.keys(parseLeadToldMemory(leadMemory)),
    /** Everything typed to `who`, builder or lead. */
    to: (who: string) => typed.filter(entry => entry.to === who),
    /** The daemon restarts and the Warden's CI memory is gone (a wiped state, an older file): the Mailbox keeps its ledger. */
    loseCiMemory: () => {
      ciMemory = {};
    },
  };
}

/** The pull requests that fill the told list: each held by a ferret that works alone, so each is one conflict episode of its own. */
const others = (w: ReturnType<typeof world>, count: number): CiPull[] =>
  Array.from({ length: count }, (_, i) => w.pull(1000 + i, 'solo'));

/** One look per window of the list, so every pull request is read once (a look reads at most 30). */
async function lookAtAll(w: ReturnType<typeof world>, first: CiPull, rest: readonly CiPull[]): Promise<void> {
  for (let from = 0; from < rest.length; from += 29) {
    w.setPulls([first, ...rest.slice(from), ...rest.slice(0, from)]);
    await w.look();
  }
}

describe('a told conflict lives as long as its episode (r11)', () => {
  it('should not type the resumed builder an episode its lead was told, however many other episodes were told since', async () => {
    const w = world();
    const first = w.pull(7, 'worker');
    w.status.worker = 'stopped';
    w.setPulls([first]);
    await w.look();
    should(w.to('boss')).have.length(1);

    await lookAtAll(w, first, others(w, MAX_TOLD + 10));
    w.status.worker = 'running';
    w.setPulls([first]);
    await w.look();

    should(w.to('worker')).eql([]);
    should(w.to('boss')).have.length(1);
    should(w.told()).containEql(`conflict|o/r#7|${SHA}`);
  });

  it('should refuse a NEW notice when there are too many open episodes to remember, and say so, rather than forget an old one', async () => {
    const w = world();
    const all = others(w, MAX_TOLD + 10);

    await lookAtAll(w, all[0] as CiPull, all.slice(1));

    should(w.told()).have.length(MAX_TOLD);
    should(w.told()).containEql(`conflict|o/r#1000|${SHA}`);
    should(w.to('solo')).have.length(MAX_TOLD);
    should(w.journal).containEql('fleet.warden_ci_refused');
  });

  it('should not tell the ancestor a second time when the lead that was told stops and the settled row is a day old', async () => {
    const w = world();
    const first = w.pull(7, 'worker');
    w.status.worker = 'stopped';
    w.setPulls([first]);
    await w.look();
    await lookAtAll(w, first, others(w, MAX_TOLD + 10));

    w.advance(25 * HOUR);
    w.status.boss = 'stopped';
    w.setPulls([first]);
    await w.look();

    should(w.to('boss')).have.length(1);
    should(w.to('chief')).eql([]);
  });

  it('should probe EVERY lead the episode was sent to, not only the next one, when its memory is gone', async () => {
    const w = world();
    const first = w.pull(7, 'worker');
    w.status.worker = 'stopped';
    w.setPulls([first]);
    await w.look();
    w.advance(25 * HOUR);
    w.status.boss = 'stopped';
    w.loseCiMemory();

    await w.look();

    should(w.to('chief')).eql([]);
    should(w.to('worker')).eql([]);
    should(w.told()).containEql(`conflict|o/r#7|${SHA}`);
  });

  it('should not type the resumed builder an episode a lead was told, when the told list is gone', async () => {
    const w = world();
    const first = w.pull(7, 'worker');
    w.status.worker = 'stopped';
    w.setPulls([first]);
    await w.look();
    w.loseCiMemory();
    w.status.worker = 'running';

    await w.look();

    should(w.to('worker')).eql([]);
  });

  it('should forget an episode only when it ends, and then forget the lead row too so a new episode is told', async () => {
    const w = world();
    const first = w.pull(7, 'worker');
    w.status.worker = 'stopped';
    w.setPulls([first]);
    await w.look();

    w.setPulls([]);
    await w.look();

    should(w.told()).eql([]);
    should(w.rows()).eql([]);
  });
});
