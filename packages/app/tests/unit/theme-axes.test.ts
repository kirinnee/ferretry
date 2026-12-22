/** Stored theme choices, pack discovery and the style-to-palette preference. */
import { describe, expect, it } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ThemeSchema } from '@ferretry/plugin-layouts/contract';
import { THEME_PACKS_DIR, THEME_PACKS_TS, themePackFiles } from '../../../../scripts/gen/lib/theme-packs.ts';
import { memoryStore } from '../../src/storage/records.ts';
import { APP_STORAGE } from '../../src/storage/names.ts';
import {
  DEFAULT_PALETTE,
  DEFAULT_STYLE,
  PALETTES,
  STYLES,
  defaultPaletteOf,
  isPaletteId,
  isStyleId,
  swatchAttributes,
} from '../../src/theme/catalog.ts';
import { PALETTE_IDS, PALETTE_PACKS, STYLE_IDS, STYLE_PACKS } from '../../src/generated/theme-packs.ts';
import { ThemePreferenceStore } from '../../src/theme/preferences.ts';

const repoRoot = resolve(import.meta.dir, '../../../..');
const SCRATCH_STYLE = 'zz-scratch-style';
const SCRATCH_PALETTE = 'zz-scratch-palette';

describe('the discovered catalogue', () => {
  it('reads each pack in discovery order and recognises its id', () => {
    expect(STYLES.map(entry => [entry.id, entry.label, entry.blurb, entry.defaultPalette])).toEqual(
      STYLE_PACKS.map(pack => [pack.id, pack.label, pack.blurb, pack.defaultPalette]),
    );
    expect(PALETTES.map(entry => [entry.id, entry.label])).toEqual(PALETTE_PACKS.map(pack => [pack.id, pack.label]));
    for (const id of STYLE_IDS) expect(isStyleId(id)).toBe(true);
    for (const id of PALETTE_IDS) expect(isPaletteId(id)).toBe(true);
  });
});

describe('an id with no pack reads as the default and is never rewritten', () => {
  const stored = (value: unknown) => memoryStore({ [APP_STORAGE.theme]: JSON.stringify({ format: 1, value }) });

  for (const gone of ['nope-id']) {
    it(`a stored style and palette "${gone}" read as the default look`, () => {
      const read = new ThemePreferenceStore(
        stored({ style: gone, palette: gone, mode: 'dark', textScale: 'large' }),
      ).snapshot();
      expect({ style: read.style, palette: read.palette }).toEqual({ style: DEFAULT_STYLE, palette: DEFAULT_PALETTE });
      // Every other field still reads on its own.
      expect(read.mode).toBe('dark');
      expect(read.textScale).toBe('large');
    });
  }

  it('reads one field on its own: a good palette beside a style with no pack stays', () => {
    const read = new ThemePreferenceStore(
      stored({ style: 'nope', palette: 'hacker', mode: 'light', textScale: 'default' }),
    ).snapshot();
    expect({ style: read.style, palette: read.palette }).toEqual({ style: DEFAULT_STYLE, palette: 'hacker' });
  });

  it('a `family` that is not a pre-split family id is an unknown key: ignored, not read', () => {
    const read = new ThemePreferenceStore(stored({ family: 'hacker', mode: 'dark', textScale: 'default' })).snapshot();
    expect({ style: read.style, palette: read.palette }).toEqual({ style: DEFAULT_STYLE, palette: DEFAULT_PALETTE });
    expect(Object.keys(read)).not.toContain('family');
  });

  it('keeps the stored record byte for byte until the next explicit change', () => {
    const store = stored({ style: 'ghost', palette: 'ghost', mode: 'dark', textScale: 'default' });
    const before = store.entries()[APP_STORAGE.theme];
    const themes = new ThemePreferenceStore(store);
    themes.snapshot();
    themes.adopt();
    expect(store.entries()[APP_STORAGE.theme]).toBe(before);
    themes.setMode('light');
    expect(JSON.parse(store.entries()[APP_STORAGE.theme] ?? '').value).toEqual({
      style: DEFAULT_STYLE,
      palette: DEFAULT_PALETTE,
      keepPalette: false,
      mode: 'light',
      textScale: 'default',
    });
  });
});

describe('the style → palette direction', () => {
  it('picking a style brings its default palette; picking a palette leaves the style alone', () => {
    const themes = new ThemePreferenceStore(memoryStore());
    themes.setStyle('neo');
    expect(themes.snapshot()).toMatchObject({ style: 'neo', palette: 'neo' });
    themes.setPalette('vintage');
    expect(themes.snapshot()).toMatchObject({ style: 'neo', palette: 'vintage' });
  });

  it('a style default applies only until a palette is picked; a picked palette survives every later style change (C-5)', () => {
    const store = memoryStore();
    const themes = new ThemePreferenceStore(store);
    themes.setStyle('neo');
    expect(themes.snapshot().palette).toBe(defaultPaletteOf('neo'));
    themes.setStyle('genz');
    expect(themes.snapshot().palette).toBe(defaultPaletteOf('genz'));
    // The owner's pick: Terminal (hacker), then a different style.
    themes.setPalette('hacker');
    themes.setStyle('geist');
    expect(themes.snapshot()).toMatchObject({ style: 'geist', palette: 'hacker' });
    themes.setStyle('neo');
    expect(themes.snapshot()).toMatchObject({ style: 'neo', palette: 'hacker' });
    expect(new ThemePreferenceStore(store).snapshot()).toMatchObject({ style: 'neo', palette: 'hacker' });
    // Turning the keep switch off hands the colours back to the style.
    themes.setKeepPalette(false);
    themes.setStyle('geist');
    expect(themes.snapshot()).toMatchObject({ style: 'geist', palette: defaultPaletteOf('geist') });
  });

  it('with keepPalette on, a style change leaves the colours alone, and the flag is stored', () => {
    const store = memoryStore();
    const themes = new ThemePreferenceStore(store);
    themes.setPalette('vintage');
    themes.setKeepPalette(true);
    themes.setStyle('neo');
    expect(themes.snapshot()).toMatchObject({ style: 'neo', palette: 'vintage', keepPalette: true });
    expect(new ThemePreferenceStore(store).snapshot()).toMatchObject({ palette: 'vintage', keepPalette: true });
    themes.setKeepPalette(false);
    themes.setStyle('pixel');
    expect(themes.snapshot()).toMatchObject({ style: 'pixel', palette: 'hacker', keepPalette: false });
  });
});

