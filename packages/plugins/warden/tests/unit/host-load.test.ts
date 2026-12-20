import { describe, it } from 'bun:test';
import should from 'should';
import { hostLoad } from '../../daemon/host-load.ts';

describe('the host load the sus thresholds stretch by', () => {
  it('should read the one-minute load and at least one core from the host', () => {
    // Act
    const load = hostLoad();

    // Assert
    should(Number.isFinite(load.load1)).be.true();
    should(load.load1).be.aboveOrEqual(0);
    should(load.cores).be.aboveOrEqual(1);
  });
});
