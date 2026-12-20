/**
 * The member routes that answer a conditional read: a member who already holds the current revision is told `304`
 * (and nothing is signed), a stale one gets the signed document with its tag, and an unexpected failure is not
 * dressed up as "not offered".
 */
import { describe, expect, it } from 'bun:test';
import { RegistryMemberRefusal } from '../../../daemon/lib/registry-members/refusal.ts';
import {
  memberFailure,
  sharedRoutes,
  type SharedRouteDeps,
} from '../../../daemon/lib/registry-members/shared-routes.ts';
import { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';

const REGISTRY = `cat_${'c'.repeat(22)}`;
const ITEM = `itm_${'i'.repeat(22)}`;

function routes(overrides: Partial<SharedRouteDeps['registries']> = {}) {
  const signed: string[] = [];
  const registries: SharedRouteDeps['registries'] = {
    registries: async () => [{ id: REGISTRY, name: 'Team', revision: 4 }],
    signedManifest: async () => {
      signed.push('manifest');
      return { manifest: { revision: 4 } } as never;
    },
    versionsRevision: async () => 7,
    signedVersions: async () => {
      signed.push('versions');
      return { versions: { revision: 7 } } as never;
    },
    frozenItem: async () => {
      throw new Error('not read here');
    },
    ...overrides,
  };
  const table = sharedRoutes({ registries } as unknown as SharedRouteDeps);
  const call = async (path: string, params: Record<string, string>, ifNoneMatch?: string, build?: string) => {
    const route = table.find(candidate => candidate.path === path);
    if (route === undefined) throw new Error(`no route ${path}`);
    return await route.handle({
      request: {
        headers: new Map(ifNoneMatch === undefined ? [] : [['if-none-match', ifNoneMatch]]),
        ...(build === undefined ? {} : { build }),
      },
      params: new Map(Object.entries(params)),
      access: { registryIds: [REGISTRY] },
      appSession: 'tab',
      sessionId: 'session',
    } as never);
  };
  return { call, signed };
}

const MANIFEST = '/v1/shared/registries/:registryId/manifest';
const VERSIONS = '/v1/shared/registries/:registryId/items/:itemId/versions';

describe('conditional member reads', () => {
  it('omits a registry no longer published from the member inventory while retaining current grants', async () => {
    const table = sharedRoutes({
      registries: { registries: async () => [{ id: REGISTRY, name: 'Team', revision: 4 }] },
      publisher: () => ({ daemonId: `fy_daemon_${'p'.repeat(43)}`, daemonName: 'Publisher', carriers: [] }),
      passkeys: { unlockExpiresAt: () => undefined, passkeyCount: async () => 0 },
    } as unknown as SharedRouteDeps);
    const route = table.find(candidate => candidate.path === '/v1/shared/me');
    if (route === undefined) throw new Error('member inventory route missing');
    const answered = await route.handle({
      access: {
        memberId: `mbr_${'m'.repeat(22)}`,
        keyId: `mk_${'k'.repeat(22)}`,
        label: 'Alice',
        registryIds: [REGISTRY, `cat_${'x'.repeat(22)}`],
      },
    } as never);
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body).registries).toEqual([{ registryId: REGISTRY, name: 'Team', revision: 4 }]);
  });

  it('answers 304 with the tag, and signs nothing, when the member already holds the manifest revision', async () => {
    const { call, signed } = routes();
    const answered = await call(MANIFEST, { registryId: REGISTRY }, 'W/"4"');
    expect(answered.status).toBe(304);
    expect(answered.headers.get('etag')).toBe('"4"');
    expect(answered.body).toBe('');
    expect(signed).toEqual([]);
  });

  it('signs the manifest, with its tag, for a member holding another revision or none', async () => {
    const { call, signed } = routes();
    for (const held of [undefined, '"3"']) {
      const answered = await call(MANIFEST, { registryId: REGISTRY }, held);
      expect(answered.status).toBe(200);
      expect(answered.headers.get('etag')).toBe('"4"');
    }
    expect(signed).toEqual(['manifest', 'manifest']);
  });

  it('answers 304 for a version list the member already holds, and signs it for one who does not', async () => {
    const { call, signed } = routes();
    const params = { registryId: REGISTRY, itemId: ITEM };
    const same = await call(VERSIONS, params, '"7"');
    expect(same.status).toBe(304);
    expect(same.headers.get('etag')).toBe('"7"');
    const stale = await call(VERSIONS, params, '"6"');
    expect(stale.status).toBe(200);
    expect(stale.headers.get('etag')).toBe('"7"');
    expect(signed).toEqual(['versions']);
  });

  it('names the daemon build: the same revision under another build with the same semver is signed again', async () => {
    const { call, signed } = routes();
    for (const [path, params] of [
      [MANIFEST, { registryId: REGISTRY }],
      [VERSIONS, { registryId: REGISTRY, itemId: ITEM }],
    ] as const) {
      const held = (await call(path, params, undefined, '5.0.0+aaa')).headers.get('etag') as string;
      expect((await call(path, params, held, '5.0.0+aaa')).status).toBe(304);
      const upgraded = await call(path, params, held, '5.0.0+bbb');
      expect(upgraded.status).toBe(200);
      expect(upgraded.headers.get('etag')).not.toBe(held);
    }
    expect(signed).toEqual(['manifest', 'manifest', 'versions', 'versions']);
  });

  it('says an item is not offered when the registry refuses it, and lets any other failure through', async () => {
    const params = { registryId: REGISTRY, itemId: ITEM };
    const refusing = routes({
      versionsRevision: async () => {
        throw new RegistryRefusal('item_withdrawn', 'withdrawn');
      },
    });
    await expect(refusing.call(VERSIONS, params)).rejects.toMatchObject({ status: 404, code: 'item_unknown' });
    const broken = routes({
      versionsRevision: async () => {
        throw new Error('disk gone');
      },
    });
    await expect(broken.call(VERSIONS, params)).rejects.toThrow('disk gone');
  });
});

describe('memberFailure', () => {
  it('leaves a failure that is not the domain refusal as it was, for the kernel to answer 500', () => {
    const unexpected = new Error('disk gone');
    expect(memberFailure(unexpected)).toBe(unexpected);
  });

  it('keeps the domain refusals their code and status', () => {
    expect(memberFailure(new RegistryMemberRefusal('share_refused', 'no'))).toMatchObject({ code: 'share_refused' });
    expect(memberFailure(new RegistryRefusal('registry_unknown', 'gone'))).toMatchObject({ status: 404 });
    expect(memberFailure(new RegistryRefusal('name_taken', 'taken'))).toMatchObject({ status: 500 });
  });
});
