import { expect, test } from 'bun:test';
import { refusal } from '../../validate/context-imports.ts';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const runtimes = {
  name: '@ferretry/plugin-runtimes',
  dir: '/repo/packages/plugins/runtimes',
  kind: 'plugin',
} as WorkspacePackage;
const packs = {
  name: '@ferretry/plugin-packs',
  dir: '/repo/packages/plugins/packs',
  kind: 'plugin',
} as WorkspacePackage;
const edge: ImportEdge = {
  from: `${ferrets.dir}/tests/fixtures/queued-launch-process.ts`,
  fromPkg: ferrets,
  fromArea: 'tests',
  specifier: '../../../../plugins/runtimes/daemon/lib/launch-gate.ts',
  toPkg: runtimes,
  toArea: 'daemon',
  kind: 'import',
  line: 1,
  typeOnly: false,
};

test('only the queued process fixture reaches the real launch gate and the two Packs admission modules', () => {
  expect(refusal(edge)).toBeUndefined();
  for (const file of ['adapters/ferrets', 'lib/hooks'])
    expect(
      refusal({ ...edge, toPkg: packs, specifier: `../../../../plugins/packs/daemon/${file}.ts` }),
    ).toBeUndefined();
  expect(refusal({ ...edge, from: `${ferrets.dir}/tests/fixtures/another.ts` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...ferrets, name: '@ferretry/other' } })).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../../plugins/runtimes/daemon/lib/service.ts' })).toBeDefined();
  expect(refusal({ ...edge, toPkg: packs, specifier: '../../../../plugins/packs/daemon/index.ts' })).toBeDefined();
});
