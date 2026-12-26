import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import { Connectivity, type OutageStore } from '../../daemon/lib/connectivity.ts';
import { gated, OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import {
  type Reach,
  SILENT_CONFIRM_MS,
  SILENT_LAPSE_MS,
  TEST_FRESH_MS,
  VERDICT_BOUND_MS,
} from '../../daemon/lib/outage.ts';

const HOSTS = ['anthropic', 'openai'];

type Answer = Reach | 'throw' | 'hang' | 'hang-ignoring-abort';

function world(answers: Record<string, Answer>) {
  let now = 1_000;
  let saved: readonly Outage[] = [];
  const probed: string[] = [];
  const aborted: string[] = [];
  const journal: string[] = [];
  const failures = { read: false, write: false };
  const state = { armed: true };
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
    probe: async (host, signal) => {
      probed.push(host);
      signal.addEventListener('abort', () => void aborted.push(host), { once: true });
      const answer = answers[host];
      if (answer === 'hang-ignoring-abort') {
        await new Promise<void>(resolve => hung.push(resolve));
        return 'answered';
      }
      if (answer === 'hang') {
        await new Promise<void>(resolve => {
          hung.push(resolve);
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return 'unclear';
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
    armed: () => state.armed,
  });
  return {
    answers,
    connectivity,
    probed,
    aborted,
    journal,
    failures,
    state,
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
    should(await w.connectivity.offlineNow()).be.false();
  });

  it('should read OFFLINE only when both hosts are refused, and open an outage', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    should(await w.connectivity.offlineNow()).be.true();
    should(w.saved()).eql([{ since: 1_000 }]);
    should(w.journal).eql(['warden.outage_began']);
  });

  it('should NOT call it offline when one host timed out and the other was refused, nor when both are unclear', async () => {
    for (const answers of [
      { anthropic: 'failed', openai: 'unclear' },
      { anthropic: 'unclear', openai: 'failed' },
      { anthropic: 'unclear', openai: 'unclear' },
    ] as const) {
      const w = world({ ...answers });
      should(await w.connectivity.offlineNow()).be.false();
      should(w.saved()).eql([]);
    }
  });

  it('should treat a probe that throws as proving nothing', async () => {
    const w = world({ anthropic: 'throw', openai: 'failed' });
    should(await w.connectivity.offlineNow()).be.false();
  });

  it('should end the open outage at the first online test, and keep it as history', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    should(await w.connectivity.retest()).equal('online');
    should(w.saved()).eql([{ since: 1_000, until: 1_000 + TEST_FRESH_MS + 1 }]);
    should(await w.connectivity.silenceFloor()).equal(1_000 + TEST_FRESH_MS + 1);
    should(w.connectivity.inOutage()).be.false();
  });

  it('should let an unknown test neither open nor end an outage, and an open outage never blocks an act', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.anthropic = 'unclear';
    should(await w.connectivity.offlineNow()).be.false();
    should(w.connectivity.inOutage()).be.true();
  });

  it('should answer from the last test while it is under 30 s old, and test again after', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    await w.connectivity.check();
    await w.connectivity.check();
    should(w.probed).have.length(2);
    w.advance(TEST_FRESH_MS);
    await w.connectivity.check();
    should(w.probed).have.length(4);
  });

  it('should share ONE test among everyone asking at once', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    await Promise.all([w.connectivity.check(), w.connectivity.check(), w.connectivity.offlineNow()]);
    should(w.probed).have.length(2);
  });
});

describe('the first reply wins', () => {
  it('should be online at once on one HTTP reply while the other host is still hanging, and abort the other', async () => {
    const w = world({ anthropic: 'hang-ignoring-abort', openai: 'answered' });
    should(await w.connectivity.check()).equal('online');
    should(w.aborted).eql(['anthropic', 'openai']);
  });

  it('should release the single flight once the answer is known, even when a probe ignores its abort', async () => {
    const w = world({ anthropic: 'hang-ignoring-abort', openai: 'answered' });
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.anthropic = 'answered';
    await w.connectivity.check();
    should(w.probed).have.length(4);
  });
});

