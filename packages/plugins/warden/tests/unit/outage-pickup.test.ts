import { describe, it } from 'bun:test';
import should from 'should';
import {
  ADMISSION_DEADLINE_MS,
  OutagePickup,
  cutTurn,
  type PickupPorts,
  type PickupReading,
} from '../../daemon/lib/outage-pickup.ts';

const SINCE = 1_000_000;
const UNTIL = SINCE + 600_000;
const cut = { since: SINCE, until: UNTIL };
const ready = (id = 'f1'): PickupReading => ({
  id,
  launch: 'launch-1',
  mode: 'auto',
  state: 'idle',
  endedAt: SINCE + 100,
  held: false,
  question: false,
  idle: true,
  waiting: false,
  working: false,
  finished: false,
});

function world() {
  let now = UNTIL;
  let armed = true;
  let offline = false;
  let enabled = true;
  let latest: { since: number; until?: number } | undefined = cut;
  const reads = new Map<string, PickupReading | undefined>([['f1', ready()]]);
  const sends = new Set<string>();
  const calls: string[] = [];
  const sendIds: string[] = [];
  const timers: { at: number; action: () => void; live: boolean }[] = [];
  let serial = 0;
  // A real mutex, so a stalled holder shows up as a lane nobody else can take.
  let lane: Promise<unknown> = Promise.resolve();
  let laneHeld = 0;
  const ports: PickupPorts = {
    recentCut: () => latest,
    fleet: async () => [...reads.keys()],
    read: async id => reads.get(id),
    settings: async () => ({ enabled, waveSize: 3, waveGapMs: 10_000 }),
    deliver: async (reading, sendId, authority) => {
      if (!(await authority.confirm())) throw new Error('declined');
      calls.push(reading.id);
      sendIds.push(sendId);
      sends.add(sendId);
    },
    onlineNow: async () => !offline,
    accepted: async (_id, sendId) => sends.has(sendId),
    sendId: () => `send-${++serial}`,
    exclusive: async work => {
      const turn = lane.then(async () => {
        laneHeld += 1;
        try {
          return await work(() => true);
        } finally {
          laneHeld -= 1;
        }
      });
      lane = turn.catch(() => {});
      return await turn;
    },
    after: (ms, action) => {
      const timer = { at: now + ms, action, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    armed: () => armed,
    nowMs: () => now,
  };
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  };
  return {
    ports,
    reads,
    sends,
    calls,
    sendIds,
    run: () => new OutagePickup(ports),
    cut: (next: typeof latest) => {
      latest = next;
    },
    time: (ms: number) => {
      now = ms;
    },
    offline: (value = true) => {
      offline = value;
    },
    enabled: (value = false) => {
      enabled = value;
    },
    disarm: () => {
      armed = false;
    },
    laneHeld: () => laneHeld,
    settle,
    /** Moves the clock and fires every timer that has come due. */
    advance: async (ms: number) => {
      now += ms;
      for (const timer of timers) if (timer.live && timer.at <= now) timer.action();
      await settle();
    },
  };
}

describe('the outage cut only a proved idle autonomous turn', () => {
  const refusals: readonly [string, Partial<PickupReading>][] = [
    ['person holds its screen', { held: true }],
    ['owner hold is unknown', { held: undefined }],
    ['working again', { state: 'working' }],
    ['declared long work', { working: true }],
    ['harness still working', { idle: false }],
    ['harness unreadable', { idle: undefined }],
    ['waiting on a person', { waiting: true }],
    ['waiting on a question', { question: true }],
    ['questions unreadable', { question: undefined }],
    ['interactive', { mode: 'interactive' }],
    ['mode unreadable', { mode: undefined }],
    ['owner stopped it', { state: 'stopped' }],
    ['finished', { finished: true }],
    ['end unreadable', { endedAt: undefined }],
    ['end invalid', { endedAt: NaN }],
    ['end too old', { endedAt: SINCE - 60_001 }],
    ['new turn after restore', { endedAt: UNTIL + 1 }],
  ];
  for (const [why, patch] of refusals) {
    it(`should refuse ${why} without a word`, async () => {
      const w = world();
      w.reads.set('f1', { ...ready(), ...patch });
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    });
  }
  it('should require a readable ferret, including the 60 s boundary', () => {
    should(cutTurn(cut, undefined)).be.false();
    should(cutTurn(cut, { ...ready(), endedAt: SINCE - 60_000 })).be.true();
    should(cutTurn(cut, { ...ready(), endedAt: UNTIL })).be.true();
  });
});

describe('bounded pick-up waves', () => {
  it('should send one continue per launch and ended turn through a stable id, then never again', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    should(w.sendIds).eql(['send-1']);
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
  });
  it('should send nothing with no cut at all, as after a daemon restart, or while the internet is down', async () => {
    const w = world();
    for (const none of [undefined, { since: UNTIL + 1 }, { since: SINCE }]) {
      w.cut(none);
      should(await w.run().batch()).equal(0);
    }
    should(w.calls).eql([]);
  });
  it('should refuse nudging switched off, offline, a disarmed feature and expired windows', async () => {
    const w = world();
    w.enabled();
    should(await w.run().batch()).equal(0);
    w.enabled(true);
    w.offline();
    should(await w.run().batch()).equal(0);
    w.offline(false);
    w.time(UNTIL + 600_001);
    should(await w.run().batch()).equal(0);
    w.time(UNTIL - 1);
    should(await w.run().batch()).equal(0);
    w.time(UNTIL);
    w.disarm();
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('should retry a held ferret only inside the window', async () => {
    const w = world();
    w.reads.set('f1', { ...ready(), held: true });
    const pickup = w.run();
    should(await pickup.batch()).equal(0);
    w.reads.set('f1', ready());
    w.time(UNTIL + 600_000);
    should(await pickup.batch()).equal(1);
  });
  it('should release leads first, children in later waves of at most three, one gap apart', async () => {
    const w = world();
    w.reads.clear();
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'l1', 'l2', 'l3'])
      w.reads.set(id, { ...ready(id), ...(id.startsWith('c') ? { parent: 'l1' } : {}) });
    const pickup = w.run();
    should(await pickup.batch()).equal(3);
    should(w.calls).eql(['l1', 'l2', 'l3']);
    should(await pickup.batch()).equal(0);
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(3);
    w.time(UNTIL + 20_000);
    should(await pickup.batch()).equal(2);
    should(new Set(w.calls).size).equal(8);
  });
  it('should stop mid-wave on another outage and send nothing more', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    w.ports.deliver = async reading => {
      w.calls.push(reading.id);
      w.offline();
    };
    should(await w.run().batch()).equal(1);
    should(w.calls).eql(['f1']);
  });
  it('should re-read immediately before every send and refuse a newly held, working, waiting, interactive or stopped ferret', async () => {
    for (const patch of [
      { held: true },
      { state: 'working' },
      { waiting: true },
      { mode: 'interactive' },
      { state: 'stopped' },
    ]) {
      const w = world();
      let n = 0;
      w.ports.read = async () => (++n === 1 ? ready() : { ...ready(), ...patch });
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    }
  });
  it('should refuse a final ferret read that becomes unreadable after planning', async () => {
    const w = world();
    let reads = 0;
    w.ports.read = async () => {
      if (++reads > 1) throw new Error('ferret no longer readable');
      return ready();
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('should never overlap a wave, and release after an unreadable fleet', async () => {
    const w = world();
    let release!: (ids: readonly string[]) => void;
    w.ports.fleet = async () =>
      await new Promise(resolve => {
        release = resolve;
      });
    const pickup = w.run();
    const first = pickup.batch();
    while (release === undefined) await Promise.resolve();
    should(await pickup.batch()).equal(0);
    release(['f1']);
    should(await first).equal(1);
    w.cut({ since: SINCE + 1, until: UNTIL + 1 });
    w.ports.fleet = async () => {
      throw new Error('fleet unreadable');
    };
    should(await pickup.batch()).equal(0);
  });
  it('should fail closed on unreadable individual ferrets, final offline checks and sends', async () => {
    for (const fail of ['read', 'onlineNow', 'deliver'] as const) {
      const w = world();
      w.ports[fail] = async () => {
        throw new Error('unreadable');
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    }
  });
  it('should recheck the owner switch, lifecycle and retry window during a wave', async () => {
    for (const change of ['off', 'disarm', 'expire'] as const) {
      const w = world();
      w.reads.set('f2', ready('f2'));
      w.ports.deliver = async reading => {
        w.calls.push(reading.id);
        if (change === 'off') w.enabled();
        else if (change === 'disarm') w.disarm();
        else w.time(UNTIL + 600_001);
      };
      should(await w.run().batch()).equal(change === 'disarm' ? 0 : 1);
      should(w.calls).eql(['f1']);
    }
  });
  it('should stop before the send if disarmed or expired during the final network check', async () => {
    for (const expire of [true, false]) {
      const w = world();
      w.ports.onlineNow = async () => {
        if (expire) w.time(UNTIL + 600_001);
        else w.disarm();
        return true;
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    }
  });
  it('should not send after the ferret resumes while a connectivity probe is in flight', async () => {
    const w = world();
    w.ports.onlineNow = async () => {
      w.reads.set('f1', { ...ready(), state: 'working' });
      return true;
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('should honor nudging switched off while its final screen check is in flight', async () => {
    const w = world();
    let reads = 0;
    w.ports.read = async () => {
      if (++reads === 2) w.enabled();
      return ready();
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('should leave a refused send for a later tick while the rest of its wave goes', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    w.ports.deliver = async reading => {
      if (reading.id === 'f1') throw new Error('send refused');
      w.calls.push(reading.id);
    };
    should(await w.run().batch()).equal(1);
    should(w.calls).eql(['f2']);
  });
});

describe('identities, stable ids and receipts live in memory', () => {
  it('reconciles an uncertain send by its stable id: no second send, not even under a new id', async () => {
    const w = world();
    w.ports.deliver = async (reading, sendId) => {
      w.sends.add(sendId); // Mailbox took it, then the answer was lost
      w.calls.push(reading.id);
      throw new Error('answer lost');
    };
    const pickup = w.run();
    should(await pickup.batch()).equal(0);
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
    should([...w.sends]).eql(['send-1']);
  });
  it('retries a refused send under the same id, rotating through every refused wave', async () => {
    const w = world();
    for (const id of ['f2', 'f3', 'f4']) w.reads.set(id, ready(id));
    const ids = new Map<string, string>();
    w.ports.deliver = async (r, sendId) => {
      const previous = ids.get(r.id);
      if (previous !== undefined) should(sendId).equal(previous);
      ids.set(r.id, sendId);
      w.calls.push(r.id);
      if (r.id !== 'f4') throw new Error('refused');
    };
    const pickup = w.run();
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1', 'f2', 'f3']);
    should(await pickup.batch()).equal(0);
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(1);
    should(w.calls).eql(['f1', 'f2', 'f3', 'f4']);
    w.time(UNTIL + 20_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1', 'f2', 'f3', 'f4', 'f1', 'f2', 'f3']);
  });
  it('knows a ferret across overlapping cuts of one run: once per cut, and a newer cut owes it again', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    // A second cut that overlaps the first one's window; the same ended turn also lies in the first cut.
    w.cut({ since: SINCE + 200, until: UNTIL + 1 });
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
    // A turn that ended inside the SECOND cut only is owed by that cut: one more continue, once.
    w.cut({ since: UNTIL + 20_000, until: UNTIL + 40_000 });
    w.reads.set('f1', { ...ready(), endedAt: UNTIL + 30_000 });
    w.time(UNTIL + 50_000);
    should(await pickup.batch()).equal(1);
    w.time(UNTIL + 70_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1', 'f1']);
  });
  it('never sends the same ended turn twice across overlapping cuts of one run', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    w.cut({ since: SINCE + 200, until: UNTIL + 1 });
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
  });
  it('r4: a backward clock step keeps the cut and its records, so the same ended turn is never sent twice', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    // The wall clock steps back before the cut closed: nothing is sent, and nothing is forgotten.
    w.time(UNTIL - 5_000);
    should(await pickup.batch()).equal(0);
    // It passes the close again, well past the wave gap: the same ended turn is not sent a second time.
    w.time(UNTIL + 30_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
    should(w.sendIds).eql(['send-1']);
  });
  it("r4b d: one ended turn owed by TWO cuts is sent once, even after the first cut's window is over", async () => {
    const w = world();
    // The turn ended just before cut 1 closed; the continue is queued, so the same ended turn is still shown.
    w.reads.set('f1', { ...ready(), endedAt: UNTIL - 10_000 });
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    // The link drops again within the 60 s margin: cut 2 covers the same ended turn.
    w.cut({ since: UNTIL + 30_000, until: UNTIL + 50_000 });
    w.time(UNTIL + 60_000);
    should(await pickup.batch()).equal(0);
    // Cut 1's window is over, cut 2's is still open: the same turn is still not sent a second time.
    w.time(UNTIL + 640_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
    should(w.sendIds).eql(['send-1']);
  });
  it('r4b a: a cut dropped after its window is never taken again when the clock goes back into it', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    w.time(UNTIL + 600_001);
    should(await pickup.batch()).equal(0);
    // The clock steps back: the verdict still reports the same cut, and the same ended turn is still shown.
    w.time(UNTIL + 30_000);
    should(await pickup.batch()).equal(0);
    w.time(UNTIL + 60_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
  });
  it('r4b b: at most one continue per ferret and launch per cut, whatever turn it now shows', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    // Its continued turn ended too, still inside the cut's span (the clock stepped back): a different ended turn.
    w.reads.set('f1', { ...ready(), endedAt: SINCE + 200 });
    w.time(UNTIL + 20_000);
    should(await pickup.batch()).equal(0);
    // A new launch is a different ferret process and is owed its own.
    w.reads.set('f1', { ...ready(), launch: 'launch-2' });
    w.time(UNTIL + 40_000);
    should(await pickup.batch()).equal(1);
    should(w.calls).eql(['f1', 'f1']);
  });
  it('r4b c: taking a newer cut forgets an older one whose close now lies in the future', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    // The clock steps far back and a newer outage is taken there; the older cut's close is now in the future.
    const early = SINCE - 3_600_000;
    w.cut({ since: early - 20_000, until: early - 10_000 });
    w.time(early);
    should(await pickup.batch()).equal(0);
    // The clock reaches the old cut again: an ordinary turn that ended inside its span gets nothing.
    w.reads.set('f2', ready('f2'));
    w.cut({ since: early - 20_000, until: early - 10_000 });
    w.time(UNTIL + 30_000);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql(['f1']);
  });
  it('drops an identity once no cut it could match is still in its window', async () => {
    const w = world();
    const pickup = w.run();
    should(await pickup.batch()).equal(1);
    w.time(UNTIL + 600_001);
    should(await pickup.batch()).equal(0);
    // A new cut over the same ended turn: nothing was remembered, so it is owed again, with a fresh id.
    w.cut({ since: SINCE + 700_000, until: SINCE + 700_100 });
    w.reads.set('f1', { ...ready(), endedAt: SINCE + 700_050 });
    w.time(SINCE + 700_100);
    should(await pickup.batch()).equal(1);
    should(w.sendIds).eql(['send-1', 'send-2']);
  });
  it('retire forgets every identity and fences a send in flight', async () => {
    const w = world();
    const pickup = w.run();
    w.ports.deliver = async () => pickup.retire();
    should(await pickup.batch()).equal(0);
    w.cut(undefined);
    should(await pickup.batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('leaves an unreadable pending receipt alone and still releases a healthy later candidate', async () => {
    const w = world();
    for (const id of ['f2', 'f3', 'f4']) w.reads.set(id, ready(id));
    w.ports.deliver = async () => {
      throw new Error('refused');
    };
    const pickup = w.run();
    await pickup.batch();
    w.time(UNTIL + 10_000);
    w.ports.accepted = async () => {
      throw new Error('receipt read timed out');
    };
    w.ports.deliver = async r => {
      w.calls.push(r.id);
    };
    should(await pickup.batch()).equal(1);
    should(w.calls).eql(['f4']);
  });
  it('advances a full wave of final idle refusals, keeping the gap and lead order', async () => {
    const w = world();
    w.reads.clear();
    for (const id of ['c1', 'c2', 'c3', 'lead1', 'lead2', 'lead3', 'later'])
      w.reads.set(id, { ...ready(id), ...(id.startsWith('c') ? { parent: `lead${id.slice(1)}` } : {}) });
    const seen = new Map<string, number>();
    w.ports.fleet = async () => {
      seen.clear();
      return [...w.reads.keys()];
    };
    const examined: string[] = [];
    w.ports.read = async id => {
      const count = (seen.get(id) ?? 0) + 1;
      seen.set(id, count);
      if (count === 2) examined.push(id);
      return id !== 'later' && count % 2 === 0 ? { ...w.reads.get(id)!, idle: false } : w.reads.get(id);
    };
    const pickup = w.run();
    should(await pickup.batch()).equal(0);
    should(examined).eql(['lead1', 'lead2', 'lead3']);
    should(await pickup.batch()).equal(0);
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(0);
    should(examined).eql(['lead1', 'lead2', 'lead3', 'c1', 'c2', 'c3']);
    w.time(UNTIL + 20_000);
    should(await pickup.batch()).equal(1);
    should(w.calls).eql(['later']);
  });
  it('rechecks the shared gate after waiting for the sweep lane, and stops the wave when offline', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    let probes = 0;
    w.ports.onlineNow = async () => ++probes === 1;
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
    should(probes).equal(2);
  });
  it('stops the wave when the internet goes down during the final confirmation', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    let probes = 0;
    w.ports.onlineNow = async () => ++probes !== 3;
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
    should(probes).equal(3);
  });
  it('refuses a sweep lane lease that already expired, or expires during its final reads', async () => {
    const w = world();
    w.ports.exclusive = async work => await work(() => false);
    should(await w.run().batch()).equal(0);
    const v = world();
    let active = true;
    v.ports.exclusive = async work => await work(() => active);
    const read = v.ports.read;
    let reads = 0;
    v.ports.read = async id => {
      if (++reads === 2) active = false;
      return await read(id);
    };
    should(await v.run().batch()).equal(0);
    should(w.calls).eql([]);
    should(v.calls).eql([]);
  });
  it('treats an unreadable memory verdict as no admission', async () => {
    const w = world();
    w.ports.recentCut = () => {
      throw new Error('verdict unavailable');
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
});

describe('flapping outages with a clock step never cause a second continue', () => {
  const B = 100_000_000;
  const turn = (id: string, endedSeconds: number) => ({ ...ready(id), endedAt: B + endedSeconds * 1000 });
  const closed = (from: number, to: number) => ({ since: B + from * 1000, until: B + to * 1000 });
  const world2 = () => {
    const w = world();
    w.reads.clear();
    return {
      w,
      pickup: w.run(),
      at: async (pickup: OutagePickup, seconds: number) => {
        w.time(B + seconds * 1000);
        return await pickup.batch();
      },
    };
  };
  it('P1: a ferret owed by two closed cuts, reached later, is not sent again when the clock steps back a few seconds', async () => {
    const { w, pickup, at } = world2();
    w.cut(closed(0, 600));
    for (const id of ['f1', 'f2', 'f3']) w.reads.set(id, turn(id, 100));
    w.reads.set('f4', turn('f4', 598));
    await at(pickup, 600);
    for (const id of ['f1', 'f2', 'f3']) w.reads.delete(id);
    w.cut(closed(605, 630));
    await at(pickup, 630);
    // The continued turn ran 5 s and the clock stepped back 6 s: it "ended" inside the second cut.
    w.reads.set('f4', turn('f4', 629));
    await at(pickup, 660);
    should(w.calls.filter(id => id === 'f4')).eql(['f4']);
  });
  it('P2: a ferret sent under the newer cut is not sent again when a step back puts its turn inside the older one', async () => {
    const { w, pickup, at } = world2();
    w.cut(closed(0, 600));
    await at(pickup, 600);
    w.cut(closed(605, 630));
    w.reads.set('f', turn('f', 603));
    await at(pickup, 630);
    w.reads.set('f', turn('f', 599));
    await at(pickup, 660);
    should(w.calls).eql(['f']);
  });
  it('P3: the record survives a newer cut taken after a step back, so a third flap cannot owe the same turn again', async () => {
    const { w, pickup, at } = world2();
    w.cut(closed(0, 600));
    w.reads.set('f', turn('f', 598));
    await at(pickup, 600);
    w.cut(closed(575, 595));
    await at(pickup, 595);
    w.cut(closed(640, 660));
    await at(pickup, 660);
    should(w.calls).eql(['f']);
  });
  it('P4: a jump ahead past the window, corrected, then a new flap covering the same ended turn, sends nothing more', async () => {
    const { w, pickup, at } = world2();
    w.cut(closed(0, 600));
    w.reads.set('f', turn('f', 598));
    await at(pickup, 600);
    await at(pickup, 1300);
    w.cut(closed(640, 660));
    await at(pickup, 660);
    should(w.calls).eql(['f']);
  });
  it('P5: an outage that opens and closes while the send waits for the lane owes the ferret nothing more', async () => {
    const { w, pickup, at } = world2();
    w.cut(closed(0, 600));
    w.reads.set('f', turn('f', 598));
    const lane = w.ports.exclusive;
    w.ports.exclusive = async work => {
      w.cut(closed(605, 641));
      return await lane(work);
    };
    await at(pickup, 600);
    w.ports.exclusive = lane;
    // The clock is corrected backward, so the continued turn "ended" inside the outage that was over before the send.
    w.reads.set('f', turn('f', 615));
    await at(pickup, 670);
    should(w.calls).eql(['f']);
  });
  it('P6: an outage that opens while the send waits for the lane holds it, and its close sends it once', async () => {
    const { w, pickup, at } = world2();
    w.cut(closed(0, 600));
    w.reads.set('f', turn('f', 598));
    const lane = w.ports.exclusive;
    w.ports.exclusive = async work => {
      w.cut({ since: B + 605_000 });
      return await lane(work);
    };
    should(await at(pickup, 600)).equal(0);
    should(w.calls).eql([]);
    w.ports.exclusive = lane;
    w.cut(closed(605, 641));
    should(await at(pickup, 641)).equal(1);
    should(await at(pickup, 670)).equal(0);
    should(w.calls).eql(['f']);
  });
});

describe('one overall admission deadline', () => {
  it('releases the lane at expiry, still sends to the next ferret, and a late completion can never send', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    let release!: () => void;
    const stall = new Promise<void>(resolve => {
      release = resolve;
    });
    let lateConfirm: boolean | undefined;
    const deliver = w.ports.deliver;
    w.ports.deliver = async (reading, sendId, authority) => {
      if (reading.id !== 'f1') return await deliver(reading, sendId, authority);
      await stall; // a stalled read inside the ladder, holding the lane
      lateConfirm = await authority.confirm();
      if (lateConfirm && authority.open()) w.calls.push('LATE f1');
    };
    const batch = w.run().batch();
    await w.settle();
    should(w.laneHeld()).equal(1);
    await w.advance(ADMISSION_DEADLINE_MS);
    should(await batch).equal(1);
    should(w.laneHeld()).equal(0);
    should(w.calls).eql(['f2']);
    release();
    await w.settle();
    should(lateConfirm).equal(false);
    should(w.calls).eql(['f2']);
  });
  it('lets a stalled wait for the lane lapse too, and never sends when it finally runs', async () => {
    const w = world();
    let free!: () => void;
    const busy = new Promise<void>(resolve => {
      free = resolve;
    });
    const exclusive = w.ports.exclusive;
    let held = true;
    w.ports.exclusive = async work => {
      if (held) await busy;
      return await exclusive(work);
    };
    const batch = w.run().batch();
    await w.settle();
    await w.advance(ADMISSION_DEADLINE_MS);
    should(await batch).equal(0);
    held = false;
    free();
    await w.settle();
    should(w.calls).eql([]);
  });
  it('stops cleanly when the lane work throws', async () => {
    const w = world();
    w.ports.exclusive = async () => {
      throw new Error('lane broke');
    };
    should(await w.run().batch()).equal(0);
  });
});
