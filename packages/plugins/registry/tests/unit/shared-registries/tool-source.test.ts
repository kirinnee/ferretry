import { describe, expect, test } from 'bun:test';
import { RegistryItemSourceSchema } from '../../../contract/wire/index.ts';
import { portableSourceRefusal, type RegistryPackage } from '../../../contract/items/package.ts';
import type { RegistryPartProvider } from '../../../contract/items/parts.ts';
import { checkToolSource } from '../../../daemon/lib/shared-registries/tool-source.ts';
import { rig } from './support.ts';

const source = () => ({
  kind: 'tool' as const,
  name: 'cloud-tools',
  package: {
    source: {
      type: 'public' as const,
      url: 'https://example.invalid/tools',
      namespace: 'example/tools',
      revision: '1',
      signedByPerson: false as const,
    },
    pin: { digest: `sha256:${'a'.repeat(64)}`, size: 10, publishedAt: '2026-10-31T09:00:00.000Z' },
    license: 'MIT',
    parts: [{ id: 'tools', kind: 'tool', name: 'Cloud tools', payload: { tools: [] } }],
  },
});

const provider = (check: RegistryPartProvider['check']): RegistryPartProvider => ({
  kind: 'tool',
  check,
  prepare: async () => {
    throw new Error('never prepare during publication');
  },
  prepareRemove: async () => {
    throw new Error('never remove during publication');
  },
});

describe('portable tool publisher source', () => {
  test('tool bundles use signed registry files and refuse download links without writing', async () => {
    const subject = await rig({ parts: () => provider(async () => {}) });
    const input = RegistryItemSourceSchema.parse(source());
    const before = subject.documents.writes;
    await expect(subject.service.linkSubject({ source: input }, 'Cloud tools')).rejects.toThrow('signed registry file');
    expect(subject.documents.writes).toBe(before);
    const registry = await subject.service.create({ name: 'Team' });
    const preview = await subject.service.previewItem(registry.id, { source: input, summary: 'Cloud tools' });
    const published = await subject.service.addItem(registry.id, {
      source: input,
      digest: preview.digest,
      summary: 'Cloud tools',
    });
    const writes = subject.documents.writes;
    await expect(subject.service.linkSubject({ itemId: published.itemId, version: 1 })).rejects.toThrow(
      'signed registry file',
    );
    expect(subject.documents.writes).toBe(writes);
  });

  test('runs the owner check before preview, freezes the exact reviewed bytes and checks again before signing', async () => {
    const checked: unknown[] = [];
    let on = true;
    const partOwner = provider(async part => {
      checked.push(part.payload);
    });
    const subject = await rig({ parts: () => (on ? partOwner : undefined) });
    const registry = await subject.service.create({ name: 'Team' });
    const input = RegistryItemSourceSchema.parse(source());
    const preview = await subject.service.previewItem(registry.id, { source: input, summary: 'Cloud tools together' });
    expect(checked).toEqual([input.kind === 'tool' ? input.package.parts[0]!.payload : undefined]);
    expect(preview.kind).toBe('tool');
    expect(preview.review.map(entry => entry.text).join('\n')).toContain('"tools": []');
    const published = await subject.service.addItem(registry.id, {
      source: input,
      digest: preview.digest,
      summary: 'Cloud tools together',
    });
    expect(published.item.kind).toBe('tool');
    const exported = await subject.service.exportRegistry(registry.id, {});
    expect(exported.items[0]).toMatchObject({ kind: 'tool', name: 'cloud-tools', package: source().package });
    expect((await subject.service.signedVersions(registry.id, published.itemId)).versions.current).toBe(1);
    expect(checked.length).toBeGreaterThanOrEqual(4);
    on = false;
    await expect(subject.service.exportRegistry(registry.id, {})).rejects.toThrow('Turn on Tools');
    await expect(subject.service.signedVersions(registry.id, published.itemId)).rejects.toThrow('Turn on Tools');
  });

  test('Tools off, an absent check, wrong part kinds, unsafe metadata and the owner’s refusal stop publication', async () => {
    const pkg = source().package as RegistryPackage;
    await expect(checkToolSource(pkg, undefined)).rejects.toThrow('Turn on Tools');
    await expect(checkToolSource(pkg, () => provider(undefined))).rejects.toThrow('Turn on Tools');
    const accepts = () => provider(async () => {});
    await expect(checkToolSource({ ...pkg, parts: [{ ...pkg.parts[0]!, kind: 'plugin' }] }, accepts)).rejects.toThrow(
      'one tool part',
    );
    await expect(
      checkToolSource({ ...pkg, parts: [pkg.parts[0]!, { ...pkg.parts[0]!, id: 'second' }] }, accepts),
    ).rejects.toThrow('one tool part');
    await expect(checkToolSource({ ...pkg, license: '/home/person/private' }, accepts)).rejects.toThrow(
      'path on this machine',
    );
    await expect(checkToolSource({ ...pkg, license: ['ghp', 'fake'.repeat(12)].join('_') }, accepts)).rejects.toThrow(
      'raw credential',
    );
    await expect(
      checkToolSource(pkg, () =>
        provider(async () => {
          throw new Error('invalid bundle');
        }),
      ),
    ).rejects.toThrow('invalid bundle');
    await expect(
      checkToolSource(pkg, () =>
        provider(async () => {
          throw 'invalid';
        }),
      ),
    ).rejects.toThrow('cannot be installed');
  });

  test('nested multiline paths, local references and secret-store mappings are refused; remote URLs and slot names are portable', () => {
    for (const value of [
      '/work/project/private',
      'notes\n/home/person/private',
      'C:\\Users\\person',
      '~/private',
      'path:relative',
      'file:local',
    ])
      expect(portableSourceRefusal({ nested: [value] })).toContain('path on this machine');
    expect(portableSourceRefusal({ content: '${secret:PERSON_PROFILE}' })).toContain('local secret mappings');
    expect(
      portableSourceRefusal({
        names: ['AWS_PROFILE'],
        url: 'https://example.invalid/tool',
        ref: 'github:example/tools/commit',
        none: null,
        value: 1,
      }),
    ).toBeUndefined();
  });
});

test('signing binds the revision reviewed by the owner', async () => {
  const subject = await rig();
  const registry = await subject.service.create({ name: 'Team' });
  await subject.service.update(registry.id, { description: 'changed after preview' });
  await expect(subject.service.exportRegistry(registry.id, { revision: registry.revision })).rejects.toThrow(
    'changed after review',
  );
});
