import should from 'should';
import { STRAY_RETRY_MESSAGE } from '../../../../daemon/lib/stray-logins.ts';
import { strayWorld } from '../../../support/stray.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case limits-16, "Refresher missed one" (site-warden limits.mdx). Test: "a tool login expires with no declared expiry.
 * Renewed or one request; the ferret carries on." GAP: an agent login stands in for the tool login, which has no Registry
 * login field yet. The request is the refresher's own; the Warden adds none.
 */

proofScenario('limits-16', 'a login fails that the refresher did not renew ahead', () => {
  proofTest('should renew it, tell the ferret once to retry, and ask the owner nothing', async () => {
    // Arrange
    const sink = new OwnerSink();
    const w = strayWorld({ outcome: 'renewed' });

    // Act
    await w.look(3);
    w.stop();

    // Assert
    should(await w.told()).eql([STRAY_RETRY_MESSAGE('work')]);
    await sink.fromAsks(w.asks, ['ferret:f1']);
    expectOwnerHeard(sink, none());
  });

  proofTest('should add no request of its own when the renewal needs a person', async () => {
    // Arrange
    const sink = new OwnerSink();
    const w = strayWorld({ outcome: 'needs_you' });

    // Act
    await w.look(3);
    const why = await w.why();
    w.stop();

    // Assert
    should(await w.told()).eql([]);
    should(why).equal('login_waiting');
    await sink.fromAsks(w.asks, ['ferret:f1']);
    expectOwnerHeard(sink, none());
  });
});
