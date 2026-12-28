import { expect, test } from 'bun:test';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const board = {
  name: '@ferretry/plugin-board',
  dir: '/repo/packages/plugins/board',
  kind: 'plugin',
} as WorkspacePackage;
const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const gate = { name: '@ferretry/core-gate', dir: '/repo/packages/core/gate', kind: 'core' } as WorkspacePackage;
const proof = `${board.dir}/tests/integration/daemon/ferret-done.test.ts`;

const edge = (specifier: string, toPkg: WorkspacePackage, toArea: Area): ImportEdge => ({
  from: proof,
  fromPkg: board,
  fromArea: 'tests',
  specifier,
  toPkg,
  toArea,
  kind: 'import',
  line: 1,
  typeOnly: false,
});

const entry = edge('@ferretry/core-ferrets/daemon', ferrets, 'daemon');

test('the two files of the done proof may import Ferrets’ public daemon entry, and no other file', () => {
  expect(refusal(entry)).toBeUndefined();
  expect(refusal({ ...entry, typeOnly: true })).toBeUndefined();
  expect(
    refusal({ ...entry, from: `${board.dir}/tests/integration/daemon/ferret-done-missed.test.ts` }),
  ).toBeUndefined();
  expect(refusal({ ...entry, from: `${board.dir}/tests/integration/daemon/ferret-done-world.ts` })).toBeDefined();
  expect(refusal({ ...entry, from: `${board.dir}/tests/integration/daemon/other.test.ts` })).toBeDefined();
  expect(refusal({ ...entry, from: `${board.dir}/daemon/wiring.ts`, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...entry, fromPkg: { ...board, name: '@ferretry/plugin-other' } })).toBeDefined();
});

test('a Gate daemon import from the done proof is refused', () => {
  expect(refusal(edge('@ferretry/core-gate/daemon', gate, 'daemon'))).toBeDefined();
});

test('an unrelated Ferrets test-internal import from the done proof is refused', () => {
  expect(
    refusal(edge('../../../../../core/ferrets/tests/unit/daemon/ferrets/route-fixture.ts', ferrets, 'tests')),
  ).toBeDefined();
});

test('no other Ferrets daemon file is reachable from the done proof', () => {
  expect(refusal(edge('../../../../../core/ferrets/daemon/lib/ferrets/signals.ts', ferrets, 'daemon'))).toBeDefined();
});

test('Gate’s public contract/testing entry needs no exemption', () => {
  expect(refusal(edge('@ferretry/core-gate/contract/testing', gate, 'contract-testing'))).toBeUndefined();
});
