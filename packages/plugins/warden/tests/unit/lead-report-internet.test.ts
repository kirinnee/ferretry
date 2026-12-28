import { describe, it } from 'bun:test';
import should from 'should';
import { buildLeadReport } from '../../daemon/lib/lead-report.ts';

/** What a lead reads when a ferret waits for the internet to come back. */

describe('a ferret that waits for the internet', () => {
  it('should say so, and that it starts by itself when the internet is back', () => {
    // Act
    const read = buildLeadReport(
      { id: 'f', name: 'Fern' },
      {
        kind: 'died',
        dying: 'died because its pane is gone',
        diedAt: '2026-12-24T18:00:00.000Z',
        outcome: { status: 'left', why: { code: 'internet_down' } },
      },
    );

    // Assert
    should(read.kind).equal('died');
    if (read.kind !== 'died') return;
    should(read.ownerLine).equal('It waits because the internet is down. It starts by itself.');
    should(read.why).equal(
      'The internet is down, so it waits; the Warden starts it by itself when the internet is back.',
    );
    should(read.options.map(option => option.label)).eql([
      'Leave it: it starts by itself when the internet is back',
      'Start it now yourself',
    ]);
  });
});
