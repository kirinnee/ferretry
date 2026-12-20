import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import { Connectivity, type OutageStore } from '../../daemon/lib/connectivity.ts';
import { type Reach, TEST_FRESH_MS, VERDICT_BOUND_MS } from '../../daemon/lib/outage.ts';

const HOSTS = ['anthropic', 'openai'];

function world(answers: Record<string, Reach | 'throw' | 'hang'>) {
  let now = 1_000;
  let saved: readonly Outage[] = [];
  const probed: string[] = [];
  const journal: string[] = [];
  const failures = { read: false, write: false };
  const timers: { at: number; action: () => void; cancelled: boolean }[] = [];
  const hung: (() => void)[] = [];
  const store: OutageStore = {
    read: async () => {
      if (failures.read) throw new Error('unreadable');
      return saved;
    },
    update: async change => {
      if (failures.write) throw new Error('unwritable');
      saved = change(saved);
      return saved;
    },
  };
  const connectivity = new Connectivity({
    probe: async host => {
      probed.push(host);
      const answer = answers[host];
      if (answer === 'hang') {
        await new Promise<void>(resolve => hung.push(resolve));
        return 'answered';
      }
      if (answer === 'throw' || answer === undefined) throw new Error('refused by the guard');
      return answer;
    },
    hosts: HOSTS,
    nowMs: () => now,
    after: (ms, action) => {
      const timer = { at: now + ms, action, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    store,
    journal: type => void journal.push(type),
  });
  return {
    answers,
    connectivity,
    probed,
    journal,
    failures,
    hung,
    timers,
    saved: () => saved,
    advance: (ms: number) => {
      now += ms;
    },
    /** Fires the bound timer, as if its time had come. */
    expire: () => {
      for (const timer of timers) if (!timer.cancelled) timer.action();
    },
    release: () => {
      for (const resolve of hung.splice(0)) resolve();
    },
  };
}

describe('the connectivity test', () => {
  it('should read ONLINE when Anthropic is refused but OpenAI answers, and store nothing', async () => {
    const w = world({ anthropic: 'failed', openai: 'answered' });
    should(await w.connectivity.check()).equal('online');
    should(w.probed).eql(HOSTS);
    should(w.saved()).eql([]);
  });

  it('should read UNKNOWN when the other host only timed out, and open no outage', async () => {
    const w = world({ anthropic: 'failed', openai: 'unclear' });
    should(await w.connectivity.check()).equal('unknown');
    should(w.saved()).eql([]);
  });

  it('should read UNKNOWN when a probe throws', async () => {
    const w = world({ anthropic: 'throw', openai: 'failed' });
    should(await w.connectivity.check()).equal('unknown');
    should(w.saved()).eql([]);
  });

  it('should read offline when BOTH hosts failed at the connection, and open one outage', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    should(await w.connectivity.check()).equal('offline');
    should(w.saved()).eql([{ since: 1_000, pickedUp: [] }]);
    should(await w.connectivity.isOffline()).be.true();
    should(w.journal).eql(['warden.outage_began']);
  });

  it('should end the open outage on the first online test, once, and put the silence floor at its end', async () => {
    let answers: Record<string, Reach> = { anthropic: 'failed', openai: 'failed' };
    let now = 5_000;
    let saved: readonly Outage[] = [];
    const journal: string[] = [];
    const connectivity = new Connectivity({
      probe: async host => answers[host] ?? 'unclear',
      hosts: HOSTS,
      nowMs: () => now,
      after: () => () => undefined,
      store: {
        read: async () => saved,
        update: async change => (saved = change(saved)),
      },
      journal: type => void journal.push(type),
    });
    await connectivity.retest();
    should(await connectivity.isOffline()).be.true();
    should(await connectivity.silenceFloor()).be.undefined();
    now = 605_000;
    answers = { anthropic: 'answered', openai: 'answered' };
    should(await connectivity.retest()).equal('online');
    should(await connectivity.isOffline()).be.false();
    should(await connectivity.silenceFloor()).equal(605_000);
    should(saved).eql([{ since: 5_000, until: 605_000, pickedUp: [] }]);
    should(journal).eql(['warden.outage_began', 'warden.outage_ended']);
    // A second online test ends nothing and says nothing.
    await connectivity.retest();
    should(journal).eql(['warden.outage_began', 'warden.outage_ended']);
  });

  it('should make ONE look at most one probe per host, however many ask at once or soon after', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    await Promise.all([w.connectivity.check(), w.connectivity.check(), w.connectivity.retest()]);
    should(w.probed).eql(HOSTS);
    w.advance(TEST_FRESH_MS - 1);
    await w.connectivity.check();
    should(w.probed).eql(HOSTS);
    w.advance(1);
    await w.connectivity.check();
    should(w.probed).eql([...HOSTS, ...HOSTS]);
  });

  it('should remember an unknown answer for the same 30 s, so a burst of signs is not a burst of probes', async () => {
    const w = world({ anthropic: 'unclear', openai: 'unclear' });
    await w.connectivity.check();
    await w.connectivity.check();
    should(w.probed).eql(HOSTS);
  });

  it('should bound the shared promise: past the limit the answer is unknown and a late finish writes nothing', async () => {
    const w = world({ anthropic: 'hang', openai: 'hang' });
    const asked = w.connectivity.check();
    should(w.timers.map(timer => timer.at - 1_000)).eql([VERDICT_BOUND_MS]);
    w.expire();
    should(await asked).equal('unknown');
    w.release();
    await new Promise(resolve => setTimeout(resolve, 5));
    should(w.saved()).eql([]);
    // The in-flight test is over, so the next ask runs a new one.
    w.answers.anthropic = 'answered';
    w.answers.openai = 'answered';
    await w.connectivity.retest();
    should(w.probed).have.length(4);
  });

  it('should cancel the bound timer once the test finished', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    await w.connectivity.check();
    should(w.timers.every(timer => timer.cancelled)).be.true();
  });

  it('should say so, and still answer, when the outage cannot be stored', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    w.failures.write = true;
    should(await w.connectivity.check()).equal('offline');
    should(w.journal).eql(['warden.outage_not_stored']);
  });

  it('should read an unreadable ledger as no outage and no floor', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    w.failures.read = true;
    should(await w.connectivity.isOffline()).be.false();
    should(await w.connectivity.silenceFloor()).be.undefined();
  });
});
