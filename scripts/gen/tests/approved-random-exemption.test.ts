import { expect, test } from 'bun:test';
import { refusal } from '../../validate/context-imports.ts';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const board = {
  name: '@ferretry/plugin-board',
  dir: '/repo/packages/plugins/board',
  kind: 'plugin',
} as WorkspacePackage;
const conversation = {
  name: '@ferretry/plugin-conversation',
  dir: '/repo/packages/plugins/conversation',
  kind: 'plugin',
} as WorkspacePackage;
const edge: ImportEdge = {
  from: `${board.dir}/tests/unit/app/approved-random.test.tsx`,
  fromPkg: board,
  fromArea: 'tests',
  specifier: '../../../../conversation/tests/unit/app/hypermedia/fy-render-draw.tsx',
  toPkg: conversation,
  toArea: 'tests',
  kind: 'import',
  line: 4,
  typeOnly: false,
};

test('only the random texts of what is approved reach Conversation’s reader, and only its drawing helper', () => {
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, from: `${board.dir}/tests/unit/app/other.test.tsx` })).toBeDefined();
  expect(refusal({ ...edge, fromArea: 'app' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...board, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(refusal({ ...edge, toPkg: { ...conversation, name: '@ferretry/plugin-other' } })).toBeDefined();
  expect(
    refusal({ ...edge, specifier: '../../../../conversation/tests/unit/app/hypermedia/surface-fixture.tsx' }),
  ).toBeDefined();
  expect(
    refusal({
      ...edge,
      specifier: '../../../../conversation/app/hypermedia/hypermedia-prose.tsx',
      toArea: 'app',
    }),
  ).toBeDefined();
});
