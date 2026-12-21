import { beforeAll, describe, expect, test } from 'bun:test';
import { SharedRegistryItemSchema, type SharedRegistryItem } from '../../../contract/wire/shared-registry.ts';
import type { RegistryPartProvider, RegistryPartReceipt } from '../../../contract/items/parts.ts';
import { RegistryPartInstalls } from '../../../daemon/lib/registry-installs/parts.ts';
import { PulledItems } from '../../../daemon/lib/pulls/service.ts';
import {
  EMPTY_REGISTRY_PULLS,
  type RegistryPullsState,
  type RegistryPullsStore,
} from '../../../daemon/lib/pulls/state.ts';
import { RegistryInstallStateError } from '../../../daemon/lib/registry-installs/store.ts';
import { RegistryPullsStateSchema } from '../../../daemon/lib/pulls/state.ts';
import { REGISTRY_ID, crypto, newIdentity, publish, skillItem } from '../../support/registry-fixtures.ts';
import { GOVERNANCE, request, rig } from './service-support.ts';

let identity: Awaited<ReturnType<typeof newIdentity>>;
let other: Awaited<ReturnType<typeof newIdentity>>;
beforeAll(async () => {
  identity = await newIdentity();
  other = await newIdentity();
});

class MemoryPulls implements RegistryPullsStore {
  state: RegistryPullsState = EMPTY_REGISTRY_PULLS;
  failRead: Error | undefined;
  async read(): Promise<RegistryPullsState> {
    if (this.failRead !== undefined) throw this.failRead;
    return structuredClone(this.state);
  }
  async write(state: RegistryPullsState): Promise<void> {
    this.state = structuredClone(state);
  }
}

const PLUGIN_ID = `itm_${'p'.repeat(22)}`;
const pluginItem = (version = 1): SharedRegistryItem =>
  SharedRegistryItemSchema.parse({
    format: 'ferretry-catalog-item',
    version: 1,
    publisher: identity.daemonId,
    registryId: REGISTRY_ID,
    itemId: PLUGIN_ID,
    itemVersion: version,
    name: 'standup',
    summary: 'A code plugin',
    kind: 'plugin',
    package: {
      source: { type: 'registry', publisher: identity.daemonId, registryId: REGISTRY_ID, itemId: PLUGIN_ID, version },
      pin: { digest: `sha256:${'a'.repeat(64)}`, size: 100, publishedAt: '2026-10-31T09:00:00.000Z' },
      license: 'MIT',
      parts: [{ id: 'plugin', kind: 'plugin', name: 'standup', payload: { id: 'standup' } }],
    },
  });

function fixture() {
  const holds = new Map<string, string>();
  const gone = new Set<string>();
  const provider: RegistryPartProvider = {
    kind: 'plugin',
    prepare: async ({ part }) => ({
      view: { destination: 'plugins:standup', fingerprint: 'absent', review: [], warnings: [], placeholders: [] },
      apply: async () => part.payload,
      rollback: async () => undefined,
    }),
    prepareRemove: async () => ({ apply: async () => undefined, rollback: async () => undefined }),
    status: async receipt => (gone.has(String((receipt.state as { id: string }).id)) ? 'removed' : undefined),
    hold: async (receipt: RegistryPartReceipt, reason) => {
      const id = String((receipt.state as { id: string }).id);
      if (reason === undefined) holds.delete(id);
      else holds.set(id, reason);
    },
  };
  const parts = new RegistryPartInstalls(kind => (kind === 'plugin' ? provider : undefined));
  const pulls = new MemoryPulls();
  const r = rig({ parts, pulls });
  const items = new PulledItems({
    crypto,
    installs: r.store,
    store: pulls,
    parts,
    now: () => Date.parse('2026-12-21T10:00:00Z'),
  });
  return { ...r, holds, gone, pulls, items, provider };
}
type Fixture = ReturnType<typeof fixture>;

