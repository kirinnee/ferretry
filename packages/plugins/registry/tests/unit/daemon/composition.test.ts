/**
 * THE REGISTRIES DAEMON HALF, COMPOSED BY THE KERNEL'S TEST HOST (§3.9, §7.8): the real `daemon/index.ts` built with
 * Gate's, Access's, Vault's and Connections' contract fakes, and asked through the host's own route table.
 */
import { describe, expect, it } from 'bun:test';
import { RegistryPort } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { browser, registriesFixture, joinWith, makeRegistry, mintShare } from '../../support/daemon-host.ts';

describe('the Registries daemon half on the kernel test host', () => {
  it('should build a handler for every declared route and member route, and take every declared hook', async () => {
    // Arrange
    const fx = await registriesFixture();

    // Assert — the half the host built answers for each declaration, and nothing undeclared
    expect(Object.keys(fx.half.routes).sort()).toEqual(manifest.actions.routes.map(route => route.key).sort());
    expect(Object.keys(fx.half.memberRoutes).sort()).toEqual(
      manifest.actions.memberRoutes.map(route => route.key).sort(),
    );
    expect(Object.keys(fx.half.hooks).sort()).toEqual([
      'credentials:member',
      'session.modes:guest',
      'session.modes:member',
    ]);
    expect(fx.half.hooks['session.modes:member'].principalKind).toBe('member');
  });

  it('should register its boot and periodic jobs', async () => {
    // Arrange
    const fx = await registriesFixture();

    // Assert
    expect([...fx.host.jobIds()].sort()).toEqual(
      [
        'registries-load-members',
        'registries-pulls-settle',
        'registries-sweep',
        'registries-sweep-boot',
        'registries-link-reconcile',
        'registries-link-reconcile-boot',
        'registries-link-refresh',
        'registries-link-refresh-boot',
        'registries-find',
        'registries-find-boot',
        'registries-find-sources',
      ].sort(),
    );
  });

  it('should write a registry to its own declared state file and publish one change', async () => {
    // Arrange
    const fx = await registriesFixture();

    // Act
    const id = await makeRegistry(fx, 'Team');
    const listed = await fx.host.request('GET', '/v1/registries');

    // Assert
    expect(listed.status).toBe(200);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect(listed.json<{ registries: { id: string; name: string }[] }>().registries.map(c => [c.id, c.name])).toEqual([
      [id, 'Team'],
    ]);
    expect(fx.host.published).toContainEqual({ event: 'registry.changed', payload: { change: 'registry' } });
    expect(fx.host.state('registry').files.get('registries.json')).toContain(id);
  });

  it('should provide its port: the installs Registries made, by summary', async () => {
    // Arrange
    const fx = await registriesFixture();

    // Act
    const installs = await fx.host.provided(RegistryPort).installs();

    // Assert
    expect(installs).toEqual([]);
  });

  it('should keep the share code out of its state, its audit and every later answer', async () => {
    // Arrange
    const fx = await registriesFixture();
    const registry = await makeRegistry(fx);

    // Act
    const share = await mintShare(fx, { registryIds: [registry] });
    const listed = await fx.host.request('GET', '/v1/registry-shares');

    // Assert
    expect(share.code).toMatch(/^fy_share_[A-Za-z0-9_-]{22}$/u);
    expect([...fx.host.state('registry').files.values()].join('\n')).not.toContain(share.code);
    expect(JSON.stringify(fx.gate.audits)).not.toContain(share.code);
    expect(listed.body).not.toContain(share.code);
  });

  it('should refuse to mint a share link while Connections cannot describe this machine, spending nothing', async () => {
    // Arrange
    const fx = await registriesFixture({ advertisement: undefined });
    const registry = await makeRegistry(fx);

    // Act
    const minted = await fx.host.request('POST', '/v1/registry-shares', {
      body: {
        registryIds: [registry],
        member: { kind: 'new', label: 'Alice' },
        expiresIn: '1h',
        uses: { kind: 'single' },
      },
    });
    const shares = await fx.host.request('GET', '/v1/registry-shares');

    // Assert
    expect(minted.status).toBeGreaterThanOrEqual(400);
    expect(shares.json<{ shares: unknown[] }>().shares).toEqual([]);
  });

  it('should refuse a ferret the owner-only acts and let it read', async () => {
    // Arrange
    const fx = await registriesFixture();
    const ferret = { kind: 'ferret', id: 'F1936' } as const;

    // Act
    const made = await fx.host.request('POST', '/v1/registries', { body: { name: 'Mine' }, as: ferret });
    const listed = await fx.host.request('GET', '/v1/registries', { as: ferret });

    // Assert
    expect(made.status).toBe(403);
    expect(listed.status).toBe(200);
  });

  it('should answer a member key synchronously from memory, with no secret-shaped field, and bump on a change', async () => {
    // Arrange
    const fx = await registriesFixture();
    const registry = await makeRegistry(fx);
    const other = await makeRegistry(fx, 'Other');
    const provider = fx.half.hooks['credentials:member'];
    const share = await mintShare(fx, { registryIds: [registry, other] });
    const joined = await joinWith(fx, await browser(), share.code);
    const before = provider.generation();

    // Act
    const standing = provider.standing(joined.keyId as never, fx.clock.now());
    await fx.host.request('DELETE', `/v1/registry-members/${joined.memberId}/registries/${other}`);
    const narrowed = provider.generation();
    await fx.host.request('DELETE', `/v1/registry-members/${joined.memberId}`);

    // Assert
    expect(standing instanceof Promise).toBe(false);
    expect(standing).toMatchObject({ kind: 'member', holder: joined.keyId });
    for (const field of Object.keys(standing as object))
      expect(/token|digest|secret|password|key$/iu.test(field)).toBe(false);
    expect(narrowed).toBeGreaterThan(before);
    expect(provider.generation()).toBeGreaterThan(narrowed);
    // Today a removed key is forgotten, so it reads as never enrolled (Gate refuses both alike).
    expect(provider.standing(joined.keyId as never, fx.clock.now())).toBe('unknown');
    expect(provider.standing('mk_never' as never, fx.clock.now())).toBe('unknown');
  });
});
