import { expect, test } from 'bun:test';
import { refusal } from '../../validate/context-imports.ts';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const packs = {
  name: '@ferretry/plugin-packs',
  dir: '/repo/packages/plugins/packs',
  kind: 'plugin',
} as WorkspacePackage;
const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const edge: ImportEdge = {
  from: `${packs.dir}/tests/unit/support/printed-new.ts`,
  fromPkg: packs,
  fromArea: 'tests',
  specifier: '@ferretry/core-ferrets/cli',
  toPkg: ferrets,
  toArea: 'cli',
  kind: 'import',
  line: 1,
  typeOnly: false,
};

test('only the one printer file of Packs reaches the Ferrets CLI entry and its manifest', () => {
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, specifier: '@ferretry/core-ferrets/manifest', toArea: 'manifest' })).toBeUndefined();
  expect(refusal({ ...edge, specifier: '@ferretry/core-ferrets/daemon', toArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...edge, from: `${packs.dir}/tests/unit/support/other.ts` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'app' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...packs, name: '@ferretry/plugin-other' } })).toBeDefined();
});
