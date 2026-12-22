import { describe, expect, test } from 'bun:test';
import manifest from '../../../manifest.ts';
import { projectReferenceProvider } from '../../../daemon/lib/reference-catalog.ts';

/**
 * The `+` menu reads exactly what `GET /v1/projects` reads, so it asks exactly what that route asks. Today that is nothing
 * beyond the operator minimum: no capability on the route, and no `demand` on the provider. This pins the EQUALITY, not the
 * emptiness: whoever puts a capability on the list route later fails here until the menu declares the same demand.
 */
describe('the + menu asks what the project list asks', () => {
  const list = manifest.actions.routes.find(route => route.key === 'GET /v1/projects');
  const provider = projectReferenceProvider(async () => []);

  test('the list route has no capability, and the menu declares no demand', () => {
    expect(list).toBeDefined();
    const capability = (list as { capability?: unknown } | undefined)?.capability;
    expect(capability === undefined).toBe(provider.demand === undefined);
  });

  test('when the list route governs a capability, the menu declares the same one', () => {
    const capability = (list as { capability?: unknown } | undefined)?.capability;
    if (capability === undefined) return;
    expect(provider.demand).toEqual(capability as never);
  });
});