describe('a swatch wears the three axes', () => {
  it('turns the picker’s "<family>-<mode>" into style, palette and mode, keeping the legacy value', () => {
    expect(swatchAttributes('mission-dark')).toEqual({
      'data-swatch': 'mission-dark',
      'data-style': 'mission',
      'data-palette': 'mission',
      'data-mode': 'dark',
    });
    expect(swatchAttributes('hacker-light')).toMatchObject({
      'data-style': 'pixel',
      'data-palette': 'hacker',
      'data-mode': 'light',
    });
  });
});

describe('a theme item names a style and a palette by pack id', () => {
  const item = { id: 'dusk', label: 'Dusk' };

  it('accepts any well-formed id, so a pack folder needs no edit to the Layouts contract', () => {
    for (const style of STYLE_IDS) expect(ThemeSchema.parse({ ...item, style }).style).toBe(style);
    for (const palette of PALETTE_IDS) expect(ThemeSchema.parse({ ...item, palette }).palette).toBe(palette);
    // an id with no pack still parses (the app falls back to the default look and the saved item is left as it is)
    expect(ThemeSchema.parse({ ...item, style: 'zz-gone', palette: 'zz-none' })).toMatchObject({
      style: 'zz-gone',
      palette: 'zz-none',
    });
    expect(ThemeSchema.safeParse(item).success).toBe(true);
  });

  it('refuses an id that is not shaped like a pack id', () => {
    for (const bad of ['', 'A', 'x', '9lives', 'two words', 'a'.repeat(33), 'a;b', 'url(x)'])
      expect(ThemeSchema.safeParse({ ...item, style: bad }).success).toBe(false);
    expect(ThemeSchema.safeParse({ ...item, palette: 7 }).success).toBe(false);
  });

  it('ignores a top-level key it does not name (the old `base`), and still refuses an unknown token or value', () => {
    expect(ThemeSchema.parse({ ...item, base: 'phosphor', note: 'x' })).toEqual({ ...item, light: {}, dark: {} });
    expect(ThemeSchema.safeParse({ ...item, light: { unknown: '#123456' } }).success).toBe(false);
    expect(ThemeSchema.safeParse({ ...item, dark: { bg: 'url(https://example.invalid/x)' } }).success).toBe(false);
  });

  it('round-trips a scratch style and palette that exist only as two folders in a private tree', () => {
    const root = mkdtempSync(join(tmpdir(), 'fy-theme-item-ids-'));
    try {
      // A private copy of the shipped packs plus two scratch folders: the checkout is only read, never written.
      cpSync(join(repoRoot, THEME_PACKS_DIR), join(root, THEME_PACKS_DIR), { recursive: true });
      const palette = join(root, THEME_PACKS_DIR, 'palette', SCRATCH_PALETTE);
      const style = join(root, THEME_PACKS_DIR, 'style', SCRATCH_STYLE);
      mkdirSync(palette, { recursive: true });
      mkdirSync(style, { recursive: true });
      writeFileSync(
        join(palette, 'palette.ts'),
        `export default { id: '${SCRATCH_PALETTE}', label: 'Scratch Palette', blurb: 'Only a folder.', order: 9999, light: { bg: '#102030' }, dark: { bg: '#403020' } } as const;\n`,
      );
      writeFileSync(
        join(style, 'style.ts'),
        `export default { id: '${SCRATCH_STYLE}', label: 'Scratch Style', blurb: 'Only a folder.', order: 9999, defaultPalette: 'studio', fonts: { text: ['inter'], code: ['jetbrains-mono'] } } as const;\n`,
      );
      writeFileSync(join(style, 'style.css'), `:root[data-style='${SCRATCH_STYLE}'] { --radius-md: 3px; }\n`);
      const generated = themePackFiles(root).get(THEME_PACKS_TS) ?? '';
      const ids = (name: string): string[] =>
        [
          ...(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(generated)?.[1] ?? '').matchAll(/"([^"]+)"/g),
        ].map(match => match[1] as string);
      // The generator found both folders (this is the id set the app builds with) ...
      expect(ids('STYLE_IDS')).toContain(SCRATCH_STYLE);
      expect(ids('PALETTE_IDS')).toContain(SCRATCH_PALETTE);
      // ... and a layout theme item naming them parses, with both ids intact.
      const parsed = ThemeSchema.parse({ ...item, style: SCRATCH_STYLE, palette: SCRATCH_PALETTE });
      expect(parsed).toMatchObject({ style: SCRATCH_STYLE, palette: SCRATCH_PALETTE });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
    // The checkout itself holds no scratch pack.
    expect(STYLE_IDS as readonly string[]).not.toContain(SCRATCH_STYLE);
    expect(PALETTE_IDS as readonly string[]).not.toContain(SCRATCH_PALETTE);
  });
});
