import { expect, test } from 'bun:test';
import { relative } from 'node:path';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const warden = {
  name: '@ferretry/plugin-warden',
  dir: '/repo/packages/plugins/warden',
  kind: 'plugin',
} as WorkspacePackage;
const asks = { name: '@ferretry/core-asks', dir: '/repo/packages/core/asks', kind: 'core' } as WorkspacePackage;
const from = `${warden.dir}/tests/integration/move-approval-veto.test.ts`;
const edge = (file: string, toArea: Area): ImportEdge => ({
  from,
  fromPkg: warden,
  fromArea: 'tests',
  specifier: relative(`${warden.dir}/tests/integration`, `${asks.dir}/${file}`),
  toPkg: asks,
  toArea,
  kind: 'import',
  line: 1,
  typeOnly: false,
});

for (const [file, area] of [
  ['tests/support/daemon/asks-db-rig.ts', 'tests'],
  ['daemon/adapters/store/retention-db.ts', 'daemon'],
] as const) {
  test(`only the named Warden integration test may reach Asks ${file}`, () => {
    const allowed = edge(file, area);
    expect(refusal(allowed)).toBeUndefined();
    expect(refusal({ ...allowed, typeOnly: true })).toBeUndefined();
    expect(refusal({ ...allowed, from: `${warden.dir}/tests/integration/other.test.ts` })).toBeDefined();
    expect(refusal({ ...allowed, from: `${warden.dir}/daemon/asks.ts`, fromArea: 'daemon' })).toBeDefined();
    expect(refusal({ ...allowed, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...allowed, toPkg: { ...asks, name: '@ferretry/core-other' } })).toBeDefined();
  });
}

test('the row about the hour before automatic moves reaches the store of Asks and nothing else of it', () => {
  const hour = `${warden.dir}/tests/integration/moves-after-the-hour.test.ts`;
  const allowed = { ...edge('tests/support/daemon/asks-db-rig.ts', 'tests'), from: hour };
  expect(refusal(allowed)).toBeUndefined();
  expect(refusal({ ...edge('daemon/adapters/store/retention-db.ts', 'daemon'), from: hour })).toBeDefined();
  expect(refusal({ ...edge('tests/support/daemon/asks-half.ts', 'tests'), from: hour })).toBeDefined();
  expect(refusal({ ...allowed, from: `${warden.dir}/daemon/asks.ts`, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...allowed, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(refusal({ ...allowed, toPkg: { ...asks, name: '@ferretry/core-other' } })).toBeDefined();
});

test('the row about the question that lists the logins reaches the store of Asks and nothing else of it', () => {
  const choice = `${warden.dir}/tests/integration/move-card-choice.test.ts`;
  const allowed = { ...edge('tests/support/daemon/asks-db-rig.ts', 'tests'), from: choice };
  expect(refusal(allowed)).toBeUndefined();
  expect(refusal({ ...edge('daemon/adapters/store/retention-db.ts', 'daemon'), from: choice })).toBeDefined();
  expect(refusal({ ...edge('tests/support/daemon/asks-half.ts', 'tests'), from: choice })).toBeDefined();
  expect(refusal({ ...allowed, from: `${warden.dir}/tests/integration/other.test.ts` })).toBeDefined();
  expect(refusal({ ...allowed, from: `${warden.dir}/daemon/asks.ts`, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...allowed, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(refusal({ ...allowed, toPkg: { ...asks, name: '@ferretry/core-other' } })).toBeDefined();
});

test('the exemption grants no other Asks implementation or test path', () => {
  expect(refusal(edge('daemon/lib/service.ts', 'daemon'))).toBeDefined();
  expect(refusal(edge('tests/support/daemon/asks-half.ts', 'tests'))).toBeDefined();
  expect(refusal(edge('tests/support/daemon/asks-db-rig.ts', 'daemon'))).toBeDefined();
  expect(refusal(edge('daemon/adapters/store/retention-db.ts', 'tests'))).toBeDefined();
});

test('only the named move integration test may compose the real Ferrets port fixture', () => {
  const ferrets = {
    name: '@ferretry/core-ferrets',
    dir: '/repo/packages/core/ferrets',
    kind: 'core',
  } as WorkspacePackage;
  const allowed: ImportEdge = {
    ...edge('tests/unit/daemon/ferrets/route-fixture.ts', 'tests'),
    from: `${warden.dir}/tests/integration/auto-move.test.ts`,
    toPkg: ferrets,
    specifier: '../../../../core/ferrets/tests/unit/daemon/ferrets/route-fixture.ts',
  };
  expect(refusal(allowed)).toBeUndefined();
  expect(refusal({ ...allowed, typeOnly: true })).toBeUndefined();
  expect(refusal({ ...allowed, from: `${warden.dir}/tests/integration/other.test.ts` })).toBeDefined();
  expect(refusal({ ...allowed, from: `${warden.dir}/daemon/auto-move.ts`, fromArea: 'daemon' })).toBeDefined();
  expect(
    refusal({ ...allowed, specifier: '../../../../core/ferrets/daemon/lib/ferrets/port.ts', toArea: 'daemon' }),
  ).toBeDefined();
  expect(
    refusal({ ...allowed, specifier: '../../../../core/ferrets/tests/unit/daemon/ferrets/other.ts' }),
  ).toBeDefined();
  expect(refusal({ ...allowed, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
});
