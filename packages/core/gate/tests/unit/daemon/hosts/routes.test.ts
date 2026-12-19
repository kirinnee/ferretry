import { describe, expect, test } from 'bun:test';
import type { AuthenticatedCredential } from '../../../../contract/index.ts';
import { hostRoutes } from '../../../../daemon/lib/hosts/routes.ts';
import { keyN, world } from './support.ts';

const ADMIN = { kind: 'authenticated', tokenClass: 'admin' } as unknown as AuthenticatedCredential;

const call = (init: { params?: Record<string, string>; body?: string; credential?: AuthenticatedCredential }) =>
  ({
    params: new Map(Object.entries(init.params ?? {})),
    request: {
      text: async (limit: number) => {
        if ((init.body ?? '').length > limit) throw new Error('too large');
        return init.body ?? '';
      },
    },
    credential: init.credential ?? ADMIN,
  }) as never;

const body = async (response: { body?: unknown }): Promise<unknown> => JSON.parse(String(await response.body));

describe('the host routes', () => {
  test('list the paired hosts without their keys', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const routes = hostRoutes(subject.registry);

    // Act
    const actual = await routes['GET /v1/hosts']();

    // Assert
    expect(actual.status).toBe(200);
    expect(JSON.stringify(await body(actual))).not.toContain(keyN(1));
  });

  test('revoke one by id, and answer 404 for one that is not paired', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const routes = hostRoutes(subject.registry);

    // Act
    const revoked = await routes['DELETE /v1/hosts/:id'](call({ params: { id: 'host-1' } }));

    // Assert
    expect(revoked.status).toBe(200);
    await expect(routes['DELETE /v1/hosts/:id'](call({ params: { id: 'host-1' } }))).rejects.toMatchObject({
      status: 404,
    });
    await expect(routes['DELETE /v1/hosts/:id'](call({}))).rejects.toMatchObject({ status: 404 });
    expect(subject.audit.at(-1)?.actor).toEqual({ kind: 'host' });
  });

  test('pair the host on this machine, and answer the same host for the same key', async () => {
    // Arrange
    const subject = world();
    const routes = hostRoutes(subject.registry);
    const post = (payload: unknown) => routes['POST /v1/hosts/local'](call({ body: JSON.stringify(payload) }));

    // Act
    const first = await post({ name: 'this machine', key: keyN(1) });
    const second = await post({ name: 'this machine', key: keyN(1) });

    // Assert
    expect(((await body(first)) as { local: boolean }).local).toBe(true);
    expect(((await body(second)) as { id: string }).id).toBe('host-1');
  });

  test.each([
    ['a body that is not JSON', 'nope', 400],
    ['a body that is not a name and a key', JSON.stringify({ name: 'x' }), 422],
    ['a name this log keeps for something else', JSON.stringify({ name: 'this computer', key: keyN(1) }), 422],
  ])('refuses %s', async (_label, text, status) => {
    // Arrange
    const routes = hostRoutes(world().registry);

    // Act + Assert
    await expect(routes['POST /v1/hosts/local'](call({ body: text }))).rejects.toMatchObject({ status });
  });

  test('refuses a local host that could not be saved', async () => {
    // Arrange
    const subject = world();
    subject.failWrites = true;
    const routes = hostRoutes(subject.registry);

    // Act + Assert
    await expect(
      routes['POST /v1/hosts/local'](call({ body: JSON.stringify({ name: 'this machine', key: keyN(1) }) })),
    ).rejects.toMatchObject({ status: 503 });
  });
});
