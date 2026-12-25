/**
 * No database of ours is a private place, so a put-back has no private database to look at: a private file's form is
 * read from its first bytes (`copy-skips.ts` `privateFormats`), which only a json or jsonl file has. This test turns red
 * the day a plugin declares a sqlite file private; whoever does must then teach the put-back to read that form too
 * (or leave the file out of this rule, in words).
 */
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { defineState } from '../../../contract/define.ts';
import { placeCovers } from '../../../contract/copies.ts';
import { definePlugin } from '../../../manifest/index.ts';
import type { Manifest } from '../../../manifest/types.ts';
import { privatePlaces } from '../../../manifest/privacy.ts';

type Source = Pick<Manifest, 'id' | 'privacy' | 'data'>;

/** Every state file of these manifests that is a database AND lies in a private place: `plugin/path`. */
function privateDatabases(manifests: readonly Source[]): readonly string[] {
  const found: string[] = [];
  for (const manifest of manifests) {
    const places = privatePlaces(manifest);
    for (const def of manifest.data?.state ?? []) {
      if (def.store !== 'sqlite' && def.store !== 'sqlite-cache') continue;
      const place = `state/${manifest.id}/${def.path.endsWith('/*') ? def.path.slice(0, -2) : def.path}`;
      if (places.some(declared => placeCovers(declared, place))) found.push(`${manifest.id}/${def.path}`);
    }
  }
  return found;
}

const registry = new URL('../../../src/generated/plugins.ts', import.meta.url);

describe('private places hold no database', () => {
  test('the detector sees a private database when one is declared', () => {
    const plugin = definePlugin({
      id: 'probe',
      title: 'probe',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      privacy: { private: ['secret-things.sqlite'] },
      data: { state: [defineState({ name: 'things', path: 'secret-things.sqlite', store: 'sqlite', format: 1 })] },
    });
    expect(privateDatabases([plugin])).toEqual(['probe/secret-things.sqlite']);
  });

  test.skipIf(!existsSync(registry))('no plugin of this build declares one', async () => {
    const { daemonImplementations } = (await import(pathToFileURL(registry.pathname).href)) as {
      daemonImplementations: readonly { readonly manifest: Source }[];
    };
    expect(daemonImplementations.length).toBeGreaterThan(30);
    expect(privateDatabases(daemonImplementations.map(impl => impl.manifest))).toEqual([]);
  });
});
