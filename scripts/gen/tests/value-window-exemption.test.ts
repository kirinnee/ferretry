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

const worker = {
  name: '@ferretry/plugin-worker-access',
  dir: '/repo/packages/plugins/worker-access',
  kind: 'plugin',
} as WorkspacePackage;

test('and the scene of a yes for a worker computer, which no other file of that plugin is', () => {
  const its: ImportEdge = {
    ...edge,
    from: `${worker.dir}/tests/integration/app/fixtures/ask-card-scene.tsx`,
    fromPkg: worker,
    specifier: '../../../../../../core/asks/app/features/requests/requests-host.tsx',
  };
  expect(refusal(its)).toBeUndefined();
  expect(refusal({ ...its, from: `${worker.dir}/tests/integration/app/fixtures/yes-page.tsx` })).toBeDefined();
  expect(refusal({ ...its, fromArea: 'app' })).toBeDefined();
});

test('only the scene of a request that takes a value reaches the Requests window of Asks, and only that window', () => {
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, from: `${vault.dir}/tests/realworld/fixtures/other-scene.tsx` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'app' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...vault, name: '@ferretry/core-other' } })).toBeDefined();
  expect(refusal({ ...edge, toPkg: { ...asks, name: '@ferretry/core-other' } })).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../../asks/app/features/asks/ask-card.tsx' })).toBeDefined();
});
