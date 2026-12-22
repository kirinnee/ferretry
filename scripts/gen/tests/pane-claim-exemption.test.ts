import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const core = { name: '@ferretry/core-ferrets', dir: '/repo/packages/core/ferrets', kind: 'core' } as WorkspacePackage;
const terminals = {
  name: '@ferretry/plugin-terminals',
  dir: '/repo/packages/plugins/terminals',
  kind: 'plugin',
} as WorkspacePackage;

test('only the named stop-deadline regression may compose the real ConsoleWatch', () => {
  const edge: ImportEdge = {
    from: `${core.dir}/tests/unit/daemon/ferrets/exact-stop-deadline.test.ts`,
    fromPkg: core,
    fromArea: 'tests',
    specifier: '../../../../../../plugins/terminals/daemon/lib/session/console/console-watch.ts',
    toPkg: terminals,
    toArea: 'daemon',
    kind: 'import',
    line: 1,
    typeOnly: false,
  };
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, typeOnly: true })).toBeUndefined();
  expect(refusal({ ...edge, from: `${core.dir}/tests/unit/other.test.ts` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...core, name: '@ferretry/core-other' } })).toBeDefined();
  expect(refusal({ ...edge, toPkg: { ...terminals, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(refusal({ ...edge, toArea: 'tests' })).toBeDefined();
  expect(refusal({ ...edge, specifier: edge.specifier.replace('console-watch.ts', 'other.ts') })).toBeDefined();
});
