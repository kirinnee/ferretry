import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import type { OutageStore } from '../../daemon/lib/connectivity.ts';
import { PICKUP_BATCH, PICKUP_WINDOW_MS, type PickupCandidate } from '../../daemon/lib/outage.ts';
import { OutagePickup, type PickupDelivery } from '../../daemon/lib/outage-pickup.ts';

const SINCE = 10_000;
const cut = (id: string): PickupCandidate => ({
  id,
  autonomous: true,
  ended: false,
  relaunched: false,
  lastProgressMs: SINCE - 1,
});

function world(ids: readonly string[], deliveries: Record<string, PickupDelivery | 'throw'> = {}) {
  let saved: readonly Outage[] = [{ since: SINCE, until: SINCE + 5_000, pickedUp: [] }];
  let now = SINCE + 6_000;
  let armed = true;
  const sent: string[] = [];
  const journal: string[] = [];
  const fail = { write: false, read: false };
  const outages: OutageStore = {
    read: async () => {
      if (fail.read) throw new Error('unreadable');
      return saved;
    },
    update: async change => {
      if (fail.write) throw new Error('unwritable');
      saved = change(saved);
      return saved;
    },
  };
  const pickup = new OutagePickup({
    outages,
    candidates: async () => ids.map(cut),
    deliver: async (ferret, sendId) => {
      const answer = deliveries[ferret] ?? 'sent';
      if (answer === 'throw') throw new Error('refused');
      if (answer === 'sent') sent.push(`${ferret}:${sendId}`);
      return answer;
    },
    armed: () => armed,
    nowMs: () => now,
    journal: type => void journal.push(type),
  });
  return {
    pickup,
    sent,
    journal,
    fail,
    saved: () => saved,
    set: (change: { now?: number; armed?: boolean; outages?: readonly Outage[] }) => {
      if (change.now !== undefined) now = change.now;
      if (change.armed !== undefined) armed = change.armed;
      if (change.outages !== undefined) saved = change.outages;
    },
  };
}

describe('the pick-up after an outage', () => {
  it('should send each cut ferret ONE word under a stable send id, and mark it after', async () => {
    const w = world(['f1', 'f2']);
    should(await w.pickup.batch()).equal(2);
    should(w.sent).eql([`f1:outage-${SINCE}-f1`, `f2:outage-${SINCE}-f2`]);
    should(w.saved()[0]?.pickedUp).eql(['f1', 'f2']);
    should(await w.pickup.batch()).equal(0);
    should(w.sent).have.length(2);
  });

  it('should settle a few at a time', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const w = world(ids);
    should(await w.pickup.batch()).equal(PICKUP_BATCH);
    should(await w.pickup.batch()).equal(2);
    should(w.sent).have.length(5);
  });

  it('should try a ferret that could not be told yet again on the next tick, and the others go on', async () => {
    const w = world(['held', 'free'], { held: 'later' });
    should(await w.pickup.batch()).equal(1);
    should(w.sent).eql([`free:outage-${SINCE}-free`]);
    should(w.saved()[0]?.pickedUp).eql(['free']);
    should(w.journal).eql(['warden.pickup_later']);
  });

  it('should settle a ferret that is no longer owed, without sending', async () => {
    const w = world(['gone'], { gone: 'not-owed' });
    should(await w.pickup.batch()).equal(1);
    should(w.sent).eql([]);
    should(w.saved()[0]?.pickedUp).eql(['gone']);
  });

  it('should keep retrying until the window after the outage ended has passed, then stop', async () => {
    const w = world(['held'], { held: 'later' });
    should(await w.pickup.batch()).equal(0);
    w.set({ now: SINCE + 5_000 + PICKUP_WINDOW_MS });
    should(await w.pickup.batch()).equal(0);
    should(w.journal).eql(['warden.pickup_later', 'warden.pickup_later']);
    w.set({ now: SINCE + 5_000 + PICKUP_WINDOW_MS + 1 });
    should(await w.pickup.batch()).equal(0);
    should(w.journal).have.length(2);
  });

  it('should do nothing for an open outage, or before any', async () => {
    const w = world(['f1']);
    w.set({ outages: [{ since: SINCE, pickedUp: [] }] });
    should(await w.pickup.batch()).equal(0);
    w.set({ outages: [] });
    should(await w.pickup.batch()).equal(0);
    should(w.sent).eql([]);
  });

  it('should send nothing once the feature is disarmed, before or between ferrets', async () => {
    const w = world(['f1']);
    w.set({ armed: false });
    should(await w.pickup.batch()).equal(0);
    should(w.sent).eql([]);
    const between = world(['f1', 'f2']);
    const first = between.pickup.batch();
    between.set({ armed: false });
    await first;
    should(between.sent.length).be.lessThan(2);
  });

  it('should send nothing when disarmed while the candidates were being read', async () => {
    let armed = true;
    const sent: string[] = [];
    const pickup = new OutagePickup({
      outages: {
        read: async () => [{ since: SINCE, until: SINCE + 1, pickedUp: [] }],
        update: async change => change([]),
      },
      candidates: async () => {
        armed = false;
        return [cut('f1')];
      },
      deliver: async ferret => {
        sent.push(ferret);
        return 'sent';
      },
      armed: () => armed,
      nowMs: () => SINCE + 2,
      journal: () => undefined,
    });
    should(await pickup.batch()).equal(0);
    should(sent).eql([]);
  });

  it('should send the SAME id again when the mark did not land, never a second message', async () => {
    const w = world(['f1']);
    w.fail.write = true;
    should(await w.pickup.batch()).equal(0);
    w.fail.write = false;
    should(await w.pickup.batch()).equal(1);
    should(w.sent).eql([`f1:outage-${SINCE}-f1`, `f1:outage-${SINCE}-f1`]);
    should(w.journal).eql(['warden.pickup_unreadable']);
  });

  it('should say so and send nothing when the ledger cannot be read', async () => {
    const w = world(['f1']);
    w.fail.read = true;
    should(await w.pickup.batch()).equal(0);
    should(w.journal).eql(['warden.pickup_unreadable']);
  });

  it('should not run two batches at once', async () => {
    const w = world(['f1']);
    const [a, b] = await Promise.all([w.pickup.batch(), w.pickup.batch()]);
    should(a + b).equal(1);
  });
});
