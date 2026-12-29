import { expect, test } from 'bun:test';
import { refusal } from '../../validate/context-imports.ts';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const vault = { name: '@ferretry/core-vault', dir: '/repo/packages/core/vault', kind: 'core' } as WorkspacePackage;
const asks = { name: '@ferretry/core-asks', dir: '/repo/packages/core/asks', kind: 'core' } as WorkspacePackage;
const edge: ImportEdge = {
  from: `${vault.dir}/tests/realworld/fixtures/value-window-scene.tsx`,
  fromPkg: vault,
  fromArea: 'tests',
  specifier: '../../../../asks/app/features/requests/requests-host.tsx',
  toPkg: asks,
  toArea: 'app',
  kind: 'import',
  line: 8,
  typeOnly: false,
};

test('only the scene of a request that takes a value reaches the Requests window of Asks, and only that window', () => {
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, from: `${vault.dir}/tests/realworld/fixtures/other-scene.tsx` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'app' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...vault, name: '@ferretry/core-other' } })).toBeDefined();
  expect(refusal({ ...edge, toPkg: { ...asks, name: '@ferretry/core-other' } })).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../../asks/app/features/asks/ask-card.tsx' })).toBeDefined();
});
