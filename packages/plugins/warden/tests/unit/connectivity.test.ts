import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import { Connectivity, type OutageStore } from '../../daemon/lib/connectivity.ts';
import { TEST_FRESH_MS } from '../../daemon/lib/outage.ts';

function world(answers: Record<string, boolean | 'throw'>) {
  let now = 1_000;
  let saved: readonly Outage[] = [];
  const probed: string[] = [];
  const journal: string[] = [];
  const failures = { read: false, write: false };
  const store: OutageStore = {
    read: async () => {
      if (failures.read) throw new Error('unreadable');
      return saved;
    },
    write: async outages => {
      if (failures.write) throw new Error('unwritable');
      saved = outages;
    },
  };
  const gate: { release?: () => void; hold?: Promise<void> } = {};
  const connectivity = new Connectivity({
    probe: async host => {
      probed.push(host);
      if (gate.hold !== undefined) await gate.hold;
      const answer = answers[host];
      if (answer === 'throw' || answer === undefined) throw new Error('refused by the guard');
      return answer;
    },
    nowMs: () => now,
    store,
    journal: type => void journal.push(type),
  });
  return {
    connectivity,
    probed,
    journal,
    failures,
    gate,
    saved: () => saved,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe('the connectivity test', () => {
  it('should read online when any host answers, and store nothing', async () => {
    const w = world({ a: false, b: true });
    should(await w.connectivity.check(['a', 'b'])).equal('online');
    should(w.saved()).eql([]);
  });

  it('should read offline only when EVERY host failed at the connection, and open one outage', async () => {
    const w = world({ a: false, b: false });
    should(await w.connectivity.check(['a', 'b'])).equal('offline');
    should(w.saved()).eql([{ since: 1_000, pickedUp: [] }]);
    should(w.journal).eql(['warden.outage_began']);
    should(await w.connectivity.isOffline()).be.true();
  });

  it('should read unknown, and change nothing, for no host, a probe that threw or a mix that proves nothing', async () => {
    const w = world({ a: false, b: 'throw' });
    should(await w.connectivity.check([])).equal('unknown');
    should(await w.connectivity.check(['b'])).equal('unknown');
    should(await w.connectivity.check(['a', 'b'])).equal('unknown');
    should(w.saved()).eql([]);
  });

  it('should answer from a test under 30 s old and test again after that', async () => {
    const w = world({ a: false });
    await w.connectivity.check(['a']);
    w.advance(TEST_FRESH_MS - 1);
    should(await w.connectivity.check(['a'])).equal('offline');
    should(w.probed.length).equal(1);
    w.advance(1);
    await w.connectivity.check(['a']);
    should(w.probed.length).equal(2);
  });

  it('should share ONE test between everyone who asks at once', async () => {
    const w = world({ a: false });
    w.gate.hold = new Promise<void>(resolve => (w.gate.release = resolve));
    const all = [w.connectivity.check(['a']), w.connectivity.check(['a']), w.connectivity.retest(['a'])];
    w.gate.release?.();
    should(await Promise.all(all)).eql(['offline', 'offline', 'offline']);
    should(w.probed.length).equal(1);
  });

  it('should close the outage at the first good test, and keep the one stored', async () => {
    const answers: Record<string, boolean> = { a: false };
    const w = world(answers);
    await w.connectivity.check(['a']);
    answers.a = true;
    w.advance(40_000);
    should(await w.connectivity.retest(['a'])).equal('online');
    should(w.saved()).eql([{ since: 1_000, until: 41_000, pickedUp: [] }]);
    should(await w.connectivity.isOffline()).be.false();
    should(w.journal).eql(['warden.outage_began', 'warden.outage_ended']);
  });

  it('should still answer when the outage cannot be stored, and say so', async () => {
    const w = world({ a: false });
    w.failures.write = true;
    should(await w.connectivity.check(['a'])).equal('offline');
    should(w.journal).eql(['warden.outage_not_stored']);
  });

  it('should read an unreadable ledger as not offline', async () => {
    const w = world({ a: false });
    w.failures.read = true;
    should(await w.connectivity.isOffline()).be.false();
  });
});
