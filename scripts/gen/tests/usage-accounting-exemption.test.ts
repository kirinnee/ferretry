import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const usage = {
  name: '@ferretry/plugin-usage',
  dir: '/repo/packages/plugins/usage',
  kind: 'plugin',
} as WorkspacePackage;
const conversation = {
  name: '@ferretry/plugin-conversation',
  dir: '/repo/packages/plugins/conversation',
  kind: 'plugin',
} as WorkspacePackage;
const edge: ImportEdge = {
  from: `${usage.dir}/tests/integration/context-transcript-accounting.test.ts`,
  fromPkg: usage,
  fromArea: 'tests',
  specifier: '@ferretry/plugin-conversation/daemon',
  toPkg: conversation,
  toArea: 'daemon',
  kind: 'import',
  line: 1,
  typeOnly: false,
};

test('only the named accounting composition proof reaches the public Conversation daemon export', () => {
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/perf/context/cold-read.test.ts` })).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/integration/time-route.test.ts` })).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/perf/time/fold-60mb.test.ts` })).toBeUndefined();
  expect(
    refusal({ ...edge, from: `${usage.dir}/tests/integration/budget/budget-counts-real-shapes.test.ts` }),
  ).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/perf/budget/first-read.test.ts` })).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/integration/budget/other.test.ts` })).toBeDefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/perf/pages/page-read-cost.test.ts` })).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/perf/pages/other.test.ts` })).toBeDefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/perf/context/other.test.ts` })).toBeDefined();
  expect(refusal({ ...edge, typeOnly: true })).toBeUndefined();
  expect(refusal({ ...edge, from: `${usage.dir}/tests/integration/other.test.ts` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...usage, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(refusal({ ...edge, toPkg: { ...conversation, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(refusal({ ...edge, specifier: '@ferretry/plugin-conversation/daemon/reader/index.ts' })).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../conversation/daemon/index.ts' })).toBeDefined();
  expect(refusal({ ...edge, toArea: 'app' })).toBeDefined();
});
