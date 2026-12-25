import { describe, it } from 'bun:test';
import should from 'should';
import type { CallContext } from '@ferretry/kernel/contract';
import { actorOf } from '../../../../daemon/lib/end-outside/audit.ts';
import { onlyFerret, onlyPerson } from '../../../../daemon/lib/end-outside/routes.ts';

const call = (credential?: Record<string, unknown>): CallContext => ({ credential }) as unknown as CallContext;
const ferretCall = (ferret: string) => call({ tokenClass: 'ferret', ferret });
const personCall = call({ tokenClass: 'admin' });
const deviceCall = call({ tokenClass: 'device', principal: { holder: 'phone' } });

const status = (run: () => void): number | undefined => {
  try {
    run();
    return undefined;
  } catch (error) {
    return (error as { status?: number }).status;
  }
};

describe('end-outside routes: who may call', () => {
  it("asking is that ferret's own, exactly: not a person, not another ferret (a lead for its helper included)", () => {
    should(status(() => onlyFerret(ferretCall('a1'), 'a1'))).be.undefined();
    should(status(() => onlyFerret(ferretCall('lead'), 'a1'))).equal(403);
    should(status(() => onlyFerret(ferretCall('a1'), 'helper'))).equal(403);
    should(status(() => onlyFerret(personCall, 'a1'))).equal(403);
    should(status(() => onlyFerret(call(), 'a1'))).equal(403);
  });

  it('the card list, the answers and the pass are a person\'s: a ferret credential is refused', () => {
    should(status(() => onlyPerson(personCall))).be.undefined();
    should(status(() => onlyPerson(deviceCall))).be.undefined();
    should(status(() => onlyPerson(ferretCall('a1')))).equal(403);
  });
});

describe('end-outside routes: who the log names', () => {
  it('a device by its id, the warden, a ferret\'s own token and the host as host, nobody as anonymous', () => {
    should(actorOf(deviceCall)).eql({ kind: 'device', deviceId: 'phone' });
    should(actorOf(call({ tokenClass: 'warden' }))).eql({ kind: 'warden' });
    should(actorOf(ferretCall('a1'))).eql({ kind: 'host' });
    should(actorOf(personCall)).eql({ kind: 'host' });
    should(actorOf(call())).eql({ kind: 'anonymous' });
  });

  it('one line, no control characters, at most 160 characters', () => {
    const actor = actorOf(call({ tokenClass: 'device', principal: { holder: `a\nb${'x'.repeat(300)}` } }));
    should(actor.deviceId?.length).equal(160);
    should(actor.deviceId).not.match(/\n/u);
  });
});
