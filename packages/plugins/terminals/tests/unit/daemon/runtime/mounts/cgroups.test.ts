import { describe, it } from 'bun:test';
import should from 'should';
import manifest from '../../../../../manifest.ts';

/**
 * Ferret limits: the read the settings surface and `fy daemon status` make. Who may reach it is the descriptor's — a
 * Warden must not read it (a supervision ferret has no business with the cap on the fleet it supervises), which the
 * operator minimum and the kernel's admission hold. The body itself is read through the whole host by
 * `daemon/composition-limits.test.ts`.
 */

const limitRoutes = () => manifest.actions.routes.filter(route => route.key.includes('/v1/cgroups/'));

describe('reading the ferret limits', () => {
  it('should never be cached, and govern the read with the fleet capability on the use axis', () => {
    // Arrange / Act
    const routes = limitRoutes();

    // Assert — the live part (ferrets slowed or killed for memory) is a measurement of this moment.
    should(routes.map(route => [route.noStore, route.minimum, route.capability])).deepEqual([
      [true, 'operator', { capability: 'fleet', axis: 'use' }],
    ]);
  });

  it('should have no save: limits.yaml is the one writer, and its writer holds a loosening for the owner', () => {
    // Arrange / Act / Assert
    should(limitRoutes().map(route => route.key)).deepEqual(['GET /v1/cgroups/config']);
  });
});
