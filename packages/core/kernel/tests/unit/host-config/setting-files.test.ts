/**
 * EVERY DECLARED SETTING OF THE COMPUTER, against the real file it names: an agent may name the file, the key exists in its
 * schema, every value the list offers is taken by it, and what the list says a file without the key means is what it means.
 * A list that offered what the daemon refuses would send a ferret into a wall.
 */
import { describe, expect, test } from 'bun:test';
import { fileWithSetting, type Manifest, type SettableDecl, settingInFile } from '../../../manifest/index.ts';
import kernelManifest from '../../../plugin.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { declaredKinds } from './real-schemas.ts';

const manifests: readonly Manifest[] = [kernelManifest, ...daemonImplementations.map(each => each.manifest)];
const declared = manifests.flatMap(manifest =>
  (manifest.ui?.settables ?? [])
    .filter(decl => decl.where === 'computer')
    .map(decl => [decl.name, manifest, decl] as const),
);
const kinds = declaredKinds();

/** Every value of a list, both ends of a range, and a name of the kind the two named settings hold. */
const valuesOf = ({ name, value }: SettableDecl): readonly string[] => {
  if (value.kind === 'switch') return ['on', 'off'];
  if (value.kind === 'choice') return value.options.map(option => option.id);
  if (value.kind === 'number') return [String(value.min), String(value.max)];
  if (value.kind === 'text') return ['x', 'x'.repeat(value.maxLength)];
  return [name === 'usage.time-zone' ? 'America/Los_Angeles' : 'claude-work'];
};

describe('the settings of the computer', () => {
  test('are there, each under one name', () => {
    expect(declared.length).toBeGreaterThan(10);
    expect(new Set(declared.map(([name]) => name)).size).toBe(declared.length);
  });

  test.each(declared)('%s fits its file', (_name, manifest, decl) => {
    const kind = kinds.find(each => each.path === decl.stored?.file);
    if (kind === undefined) throw new Error(`no plugin declares ${String(decl.stored?.file)}`);
    expect(kind.plugin).toBe(manifest.id);
    expect(kind.agentMayName).toBe(true);
    for (const value of valuesOf(decl)) {
      const file = fileWithSetting(decl, {}, value);
      const read = kind.def.schema.safeParse(file);
      expect([decl.name, value, read.success]).toEqual([decl.name, value, true]);
      expect(settingInFile(decl, file)).toEqual({ absent: false, value });
    }
    if (decl.stored?.unset === undefined) return;
    // Where the schema fills the key in by itself, that is what the list has to say too.
    const filled = settingInFile(decl, kind.def.schema.parse({}));
    if (!filled.absent) expect(filled.value).toBe(decl.stored.unset);
  });
});
