import { describe, it } from 'bun:test';
import should from 'should';
import type { Outage } from '../../contract/outages.ts';
import {
  beginOutage,
  downMsBetween,
  endOutage,
  OUTAGES_KEPT,
  openOutage,
  silenceFloorOf,
  silenceOf,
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

  it('should say a silent test is only unknown: no answer in time proves nothing alone', () => {
    should(verdictOf(['silent', 'silent'])).equal('unknown');
    should(verdictOf(['silent', 'failed'])).equal('unknown');
    should(verdictOf(['silent', 'answered'])).equal('online');
  });

  it('should read a test as silent only when more than one host was asked, none answered, each failed or timed out, and one timed out', () => {
    should(silenceOf(['silent', 'silent'])).be.true();
    should(silenceOf(['silent', 'failed'])).be.true();
    should(silenceOf(['failed', 'silent'])).be.true();
    should(silenceOf(['failed', 'failed'])).be.false();
    should(silenceOf(['silent'])).be.false();
    should(silenceOf([])).be.false();
    should(silenceOf(['silent', 'unclear'])).be.false();
    should(silenceOf(['silent', 'answered'])).be.false();
  });

  it('should be unknown when a host proved nothing, or none was asked', () => {
    should(verdictOf(['failed', 'unclear'])).equal('unknown');
    should(verdictOf(['unclear', 'unclear'])).equal('unknown');
    should(verdictOf([])).equal('unknown');
  });
});

describe('the outages', () => {
  const open: Outage = { since: 100 };

  it('should open one outage, never a second while one is open', () => {
    const first = beginOutage([], 100);
    should(first).eql([open]);
    should(beginOutage(first, 200)).equal(first);
    should(openOutage(first)).eql(open);
  });

  it('should end the open outage, and change nothing when none is open', () => {
    const ended = endOutage([open], 500);
    should(ended).eql([{ since: 100, until: 500 }]);
    should(endOutage(ended, 900)).equal(ended);
    should(openOutage(ended)).be.undefined();
    should(endOutage([], 1)).eql([]);
  });

  it('should never end an outage before it began', () => {
    should(endOutage([{ since: 500 }], 100)).eql([{ since: 500, until: 500 }]);
  });

  it('should keep only the newest outages', () => {
    let outages: readonly Outage[] = [];
    for (let i = 0; i < OUTAGES_KEPT + 5; i += 1) outages = endOutage(beginOutage(outages, i * 10), i * 10 + 5);
    should(outages).have.length(OUTAGES_KEPT);
    should(outages[0]?.since).equal(50);
  });
});

describe('the silence floor', () => {
  it('should be the end of the latest outage, and nothing while none has ended', () => {
    should(silenceFloorOf([])).be.undefined();
    should(silenceFloorOf([{ since: 100 }])).be.undefined();
    should(silenceFloorOf([{ since: 100, until: 300 }, { since: 400, until: 450 }, { since: 500 }])).equal(450);
  });
});

describe('the time an outage covers', () => {
  it('should count only the part inside the window, an open outage up to now', () => {
    const outages: Outage[] = [{ since: 100, until: 300 }, { since: 900 }];
    should(downMsBetween(outages, 200, 1000, 1000)).equal(100 + 100);
    should(downMsBetween(outages, 0, 50, 1000)).equal(0);
  });
});
