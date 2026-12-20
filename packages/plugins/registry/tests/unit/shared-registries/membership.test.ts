import { describe, it } from 'bun:test';
import should from 'should';
import type { RegistryMembership } from '../../../daemon/lib/shared-registries/service.ts';
import { rig } from './support.ts';

/** Deleting a registry tells the people it was shared with, before the registry's own file changes. */

class RecordingMembership implements RegistryMembership {
  readonly forgotten: string[] = [];
  readonly order: string[] = [];
  failure: Error | undefined;

  async forgetRegistry(registryId: string): Promise<void> {
    this.order.push('forget');
    if (this.failure !== undefined) throw this.failure;
    this.forgotten.push(registryId);
  }
}

describe('SharedRegistryService.remove and the people a registry is shared with', () => {
  it('deletes a registry on a machine that shares with nobody, with no membership wired', async () => {
    const r = await rig();
    const registry = await r.service.create({ name: 'Team' });

    should(await r.service.remove(registry.id)).deepEqual({ registryId: registry.id });

    should(r.documents.document.registries).have.length(0);
  });

  it('tells the membership which registry is going, once', async () => {
    const membership = new RecordingMembership();
    const r = await rig({ membership });
    const registry = await r.service.create({ name: 'Team' });
    const other = await r.service.create({ name: 'Other' });

    const deleted = await r.service.remove(registry.id);

    should(deleted).deepEqual({ registryId: registry.id });
    should(membership.forgotten).deepEqual([registry.id]);
    should(r.documents.document.registries.map(entry => entry.id)).deepEqual([other.id]);
  });

  it('tells the membership BEFORE the registry’s own file is written', async () => {
    const membership = new RecordingMembership();
    const r = await rig({ membership });
    const registry = await r.service.create({ name: 'Team' });
    const originalWrite = r.documents.write.bind(r.documents);
    r.documents.write = async document => {
      membership.order.push('write');
      await originalWrite(document);
    };

    await r.service.remove(registry.id);

    should(membership.order).deepEqual(['forget', 'write']);
  });

  it('leaves the registry in place when the membership cannot forget it, and says why', async () => {
    const membership = new RecordingMembership();
    const r = await rig({ membership });
    const registry = await r.service.create({ name: 'Team' });
    const writes = r.documents.writes;
    membership.failure = new Error('members.json is read-only');

    const thrown = await r.service.remove(registry.id).then(
      () => undefined,
      (error: unknown) => error,
    );

    should((thrown as Error).message).equal('members.json is read-only');
    should(r.documents.writes).equal(writes);
    should(r.documents.document.registries.map(entry => entry.id)).deepEqual([registry.id]);
  });

  it('deletes it on a retry once the membership can forget it', async () => {
    const membership = new RecordingMembership();
    const r = await rig({ membership });
    const registry = await r.service.create({ name: 'Team' });
    membership.failure = new Error('read-only');
    await r.service.remove(registry.id).catch(() => undefined);
    membership.failure = undefined;

    await r.service.remove(registry.id);

    should(membership.forgotten).deepEqual([registry.id]);
    should(r.documents.document.registries).have.length(0);
  });

  it('does not tell the membership about a registry that does not exist', async () => {
    const membership = new RecordingMembership();
    const r = await rig({ membership });

    const thrown = await r.service.remove(`cat_${'z'.repeat(22)}`).then(
      () => undefined,
      (error: unknown) => error,
    );

    should(thrown).have.property('refusal', 'registry_unknown');
    should(membership.order).deepEqual([]);
  });
});
