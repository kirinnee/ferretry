import { describe, it } from 'bun:test';
import should from 'should';
import { buildLeadReport, type LeftWhy } from '../../daemon/lib/lead-report.ts';

/** What a lead reads when a ferret waits for a busy computer, and when it was left after two hours of it. */

const report = (why: LeftWhy) =>
  buildLeadReport(
    { id: 'f', name: 'Fern' },
    {
      kind: 'died',
      dying: 'died because its pane is gone',
      diedAt: '2026-12-24T18:00:00.000Z',
      outcome: { status: 'left', why },
    },
  );

describe('a ferret that waits for a busy computer', () => {
  it('should say which one, why, and that it goes on by itself, and never that the Warden did not start it', () => {
    // Act
    const read = report({ code: 'machine_busy' });

    // Assert
    should(read.kind).equal('died');
    if (read.kind !== 'died') return;
    should(read.ownerLine).equal('It waits because the computer is busy. It starts by itself.');
    should(read.happened).equal(
      'Fern died because its pane is gone at Dec 24, 10:00 AM PST. It waits because the computer is busy and starts by itself.',
    );
    should(read.happened).not.match(/did not start it again/u);
    should(read.options.map(option => option.label)).eql([
      'Leave it: it starts by itself when the computer is less busy',
      'Start it now yourself',
    ]);
  });
});

describe('a ferret left after two hours of a busy computer', () => {
  it('should say so (not that it died too long ago) and how to start it', () => {
    // Act
    const read = report({ code: 'held_too_long' });

    // Assert
    should(read.kind).equal('died');
    if (read.kind !== 'died') return;
    should(read.why).equal('The computer stayed too busy to start it for two hours, so the Warden left it.');
    should(read.options.some(option => option.commands.includes('fy resume f'))).equal(true);
  });
});
