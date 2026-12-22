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
  let rows: readonly Outage[] = [outage];
  let now = UNTIL;
  let armed = true;
  let offline = false;
  let enabled = true;
  let failMark = false;
  const reads = new Map<string, PickupReading | undefined>([['f1', ready()]]);
  const sends = new Set<string>();
  const calls: string[] = [];
  let serial = 0;
  const ports: PickupPorts = {
    recentCut: () => undefined,
    outages: {
      read: async () => rows,
      update: async change => {
        const next = change(rows);
        if (failMark && next.some(row => row.pickedUp !== undefined)) throw new Error('restart after send');
        rows = next;
        return rows;
      },
    },
    fleet: async () => [...reads.keys()],
    read: async id => reads.get(id),
    settings: async () => ({ enabled, waveSize: 3, waveGapMs: 10_000 }),
    deliver: async (reading, sendId, confirm) => {
      if (!(await confirm())) throw new Error('declined');
      calls.push(reading.id);
      sends.add(sendId);
    },
    onlineNow: async () => !offline,
    accepted: async (_id, sendId) => sends.has(sendId),
    sendId: () => `send-${++serial}`,
    exclusive: async work => await work(() => true),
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
      should(w.rows()[0]?.pickedUp).be.undefined();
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
  it('should send one continue per launch and ended turn through stable ids, then write atomic marks', async () => {
    const w = world();
    should(await w.run().batch()).equal(1);
    should([...w.sends]).eql(['send-1']);
    should(w.rows()[0]).containEql({ ...outage, pickedUp: ['f1'], pickupAt: UNTIL, waveAt: UNTIL });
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
    w.ports.deliver = async reading => {
      const id = reading.id;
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
      should(w.rows()[0]?.pickedUp).be.undefined();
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
    should(w.rows()[0]?.pickedUp).be.undefined();
    w.failMark(false);
    w.time(UNTIL + 10_000);
    should(await w.run().batch()).equal(0);
    should(w.calls).eql(['f1']);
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
    for (const fail of ['read', 'onlineNow', 'deliver'] as const) {
      const w = world();
      w.ports[fail] = async () => {
        throw new Error('unreadable');
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
      should(w.rows()[0]?.pickedUp).be.undefined();
    }
  });
  it('should recheck the owner switch, lifecycle and retry window during a wave', async () => {
    for (const change of ['off', 'disarm', 'expire'] as const) {
      const w = world();
      w.reads.set('f2', ready('f2'));
      w.ports.deliver = async reading => {
        const id = reading.id;
        w.calls.push(id);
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
    should(w.rows()[0]?.pickedUp).be.undefined();
  });
  it('should leave a refused send for a later tick while the rest of its wave goes', async () => {
    const w = world();
    w.reads.set('f2', ready('f2'));
    w.ports.deliver = async reading => {
      const id = reading.id;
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

describe('durable turn identity, reservation and fair retries', () => {
  it('fences a mark when the generation retires in flight, even if a new arm reports live', async () => {
    const w = world();
    const pickup = w.run();
    w.ports.deliver = async () => pickup.retire();
    should(await pickup.batch()).equal(0);
    should(w.rows()[0]?.pickedUp).be.undefined();
    should(w.rows()[0]?.waveAt).equal(UNTIL);
  });
  it('never calls transport if a wave reservation cannot be persisted', async () => {
    const w = world();
    w.ports.outages.update = async () => {
      throw new Error('disk unavailable');
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('reconciles an accepted stable id across overlapping rows without typing or shortening the reserved gap', async () => {
    const w = world();
    w.failMark();
    await w.run().batch();
    const prior = w.rows()[0]!;
    w.setRows([prior, { since: SINCE + 200, until: UNTIL + 1 }]);
    w.failMark(false);
    w.time(UNTIL + 10_000);
    should(await w.run().batch()).equal(0);
    should(w.calls).eql(['f1']);
    should(w.rows()[0]?.pickups?.[0]?.accepted).equal(true);
    should(pickupOwnsTurn(w.rows(), 'f1', SINCE + 100, UNTIL + 900_000, 'launch-1')).be.true();
    should(pickupOwnsTurn(w.rows(), 'f1', SINCE + 100, UNTIL + 900_000, 'another-launch')).be.false();
    should(pickupOwnsTurn(w.rows(), 'f1', SINCE + 101, UNTIL + 900_000, 'launch-1')).be.false();
  });
  it('advances after a refused full wave, then retries under the same ids and durable gap', async () => {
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
  it('reserves no second wave if a concurrent writer reserved the gap while planning', async () => {
    const w = world();
    w.ports.onlineNow = async () => {
      w.setRows([{ ...outage, waveAt: UNTIL }]);
      return true;
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('refuses a concurrent acceptance or new outage before reservation', async () => {
    for (const kind of ['accepted', 'outage'] as const) {
      const w = world();
      w.ports.onlineNow = async () => {
        w.setRows(
          kind === 'outage'
            ? [outage, { since: UNTIL }]
            : [
                {
                  ...outage,
                  pickups: [
                    {
                      ferret: 'f1',
                      launch: 'launch-1',
                      endedAt: SINCE + 100,
                      sendId: 'other',
                      attemptedAt: UNTIL,
                      accepted: true,
                    },
                  ],
                },
              ],
        );
        return true;
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    }
  });
  it('refuses a changed launch or turn after the fresh positive connectivity test', async () => {
    for (const patch of [{ launch: 'other' }, { endedAt: SINCE + 101 }]) {
      const w = world();
      w.ports.onlineNow = async () => {
        w.reads.set('f1', { ...ready(), ...patch });
        return true;
      };
      should(await w.run().batch()).equal(0);
      should(w.calls).eql([]);
    }
  });
  it('withholds a late delivery if the lane was held until the ferret resumed', async () => {
    const w = world();
    w.ports.exclusive = async work => {
      w.reads.set('f1', { ...ready(), state: 'working' });
      return await work(() => true);
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
  it('retries a refused parent before its refused child in separate waves', async () => {
    const w = world();
    w.reads.set('f1', { ...ready('f1'), parent: 'f2' });
    w.reads.set('f2', ready('f2'));
    w.ports.deliver = async r => {
      w.calls.push(r.id);
      throw new Error('refused');
    };
    const pickup = w.run();
    await pickup.batch();
    w.time(UNTIL + 10_000);
    await pickup.batch();
    w.time(UNTIL + 20_000);
    await pickup.batch();
    should(w.calls).eql(['f2', 'f1', 'f2']);
  });
});

it('rotates retries through every refused independent wave instead of repeatedly selecting the oldest three ids', async () => {
  const w = world();
  for (const id of ['f2', 'f3', 'f4', 'f5', 'f6']) w.reads.set(id, ready(id));
  w.ports.deliver = async r => {
    w.calls.push(r.id);
    throw new Error('refused');
  };
  const pickup = w.run();
  for (let wave = 0; wave < 4; wave += 1) {
    w.time(UNTIL + wave * 10_000);
    await pickup.batch();
  }
  should(w.calls).eql(['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6']);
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

it('cannot send after the bounded sweep lane lease expires during its final reads', async () => {
  const w = world();
  let active = true;
  let release!: (reading: PickupReading) => void;
  w.ports.exclusive = async work => {
    w.ports.read = async () =>
      await new Promise<PickupReading>(resolve => {
        release = resolve;
      });
    const pending = work(() => active);
    while (release === undefined) await Promise.resolve();
    active = false;
    release(ready());
    return await pending;
  };
  should(await w.run().batch()).equal(0);
  should(w.calls).eql([]);
});

it('refuses a sweep lane lease that already expired before the guarded work started', async () => {
  const w = world();
  w.ports.exclusive = async work => await work(() => false);
  should(await w.run().batch()).equal(0);
  should(w.calls).eql([]);
});

it('releases a merely reserved turn after the window; an accepted identity keeps owning that exact launch and turn', () => {
  const pending = { ferret: 'f1', launch: 'launch-1', endedAt: SINCE + 100, sendId: 'pickup', attemptedAt: UNTIL };
  const rows = [{ ...outage, pickups: [pending] }];
  should(pickupOwnsTurn(rows, 'f1', pending.endedAt, UNTIL, pending.launch)).be.true();
  should(pickupOwnsTurn(rows, 'f1', pending.endedAt, UNTIL + 600_001, pending.launch)).be.false();
  should(
    pickupOwnsTurn(
      [{ ...outage, pickups: [{ ...pending, accepted: true }] }],
      'f1',
      pending.endedAt,
      UNTIL + 600_001,
      pending.launch,
    ),
  ).be.true();
});

it('leaves an unreadable pending receipt alone and still releases a healthy later candidate', async () => {
  const w = world();
  for (const id of ['f2', 'f3', 'f4']) w.reads.set(id, ready(id));
  w.ports.deliver = async () => {
    throw new Error('refused');
  };
  await w.run().batch();
  w.time(UNTIL + 10_000);
  w.ports.accepted = async () => {
    throw new Error('receipt read timed out');
  };
  w.ports.deliver = async r => {
    w.calls.push(r.id);
  };
  should(await w.run().batch()).equal(1);
  should(w.calls).eql(['f4']);
});

it('r2 #3: stops on definite offline after the final idle read, before admission', async () => {
  const w = world();
  w.reads.set('f2', ready('f2'));
  let reads = 0;
  w.ports.read = async id => {
    if (id === 'f1' && ++reads === 3) w.offline();
    return w.reads.get(id);
  };
  should(await w.run().batch()).equal(0);
  should(w.calls).eql([]);
});

it('r2 #5: advances a full wave of final idle refusals, preserving the durable gap and lead order', async () => {
  const w = world();
  w.reads.clear();
  for (const id of ['c1', 'c2', 'c3', 'lead1', 'lead2', 'lead3', 'later'])
    w.reads.set(id, { ...ready(id), ...(id.startsWith('c') ? { parent: `lead${id.slice(1)}` } : {}) });
  const seen = new Map<string, number>();
  w.ports.fleet = async () => {
    seen.clear();
    return [...w.reads.keys()];
  };
  w.ports.read = async id => {
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return id !== 'later' && count % 2 === 0 ? { ...w.reads.get(id)!, idle: false } : w.reads.get(id);
  };
  const pickup = w.run();
  should(await pickup.batch()).equal(0);
  should(w.rows()[0]?.waveAt).equal(UNTIL);
  should(w.rows()[0]?.pickups?.map(p => p.ferret)).eql(['lead1', 'lead2', 'lead3']);
  should(await pickup.batch()).equal(0);
  w.time(UNTIL + 10_000);
  should(await pickup.batch()).equal(0);
  should(w.rows()[0]?.pickups?.map(p => p.ferret)).eql(['lead1', 'lead2', 'lead3', 'c1', 'c2', 'c3']);
  w.time(UNTIL + 20_000);
  should(await pickup.batch()).equal(1);
  should(w.calls).eql(['later']);
});

describe('memory verdict cut, independently durable pickup records', () => {
  it('copies a proved closed memory cut before planning, without an outage history row', async () => {
    const w = world();
    w.setRows([]);
    w.ports.recentCut = () => outage;
    should(await w.run().batch()).equal(1);
    should(w.rows()[0]).containEql({ since: SINCE, until: UNTIL, pickedUp: ['f1'] });
  });
  it('refuses an open memory cut even when an older durable pickup window remains open', async () => {
    const w = world();
    w.ports.recentCut = () => ({ since: UNTIL + 1 });
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
    should(w.rows()).eql([outage]);
  });
  it('retains the copied cut and configured gap across a restart after its first wave', async () => {
    const w = world();
    w.setRows([]);
    w.reads.set('f2', ready('f2'));
    w.ports.recentCut = () => outage;
    w.ports.settings = async () => ({ enabled: true, waveSize: 1, waveGapMs: 10_000 });
    should(await w.run().batch()).equal(1);
    w.ports.recentCut = () => undefined;
    should(await w.run().batch()).equal(0);
    w.time(UNTIL + 10_000);
    should(await w.run().batch()).equal(1);
    should(w.calls).eql(['f1', 'f2']);
  });
  for (const change of ['retire', 'expire'] as const) {
    it(`cannot commit a cut copy after ${change} while its durable write was queued`, async () => {
      const w = world();
      w.setRows([]);
      w.ports.recentCut = () => outage;
      const pickup = w.run();
      const update = w.ports.outages.update;
      w.ports.outages.update = async transform => {
        if (change === 'retire') pickup.retire();
        else w.time(UNTIL + 600_001);
        return await update(transform);
      };
      should(await pickup.batch()).equal(0);
      should(w.rows()).eql([]);
      should(w.calls).eql([]);
    });
  }
  it('preserves a concurrent copied cut and its reservation instead of overwriting it', async () => {
    for (const newer of [false, true]) {
      const w = world();
      w.setRows([]);
      w.ports.recentCut = () => outage;
      const concurrent = { since: newer ? UNTIL : SINCE, until: UNTIL, waveAt: UNTIL, pickups: [] };
      const update = w.ports.outages.update;
      w.ports.outages.update = async transform => {
        w.setRows([concurrent]);
        return await update(transform);
      };
      should(await w.run().batch()).equal(0);
      should(w.rows()).eql([concurrent]);
      should(w.calls).eql([]);
    }
  });
  it('treats an unreadable memory verdict as no admission, even with a remembered cut', async () => {
    const w = world();
    w.ports.recentCut = () => {
      throw new Error('verdict unavailable');
    };
    should(await w.run().batch()).equal(0);
    should(w.calls).eql([]);
  });
});
