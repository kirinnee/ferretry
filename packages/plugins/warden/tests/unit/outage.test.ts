import { describe, it } from 'bun:test';
import should from 'should';
import {
  beginOutage,
  downMsBetween,
  endedDisorderly,
  endOutage,
  hasNetworkSign,
  markPickedUp,
  NETWORK_SIGN_WINDOW_MS,
  NetworkWitness,
  OUTAGES_KEPT,
  openOutage,
  type PickupCandidate,
  pickupOrder,
  pickupRefusal,
  PROGRESS_SLACK_MS,
  providerHostsOf,
} from '../../daemon/lib/outage.ts';

const T = 1_000_000;
const outage = { since: T, until: T + 600_000, pickedUp: [] as string[] };
const owed: PickupCandidate = {
  id: 'f1',
  lead: false,
  autonomous: true,
  alive: true,
  lastProgressMs: T - 1,
  disorderly: true,
};

describe('a network sign in a transcript log', () => {
  it('should see an error record that names the network, from either harness', () => {
    should(hasNetworkSign('[10:00:01] system/error: ECONNRESET: socket hang up')).be.true();
    should(hasNetworkSign('system/error: stream disconnected before completion: error sending request')).be.true();
  });

  it('should not count a network word in a message, or an error that is not about the network', () => {
    should(hasNetworkSign('assistant/message: the fetch failed because ECONNRESET')).be.false();
    should(hasNetworkSign('system/error: rate_limit: slow down')).be.false();
    should(hasNetworkSign('')).be.false();
  });

  it('should read a continuation line as part of its own event', () => {
    should(hasNetworkSign('assistant/message: hi\n    system/error: ENOTFOUND')).be.false();
    should(hasNetworkSign('system/error: other\n    ENOTFOUND')).be.false();
  });
});

describe('a turn that ended the way only an outage explains', () => {
  it('should hold for a network error as the newest event', () => {
    should(endedDisorderly('assistant/message: x\nsystem/error: ETIMEDOUT: timed out')).be.true();
  });

  it('should not hold when something came after the error, or the error is not the network', () => {
    should(endedDisorderly('system/error: ETIMEDOUT\nassistant/message: ok')).be.false();
    should(endedDisorderly('system/error: rate_limit: slow')).be.false();
  });

  it('should hold for a turn that started and never ended (Codex), not for one that ended', () => {
    should(endedDisorderly('system/turn: started\nassistant/tool-call: x')).be.true();
    should(endedDisorderly('system/turn: started\nsystem/turn: completed')).be.false();
    should(endedDisorderly('assistant/message: only words')).be.false();
  });

  it('should not hold for an empty log', () => {
    should(endedDisorderly('')).be.false();
  });
});

describe('two ferrets with a network sign', () => {
  it('should be two only inside a minute, and never one ferret twice', () => {
    const witness = new NetworkWitness();
    should(witness.see('a', 0)).be.false();
    should(witness.see('a', 10_000)).be.false();
    should(witness.see('b', 20_000)).be.true();
    should(witness.see('c', NETWORK_SIGN_WINDOW_MS * 3)).be.false();
  });
});

describe('the host a ferret talks to', () => {
  it('should be the one its harness names, and none when it names none', () => {
    should(providerHostsOf('api.example.com')).eql(['api.example.com']);
    should(providerHostsOf(undefined)).eql([]);
  });
});

describe('the outage record', () => {
  it('should begin once, end once and keep the newest few', () => {
    const one = beginOutage([], 5);
    should(beginOutage(one, 9)).equal(one);
    should(openOutage(one)?.since).equal(5);
    const ended = endOutage(one, 50);
    should(openOutage(ended)).be.undefined();
    should(ended[0]?.until).equal(50);
    should(endOutage(ended, 99)[0]?.until).equal(50);
    let many: readonly ReturnType<typeof beginOutage>[number][] = [];
    for (let i = 0; i < OUTAGES_KEPT + 5; i++) many = endOutage(beginOutage(many, i * 10), i * 10 + 1);
    should(many.length).equal(OUTAGES_KEPT);
  });

  it('should never end before it began', () => {
    should(endOutage([{ since: 100, pickedUp: [] }], 40)[0]?.until).equal(100);
  });

  it('should mark a ferret picked up once, on its own outage only', () => {
    const list = [outage, { since: 5, until: 6, pickedUp: [] }];
    const marked = markPickedUp(markPickedUp(list, T, ['f1']), T, ['f1', 'f2']);
    should(marked[0]?.pickedUp).eql(['f1', 'f2']);
    should(marked[1]?.pickedUp).eql([]);
  });

  it('should add up the down time inside a window, an open outage counted to now', () => {
    const list = [
      { since: 100, until: 200, pickedUp: [] },
      { since: 900, pickedUp: [] },
    ];
    should(downMsBetween(list, 150, 1000, 950)).equal(50 + 50);
    should(downMsBetween(list, 300, 800, 950)).equal(0);
  });
});

describe('who is owed the pick-up', () => {
  it('should owe one to an autonomous, live ferret cut before the outage with a turn the outage explains', () => {
    should(pickupRefusal(outage, owed)).be.undefined();
    should(pickupRefusal(outage, { ...owed, lastProgressMs: T + PROGRESS_SLACK_MS })).be.undefined();
  });

  it('should refuse each thing that is not proved', () => {
    should(pickupRefusal({ ...outage, pickedUp: ['f1'] }, owed)).match(/already/u);
    should(pickupRefusal(outage, { ...owed, autonomous: false })).match(/person drives/u);
    should(pickupRefusal(outage, { ...owed, alive: false })).match(/not alive/u);
    should(pickupRefusal(outage, { ...owed, lastProgressMs: undefined })).match(/could not be read/u);
    should(pickupRefusal(outage, { ...owed, lastProgressMs: T + PROGRESS_SLACK_MS + 1 })).match(/after the outage/u);
    should(pickupRefusal(outage, { ...owed, disorderly: false })).match(/did not end/u);
  });

  it('should order leads first, then by id', () => {
    const order = pickupOrder(outage, [
      { ...owed, id: 'b' },
      { ...owed, id: 'c', lead: true },
      { ...owed, id: 'a' },
      { ...owed, id: 'z', disorderly: false },
    ]);
    should(order).eql(['c', 'a', 'b']);
  });
});
