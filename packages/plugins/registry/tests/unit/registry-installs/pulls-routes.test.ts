import { beforeAll, describe, expect, test } from 'bun:test';
import { registryPullsRoutes, type PullsSubsystem } from '../../../daemon/lib/routes/registry-pulls.ts';
import { RegistryInstallRefusalError } from '../../../daemon/lib/registry-installs/ports.ts';
import { newIdentity, publish } from '../../support/registry-fixtures.ts';
import { callRoute } from '../../support/route-driver.ts';

let identity: Awaited<ReturnType<typeof newIdentity>>;
beforeAll(async () => {
  identity = await newIdentity();
});

function world(over: Partial<PullsSubsystem> = {}) {
  const calls: unknown[] = [];
  const pulls: PullsSubsystem = {
    list: async () => ({ blocked: [] }),
    report: async () => {
      calls.push('report');
      return { withdrawn: [], parked: 0, incomplete: 0 };
    },
    block: async request => {
      calls.push(['block', request.publisher]);
      return { blocked: [], changed: 1, incomplete: 0 };
    },
    unblock: async publisher => {
      calls.push(['unblock', publisher]);
      return { blocked: [], changed: 0, incomplete: 0 };
    },
    ...over,
  };
  return { routes: registryPullsRoutes(pulls), calls };
}
const status = async (work: ReturnType<typeof callRoute>) => {
  const answered = await work;
  return answered.error === undefined ? answered.response.status : answered.error.status;
};
const code = async (work: ReturnType<typeof callRoute>) => (await work).error?.code;

describe('pulled item routes', () => {
  test('a ferret reads the blocked list and does nothing else', async () => {
    const { routes, calls } = world();
    expect(await status(callRoute(routes, 'GET', '/v1/registry-pulls', { ferret: true }))).toBe(200);
    const body = { signedManifest: (await publish(identity, [])).signedManifest };
    expect(await code(callRoute(routes, 'POST', '/v1/registry-pulls/withdrawn', { ferret: true, body }))).toBe(
      'forbidden',
    );
    expect(
      await code(
        callRoute(routes, 'POST', '/v1/registry-pulls/blocked', {
          ferret: true,
          body: { publisher: identity.daemonId, name: 'studio-box' },
        }),
      ),
    ).toBe('forbidden');
    expect(
      await code(
        callRoute(routes, 'DELETE', '/v1/registry-pulls/blocked/:publisher', {
          ferret: true,
          params: { publisher: identity.daemonId },
        }),
      ),
    ).toBe('forbidden');
    expect(calls).toEqual([]);
  });

  test('the owner reports a list, blocks and unblocks, each block and unblock with a fresh passkey proof', async () => {
    const { routes, calls } = world();
    const body = { signedManifest: (await publish(identity, [])).signedManifest };
    const proof = () => true;
    expect(await status(callRoute(routes, 'POST', '/v1/registry-pulls/withdrawn', { body }))).toBe(200);
    expect(
      await status(
        callRoute(routes, 'POST', '/v1/registry-pulls/blocked', {
          body: { publisher: identity.daemonId, name: 'studio-box' },
          proof,
        }),
      ),
    ).toBe(200);
    expect(
      await status(
        callRoute(routes, 'DELETE', '/v1/registry-pulls/blocked/:publisher', {
          params: { publisher: encodeURIComponent(identity.daemonId) },
          proof,
        }),
      ),
    ).toBe(200);
    expect(calls).toEqual(['report', ['block', identity.daemonId], ['unblock', identity.daemonId]]);
  });

  test("the machine's own shell needs the same fresh proof to block or unblock a publisher", async () => {
    const { routes, calls } = world();
    expect(
      await status(
        callRoute(routes, 'POST', '/v1/registry-pulls/blocked', {
          body: { publisher: identity.daemonId, name: 'studio-box' },
        }),
      ),
    ).toBe(403);
    expect(
      await status(
        callRoute(routes, 'DELETE', '/v1/registry-pulls/blocked/:publisher', {
          params: { publisher: identity.daemonId },
          proof: () => false,
        }),
      ),
    ).toBe(403);
    expect(calls).toEqual([]);
  });

  test('a governed device blocks and unblocks only with a fresh passkey for it', async () => {
    const { routes, calls } = world();
    const block = { body: { publisher: identity.daemonId, name: 'studio-box' } };
    const unblock = { params: { publisher: identity.daemonId } };
    expect(
      await status(callRoute(routes, 'POST', '/v1/registry-pulls/blocked', { ...block, governed: { fresh: false } })),
    ).toBe(403);
    expect(
      await status(
        callRoute(routes, 'DELETE', '/v1/registry-pulls/blocked/:publisher', {
          ...unblock,
          governed: { fresh: false },
        }),
      ),
    ).toBe(403);
    expect(calls).toEqual([]);
    expect(
      await status(callRoute(routes, 'POST', '/v1/registry-pulls/blocked', { ...block, governed: { fresh: true } })),
    ).toBe(200);
    expect(
      await status(
        callRoute(routes, 'DELETE', '/v1/registry-pulls/blocked/:publisher', { ...unblock, governed: { fresh: true } }),
      ),
    ).toBe(200);
  });

  test('a path that is not a publisher id is refused', async () => {
    const { routes } = world();
    expect(
      await code(
        callRoute(routes, 'DELETE', '/v1/registry-pulls/blocked/:publisher', { params: { publisher: 'nope' } }),
      ),
    ).toBe('invalid_publisher');
  });

  test('a refusal keeps its own code and status', async () => {
    const { routes } = world({
      report: async () => {
        throw new RegistryInstallRefusalError('registry_signature_invalid', 'not signed by the machine it names');
      },
    });
    const body = { signedManifest: (await publish(identity, [])).signedManifest };
    const answered = await callRoute(routes, 'POST', '/v1/registry-pulls/withdrawn', { body });
    expect(answered.error?.status).toBe(422);
    expect(answered.error?.code).toBe('registry_signature_invalid');
  });
});