describe('the bound', () => {
  it('should answer unknown at the bound when a host hangs, and act as before', async () => {
    const w = world({ anthropic: 'failed', openai: 'hang-ignoring-abort' });
    const pending = w.connectivity.check();
    await Promise.resolve();
    w.expire();
    should(await pending).equal('unknown');
    should(w.saved()).eql([]);
    should(w.timers.some(t => t.at === 1_000 + VERDICT_BOUND_MS)).be.true();
  });

  it('should let a probe of an OLD generation that finishes late write nothing', async () => {
    const w = world({ anthropic: 'failed', openai: 'hang-ignoring-abort' });
    const pending = w.connectivity.check();
    await Promise.resolve();
    w.expire();
    await pending;
    w.answers.openai = 'failed';
    w.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.saved()).eql([]);
  });

  it('should write nothing from a delayed store transform after the bound', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    let run: (() => void) | undefined;
    const store = w.connectivity as unknown as { ports: { store: OutageStore } };
    const real = store.ports.store.update;
    store.ports.store.update = async change => {
      await new Promise<void>(resolve => {
        run = resolve;
      });
      return await real(change);
    };
    const pending = w.connectivity.check();
    await new Promise(resolve => setTimeout(resolve, 0));
    w.connectivity.retire();
    run?.();
    await pending;
    should(w.saved()).eql([]);
  });
});

describe('disarming', () => {
  it('should write nothing once disarmed, and the test in the air is aborted', async () => {
    const w = world({ anthropic: 'hang', openai: 'hang' });
    const pending = w.connectivity.check();
    await Promise.resolve();
    w.state.armed = false;
    w.connectivity.retire();
    should(await pending).equal('unknown');
    should(w.aborted).eql(['anthropic', 'openai']);
    should(w.saved()).eql([]);
  });

  it('should write nothing when the feature is already disarmed as the answer lands', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    w.state.armed = false;
    should(await w.connectivity.offlineNow()).be.false();
    should(w.saved()).eql([]);
  });
});

describe('the ledger is history', () => {
  it('should never be read for a decision: an unreadable ledger changes neither the verdict nor the floor', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    w.failures.read = true;
    should(await w.connectivity.offlineNow()).be.true();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    should(await w.connectivity.retest()).equal('online');
    should(await w.connectivity.silenceFloor()).equal(1_000 + TEST_FRESH_MS + 1);
  });

  it('should have no floor, and no outage, before the verdict has seen one', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    await w.connectivity.check();
    should(w.connectivity.inOutage()).be.false();
    should(await w.connectivity.silenceFloor()).be.undefined();
  });

  it('should still answer the test when the ledger cannot be written, and say so', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    w.failures.write = true;
    should(await w.connectivity.offlineNow()).be.true();
    should(w.journal).eql(['warden.outage_not_stored']);
  });
});

describe('a stalled ledger write', () => {
  /** Makes the store's update wait until `release()`, as a stalled disk would. */
  function stalled(w: ReturnType<typeof world>) {
    const holder = w.connectivity as unknown as { ports: { store: OutageStore } };
    const real = holder.ports.store.update;
    let release: () => void = () => undefined;
    holder.ports.store.update = async change => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return await real(change);
    };
    return { release: () => release() };
  }

  it('should answer the caller at once, and the next caller from the cache, while the write is stalled', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    stalled(w);
    should(await w.connectivity.offlineNow()).be.true();
    should(await w.connectivity.offlineNow()).be.true();
    should(w.probed).have.length(2);
  });

  it('should free the single flight, so a later test is not queued behind the stalled write', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    stalled(w);
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    should(await w.connectivity.check()).equal('offline');
    should(w.probed).have.length(4);
  });

  it('should give the write up at the bound: a late run changes nothing, and it is said once', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    const held = stalled(w);
    await w.connectivity.check();
    w.expire();
    held.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.saved()).eql([]);
    should(w.journal).eql(['warden.outage_not_stored']);
  });

  it('should still write the ledger once the stalled write finishes inside the bound', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    const held = stalled(w);
    await w.connectivity.check();
    held.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.saved()).have.length(1);
    should(w.journal).eql(['warden.outage_began']);
  });
});

