import { expect, test } from 'bun:test';
import { FrameViewSchema, frameViewElement, type FrameView } from '../../../src/plugin-kit/frame-view.ts';
import type { BuiltHalf } from '../../../src/plugin-kit/half.ts';

const View = () => null;
const half: Extract<BuiltHalf, { kind: 'built' }> = {
  kind: 'built',
  screens: { page: View },
  panels: { side: View },
  settings: { preferences: View },
  renderers: { 'reference:example': View },
};
const cases: FrameView[] = [
  { section: 'screens', id: 'page', props: { params: { name: 'Example', absent: undefined } } },
  { section: 'panels', id: 'side', props: { subject: 'ferret-1', intent: { id: 1, action: 'show', target: 'one' } } },
  { section: 'settings', id: 'preferences', props: {} },
  { section: 'renderers', id: 'reference:example', props: { value: { id: 'row-1' } } },
];

test.each(cases)('a frame can mount the SDK view section $section with its data props', input => {
  // Arrange + Act
  const parsed = FrameViewSchema.parse(input);
  const actual = frameViewElement(half, parsed);
  // Assert
  expect(actual?.type).toBe(View);
  expect(actual?.props).toEqual(input.props);
  expect(frameViewElement(half, { ...input, id: 'missing' })).toBeUndefined();
});

test('a view refuses another section, extra authority and non-transferable panel callbacks', () => {
  const cyclic: { self?: unknown } = {};
  cyclic.self = cyclic;
  for (const input of [
    { section: 'commands', id: 'page', props: {} },
    { section: 'screens', id: 'page', props: { params: { id: 12 } } },
    { section: 'settings', id: 'preferences', props: {}, daemon: 'other' },
    { section: 'panels', id: 'side', props: { subject: 'ferret-1', step: { act: () => undefined } } },
    { section: 'panels', id: '', props: {} },
    { section: 'renderers', id: 'reference:example', props: { value: () => undefined } },
    { section: 'renderers', id: 'reference:example', props: { value: cyclic } },
  ])
    expect(FrameViewSchema.safeParse(input).success).toBe(false);
});

test('an overlay is a view with no props that a half draws from its hooks', () => {
  const overlay = FrameViewSchema.parse({ section: 'overlays', id: 'cat', props: {} });
  expect(frameViewElement(half, overlay)).toBeUndefined();
  const drawn = frameViewElement({ ...half, hooks: { overlays: { cat: View } } }, overlay);
  expect(drawn?.type).toBe(View);
  expect(FrameViewSchema.safeParse({ section: 'overlays', id: 'cat', props: { size: 4 } }).success).toBe(false);
});
