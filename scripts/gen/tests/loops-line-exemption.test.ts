import { expect, test } from 'bun:test';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const loops = {
  name: '@ferretry/plugin-loops',
  dir: '/repo/packages/plugins/loops',
  kind: 'plugin',
} as WorkspacePackage;
const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const gate = { name: '@ferretry/core-gate', dir: '/repo/packages/core/gate', kind: 'core' } as WorkspacePackage;
const mount = `${loops.dir}/tests/support/line-mounted.ts`;

const edge = (specifier: string, toPkg: WorkspacePackage, toArea: Area): ImportEdge => ({
  from: mount,
  fromPkg: loops,
  fromArea: 'tests',
  specifier,
  toPkg,
  toArea,
  kind: 'import',
  line: 1,
  typeOnly: false,
});

const entry = edge('@ferretry/core-ferrets/daemon', ferrets, 'daemon');

test('the line mount may import Ferrets’ public daemon entry, and only from itself', () => {
  expect(refusal(entry)).toBeUndefined();
  expect(refusal({ ...entry, from: `${loops.dir}/tests/integration/other.test.ts` })).toBeDefined();
  expect(refusal({ ...entry, from: `${loops.dir}/daemon/wiring.ts`, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...entry, fromPkg: { ...loops, name: '@ferretry/plugin-other' } })).toBeDefined();
});

test('nothing else of Ferrets’ daemon, tests or Gate’s daemon is reachable from the mount', () => {
  expect(refusal(edge('../../../../core/ferrets/daemon/lib/ferrets/start-line.ts', ferrets, 'daemon'))).toBeDefined();
  expect(
    refusal(edge('../../../../core/ferrets/tests/unit/daemon/ferrets/additives-fixture.ts', ferrets, 'tests')),
  ).toBeDefined();
  expect(refusal(edge('@ferretry/core-gate/daemon', gate, 'daemon'))).toBeDefined();
});