describe('the floor is the verdict, not the ledger', () => {
  /** A store whose WRITE waits for `release()`, as the detached close of an outage would. */
  function held(w: ReturnType<typeof world>) {
    const holder = w.connectivity as unknown as { ports: { store: OutageStore } };
    const real = holder.ports.store.update;
    let release: () => void = () => undefined;
    holder.ports.store.update = async change => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return await real(change);
    };
    return { release: () => release() };
  }

  it('should give the new floor the moment the online answer is known, while the close of the outage is still held', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    await new Promise(resolve => setTimeout(resolve, 0));
    const close = held(w);
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    should(await w.connectivity.retest()).equal('online');
    // The ledger still shows the outage OPEN; the floor is already from after it.
    should(w.saved()).eql([{ since: 1_000 }]);
    should(await w.connectivity.silenceFloor()).equal(1_000 + TEST_FRESH_MS + 1);
    close.release();
  });
});

describe('a ledger write that outlives its generation', () => {
  /** The store runs `change` the moment it is asked and holds the COMMIT until `release()`: the atomic write has begun. */
  function committing(w: ReturnType<typeof world>) {
    const holder = w.connectivity as unknown as { ports: { store: OutageStore } };
    let release: () => void = () => undefined;
    let stored: readonly Outage[] = [];
    holder.ports.store.update = async change => {
      const next = change(stored);
      await new Promise<void>(resolve => {
        release = resolve;
      });
      stored = next;
      return stored;
    };
    return { release: () => release(), stored: () => stored };
  }

  it('should be dropped, and said once, when it is still queued behind the store after the bound and the feature retired', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    const queued = (() => {
      const holder = w.connectivity as unknown as { ports: { store: OutageStore } };
      const real = holder.ports.store.update;
      let release: () => void = () => undefined;
      holder.ports.store.update = async change => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        return await real(change);
      };
      return { release: () => release() };
    })();
    await w.connectivity.check();
    w.expire();
    w.connectivity.retire();
    queued.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.saved()).eql([]);
    should(w.journal).eql(['warden.outage_not_stored']);
  });

  it('should be dropped, with no claim of storing, when the feature retires before the store reaches it', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    const holder = w.connectivity as unknown as { ports: { store: OutageStore } };
    const real = holder.ports.store.update;
    let release: () => void = () => undefined;
    holder.ports.store.update = async change => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return await real(change);
    };
    await w.connectivity.check();
    w.connectivity.retire();
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(w.saved()).eql([]);
    should(w.journal).eql([]);
  });

  it('should say ONE truthful line when its commit had begun before the bound: it is not claimed lost, then logged as begun', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    const write = committing(w);
    await w.connectivity.check();
    await new Promise(resolve => setTimeout(resolve, 0));
    w.expire();
    w.connectivity.retire();
    write.release();
    await new Promise(resolve => setTimeout(resolve, 0));
    should(write.stored()).have.length(1);
    should(w.journal).eql(['warden.outage_began']);
  });
});

describe('the verdict read without a test (offlineKnown)', () => {
  it('should be false before any test, and never start one', () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    should(w.connectivity.offlineKnown()).be.false();
    should(w.probed).eql([]);
    should(w.saved()).eql([]);
  });

  it('should be true while the last test, both hosts refused, is under 30 s old, and false from 30 s on', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    const probes = w.probed.length;
    should(w.connectivity.offlineKnown()).be.true();
    w.advance(TEST_FRESH_MS - 1);
    should(w.connectivity.offlineKnown()).be.true();
    w.advance(1);
    should(w.connectivity.offlineKnown()).be.false();
    should(w.probed).have.length(probes);
  });

  it('should be false for an online, an unknown or a retired verdict', async () => {
    const online = world({ anthropic: 'answered', openai: 'answered' });
    await online.connectivity.check();
    should(online.connectivity.offlineKnown()).be.false();
    const unknown = world({ anthropic: 'failed', openai: 'unclear' });
    await unknown.connectivity.check();
    should(unknown.connectivity.offlineKnown()).be.false();
    const retired = world({ anthropic: 'failed', openai: 'failed' });
    await retired.connectivity.check();
    retired.connectivity.retire();
    should(retired.connectivity.offlineKnown()).be.false();
  });

  it('should treat a clock that went back as unknown, not as down', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.check();
    w.advance(-1);
    should(w.connectivity.offlineKnown()).be.false();
  });
});

