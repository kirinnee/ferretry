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

describe('the order of the texts', () => {
  const last = plugin('last', [{ id: 'last', text: 'last.md', order: 90 }]);
  const plain = plugin('plain', [
    { id: 'one', text: 'one.md' },
    { id: 'fifty', text: 'fifty.md', order: 50 },
  ]);
  const first = plugin('first', [{ id: 'first', text: 'first.md', order: 0 }]);
  const data = [{ id: 'data', title: 'data', version: '1.0.0', instructions: [{ id: 'data', text: 'data.md' }] }];
  const all = (started: readonly Manifest[]): readonly string[] =>
    buildSnapshot(started, data, (_plugin, path) => path).instructions.map(entry => entry.text);

  test('with no order it is the start order of the plugins, the data plugins last', () => {
    expect(all([plain, BOARD])).toEqual(['one.md', 'fifty.md', 'without.md', 'helper.md', 'data.md']);
  });

  test('a lower order stands before all of them, a higher one behind them, data plugins too', () => {
    expect(all([last, plain, first])).toEqual(['first.md', 'one.md', 'fifty.md', 'data.md', 'last.md']);
  });

  test('the order is not handed on: an entry is what it was', () => {
    const entry = buildSnapshot([first], [], (_plugin, path) => path).instructions[0];
    expect(Object.keys(entry ?? {})).toEqual(['plugin', 'id', 'text', 'when']);
  });
});

describe('the variants a ferret with a mode off is given texts from', () => {
  const data = [{ id: 'data', title: 'data', version: '1.0.0', instructions: [{ id: 'data', text: 'data.md' }] }];

  test('they hold every started plugin text with its condition, AND the data plugins texts, last, with none', () => {
    const snapshot = buildSnapshot([BOARD], data, (_plugin, path) => path);
    expect(snapshot.variants?.map(entry => entry.text)).toEqual(['with.md', 'without.md', 'helper.md', 'data.md']);
    expect(snapshot.variants?.at(-1)?.when).toEqual({});
    expect(snapshot.runs).toEqual(['board', 'data']);
  });
});
