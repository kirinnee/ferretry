import { describe, expect, test } from 'bun:test';
import { buildSnapshot } from '../../host/snapshot.ts';
import type { Manifest } from '../../manifest/types.ts';

const plugin = (id: string, instructions: Manifest['instructions'] = []): Manifest =>
  ({ id, title: id, version: '1.0.0', instructions }) as unknown as Manifest;

/** Words about another plugin: one text while it runs, another while it does not. */
const BOARD = plugin('board', [
  { id: 'board', text: 'with.md', when: { role: 'lead', withPlugin: 'loops' } },
  { id: 'board', text: 'without.md', when: { role: 'lead', withoutPlugin: 'loops' } },
  { id: 'board', text: 'helper.md', when: { role: 'helper' } },
]);
const textsOf = (started: readonly Manifest[]): readonly string[] =>
  buildSnapshot(started, [], (_plugin, path) => path).instructions.map(entry => entry.text);

describe('an instruction that speaks of another plugin', () => {
  test('is the one text or the other, by whether that plugin was started', () => {
    expect(textsOf([BOARD, plugin('loops')])).toEqual(['with.md', 'helper.md']);
    expect(textsOf([BOARD])).toEqual(['without.md', 'helper.md']);
  });
});
