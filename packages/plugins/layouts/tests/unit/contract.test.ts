import { describe, expect, test } from 'bun:test';
import {
  BUILT_IN_LAYOUTS,
  BUILT_IN_THEMES,
  COMPACT_LAYOUT,
  DEFAULT_LAYOUT,
  LATER_SIDE_PANELS,
  LayoutSchema,
  LayoutSelectionSchema,
  SIDE_OFF,
  ThemeSchema,
  withLaterPanels,
} from '../../contract/index.ts';
import { fakeLayouts, layoutsConformance } from '../../contract/testing/index.ts';
import manifest from '../../manifest.ts';

const read = async (path: string): Promise<unknown> =>
  Bun.YAML.parse(await Bun.file(new URL(`../../${path}`, import.meta.url)).text());

describe('layouts contract', () => {
  test('the fake passes the conformance suite', async () => {
    expect((await layoutsConformance(fakeLayouts)).ok).toBe(true);
  });

  test('every layout and theme the manifest brings is a valid file, and is the built-in the daemon serves', async () => {
    for (const layout of manifest.ui.layouts) {
      const parsed = LayoutSchema.parse(await read(layout.file));
      expect(parsed.id).toBe(layout.id);
      expect(BUILT_IN_LAYOUTS.find(item => item.id === layout.id)).toEqual(parsed);
    }
    for (const theme of manifest.ui.themes) {
      const parsed = ThemeSchema.parse(await read(theme.file));
      expect(parsed.id).toBe(theme.id);
      expect(BUILT_IN_THEMES.find(item => item.id === theme.id)).toEqual(parsed);
    }
    expect(BUILT_IN_LAYOUTS.length).toBe(manifest.ui.layouts.length);
    expect(BUILT_IN_THEMES.length).toBe(manifest.ui.themes.length);
  });

  test('reads are for any issued credential and ungoverned; every write is a person act on fleet.configure', () => {
    for (const route of manifest.actions.routes) {
      if (route.method === 'GET') {
        expect(route.minimum).toBe('authenticated');
        expect(route.capability).toBeUndefined();
      } else {
        expect(route.caller).toBe('person');
        expect(route.capability?.axis).toBe('configure');
      }
    }
  });

  test('a side panel younger than a person’s own list stands in it where the default layout has it, until they switch it off', () => {
    const own = (side: string[], off?: string[]) =>
      withLaterPanels(
        LayoutSchema.parse({
          id: 'own',
          nav: { side: 'left', items: ['ferrets'] },
          panels: { 'ferret.side': side, ...(off === undefined ? {} : { [SIDE_OFF]: off }) },
        }),
      ).panels['ferret.side'];
    expect(own(['topic', 'queue', 'files'])).toEqual(['topic', 'rules', 'queue', 'files']);
    expect(own(['topic'])).toEqual(['topic', 'rules']);
    expect(own([])).toEqual(['rules']);
    expect(own(['files', 'rules'])).toEqual(['files', 'rules']);
    expect(own(['files', 'asks.rules'])).toEqual(['files', 'asks.rules']);
    expect(own(['topic', 'queue'], ['asks.rules'])).toEqual(['topic', 'queue']);
    expect(withLaterPanels(COMPACT_LAYOUT).panels['ferret.side']).toEqual([
      'rules',
      'queue',
      'ferret-info',
      'ferret-runtime',
    ]);
    expect(withLaterPanels(DEFAULT_LAYOUT)).toBe(DEFAULT_LAYOUT);
    const bare = LayoutSchema.parse({ id: 'bare', nav: { side: 'left', items: [] } });
    expect(withLaterPanels(bare)).toBe(bare);
    for (const { id } of LATER_SIDE_PANELS) expect(DEFAULT_LAYOUT.panels['ferret.side']).toContain(id);
  });

  test('the default layout lists the Files panel, or the side column would never show a ferret’s files', () => {
    const panels = BUILT_IN_LAYOUTS.find(layout => layout.id === 'default')?.panels['ferret.side'];
    expect(panels).toContain('files');
  });

  test('an empty config/layout.yaml selects the default layout and theme with no overrides', () => {
    expect(LayoutSelectionSchema.parse({})).toEqual({ layout: 'default', theme: 'default', overrides: {} });
  });

  test('a hand-written layout the app would refuse is refused here too (side.show is never, not none)', () => {
    const bad = { ...BUILT_IN_LAYOUTS[0], side: { show: 'none', holds: 'ferret' } };
    expect(LayoutSchema.safeParse(bad).success).toBe(false);
  });
});

test('the theme contract refuses unknown names and values outside the app token grammar', () => {
  const theme = { id: 'dusk', label: 'Dusk', style: 'neo' };
  for (const mode of ['light', 'dark']) {
    for (const tokens of [
      { accent: 'red' },
      { unknown: '#123456' },
      { accent: '#123456; color: red' },
      { 'font-body': 'url(evil)' },
      { 'flow-1': 'calc(1px)' },
    ])
      expect(ThemeSchema.safeParse({ ...theme, [mode]: tokens }).success).toBe(false);
    expect(
      ThemeSchema.safeParse({
        ...theme,
        [mode]: { accent: '#123456', 'font-body': "'System UI', sans-serif", 'flow-1': '1.25rem' },
      }).success,
    ).toBe(true);
  }
});

test('a theme item names a style and a palette by any well-formed pack id and refuses unknown keys', () => {
  const item = { id: 'dusk', label: 'Dusk' };
  expect(ThemeSchema.parse({ ...item, style: 'some-new-style', palette: 'some-new-palette' })).toEqual({
    ...item,
    style: 'some-new-style',
    palette: 'some-new-palette',
    light: {},
    dark: {},
  });
  expect(ThemeSchema.safeParse({ ...item, unknown: 'x' }).success).toBe(false);
  expect(ThemeSchema.safeParse({ ...item, style: 'Not An Id' }).success).toBe(false);
  expect(ThemeSchema.safeParse({ ...item, light: { bg: 'url(x)' } }).success).toBe(false);
});

test('layout navigation accepts only the sides and styles the shell draws', () => {
  const layout = LayoutSchema.parse(BUILT_IN_LAYOUTS[0]);
  for (const side of ['top', 'right']) {
    expect(LayoutSchema.safeParse({ ...layout, nav: { ...layout.nav, side } }).success).toBe(false);
    expect(LayoutSelectionSchema.safeParse({ overrides: { nav: { side } } }).success).toBe(false);
    expect(LayoutSelectionSchema.safeParse({ overrides: { phone: { nav: { side } } } }).success).toBe(false);
  }
  expect(LayoutSchema.safeParse({ ...layout, nav: { ...layout.nav, style: 'bar' } }).success).toBe(false);
  expect(LayoutSelectionSchema.safeParse({ overrides: { nav: { style: 'bar' } } }).success).toBe(false);
  expect(LayoutSelectionSchema.safeParse({ overrides: { phone: { nav: { style: 'bar' } } } }).success).toBe(false);
});
