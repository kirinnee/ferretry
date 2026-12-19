import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CarrierKey, HolderId, SessionId, SessionPrincipal } from '@ferretry/kernel/contract';
import { addDuration, minutes } from '@ferretry/std';
import { T0 } from '../../../../contract/testing/index.ts';
import { descriptor, fleetConfigure, fleetUse, request, terminalUse, world } from '../support.ts';

/**
 * A paired Tail host holds `tails.link` and NOTHING a route can name: its session carries process-bus frames only, and a
 * `link` principal is never a device, so admission takes it for nobody. Whatever it asks, it is refused as an unpaired caller is.
 */
const asHost = (path: string, method = 'GET'): ApiRequest => {
  const principal: SessionPrincipal = {
    kind: 'link',
    holder: 'host-1' as HolderId,
    session: 's-host-1' as SessionId,
    leaseUntil: addDuration(T0, minutes(15)),
  };
  return { ...request({ method, path }), arrival: { kind: 'carried', carrier: 'direct' as CarrierKey }, principal };
};

describe('a linked host asking a route', () => {
  test.each([
    ['a fleet read', fleetUse],
    ['a fleet change', fleetConfigure],
    ['a terminal', terminalUse],
    ['a route anyone paired may call', descriptor({ minimum: 'authenticated' })],
  ])('is refused for %s, with the answer an unpaired caller gets', (_label, route) => {
    // Arrange
    const w = world();
    w.enrol('phone');

    // Act
    const decision = w.gate.admit({
      table: 'route',
      descriptor: route,
      request: asHost(route.path, route.method),
      params: new Map(),
    });

    // Assert
    expect(decision.outcome).toBe('refused');
    expect(decision.outcome === 'refused' && decision.response.status).toBe(401);
  });

  test('is shown no plugin inventory, as nobody is', () => {
    // Arrange
    const w = world();

    // Act
    const projected = w.gate.project(asHost('/v1/plugins'), { protocol: 1 as never, plugins: [] }, {} as never);

    // Assert
    expect(projected.plugins).toEqual([]);
  });
});
