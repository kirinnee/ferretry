import { describe, expect, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { ferret, owner, testHost } from '@ferretry/kernel/testing';
import accounts from '../../../daemon/index.ts';
import { sshKeyRoutes } from '../../../daemon/routes/ssh-keys.ts';

const host = async () =>
  await testHost({
    plugins: [accounts],
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new FakeSealedDocuments(),
    },
  });

describe('the SSH key routes', () => {
  it('refuse a ferret every owner write and read before the body is read', async () => {
    const h = await host();
    for (const [method, path] of [
      ['POST', '/v1/accounts/DEPLOY/ssh-key'],
      ['POST', '/v1/accounts/DEPLOY/ssh-servers'],
      ['DELETE', '/v1/accounts/DEPLOY/ssh-servers/ss_00000001'],
      ['GET', '/v1/accounts/DEPLOY/ssh-servers/ss_00000001/host-key'],
      ['PUT', '/v1/accounts/DEPLOY/ssh-servers/ss_00000001/pin'],
      ['GET', '/v1/ssh-grants'],
      ['POST', '/v1/ssh-grants/ask-1/answer'],
    ] as const)
      expect((await h.request(method, path, { as: ferret('F1') })).status).toBe(403);
  });

  it('answer the plan to a ferret only: the owner at a shell has no shim and no ferret to ask for', async () => {
    const h = await host();
    expect((await h.request('POST', '/v1/ssh-plan', { as: owner(), body: { argv: ['x@y'] } })).status).toBe(403);
  });

  it('hand the ferret’s own callsign to the plan, and answer exactly what the plan said', async () => {
    const plans: unknown[] = [];
    const routes = sshKeyRoutes({
      keys: {} as never,
      grants: {} as never,
      use: {
        plan: async (ferret: string, argv: readonly string[]) => {
          plans.push([ferret, argv]);
          return { kind: 'pass', program: '/usr/bin/ssh' };
        },
      } as never,
    });
    const call = (credential: unknown, actor: string) =>
      ({
        request: {
          method: 'POST',
          path: '',
          query: new Map(),
          headers: new Map(),
          text: async () => JSON.stringify({ argv: ['a@b', 'ls'] }),
        },
        params: new Map(),
        credential,
        actor,
      }) as never;
    const answered = await routes['POST /v1/ssh-plan'](call({ tokenClass: 'ferret', ferret: 'F1' }, 'ferret:F1'));
    expect(answered.status).toBe(200);
    expect(plans).toEqual([['F1', ['a@b', 'ls']]]);
    await expect(routes['POST /v1/ssh-plan'](call({ tokenClass: 'admin' }, 'admin-cli'))).rejects.toMatchObject({
      status: 403,
    });
    // A caller that reads as a ferret but names none is no ferret to ask for.
    await expect(routes['POST /v1/ssh-plan'](call({ tokenClass: 'session' }, 'ferret'))).rejects.toMatchObject({
      status: 403,
    });
    expect(plans).toHaveLength(1);
  });

  it('take a key and a server from the owner, show the public half, and pin only what the owner confirms', async () => {
    const h = await host();
    expect(
      (await h.request('PUT', '/v1/accounts/DEPLOY', { as: owner(), body: { label: 'Deploy', kind: 'ssh-key' } }))
        .status,
    ).toBe(200);
    const made = await h.request('POST', '/v1/accounts/DEPLOY/ssh-key', { as: owner(), body: { make: true } });
    expect(made.status).toBe(200);
    const key = made.json<{ ssh: { publicKey: string } }>().ssh.publicKey;
    expect(key.startsWith('ssh-ed25519 ')).toBe(true);
    const listed = await h.request('GET', '/v1/accounts', { as: owner() });
    expect(JSON.stringify(listed.json())).not.toContain('BEGIN OPENSSH');
    const added = await h.request('POST', '/v1/accounts/DEPLOY/ssh-servers', {
      as: owner(),
      body: { target: 'deploy@box.example' },
    });
    expect(added.status).toBe(200);
    const server = added.json<{ ssh: { servers: { id: string }[] } }>().ssh.servers[0]?.id as string;
    expect(
      (
        await h.request('PUT', `/v1/accounts/DEPLOY/ssh-servers/${server}/pin`, {
          as: owner(),
          body: { fingerprint: `SHA256:${'A'.repeat(43)}` },
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await h.request('POST', '/v1/accounts/DEPLOY/ssh-servers', { as: owner(), body: { target: 'nonsense' } }))
        .status,
    ).toBe(409);
    expect((await h.request('DELETE', `/v1/accounts/DEPLOY/ssh-servers/${server}`, { as: owner() })).status).toBe(200);
    expect((await h.request('DELETE', '/v1/accounts/DEPLOY', { as: owner() })).status).toBe(200);
  });

  it('list no requests and answer none that are not there', async () => {
    const h = await host();
    expect((await h.request('GET', '/v1/ssh-grants', { as: owner() })).json<{ cards: unknown[] }>().cards).toEqual([]);
    const answer = await h.request('POST', '/v1/ssh-grants/ask-1/answer', {
      as: owner(),
      body: { ask: 'ask-1', revision: 1, yes: true },
    });
    expect(answer.json<{ kind: string }>().kind).toBe('no-card');
    expect(
      (
        await h.request('POST', '/v1/ssh-grants/ask-2/answer', {
          as: owner(),
          body: { ask: 'ask-1', revision: 1, yes: true },
        })
      ).status,
    ).toBe(400);
  });
});
