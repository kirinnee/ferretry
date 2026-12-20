import { describe, it } from 'bun:test';
import should from 'should';
import { RegistryRefusal } from '../../../daemon/lib/shared-registries/refusal.ts';
import { crypto, rig } from './support.ts';

const SKILL = { kind: 'skill', skill: 'demo' } as const;

describe('SharedRegistryService: ids and frozen copies', () => {
  it('gives up when the random source keeps spelling the placeholder id', async () => {
    const placeholderSource = Object.assign(Object.create(crypto), { randomBytes: () => new Uint8Array(16) });
    const r = await rig({ crypto: placeholderSource });
    await r.service.create({ name: 'Team' }).should.be.rejectedWith(/placeholder id three times/u);
  });

  it('refuses a frozen version whose digest no longer matches the one the registry lists', async () => {
    const r = await rig();
    const registry = await r.service.create({ name: 'Team' });
    const preview = await r.service.previewItem(registry.id, { source: SKILL });
    const added = await r.service.addItem(registry.id, { source: SKILL, digest: preview.digest });
    const document = r.documents.document;
    r.documents.document = {
      ...document,
      items: document.items.map(item => ({
        ...item,
        versions: item.versions.map(version => ({
          ...version,
          bindings: Object.fromEntries(
            Object.entries(version.bindings).map(([id, binding]) => [
              id,
              { ...binding, digest: `sha256:${'0'.repeat(64)}` },
            ]),
          ),
        })),
      })),
    };
    const failure = await r.service.frozenItem(registry.id, added.itemId, 1).then(
      () => undefined,
      (error: unknown) => error,
    );
    should(failure).be.instanceOf(RegistryRefusal);
    should((failure as RegistryRefusal).refusal).equal('store_damaged');
    should((failure as RegistryRefusal).message).match(/no longer matches its digest/u);
  });
});
