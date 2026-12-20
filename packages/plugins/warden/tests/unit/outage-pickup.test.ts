import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import type { OutageStore } from '../../daemon/lib/connectivity.ts';
import { PICKUP_BATCH, type PickupCandidate } from '../../daemon/lib/outage.ts';
import { OutagePickup, PICKUP_WINDOW_MS, PICKUP_WORD } from '../../daemon/lib/outage-pickup.ts';

const SINCE = 10_000;
const cut = (id: string, lead = false): PickupCandidate => ({
  id,
  lead,
  autonomous: true,
  alive: true,
  lastProgressMs: SINCE - 1,
  disorderly: true,
});

function world(candidates: readonly PickupCandidate[], holds: Record<string, string> = {}) {
  let saved: readonly Outage[] = [{ since: SINCE, until: SINCE + 5_000, pickedUp: [] }];
  let now = SINCE + 6_000;
  const sent: string[] = [];
  const journal: string[] = [];
  const fail = { write: false, read: false, nudge: false };
  const outages: OutageStore = {
    read: async () => {
      if (fail.read) throw new Error('unreadable');
      return saved;
    },
    write: async next => {
      if (fail.write) throw new Error('unwritable');
      saved = next;
    },
  };
  const pickup = new OutagePickup({
    outages,
    candidates: async () => candidates,
    held: async id => holds[id],
    nudge: async (id, message) => {
      if (fail.nudge) throw new Error('refused');
      sent.push(`${id}:${message}`);
    },
    nowMs: () => now,
    journal: type => void journal.push(type),
  });
  return {
    pickup,
    sent,
    journal,
    fail,
    saved: () => saved,
    setNow: (n: number) => {
      now = n;
    },
    setSaved: (o: Outage[]) => {
      saved = o;
    },
  };
}

describe('the pick-up after an outage', () => {
  it('should continue each cut ferret once, leads first, a batch at a time', async () => {
    const w = world([cut('d'), cut('c'), cut('b'), cut('a', true), cut('e')]);
    should(await w.pickup.batch()).equal(PICKUP_BATCH);
    should(w.sent).eql([`a:${PICKUP_WORD}`, `b:${PICKUP_WORD}`, `c:${PICKUP_WORD}`]);
    should(await w.pickup.batch()).equal(2);
    should(w.sent.slice(3)).eql([`d:${PICKUP_WORD}`, `e:${PICKUP_WORD}`]);
    should(await w.pickup.batch()).equal(0);
    should(w.saved()[0]?.pickedUp).eql(['a', 'b', 'c', 'd', 'e']);
  });

  it('should never type into a screen a person holds, and try that ferret again later', async () => {
    const w = world([cut('a'), cut('b')], { a: 'someone has its own screen open' });
    should(await w.pickup.batch()).equal(1);
    should(w.sent).eql([`b:${PICKUP_WORD}`]);
    should(w.journal).eql(['warden.pickup_held']);
    should(w.saved()[0]?.pickedUp).eql(['b']);
  });

  it('should send nothing twice when the daemon restarts: the mark is stored before the word', async () => {
    const w = world([cut('a')]);
    w.fail.nudge = true;
    await w.pickup.batch();
    should(w.journal).eql(['warden.pickup_failed']);
    should(w.saved()[0]?.pickedUp).eql(['a']);
    w.fail.nudge = false;
    should(await w.pickup.batch()).equal(0);
    should(w.sent).eql([]);
  });

  it('should send nothing when the mark cannot be stored', async () => {
    const w = world([cut('a')]);
    w.fail.write = true;
    should(await w.pickup.batch()).equal(0);
    should(w.sent).eql([]);
    should(w.journal).eql(['warden.pickup_unreadable']);
  });

  it('should send nothing when the ledger cannot be read', async () => {
    const w = world([cut('a')]);
    w.fail.read = true;
    should(await w.pickup.batch()).equal(0);
  });

  it('should do nothing while an outage is open, or long after one ended', async () => {
    const open = world([cut('a')]);
    open.setSaved([{ since: SINCE, pickedUp: [] }]);
    should(await open.pickup.batch()).equal(0);
    const late = world([cut('a')]);
    late.setNow(SINCE + 5_000 + PICKUP_WINDOW_MS + 1);
    should(await late.pickup.batch()).equal(0);
    const none = world([cut('a')]);
    none.setSaved([]);
    should(await none.pickup.batch()).equal(0);
  });

  it('should leave out a ferret that is not proved cut', async () => {
    const w = world([
      { ...cut('a'), disorderly: false },
      { ...cut('b'), autonomous: false },
    ]);
    should(await w.pickup.batch()).equal(0);
  });

  it('should run one batch at a time', async () => {
    const w = world([cut('a')]);
    const [first, second] = await Promise.all([w.pickup.batch(), w.pickup.batch()]);
    should(first + second).equal(1);
  });
});
