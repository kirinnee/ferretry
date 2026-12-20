import { expect, test } from 'bun:test';
import { HookDeclsSchema } from '../../../src/hooks/decls.ts';
import { planLayout } from '../../../src/hooks/layout-data.ts';

const layout = (over: object = {}) =>
  HookDeclsSchema.parse({
    layout: {
      id: 'wide',
      tree: {
        kind: 'split',
        axis: 'row',
        children: [
          { weight: 2, node: { kind: 'view', plugin: 'board', view: 'main', surface: 'screen' } },
          { node: { kind: 'view', plugin: 'notes', view: 'side', surface: 'panel' } },
        ],
      },
      ...over,
    },
  }).layout as NonNullable<ReturnType<typeof HookDeclsSchema.parse>['layout']>;

const known = (plugin: string, section: string, view: string) =>
  `${plugin}.${section}.${view}` === 'board.screens.main' || `${plugin}.${section}.${view}` === 'notes.panels.side';

test('a layout of installed views becomes a plan the app draws, with weights and admitted colours', () => {
  const planned = planLayout(layout({ theme: { accent: '#336699', 'accent-fg': '#fff' } }), known);
  expect(planned).toEqual({
    ok: true,
    plan: {
      id: 'wide',
      tree: {
        kind: 'split',
        axis: 'row',
        children: [
          { weight: 2, node: { kind: 'view', plugin: 'board', section: 'screens', view: 'main' } },
          { weight: 1, node: { kind: 'view', plugin: 'notes', section: 'panels', view: 'side' } },
        ],
      },
      colours: { '--accent': '#336699', '--accent-fg': '#fff' },
    },
  });
});

test('a view this app lacks, or a theme entry it does not admit, refuses the whole layout with a sentence', () => {
  const lacking = planLayout(layout(), () => false);
  expect(lacking).toMatchObject({ ok: false, why: expect.stringContaining('names a view this app lacks') });
  for (const theme of [
    { 'not-a-token': '#fff' },
    { accent: 'url(javascript:1)' },
    { accent: 'red' },
    { accent: '#12' },
  ])
    expect(planLayout(layout({ theme }), known)).toMatchObject({
      ok: false,
      why: expect.stringContaining('does not admit'),
    });
});

test('a layout with too many views is refused', () => {
  const leaf = { kind: 'view', plugin: 'board', view: 'main', surface: 'screen' };
  const wide = HookDeclsSchema.parse({
    layout: {
      id: 'many',
      tree: {
        kind: 'split',
        axis: 'column',
        children: [
          ...Array.from({ length: 5 }, () => ({ node: leaf })),
          {
            node: {
              kind: 'split',
              axis: 'row',
              children: [{ node: leaf }, { node: leaf }, { node: leaf }, { node: leaf }],
            },
          },
        ],
      },
    },
  }).layout as NonNullable<ReturnType<typeof HookDeclsSchema.parse>['layout']>;
  expect(planLayout(wide, () => true)).toMatchObject({ ok: false, why: expect.stringContaining('more than 8 views') });
});

test('the wire schema bounds a layout: depth, children, ids and an unknown field are all refused', () => {
  const leaf = { kind: 'view', plugin: 'board', view: 'main', surface: 'screen' };
  let deep: object = leaf;
  for (let level = 0; level < 6; level += 1) deep = { kind: 'split', axis: 'row', children: [{ node: deep }] };
  for (const bad of [
    { id: 'x', tree: deep },
    { id: 'x', tree: { kind: 'split', axis: 'row', children: [] } },
    { id: 'x', tree: { ...leaf, surface: 'page' } },
    { id: 'X', tree: leaf },
    { id: 'x', tree: leaf, extra: 1 },
  ])
    expect(HookDeclsSchema.safeParse({ layout: bad }).success).toBe(false);
});
