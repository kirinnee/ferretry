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

const OTHER_REGISTRY = `cat_${'o'.repeat(22)}` as const;
const OTHER_ITEM = `itm_${'q'.repeat(22)}`;
const otherPlugin = (): SharedRegistryItem =>
  SharedRegistryItemSchema.parse({
    ...pluginItem(),
    publisher: other.daemonId,
    registryId: OTHER_REGISTRY,
    itemId: OTHER_ITEM,
    name: 'other-plugin',
    package: {
      source: {
        type: 'registry',
        publisher: other.daemonId,
        registryId: OTHER_REGISTRY,
        itemId: OTHER_ITEM,
        version: 1,
      },
      pin: { digest: `sha256:${'b'.repeat(64)}`, size: 100, publishedAt: '2026-10-31T09:00:00.000Z' },
      license: 'MIT',
      parts: [{ id: 'plugin', kind: 'plugin', name: 'other-plugin', payload: { id: 'other' } }],
    },
  });

function fixture() {
  const holds = new Map<string, string>();
  const gone = new Set<string>();
  /** Holds back a plugin's write, so a test can put a block in the middle of an install. */
  const gate: { wait: Promise<void> | undefined; entered: (() => void) | undefined } = {
    wait: undefined,
    entered: undefined,
  };
  const provider: RegistryPartProvider = {
    kind: 'plugin',
    prepare: async ({ part }) => ({
      view: {
        destination: `plugins:${String((part.payload as { id: string }).id)}`,
        fingerprint: 'absent',
        review: [],
        warnings: [],
        placeholders: [],
      },
      apply: async () => {
        gate.entered?.();
        await gate.wait;
        return part.payload;
      },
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
  let items!: PulledItems;
  const r = rig({ parts, pulls, relisted: () => items.relisted() });
  items = new PulledItems({
    crypto,
    installs: r.store,
    store: pulls,
    parts,
    exclusive: work => r.inner.exclusive(work),
    now: () => Date.parse('2026-12-21T10:00:00Z'),
  });
  return { ...r, holds, gone, pulls, items, provider, gate };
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
    expect((await subject.inner.list()).installs[0]?.codePlugin).toBe(true);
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
    expect(answer).toEqual({ withdrawn: [], parked: 0, incomplete: 0 });
    expect(subject.holds.has('standup')).toBe(false);
    expect((await subject.inner.list()).installs[0]?.withdrawn).toBeUndefined();
  });

  test('an accepted list that just leaves the item out keeps the withdrawal', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    const silent = (await publish(identity, [], { revision: 3 })).signedManifest;
    const answer = await subject.items.report(silent);
    expect(answer.withdrawn.map(entry => entry.itemId)).toEqual([PLUGIN_ID]);
    expect(subject.pulls.state.withdrawn).toHaveLength(1);
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
  });

  test('a list at the same revision that has the item does not lift the withdrawal', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    const same = (await publish(identity, [pluginItem()], { revision: 2 })).signedManifest;
    expect((await subject.items.report(same)).withdrawn).toHaveLength(1);
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
  });

  test('an install committed from a strictly newer list that has the item again lifts the withdrawal and the hold', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(2), { scope: 'machine' }, { revision: 3 }),
    );
    await subject.service.apply('machine', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
    expect(subject.pulls.state.withdrawn).toEqual([]);
    expect(subject.holds.has('standup')).toBe(false);
    expect((await subject.inner.list()).installs.every(install => install.withdrawn === undefined)).toBe(true);
  });

  test('a relisting whose second write fails still installs, says so, and boot finishes it', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(2), { scope: 'machine' }, { revision: 3 }),
    );
    const write = subject.pulls.write.bind(subject.pulls);
    subject.pulls.write = async () => {
      throw new Error('disk full');
    };
    const installed = await subject.service.apply(
      'machine',
      { previewId: preview.previewId, secretBindings: {} },
      GOVERNANCE,
    );
    expect(installed.install.installId).toBeDefined();
    expect(installed.notes.join(' ')).toContain('withdrawal could not be lifted yet');
    expect(subject.pulls.state.withdrawn).toHaveLength(1);
    // The verified relisting revision is part of the committed install, so the daemon starting again finishes the job.
    subject.pulls.write = write;
    expect((await subject.items.settle()).incomplete).toBe(0);
    expect(subject.pulls.state.withdrawn).toEqual([]);
    expect(subject.holds.has('standup')).toBe(false);
  });

  test('a withdrawal recorded by a newer list than the install came from is not lifted by that install', async () => {
    const subject = fixture();
    await installPlugin(subject, 1);
    await subject.items.report(await listOf());
    expect((await subject.items.settle()).parked).toBe(1);
    expect(subject.pulls.state.withdrawn).toHaveLength(1);
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
  });

  test('a list from a registry it never installed from changes nothing', async () => {
    const subject = fixture();
    const unknown = (await publish(identity, [], { withdrawn: [PLUGIN_ID], registryId: `cat_${'z'.repeat(22)}` }))
      .signedManifest;
    expect(await subject.items.report(unknown)).toEqual({ withdrawn: [], parked: 0, incomplete: 0 });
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

  test('a plugin that cannot be parked is reported as incomplete, and tried again on the next pass and at boot', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const hold = subject.provider.hold!;
    subject.provider.hold = async () => {
      throw new Error('the hold record could not be written');
    };
    const answer = await subject.items.report(await listOf());
    expect(answer.parked).toBe(0);
    expect(answer.incomplete).toBe(1);
    expect(subject.holds.size).toBe(0);
    subject.provider.hold = hold;
    expect(await subject.items.settle()).toEqual({ parked: 1, incomplete: 0 });
    expect(subject.holds.get('standup')).toBe('Withdrawn by its publisher');
  });

  test('a recorded plugin whose provider cannot hold it is incomplete, never a silent success', async () => {
    const subject = fixture();
    await installPlugin(subject);
    delete (subject.provider as { hold?: unknown }).hold;
    const answer = await subject.items.report(await listOf());
    expect(answer.parked).toBe(0);
    expect(answer.incomplete).toBe(1);
  });

  test('a block says how many plugins of THAT publisher it could not park, and a reload can ask', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const preview = await subject.service.preview(
      'machine',
      await request(other, otherPlugin(), { scope: 'machine' }, { registryId: OTHER_REGISTRY }),
    );
    await subject.service.apply('machine', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
    const hold = subject.provider.hold!;
    // The OTHER publisher's plugin cannot be held; the one being blocked can.
    subject.provider.hold = async (receipt, reason) => {
      if (String((receipt.state as { id: string }).id) === 'other') throw new Error('stop failed');
      await hold(receipt, reason);
    };
    const answer = await subject.items.block({ publisher: identity.daemonId, name: 'studio-box' });
    expect(answer.incomplete).toBe(0);
    expect(answer.blocked[0]?.incomplete).toBeUndefined();
    const blockingOther = await subject.items.block({ publisher: other.daemonId, name: 'other-box' });
    expect(blockingOther.incomplete).toBe(1);
    const listed = await subject.items.list();
    expect(listed.blocked.find(entry => entry.publisher === other.daemonId)?.incomplete).toBe(1);
    expect(listed.blocked.find(entry => entry.publisher === identity.daemonId)?.incomplete).toBeUndefined();
    subject.provider.hold = hold;
    expect(await subject.items.settle()).toEqual({ parked: 2, incomplete: 0 });
    expect((await subject.items.list()).blocked.every(entry => entry.incomplete === undefined)).toBe(true);
  });

  test('a block records its parking as pending in the same write, so a failed count write still reads as not fully blocked', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const write = subject.pulls.write.bind(subject.pulls);
    let writes = 0;
    subject.pulls.write = async state => {
      writes += 1;
      if (writes > 1) throw new Error('disk full');
      await write(state);
    };
    await expect(subject.items.block({ publisher: identity.daemonId, name: 'studio-box' })).rejects.toThrow(
      'disk full',
    );
    // The first write is the block itself, and it already says one plugin is not confirmed parked.
    const listed = await subject.items.list();
    expect(listed.blocked.map(entry => [entry.publisher, entry.incomplete])).toEqual([[identity.daemonId, 1]]);
    subject.pulls.write = write;
    expect(await subject.items.settle()).toEqual({ parked: 1, incomplete: 0 });
    expect((await subject.items.list()).blocked[0]?.incomplete).toBeUndefined();
  });

  test('a block of a publisher with no plugin installed has nothing pending', async () => {
    const subject = fixture();
    const answer = await subject.items.block({ publisher: other.daemonId, name: 'other-box' });
    expect(answer.blocked[0]?.incomplete).toBeUndefined();
    expect(subject.pulls.state.blocked[other.daemonId]?.incomplete).toBeUndefined();
  });

  test('a block that could not park every plugin says so, and a later pass finishes it', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const hold = subject.provider.hold!;
    subject.provider.hold = async () => {
      throw new Error('stop failed');
    };
    const answer = await subject.items.block({ publisher: identity.daemonId, name: 'studio-box' });
    expect(answer.incomplete).toBe(1);
    subject.provider.hold = hold;
    expect((await subject.items.unblock(other.daemonId)).incomplete).toBe(0);
    expect(subject.holds.get('standup')).toBe('You blocked plugins from studio-box');
  });

  test('an older signed list than an accepted install revision changes nothing', async () => {
    const subject = fixture();
    await installPlugin(subject, 5);
    const older = (await publish(identity, [], { withdrawn: [PLUGIN_ID], revision: 3 })).signedManifest;
    const answer = await subject.items.report(older);
    expect(answer.withdrawn).toEqual([]);
    expect(subject.holds.size).toBe(0);
    expect(subject.pulls.state.withdrawn).toEqual([]);
  });

  test('the revision floor survives an uninstall', async () => {
    const subject = fixture();
    await installPlugin(subject, 5);
    const installId = (await subject.inner.list()).installs[0]!.installId;
    await subject.service.remove('machine', installId, GOVERNANCE, { claim: () => false, agent: false });
    const older = (await publish(identity, [], { withdrawn: [PLUGIN_ID], revision: 4 })).signedManifest;
    await subject.items.report(older);
    expect(subject.pulls.state.revisions).toEqual({});
    await subject.items.report((await publish(identity, [], { withdrawn: [PLUGIN_ID], revision: 6 })).signedManifest);
    expect(subject.pulls.state.revisions).toEqual({ [REGISTRY_ID]: 6 });
  });

  test('a withdrawal this machine already knows refuses an install reviewed from an older list, at apply', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(2), { scope: 'machine' }, { revision: 1 }),
    );
    await subject.items.report(await listOf());
    await expect(
      subject.service.apply('machine', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE),
    ).rejects.toMatchObject({ code: 'registry_item_withdrawn' });
  });

  test('a withdrawal this machine already knows refuses a preview made from an older list', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    await expect(
      subject.service.preview('machine', await request(identity, pluginItem(2), { scope: 'machine' }, { revision: 1 })),
    ).rejects.toMatchObject({ code: 'registry_item_withdrawn' });
  });

  test('only a newer signed list that has the item again lets it be installed', async () => {
    const subject = fixture();
    await installPlugin(subject);
    await subject.items.report(await listOf());
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(2), { scope: 'machine' }, { revision: 3 }),
    );
    expect(preview.provenance.itemId).toBe(PLUGIN_ID);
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
  const block = (subject: Fixture) => subject.items.block({ publisher: identity.daemonId, name: 'studio-box' });

  test('parks its plugins at once and says who is blocked', async () => {
    const subject = fixture();
    await installPlugin(subject);
    const answer = await block(subject);
    expect(answer.changed).toBe(1);
    expect(answer.blocked.map(entry => entry.name)).toEqual(['studio-box']);
    expect(subject.holds.get('standup')).toBe('You blocked plugins from studio-box');
    expect((await subject.items.list()).blocked).toHaveLength(1);
  });

  test('blocking twice keeps the first record', async () => {
    const subject = fixture();
    const first = await block(subject);
    const second = await subject.items.block({ publisher: identity.daemonId, name: 'a new name' });
    expect(second.blocked).toEqual(first.blocked);
  });

  test('a block covers an install already reviewed: apply refuses it and writes nothing', async () => {
    const subject = fixture();
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(), { scope: 'machine' }),
    );
    await block(subject);
    await expect(
      subject.service.apply('machine', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE),
    ).rejects.toMatchObject({ code: 'registry_publisher_blocked' });
    expect((await subject.inner.list()).installs).toEqual([]);
  });

  test('a block that succeeds covers an install in flight: it waits for the write, then parks what landed', async () => {
    const subject = fixture();
    const preview = await subject.service.preview(
      'machine',
      await request(identity, pluginItem(), { scope: 'machine' }),
    );
    let release: () => void = () => undefined;
    subject.gate.wait = new Promise<void>(resolve => (release = resolve));
    const entered = new Promise<void>(resolve => (subject.gate.entered = resolve));
    const installing = subject.service.apply(
      'machine',
      { previewId: preview.previewId, secretBindings: {} },
      GOVERNANCE,
    );
    await entered;
    let blocked = false;
    const blocking = block(subject).then(answer => {
      blocked = true;
      return answer;
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(blocked).toBe(false);
    release();
    await installing;
    const answer = await blocking;
    expect(answer.changed).toBe(1);
    expect(subject.holds.get('standup')).toBe('You blocked plugins from studio-box');
  });

  test('refuses a new plugin from that publisher with a plain sentence, but not a skill', async () => {
    const subject = fixture();
    await block(subject);
    await expect(
      subject.service.preview('machine', await request(identity, pluginItem(), { scope: 'machine' })),
    ).rejects.toMatchObject({
      code: 'registry_publisher_blocked',
      message: expect.stringContaining('You blocked plugins from studio-box'),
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
    expect(await subject.items.unblock(identity.daemonId)).toEqual({ blocked: [], changed: 0, incomplete: 0 });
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