async function installPlugin(subject: Fixture, revision = 1): Promise<void> {
  const preview = await subject.service.preview(
    'machine',
    await request(identity, pluginItem(), { scope: 'machine' }, { revision }),
  );
  await subject.service.apply('machine', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
}

const listOf = async (publisher = identity) =>
  (await publish(publisher, [], { withdrawn: [PLUGIN_ID], revision: 2 })).signedManifest;

describe('a publisher withdraws an installed item', () => {
  test('the install is marked withdrawn, and its code plugin is parked at once', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const answer = await subject.items.report(await listOf());
    expect(answer.parked).toBe(1);
    expect(answer.withdrawn.map(entry => entry.itemId)).toEqual([PLUGIN_ID]);
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
    expect((await subject.inner.list()).installs[0]?.withdrawn).toBe(true);
  });

  test('saying it again changes nothing; an older list cannot undo it', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    await subject.items.report(await listOf());
    const older = (await publish(identity, [], { revision: 1 })).signedManifest;
    const answer = await subject.items.report(older);
    expect(answer.withdrawn).toHaveLength(1);
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
  });

  test('a newer list that has the item again lets the plugin run and drops the flag', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    const relisted = (await publish(identity, [pluginItem()], { revision: 3 })).signedManifest;
    const answer = await subject.items.report(relisted);
    expect(answer).toEqual({ withdrawn: [], parked: 0 });
    expect(subject.holds.has('standup')).toBe(false);
    expect((await subject.inner.list()).installs[0]?.withdrawn).toBeUndefined();
  });

  test('a list from a registry it never installed from changes nothing', async () => {
    const subject = fixture();
    const unknown = (await publish(identity, [], { withdrawn: [PLUGIN_ID], registryId: `cat_${'z'.repeat(22)}` }))
      .signedManifest;
    expect(await subject.items.report(unknown)).toEqual({ withdrawn: [], parked: 0 });
    expect(subject.pulls.state).toEqual(EMPTY_REGISTRY_PULLS);
  });

  test('a list from another machine for a registry it is pinned to is refused', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await expect(subject.items.report(await listOf(other))).rejects.toMatchObject({
      code: 'registry_publisher_changed',
    });
  });

  test('a list whose signature does not hold is refused', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const signed = await listOf();
    const forged = { ...signed, manifest: { ...signed.manifest, withdrawn: [] } };
    await expect(subject.items.report(forged)).rejects.toMatchObject({ code: 'registry_signature_invalid' });
  });

  test('a plugin the person already removed is not held', async () => {
    const subject = fixture();
    await installPlugin(subject);
    subject.gone.add('standup');
    expect((await subject.items.report(await listOf())).parked).toBe(0);
    expect(subject.holds.size).toBe(0);
  });

  test('a provider that no longer owns the plugin is passed over', async () => {
    const subject = fixture();
    await installPlugin(subject);
    subject.provider.hold = async () => {
      throw new Error('does not own');
    };
    expect((await subject.items.report(await listOf())).parked).toBe(0);
  });

  test('it cannot be installed again', async () => {
    const subject = fixture();
    const manifest = (await publish(identity, [], { withdrawn: [PLUGIN_ID] })).signedManifest;
    await expect(
      subject.service.preview('machine', {
        signedManifest: manifest,
        item: pluginItem(),
        target: { scope: 'machine' },
      }),
    ).rejects.toMatchObject({ code: 'registry_item_withdrawn' });
  });

  test('a damaged pulls file hides no install from the list', async () => {
    const subject = fixture();
    await installPlugin(subject);
    subject.pulls.failRead = new RegistryInstallStateError('pulls.json is not JSON');
    const { installs } = await subject.inner.list();
    expect(installs).toHaveLength(1);
    expect(installs[0]?.withdrawn).toBeUndefined();
  });
});

describe('blocking a publisher', () => {
  const block = (subject: Fixture) => subject.items.block({ publisher: identity.daemonId, name: 'kirin-box' });

  test('parks its plugins at once and says who is blocked', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const answer = await block(subject);
    expect(answer.changed).toBe(1);
    expect(answer.blocked.map(entry => entry.name)).toEqual(['kirin-box']);
    expect(subject.holds.get('standup')).toBe('You blocked plugins from kirin-box');
    expect((await subject.items.list()).blocked).toHaveLength(1);
  });

  test('blocking twice keeps the first record', async () => {
    const subject = fixture();
    const first = await block(subject);
    const second = await subject.items.block({ publisher: identity.daemonId, name: 'a new name' });
    expect(second.blocked).toEqual(first.blocked);
  });

  test('refuses a new plugin from that publisher with a plain sentence, but not a skill', async () => {
    const subject = fixture();
    await block(subject);
    await expect(
      subject.service.preview('machine', await request(identity, pluginItem(), { scope: 'machine' })),
    ).rejects.toMatchObject({
      code: 'registry_publisher_blocked',
      message: expect.stringContaining('You blocked plugins from kirin-box'),
    });
    const skill = skillItem(identity.daemonId);
    const preview = await subject.service.preview(
      'project',
      await request(identity, skill, { scope: 'project', projectRoot: '/work/app', harness: 'claude' }),
    );
    expect(preview.provenance.itemId).toBe(skill.itemId);
  });

  test('another publisher is not blocked', async () => {
    const subject = fixture();
    await subject.items.block({ publisher: other.daemonId, name: 'someone else' });
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(), { scope: 'machine' }),
    );
    expect(preview.provenance.source).toBe('registry');
  });

  test('unblocking lets its plugins run again, unless one was withdrawn', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await block(subject);
    const answer = await subject.items.unblock(identity.daemonId);
    expect(answer.blocked).toEqual([]);
    expect(subject.holds.size).toBe(0);
    await subject.items.report(await listOf());
    await block(subject);
    await subject.items.unblock(identity.daemonId);
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
  });

  test('unblocking a publisher that is not blocked changes nothing', async () => {
    const subject = fixture();
    expect(await subject.items.unblock(identity.daemonId)).toEqual({ blocked: [], changed: 0 });
    expect(subject.pulls.state).toEqual(EMPTY_REGISTRY_PULLS);
  });

  test('a machine that blocks too many publishers is told to unblock one', async () => {
    const subject = fixture();
    const blocked = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [
        `fy_daemon_${String(index).padStart(43, 'A')}`,
        { name: 'n', at: '2026-12-01T00:00:00.000Z' },
      ]),
    );
    subject.pulls.state = { ...EMPTY_REGISTRY_PULLS, blocked };
    await expect(block(subject)).rejects.toMatchObject({ code: 'registry_install_conflict' });
  });

  test('a damaged pulls file refuses a plugin install rather than guessing', async () => {
    const subject = fixture();
    subject.pulls.failRead = new RegistryInstallStateError('pulls.json is not JSON');
    await expect(
      subject.service.preview('machine', await request(identity, pluginItem(), { scope: 'machine' })),
    ).rejects.toThrow('pulls.json is not JSON');
  });
});

describe('the pulls record', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const publisher = (index: number) => `fy_daemon_${String(index).padStart(43, 'A')}`;
  const blockedOf = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [publisher(index), { name: 'n', at }]));

  test('reads what it writes, and holds at most 200 publishers', () => {
    expect(RegistryPullsStateSchema.safeParse({ ...EMPTY_REGISTRY_PULLS, blocked: blockedOf(200) }).success).toBe(true);
    expect(RegistryPullsStateSchema.safeParse({ ...EMPTY_REGISTRY_PULLS, blocked: blockedOf(201) }).success).toBe(
      false,
    );
  });
});
