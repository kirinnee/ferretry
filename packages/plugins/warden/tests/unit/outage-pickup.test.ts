import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import {
  OutagePickup,
  cutTurn,
  pickupOwnsTurn,
  type PickupReading,
  type PickupPorts,
} from '../../daemon/lib/outage-pickup.ts';

const SINCE = 1_000_000;
const UNTIL = SINCE + 600_000;
const outage: Outage = { since: SINCE, until: UNTIL };
const ready = (id = 'f1'): PickupReading => ({
  id,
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
  let rows: readonly Outage[] = [outage];
  let now = UNTIL;
  let armed = true;
  let offline = false;
  let enabled = true;
  let failMark = false;
  const reads = new Map<string, PickupReading | undefined>([['f1', ready()]]);
  const sends = new Set<string>();
  const calls: string[] = [];
  const ports: PickupPorts = {
    outages: {
      read: async () => rows,
      update: async change => {
        if (failMark) throw new Error('restart after send');
        rows = change(rows);
        return rows;
      },
    },
    fleet: async () => [...reads.keys()],
    read: async id => reads.get(id),
    settings: async () => ({ enabled, waveSize: 3, waveGapMs: 10_000 }),
    deliver: async (id, sendId) => {
      calls.push(id);
      sends.add(sendId);
    },
    offlineNow: async () => offline,
    armed: () => armed,
    nowMs: () => now,
  };
  return {
    ports,
    reads,
    sends,
    calls,
    run: () => new OutagePickup(ports),
    rows: () => rows,
    setRows: (next: readonly Outage[]) => {
      rows = next;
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
    failMark: (value = true) => {
      failMark = value;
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
    it(`should refuse ${why} without a word or ledger mark`, async () => {
      const w = world();
      w.reads.set('f1', { ...ready(), ...patch });
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
      should(w.rows()).eql([outage]);
    });
  }
  it('should require a readable ferret and closed outage, including the 60 s boundary', () => {
    should(cutTurn(outage, undefined)).be.false();
    should(cutTurn({ since: SINCE }, ready())).be.false();
    should(cutTurn(outage, { ...ready(), endedAt: SINCE - 60_000 })).be.true();
    should(cutTurn(outage, { ...ready(), endedAt: UNTIL })).be.true();
  });
});

describe('bounded pick-up waves', () => {
  it('should send one continue per outage through stable ids, then write atomic marks', async () => {
    const w = world();
    should(await w.run().batch()).equal(1);
    should([...w.sends]).eql([`outage-${SINCE}-f1`]);
    should(w.rows()).eql([{ ...outage, pickedUp: ['f1'], pickupAt: UNTIL }]);
    should(await w.run().batch()).equal(0);
    should(w.calls).eql(['f1']);
  });
  it('should preserve earlier outage history while atomically marking this outage', async () => {
    const w = world();
    const older = { since: SINCE - 1_000, until: SINCE - 900, pickedUp: ['f1'] };
    w.setRows([older, outage]);
    should(await w.run().batch()).equal(1);
    should(w.rows()[0]).equal(older);
    should(w.rows()[1]?.pickedUp).eql(['f1']);
  });
  it('should refuse an open outage, including a newer open outage after an older close', async () => {
    const w = world();
    for (const rows of [[], [{ since: SINCE }], [outage, { since: UNTIL + 1 }]]) {
      w.setRows(rows);
      should(await w.run().batch()).equal(0);
    }
    should(w.calls).eql([]);
  });
  it('should refuse nudging switched off, a disarmed feature, offline and expired windows', async () => {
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
  it('should release leads first, children in later waves of at most three, with gaps durable over restart', async () => {
    const w = world();
    w.reads.clear();
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'l1', 'l2', 'l3'])
      w.reads.set(id, { ...ready(id), ...(id.startsWith('c') ? { parent: 'l1' } : {}) });
    const pickup = w.run();
    should(await pickup.batch()).equal(3);
    should(w.calls).eql(['l1', 'l2', 'l3']);
    should(await w.run().batch()).equal(0);
    w.time(UNTIL + 10_000);
    should(await pickup.batch()).equal(3);
    w.time(UNTIL + 20_000);
    should(await pickup.batch()).equal(2);
    should(new Set(w.calls).size).equal(8);
  });
  it('should stop mid-wave on another outage and change nothing for the unsent ferrets', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    w.ports.deliver = async id => {
      w.calls.push(id);
      w.offline();
    };
    should(await w.run().batch()).equal(1);
    should(w.calls).eql(['f1']);
    should(w.rows()[0]?.pickedUp).eql(['f1']);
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
      should(w.rows()).eql([outage]);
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
  it('should recover a restart between send and mark with the same id and one mailbox message', async () => {
    const w = world();
    w.failMark();
    should(await w.run().batch()).equal(0);
    should(w.rows()).eql([outage]);
    w.failMark(false);
    should(await w.run().batch()).equal(1);
    should(w.calls).eql(['f1', 'f1']);
    should(w.sends.size).equal(1);
  });
  it('should never overlap a wave, and release its lock after an unreadable fleet', async () => {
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
    w.setRows([outage]);
    w.ports.fleet = async () => {
      throw new Error('fleet unreadable');
    };
    should(await pickup.batch()).equal(0);
    w.ports.fleet = async () => ['f1'];
    should(await pickup.batch()).equal(1);
  });
  it('should fail closed on unreadable individual ferrets, final offline checks and sends', async () => {
    for (const fail of ['read', 'offlineNow', 'deliver'] as const) {
      const w = world();
      w.ports[fail] = async () => {
        throw new Error('unreadable');
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
      should(w.rows()).eql([outage]);
    }
  });
  it('should recheck the owner switch, lifecycle and retry window during a wave', async () => {
    for (const change of ['off', 'disarm', 'expire'] as const) {
      const w = world();
      w.reads.set('f2', ready('f2'));
      w.ports.deliver = async id => {
        w.calls.push(id);
        if (change === 'off') w.enabled();
        else if (change === 'disarm') w.disarm();
        else w.time(UNTIL + 600_001);
      };
      should(await w.run().batch()).equal(1);
      should(w.calls).eql(['f1']);
    }
  });
  it('should stop before the send if disarmed or expired during the final network check', async () => {
    for (const expire of [true, false]) {
      const w = world();
      w.ports.offlineNow = async () => {
        if (expire) w.time(UNTIL + 600_001);
        else w.disarm();
        return false;
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    }
  });
  it('should not send after the ferret resumes while a connectivity probe is in flight', async () => {
    const w = world();
    w.ports.offlineNow = async () => {
      w.reads.set('f1', { ...ready(), state: 'working' });
      return false;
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
    should(w.rows()).eql([outage]);
  });
  it('should leave a refused send for a later tick while the rest of its wave goes', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    w.ports.deliver = async id => {
      if (id === 'f1') throw new Error('send refused');
      w.calls.push(id);
    };
    should(await w.run().batch()).equal(1);
    should(w.calls).eql(['f2']);
    should(w.rows()[0]?.pickedUp).eql(['f2']);
  });
});

describe('the ladder yields to this pick-up', () => {
  it('should yield while pending, and after send for that same ended turn, across restarts', () => {
    should(pickupOwnsTurn([outage], 'f1', SINCE + 100, UNTIL)).be.true();
    should(pickupOwnsTurn([outage], 'f1', SINCE + 100, UNTIL + 600_001)).be.false();
    const done = [{ ...outage, pickedUp: ['f1'] }];
    should(pickupOwnsTurn(done, 'f1', SINCE + 100, UNTIL + 900_000)).be.true();
    should(pickupOwnsTurn(done, 'f1', UNTIL + 1, UNTIL + 900_000)).be.false();
    should(pickupOwnsTurn(done, 'f2', SINCE + 100, UNTIL + 900_000)).be.false();
    should(pickupOwnsTurn(done, 'f1', undefined, UNTIL)).be.false();
    should(pickupOwnsTurn([{ since: SINCE }], 'f1', SINCE, UNTIL)).be.false();
  });
});
