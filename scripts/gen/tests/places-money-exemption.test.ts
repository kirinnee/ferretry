import { expect, test } from 'bun:test';
import { refusal } from '../../validate/context-imports.ts';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const agenda = {
  name: '@ferretry/plugin-agenda',
  dir: '/repo/packages/plugins/agenda',
  kind: 'plugin',
} as WorkspacePackage;
const loops = {
  name: '@ferretry/plugin-loops',
  dir: '/repo/packages/plugins/loops',
  kind: 'plugin',
} as WorkspacePackage;
const edge: ImportEdge = {
  from: `${agenda.dir}/tests/integration/app/fixtures/places-scene.tsx`,
  fromPkg: agenda,
  fromArea: 'tests',
  specifier: '../../../../../loops/app/features/ask-cards/renderer.tsx',
  toPkg: loops,
  toArea: 'app',
  kind: 'import',
  line: 1,
  typeOnly: false,
};

test('only the Places scene reaches the one Loops renderer; every other Agenda file or Loops file is still refused', () => {
  expect(refusal(edge)).toBeUndefined();
  expect(refusal({ ...edge, from: `${agenda.dir}/tests/integration/app/fixtures/other-scene.tsx` })).toBeDefined();
  expect(
    refusal({ ...edge, from: `${agenda.dir}/app/features/places/places-page.tsx`, fromArea: 'app' }),
  ).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../../../loops/app/features/ask-cards/money-card.tsx' })).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../../../loops/app/index.ts' })).toBeDefined();
  expect(refusal({ ...edge, specifier: '../../../../../loops/daemon/index.ts', toArea: 'daemon' })).toBeDefined();
  expect(refusal({ ...edge, fromPkg: { ...agenda, name: '@ferretry/plugin-other' } })).toBeDefined();
});
