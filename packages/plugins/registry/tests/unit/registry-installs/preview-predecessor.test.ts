import { expect, test } from 'bun:test';
import type { RegistryInstallPreview, RegistryReviewItem } from '../../../contract/wire/index.ts';
import type { RegistryPublicRead } from '../../../daemon/lib/registry-installs/public-read.ts';
import { GOVERNANCE, STEP_UP, projectTarget, rig } from './service-support.ts';

for (const kind of ['skill', 'mcp'] as const) {
  for (const change of ['none-to-one', 'one-to-other', 'one-to-removed'] as const) {
    test(`${kind}: ${change} requires a fresh review before any write`, async () => {
      let version = 1;
      const target = kind === 'mcp' ? { scope: 'machine' as const } : projectTarget();
      const r = rig({
        publicReader: {
          read: async (): Promise<RegistryPublicRead> => {
            const item: RegistryReviewItem =
              kind === 'skill'
                ? {
                    kind,
                    name: 'example',
                    summary: 'Example',
                    skill: { files: [{ path: 'SKILL.md', content: `Version ${version}` }] },
                  }
                : {
                    kind,
                    name: 'example',
                    summary: 'Example',
                    mcp: { transport: 'command', command: 'npx', args: ['-y', `example@${version}.0.0`], env: {} },
                  };
            return {
              kind: 'public',
              item,
              provenance: {
                source: 'public',
                url: 'https://example.org/example/SKILL.md',
                namespace: 'example.org',
                revision: `${version}.0.0`,
                signedByPerson: false,
                sourceKey: `same-${kind}`,
                kind,
                name: 'example',
                digest: `sha256:${String(version).repeat(64)}`,
              },
            };
          },
        },
      });
      const review = () =>
        r.service.previewPublic(target.scope, {
          public: { type: 'https', url: 'https://example.org/example/SKILL.md' },
          target,
        });
      const apply = (preview: RegistryInstallPreview) =>
        r.service.apply(target.scope, { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE);
      const initial = change === 'none-to-one' ? undefined : await apply(await review());
      version = 2;
      const stale = await review();
      if (change === 'one-to-removed') {
        if (initial === undefined) throw new Error('initial install missing');
        await r.service.remove(target.scope, initial.install.installId, GOVERNANCE, STEP_UP);
      } else {
        version = 3;
        await apply(await review());
      }
      const before = structuredClone(r.store.state);
      const writes = r.store.writes;
      const files = structuredClone(r.folders.folders);
      const components = structuredClone(r.fleet.components);
      await expect(apply(stale)).rejects.toThrow('This changed since you read it. Open it again.');
      expect(r.store.state).toEqual(before);
      expect(r.store.writes).toBe(writes);
      expect(r.folders.folders).toEqual(files);
      expect(r.fleet.components).toEqual(components);
    });
  }
}
