import { describe, it } from 'bun:test';
import should from 'should';
import type { SignInId } from '../../../contract/routes/index.ts';
import { GRANT_CAP_MS, JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';

/** THE JUST-IN-TIME LEDGER'S ORDER: soonest granted first, and a tie broken by who, where and which chain, so a list never shuffles. */

const SI = (n: number): SignInId => `si_${n.toString(16).padStart(16, '0')}` as SignInId;

describe('the grants still standing', () => {
  it('lists them soonest granted first', () => {
    const ledger = new JustInTimeLedger();
    ledger.grant({ ferret: 'f1', profile: 'work', root: SI(1) }, [SI(1)], 2_000);
    ledger.grant({ ferret: 'f1', profile: 'work', root: SI(2) }, [SI(2)], 1_000);

    should(ledger.list(3_000).map(grant => grant.root)).eql([SI(2), SI(1)]);
  });

  it('breaks a tie in the moment of granting by ferret, profile and chain, whichever was granted first', () => {
    const forward = new JustInTimeLedger();
    forward.grant({ ferret: 'f1', profile: 'work', root: SI(1) }, [SI(1)], 1_000);
    forward.grant({ ferret: 'f2', profile: 'work', root: SI(2) }, [SI(2)], 1_000);
    const backward = new JustInTimeLedger();
    backward.grant({ ferret: 'f2', profile: 'work', root: SI(2) }, [SI(2)], 1_000);
    backward.grant({ ferret: 'f1', profile: 'work', root: SI(1) }, [SI(1)], 1_000);

    should(forward.list(2_000).map(grant => grant.ferret)).eql(['f1', 'f2']);
    should(backward.list(2_000).map(grant => grant.ferret)).eql(['f1', 'f2']);
  });

  it('lists none once a grant ran out', () => {
    const ledger = new JustInTimeLedger();
    ledger.grant({ ferret: 'f1', profile: 'work', root: SI(1) }, [SI(1)], 1_000);

    should(ledger.list(1_000 + GRANT_CAP_MS)).have.length(0);
  });
});