describe('the latest outage, start and end read together (recentCut)', () => {
  it('should be nothing before any outage, and for an online verdict', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    should(w.connectivity.recentCut()).be.undefined();
    await w.connectivity.check();
    should(w.connectivity.recentCut()).be.undefined();
  });

  it('should open at the instant the verdict first said offline, with no end, and keep that start while it lasts', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    should(w.connectivity.recentCut()).eql({ since: 1_000 });
    w.advance(TEST_FRESH_MS + 1);
    await w.connectivity.retest();
    should(w.connectivity.recentCut()).eql({ since: 1_000 });
  });

  it('should close at the very instant silenceFloor answers, and stay readable after, whatever the ledger holds', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    w.failures.read = true;
    w.failures.write = true;
    await w.connectivity.offlineNow();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    await w.connectivity.retest();
    const cut = w.connectivity.recentCut();
    should(cut).eql({ since: 1_000, until: 1_000 + TEST_FRESH_MS + 1 });
    should(await w.connectivity.silenceFloor()).equal(cut?.until);
    w.advance(10 * TEST_FRESH_MS);
    await w.connectivity.check();
    should(w.connectivity.recentCut()).eql(cut);
  });

  it('should let an unknown verdict change nothing, and a new outage replace the closed one', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    await w.connectivity.retest();
    const first = w.connectivity.recentCut();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.anthropic = 'unclear';
    w.answers.openai = 'unclear';
    await w.connectivity.retest();
    should(w.connectivity.recentCut()).eql(first);
    w.advance(TEST_FRESH_MS + 1);
    w.answers.anthropic = 'failed';
    w.answers.openai = 'failed';
    await w.connectivity.retest();
    should(w.connectivity.recentCut()).eql({ since: 1_000 + 3 * (TEST_FRESH_MS + 1) });
  });

  it('should be cleared, with the floor, when the feature disarms', async () => {
    const w = world({ anthropic: 'failed', openai: 'failed' });
    await w.connectivity.offlineNow();
    w.connectivity.retire();
    should(w.connectivity.recentCut()).be.undefined();
    should(await w.connectivity.silenceFloor()).be.undefined();
  });
});

describe('a test run after something failed that the cache cannot explain (recheck)', () => {
  it('should test again whatever a fresh cached verdict says, and read the new answer', async () => {
    const w = world({ anthropic: 'answered', openai: 'answered' });
    should(await w.connectivity.offlineNow()).be.false();
    w.answers.anthropic = 'failed';
    w.answers.openai = 'failed';
    should(await w.connectivity.offlineNow()).be.false();
    should(await w.connectivity.offlineFresh()).be.true();
    should(w.probed).have.length(4);
    should(await w.connectivity.offlineNow()).be.true();
  });

  it('should wait for a test already in the air (it began before the failure) and then run its own', async () => {
    const w = world({ anthropic: 'hang-ignoring-abort', openai: 'hang-ignoring-abort' });
    const early = w.connectivity.check();
    await Promise.resolve();
    const later = w.connectivity.recheck();
    w.answers.anthropic = 'failed';
    w.answers.openai = 'failed';
    w.expire();
    should(await early).equal('unknown');
    should(await later).equal('offline');
    should(w.probed).have.length(4);
  });
});

