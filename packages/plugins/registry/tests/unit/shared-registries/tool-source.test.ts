import { describe, expect, test } from 'bun:test';
import { RegistryItemSourceSchema } from '../../../contract/wire/index.ts';
import { portableSourceRefusal, type RegistryPackage } from '../../../contract/items/package.ts';
import type { RegistryPartProvider } from '../../../contract/items/parts.ts';
import { checkToolSource } from '../../../daemon/lib/shared-registries/tool-source.ts';
import { readItem } from '../../../daemon/lib/shared-registries/freeze.ts';
import { rig } from './support.ts';
import { toolSourceWithFiles as sourceWithFiles } from './tool-source-fixtures.ts';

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
  test('summaries permit ordinary path prose and locate refused secret mappings and values', async () => {
    const subject = await rig({ parts: () => provider(async () => {}) });
    const registry = await subject.service.create({ name: 'Team' });
    const input = RegistryItemSourceSchema.parse(source());
    for (const summary of [
      'Save it to /tmp/out.json',
      'Use /help',
      '~/.aws/config',
      'file: the name',
      'output file: a.txt',
    ])
      expect((await subject.service.previewItem(registry.id, { source: input, summary })).summary).toBe(summary);
    for (const summary of ['Use ${secret:PERSON_PROFILE}', ['ghp', 'fake'.repeat(12)].join('_')])
      await expect(subject.service.previewItem(registry.id, { source: input, summary })).rejects.toThrow(
        'source.summary:1',
      );
  });

  test('ordinary path prose stays whole; personal folders warn the publisher with file and line, never the installer', async () => {
    const subject = await rig({ parts: () => provider(async () => {}) });
    const registry = await subject.service.create({ name: 'Team' });
    const content = [
      'Save it to /tmp/out.json',
      'Use /help',
      '~/.aws/config',
      'file: the name',
      'output file: a.txt',
      '/home/person/project/',
      '/Users/person/project/',
      'C:\\Users\\person\\project\\',
    ].join('\n');
    const input = sourceWithFiles([{ path: 'SKILL.md', content }]);
    const preview = await subject.service.previewItem(registry.id, { source: input, summary: 'Cloud' });
    expect(preview.review.some(entry => entry.text.includes('/tmp/out.json'))).toBe(true);
    expect(preview.warnings.filter(warning => warning.code === 'personal-path').map(warning => warning.text)).toEqual([
      expect.stringContaining('cloud/skill/SKILL.md:6'),
      expect.stringContaining('cloud/skill/SKILL.md:7'),
      expect.stringContaining('cloud/skill/SKILL.md:8'),
    ]);
    await subject.service.addItem(registry.id, { source: input, digest: preview.digest, summary: 'Cloud' });
    const exported = await subject.service.exportRegistry(registry.id, {});
    expect(readItem(exported.items[0]!).warnings.some(warning => warning.code === 'personal-path')).toBe(false);
    expect(JSON.stringify(exported.items[0])).toContain('/home/person/project/');
  });

  test('fresh files publish the next tool version, bind its review and leave identical bytes unchanged', async () => {
    const subject = await rig({ parts: () => provider(async () => {}) });
    const registry = await subject.service.create({ name: 'Team' });
    const files = [{ path: 'SKILL.md', content: '# Cloud instructions' }];
    let itemId: string | undefined;
    for (let version = 1; version <= 2; version++) {
      const input = sourceWithFiles(files, String(version));
      const preview = await subject.service.previewItem(registry.id, { source: input, summary: 'Cloud' });
      expect(preview.version).toBe(version);
      if (version > 1) {
        expect(preview.updateNotice).toBe(`cloud-tools is already in Team. This publishes version ${version}.`);
        expect(preview.changes?.entries.length).toBeGreaterThan(0);
      }
      const published = await subject.service.addItem(registry.id, {
        source: input,
        digest: preview.digest,
        summary: 'Cloud',
      });
      if (itemId === undefined) itemId = published.itemId;
      expect(published.itemId).toBe(itemId);
      expect(published.itemVersion).toBe(version);
    }
    const kept = subject.documents.document.items[0]!;
    expect(kept.versions).toHaveLength(2);
    expect(subject.blobs.blobs.size).toBe(2);
    for (const version of kept.versions) {
      expect(version.source).toEqual({ kind: 'tool', name: 'cloud-tools', digest: version.contentDigest });
      expect(subject.blobs.blobs.get(version.contentDigest)).toContain('# Cloud instructions');
    }
    for (const value of [subject.documents.document, await subject.service.list(), await subject.service.listItems()]) {
      const text = JSON.stringify(value);
      expect(text).not.toContain('# Cloud instructions');
    }
    expect((await subject.service.previewItem(registry.id, { itemId: itemId! })).sameAsVersion).toBe(2);
    const same = sourceWithFiles(files, '2');
    const preview = await subject.service.previewItem(registry.id, { source: same, summary: 'Cloud' });
    expect(preview.updateNotice).toBe('cloud-tools is already in Team. Nothing changed.');
    expect(preview.sameAsCurrent).toBe(true);
    const writes = subject.documents.writes;
    const repeated = await subject.service.addItem(registry.id, {
      source: same,
      digest: preview.digest,
      summary: 'Cloud',
    });
    expect(repeated.itemVersion).toBe(2);
    expect(subject.documents.writes).toBe(writes);
    expect(subject.blobs.blobs.size).toBe(2);
    const nextPreview = await subject.service.previewItem(registry.id, {
      source: sourceWithFiles(files, '3'),
      summary: 'Cloud',
    });
    await expect(
      subject.service.addItem(registry.id, {
        source: sourceWithFiles(files, '4'),
        digest: nextPreview.digest,
        summary: 'Cloud',
      }),
    ).rejects.toThrow('changed since you previewed');
    expect(subject.documents.writes).toBe(writes);
    await subject.service.withdraw(registry.id, itemId!);
    const withdrawnWrites = subject.documents.writes;
    await expect(subject.service.previewItem(registry.id, { source: same, summary: 'Cloud' })).rejects.toThrow(
      'withdrawn',
    );
    await expect(
      subject.service.addItem(registry.id, { source: same, digest: preview.digest, summary: 'Cloud' }),
    ).rejects.toThrow('withdrawn');
    expect(subject.documents.writes).toBe(withdrawnWrites);
  });

  test('a same-name skill or MCP setup is a clash, never a tool update', async () => {
    for (const other of [{ kind: 'skill', skill: 'demo' } as const, { kind: 'mcp', mcp: 'files' } as const]) {
      const subject = await rig({ parts: () => provider(async () => {}) });
      const registry = await subject.service.create({ name: 'Team' });
      const preview = await subject.service.previewItem(registry.id, { source: other, summary: 'Other kind' });
      await subject.service.addItem(registry.id, { source: other, digest: preview.digest, summary: 'Other kind' });
      const input = RegistryItemSourceSchema.parse({ ...source(), name: other.kind === 'skill' ? 'demo' : 'files' });
      const writes = subject.documents.writes;
      await expect(subject.service.previewItem(registry.id, { source: input, summary: 'Tools' })).rejects.toThrow(
        'already in Team as',
      );
      await expect(
        subject.service.addItem(registry.id, { source: input, digest: preview.digest, summary: 'Tools' }),
      ).rejects.toThrow('already in Team as');
      expect(subject.documents.writes).toBe(writes);
      expect(subject.documents.document.items).toHaveLength(1);
      expect(subject.documents.document.items[0]!.kind).toBe(other.kind);
    }
  });

  test('a compact source refuses missing, malformed, different or modified frozen blobs without writes', async () => {
    const subject = await rig({ parts: () => provider(async () => {}) });
    const registry = await subject.service.create({ name: 'Team' });
    const input = RegistryItemSourceSchema.parse(source());
    const preview = await subject.service.previewItem(registry.id, { source: input, summary: 'Cloud' });
    const published = await subject.service.addItem(registry.id, {
      source: input,
      digest: preview.digest,
      summary: 'Cloud',
    });
    const version = subject.documents.document.items[0]!.versions[0]!;
    const text = subject.blobs.blobs.get(version.contentDigest)!;
    const frozen = JSON.parse(text);
    const writes = subject.documents.writes;
    for (const wrong of [
      undefined,
      '{',
      '{}',
      JSON.stringify({ ...frozen, name: 'other' }),
      JSON.stringify({
        ...frozen,
        kind: 'skill',
        package: undefined,
        skill: { files: [{ path: 'SKILL.md', content: '# Skill' }] },
      }),
      JSON.stringify({ ...frozen, package: { ...frozen.package, license: 'BSD' } }),
    ]) {
      if (wrong === undefined) subject.blobs.blobs.delete(version.contentDigest);
      else subject.blobs.blobs.set(version.contentDigest, wrong);
      await expect(subject.service.previewItem(registry.id, { itemId: published.itemId })).rejects.toThrow(
        'frozen tool source',
      );
      expect(subject.documents.writes).toBe(writes);
    }
    subject.blobs.blobs.set(version.contentDigest, text);
    expect((await subject.service.previewItem(registry.id, { itemId: published.itemId })).sameAsVersion).toBe(1);
  });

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
    await expect(subject.service.linkSubject({ source: input }, 'Cloud tools')).rejects.toThrow('signed registry file');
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
    const key = ['ghp', 'fake'.repeat(12)].join('_');
    await expect(
      checkToolSource({ ...pkg, parts: [{ ...pkg.parts[0]!, payload: { [key]: null } }] }, accepts),
    ).rejects.toThrow('package: use secret names only');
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
