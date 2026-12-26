import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import { refusal, refusedNames } from '../../validate/plugins-apart.ts';

const edge = (from: string, to?: string, specifier = `@ferretry/plugin-${String(to)}/contract`): ImportEdge =>
  ({
    specifier,
    fromPkg: { name: `@ferretry/plugin-${from}` },
    ...(to === undefined ? {} : { toPkg: { name: `@ferretry/plugin-${to}` } }),
  }) as ImportEdge;

test('none of the three may import another of them, or loops, by name or by path', () => {
  for (const from of ['board', 'agenda', 'topics'])
    for (const to of ['board', 'agenda', 'topics', 'loops'].filter(each => each !== from)) {
      expect(refusal(edge(from, to)), `${from} -> ${to}`).toContain('works alone');
      expect(refusal(edge(from, to, `../../../${to}/contract/index.ts`)), `${from} -> ${to} by path`).toBeDefined();
    }
});

test('itself, another plugin, an npm package, and loops naming the Board are allowed', () => {
  for (const [from, to] of [
    ['board', 'board'],
    ['board', 'conversation'],
    ['loops', 'board'],
    ['agenda', undefined],
  ] as const)
    expect(refusal(edge(from, to)), `${from} -> ${String(to)}`).toBeUndefined();
});

test('a package.json may not name one either, in any of its dependency lists', () => {
  const manifest = {
    dependencies: { zod: '1', '@ferretry/plugin-loops': 'workspace:*' },
    devDependencies: { '@ferretry/plugin-agenda': 'workspace:*' },
  };
  expect(refusedNames('@ferretry/plugin-board', manifest)).toEqual([
    '@ferretry/plugin-loops',
    '@ferretry/plugin-agenda',
  ]);
  expect(refusedNames('@ferretry/plugin-warden', manifest)).toEqual([]);
});