describe('a network that swallows packets (every probe times out)', () => {
  it('should read ONE silent test as unknown, store no outage, and make a due act WAIT for the second test', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    should(await w.connectivity.check()).equal('unknown');
    should(w.saved()).eql([]);
    should(w.journal).eql([]);
    // The act is held (kept open for the next sweep), not run on a network that may be dead: a restart 30 s later costs nothing.
    should(await w.connectivity.offlineNow()).be.true();
    should(w.connectivity.offlineKnown()).be.true();
    let done = false;
    await should(
      gated(w.connectivity, async () => {
        done = true;
      }),
    ).rejectedWith(OfflineRefusedError);
    should(done).be.false();
  });

  it('should let the act run again once the held test turns out to be one slow provider', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    should(await w.connectivity.offlineNow()).be.true();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    should(await w.connectivity.offlineNow()).be.false();
    should(w.connectivity.offlineKnown()).be.false();
  });

  it('should read the SECOND silent test in a row as offline, open the outage, and refuse a gated act', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    should(await w.connectivity.check()).equal('offline');
    should(w.connectivity.offlineKnown()).be.true();
    should(w.saved()).eql([{ since: 1_000 + TEST_FRESH_MS + 1 }]);
    should(w.journal).eql(['warden.outage_began']);
    let done = false;
    await should(
      gated(w.connectivity, async () => {
        done = true;
      }),
    ).rejectedWith(OfflineRefusedError);
    should(done).be.false();
  });

  it('should not count two silent tests that came back to back (a recheck) as a streak', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    w.advance(SILENT_CONFIRM_MS - 1);
    should(await w.connectivity.recheck()).equal('unknown');
    should(w.saved()).eql([]);
    // Still held, not yet an outage: the second test has to be a real second one.
    should(w.connectivity.offlineKnown()).be.true();
  });

  it('should count a host that timed out beside one that was refused as silent too', async () => {
    const w = world({ anthropic: 'silent', openai: 'failed' });
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    should(await w.connectivity.check()).equal('offline');
  });

  it('should NOT call it offline when one host stays silent and the other proves nothing (unclear), however often', async () => {
    const w = world({ anthropic: 'silent', openai: 'unclear' });
    for (let round = 0; round < 4; round += 1) {
      should(await w.connectivity.check()).equal('unknown');
      should(await w.connectivity.offlineNow()).be.false();
      w.advance(TEST_FRESH_MS + 1);
    }
    should(w.saved()).eql([]);
  });

  it('should start the count again after a test that was not silent: one slow provider is never an outage', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    should(await w.connectivity.check()).equal('online');
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'silent';
    should(await w.connectivity.check()).equal('unknown');
    should(w.saved()).eql([]);
    // This silent test is the first of a new count, so the act is held again; the count did not carry over.
    should(w.connectivity.offlineKnown()).be.true();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.openai = 'answered';
    should(await w.connectivity.check()).equal('online');
  });

  it('should end the outage at the first reply, as a refused network does', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    await w.connectivity.check();
    w.advance(TEST_FRESH_MS + 1);
    w.answers.anthropic = 'answered';
    should(await w.connectivity.retest()).equal('online');
    should(w.connectivity.inOutage()).be.false();
    should(w.saved()).eql([{ since: 1_000 + TEST_FRESH_MS + 1, until: 1_000 + 2 * (TEST_FRESH_MS + 1) }]);
  });

  it('should let a first silent test lapse: another an hour later, with no test between, is a new first and no outage', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    w.advance(3_600_000);
    should(await w.connectivity.check()).equal('unknown');
    should(w.saved()).eql([]);
    w.advance(TEST_FRESH_MS + 1);
    should(await w.connectivity.check()).equal('offline');
  });

  it('should keep the count alive while silent tests keep coming inside the lapse, and stay offline as they go on', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    for (let round = 0; round < 12; round += 1) {
      w.advance(SILENT_LAPSE_MS / 6);
      should(await w.connectivity.check()).equal('offline');
    }
    should(w.saved().length).equal(1);
  });

  it('should forget the count when the feature is retired', async () => {
    const w = world({ anthropic: 'silent', openai: 'silent' });
    await w.connectivity.check();
    w.connectivity.retire();
    w.advance(TEST_FRESH_MS + 1);
    should(await w.connectivity.check()).equal('unknown');
  });
});
