import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { type LayoutConfig, layout, verify } from './int-layout.ts';
import { ownersOf } from './test-group-owners.ts';

const f = (plugin: string, name: string, kind: 'tests/integration' | 'tests/integration/app' = 'tests/integration') =>
  `packages/plugins/${plugin}/${kind}/${name}.test.ts`;

// A small world: three plugins (one with visual files), the app package's visual files, a port family and a heavy daemon folder.
const world: Record<string, number> = {};
const add = (file: string, seconds: number) => (world[file] = seconds);
for (const n of ['a', 'b', 'c']) add(f('alpha', n), 100);
for (const n of ['v1', 'v2', 'v3', 'v4', 'v5', 'v6']) add(f('alpha', n, 'tests/integration/app'), 60);
for (const n of ['a', 'b']) add(f('beta', n), 150);
for (const n of ['x', 'y', 'z']) add(`packages/app/tests/integration/${n}.visual.test.ts`, 80);
add(f('gamma', 'port-one', 'tests/integration/app'), 40);
add(f('delta', 'port-two'), 40);
for (const n of ['d1', 'd2']) add(`packages/core/ferrets/tests/integration/daemon/${n}.test.ts`, 200);
add('packages/core/ferrets/tests/integration/other.test.ts', 100);
const files = Object.keys(world);
const seconds = (file: string) => world[file] ?? 0;

const config: LayoutConfig = {
  groups: 6,
  jobs: ['a', 'b', 'c'],
  movable: ['^packages/app/tests/integration/', '/tests/integration/app/'],
  heavySeconds: 280,
  wholeFolders: ['packages/core/ferrets/tests/integration/daemon/'],
  together: [
    { why: 'one fixed port', members: [f('gamma', 'port-one', 'tests/integration/app'), f('delta', 'port-two')] },
  ],
  spread: ['packages/core/ferrets/tests/integration/daemon/', 'packages/core/ferrets/'],
};

test('every file has exactly one owner under the groups the layout writes', () => {
  expect(verify(layout(files, seconds, config), files)).toEqual([]);
});

test('files that share a port land in one group, and the ferrets daemon bundle stays whole', () => {
  const laid = layout(files, seconds, config);
  const groups = laid.map(g => ({ name: g.name, prefixes: g.prefixes }));
  const owner = (file: string) => ownersOf('int', file, groups).join(',');
  expect(owner(f('gamma', 'port-one', 'tests/integration/app'))).toBe(owner(f('delta', 'port-two')));
  expect(owner('packages/core/ferrets/tests/integration/daemon/d1.test.ts')).toBe(
    owner('packages/core/ferrets/tests/integration/daemon/d2.test.ts'),
  );
});

test('the heavy bundles go to different parts, and no part holds more groups than its share', () => {
  const laid = layout(files, seconds, config);
  const groups = laid.map(g => ({ name: g.name, prefixes: g.prefixes }));
  const jobOf = (file: string) => laid.find(g => g.name === ownersOf('int', file, groups)[0])!.job;
  expect(jobOf('packages/core/ferrets/tests/integration/daemon/d1.test.ts')).not.toBe(
    jobOf('packages/core/ferrets/tests/integration/other.test.ts'),
  );
  for (const job of config.jobs) expect(laid.filter(g => g.job === job).length).toBeLessThanOrEqual(2);
});

test('the seconds are dealt evenly: the heaviest group is within one big item of the mean', () => {
  const laid = layout(files, seconds, config);
  const total = laid.reduce((s, g) => s + g.seconds, 0);
  expect(total).toBe(Object.values(world).reduce((a, b) => a + b, 0));
  expect(Math.max(...laid.map(g => g.seconds))).toBeLessThanOrEqual(total / 6 + 300);
});

test('every part gets one folderDefault group, so a new plugin needs no edit', () => {
  const laid = layout(files, seconds, config);
  for (const job of config.jobs) expect(laid.filter(g => g.job === job && g.folderDefault).length).toBe(1);
});

test('two together sets that share a file become one group, so a file is never dealt twice', () => {
  const shared = f('gamma', 'port-one', 'tests/integration/app');
  const laid = layout(files, seconds, {
    ...config,
    together: [
      ...config.together,
      { why: 'browser files', members: [shared, f('alpha', 'v1', 'tests/integration/app')] },
    ],
  });
  expect(verify(laid, files)).toEqual([]);
  const groups = laid.map(g => ({ name: g.name, prefixes: g.prefixes }));
  const owner = (file: string) => ownersOf('int', file, groups).join(',');
  expect(owner(f('alpha', 'v1', 'tests/integration/app'))).toBe(owner(f('delta', 'port-two')));
});

test('an apart file never shares a group with the files it must stay away from', () => {
  const fragile = 'packages/app/tests/integration/real-registry/fragile.test.tsx';
  const more: Record<string, number> = { ...world, [fragile]: 10 };
  for (const n of ['p', 'q', 'r', 's', 't', 'u', 'v', 'w']) more[`packages/app/tests/integration/${n}.test.ts`] = 40;
  const all = Object.keys(more);
  const laid = layout(all, f => more[f] ?? 0, {
    ...config,
    apart: [{ file: fragile, from: 'packages/app/tests/integration/', why: 'order-dependent' }],
  });
  expect(verify(laid, all)).toEqual([]);
  const groups = laid.map(g => ({ name: g.name, prefixes: g.prefixes }));
  const mine = ownersOf('int', fragile, groups)[0];
  for (const file of all.filter(x => x !== fragile && x.startsWith('packages/app/tests/integration/')))
    expect(ownersOf('int', file, groups)[0], file).not.toBe(mine);
});

test('the committed groups keep every apart file out of the group of the files it must stay away from', () => {
  const real = JSON.parse(readFileSync('config/int-layout.json', 'utf8')) as LayoutConfig;
  const groups = (
    JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as { int: { name: string; prefixes: string[] }[] }
  ).int;
  const tracked = Bun.spawnSync(['git', 'ls-files', 'packages']).stdout.toString().split('\n');
  for (const rule of real.apart ?? []) {
    if (!tracked.includes(rule.file)) continue;
    const mine = ownersOf('int', rule.file, groups)[0];
    for (const other of tracked.filter(f => f !== rule.file && f.startsWith(rule.from) && /\.test\.tsx?$/.test(f)))
      expect(ownersOf('int', other, groups)[0], `${other} shares ${mine} with ${rule.file}: ${rule.why}`).not.toBe(
        mine,
      );
  }
});
