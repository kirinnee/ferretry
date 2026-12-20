import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import {
  beginOutage,
  downMsBetween,
  endOutage,
  markPickedUp,
  NETWORK_SIGN_WINDOW_MS,
  NetworkWitness,
  OUTAGES_KEPT,
  openOutage,
  type PickupCandidate,
  pickupOrder,
  pickupRefusal,
  pickupSendId,
  silenceFloorOf,
  verdictOf,
} from '../../daemon/lib/outage.ts';

describe('the verdict of two probes', () => {
  it('should be online when ANY host replied, whatever the other did', () => {
    should(verdictOf(['failed', 'answered'])).equal('online');
    should(verdictOf(['unclear', 'answered'])).equal('online');
    should(verdictOf(['answered', 'answered'])).equal('online');
  });

  it('should be offline only when every host failed at the connection', () => {
    should(verdictOf(['failed', 'failed'])).equal('offline');
  });

  it('should be unknown when a host proved nothing, or none was asked', () => {
    should(verdictOf(['failed', 'unclear'])).equal('unknown');
    should(verdictOf(['unclear', 'unclear'])).equal('unknown');
    should(verdictOf([])).equal('unknown');
  });
});

describe('two network signs', () => {
  it('should need two DIFFERENT ferrets inside a minute, and keep only the last minute', () => {
    const witness = new NetworkWitness();
    should(witness.see('a', 0)).be.false();
    should(witness.see('a', 10_000)).be.false();
    should(witness.see('b', 20_000)).be.true();
    // Both are older than a minute now: only the newest sign is left to count.
    should(witness.see('c', 20_000 + NETWORK_SIGN_WINDOW_MS + 1)).be.false();
    should(witness.see('d', 20_000 + NETWORK_SIGN_WINDOW_MS + 2)).be.true();
  });
});

describe('the outages', () => {
  const open: Outage = { since: 100, pickedUp: [] };

  it('should open one outage, never a second while one is open', () => {
    const first = beginOutage([], 100);
    should(first).eql([open]);
    should(beginOutage(first, 200)).equal(first);
    should(openOutage(first)).eql(open);
  });

  it('should keep only the newest outages', () => {
    const many = Array.from({ length: OUTAGES_KEPT }, (_, i) => ({ since: i, until: i + 1, pickedUp: [] }));
    const next = beginOutage(many, 999);
    should(next).have.length(OUTAGES_KEPT);
    should(next.at(-1)?.since).equal(999);
  });

  it('should end the open one, and answer the same array when none is open', () => {
    should(endOutage([open], 150)).eql([{ since: 100, until: 150, pickedUp: [] }]);
    should(endOutage([open], 50)).eql([{ since: 100, until: 100, pickedUp: [] }]);
    const closed = [{ since: 1, until: 2, pickedUp: [] }];
    should(endOutage(closed, 9)).equal(closed);
  });

  it('should mark a ferret once, and answer the same array when it already is', () => {
    const marked = markPickedUp([open], 100, 'f1');
    should(marked).eql([{ since: 100, pickedUp: ['f1'] }]);
    should(markPickedUp(marked, 100, 'f1')).equal(marked);
    should(markPickedUp(marked, 7, 'f2')).equal(marked);
  });

  it('should say when the last outage ended: the floor of every silence', () => {
    should(silenceFloorOf([])).be.undefined();
    should(silenceFloorOf([open])).be.undefined();
    should(silenceFloorOf([{ since: 1, until: 50, pickedUp: [] }, { since: 60, until: 70, pickedUp: [] }, open])).equal(
      70,
    );
  });

  it('should count the milliseconds an outage covers inside a window', () => {
    const outages = [
      { since: 10, until: 20, pickedUp: [] },
      { since: 50, pickedUp: [] },
    ];
    should(downMsBetween(outages, 0, 100, 60)).equal(20);
    should(downMsBetween(outages, 15, 55, 60)).equal(10);
    should(downMsBetween(outages, 70, 80, 60)).equal(0);
  });

  it('should name the send of one ferret for one outage the same way every time', () => {
    should(pickupSendId(open, 'f1')).equal('outage-100-f1');
  });
});

describe('who is owed a pick-up', () => {
  const outage: Outage = { since: 1_000, until: 2_000, pickedUp: ['done'] };
  const cut: PickupCandidate = {
    id: 'f1',
    autonomous: true,
    ended: false,
    relaunched: false,
    lastProgressMs: 999,
  };

  it('should owe a live autonomous ferret whose last progress was before the outage', () => {
    should(pickupRefusal(outage, cut)).be.undefined();
  });

  it('should refuse every ferret the outage did not cut, and say why', () => {
    should(pickupRefusal(outage, { ...cut, id: 'done' })).match(/already/u);
    should(pickupRefusal(outage, { ...cut, autonomous: false })).match(/person/u);
    should(pickupRefusal(outage, { ...cut, ended: true })).match(/stopped or finished/u);
    should(pickupRefusal(outage, { ...cut, relaunched: true })).match(/launch/u);
    should(pickupRefusal(outage, { ...cut, lastProgressMs: undefined })).match(/could not be read/u);
    should(pickupRefusal(outage, { ...cut, lastProgressMs: 1_000 })).match(/progress after/u);
    should(pickupRefusal(outage, { ...cut, lastProgressMs: 1_500 })).match(/progress after/u);
  });

  it('should list the owed in id order', () => {
    should(
      pickupOrder(outage, [
        { ...cut, id: 'b' },
        { ...cut, id: 'done' },
        { ...cut, id: 'a' },
      ]),
    ).eql(['a', 'b']);
  });
});
