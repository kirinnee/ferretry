import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { APP_STORAGE, databaseName, localKey, speechModelCache } from '../../src/storage/names.ts';
import { memoryStore, readRecord, writeRecord } from '../../src/storage/records.ts';
import { DEFAULT_THEME_PREFERENCE, ThemePreferenceSchema, ThemePreferenceStore } from '../../src/theme/preferences.ts';
import { applyThemeItem, ThemeItemSchema, themeProperties } from '../../src/theme/tokens.ts';

describe('browser storage names (§9.4)', () => {
  test('keys are fy:<id>:<name> with no version in the name', () => {
    expect(localKey('board', 'private-view')).toBe('fy:board:private-view');
    expect(localKey('access', 'devices-seen', 'd1')).toBe('fy:access:devices-seen:d1');
    expect(APP_STORAGE.trail).toBe('fy:app:trail');
    expect(APP_STORAGE.scroll).toBe('fy:app:scroll');
    expect(databaseName('access')).toBe('fy-access');
    expect(speechModelCache('whisper-tiny')).toBe('fy:voice:whisper-tiny');
  });

  test('a malformed owner or name is refused', () => {
    expect(() => localKey('Board', 'x')).toThrow();
    expect(() => localKey('board', 'x-v1:')).toThrow();
  });
});

describe('records', () => {
  const Schema = z.strictObject({ n: z.number() });

  test('round-trips as { format: 1, value }', () => {
    const store = memoryStore();
    writeRecord(store, 'fy:app:x', { n: 1 });
    expect(JSON.parse(store.entries()['fy:app:x'] ?? '')).toEqual({ format: 1, value: { n: 1 } });
    expect(readRecord(store, 'fy:app:x', Schema)).toEqual({ n: 1 });
  });

  test('another format, bad JSON or a refused body reads as absent', () => {
    const store = memoryStore({
      a: JSON.stringify({ format: 2, value: { n: 1 } }),
      b: '{',
      c: JSON.stringify({ format: 1, value: { n: 'one' } }),
    });
    expect(readRecord(store, 'a', Schema)).toBeUndefined();
    expect(readRecord(store, 'b', Schema)).toBeUndefined();
    expect(readRecord(store, 'c', Schema)).toBeUndefined();
    expect(readRecord(null, 'a', Schema)).toBeUndefined();
  });

  test('a store that throws never breaks the caller', () => {
    const angry = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {},
    };
    expect(readRecord(angry, 'a', Schema)).toBeUndefined();
    expect(writeRecord(angry, 'a', { n: 1 })).toBe(false);
  });
});

describe('theme preference', () => {
  test('starts at the default and persists a change under fy:app:theme', () => {
    const store = memoryStore();
    const themes = new ThemePreferenceStore(store);
    expect(themes.snapshot()).toEqual(DEFAULT_THEME_PREFERENCE);
    themes.setStyle('mission');
    themes.setMode('dark');
    expect(new ThemePreferenceStore(store).snapshot()).toEqual({
      style: 'mission',
      palette: 'mission',
      keepPalette: false,
      mode: 'dark',
      textScale: 'default',
    });
    // Exactly the axes are stored.
    expect(JSON.parse(store.entries()[APP_STORAGE.theme] ?? '')).toEqual({
      format: 1,
      value: { style: 'mission', palette: 'mission', keepPalette: false, mode: 'dark', textScale: 'default' },
    });
  });

  test('an unknown key is ignored, so a record with no style or palette reads as the default and keeps the other fields', () => {
    const store = memoryStore({
      [APP_STORAGE.theme]: JSON.stringify({ format: 1, value: { family: 'ember', mode: 'dark', textScale: 'large' } }),
    });
    expect(new ThemePreferenceStore(store).snapshot()).toEqual({
      style: 'paint',
      palette: 'watercolour',
      keepPalette: false,
      mode: 'dark',
      textScale: 'large',
    });
  });

  test('a person who never picked a look starts on Paint, and a change of mode or text size does not fix it', () => {
    const store = memoryStore();
    const themes = new ThemePreferenceStore(store);
    expect(themes.snapshot()).toMatchObject({ style: 'paint', palette: 'watercolour' });
    themes.setMode('dark');
    themes.setTextScale('large');
    // Only the mode and the text size are stored: the look is still "never chosen".
    expect(JSON.parse(store.entries()[APP_STORAGE.theme] ?? '')).toEqual({
      format: 1,
      value: { keepPalette: false, mode: 'dark', textScale: 'large' },
    });
    expect(new ThemePreferenceStore(store).snapshot()).toMatchObject({
      style: 'paint',
      palette: 'watercolour',
      mode: 'dark',
    });
    // Pressing a look writes it, and from then on it is the person's.
    themes.setStyle('studio');
    expect(JSON.parse(store.entries()[APP_STORAGE.theme] ?? '').value).toMatchObject({
      style: 'studio',
      palette: 'studio',
    });
  });

  test('a stored Studio stays Studio, also when only the mode or the text size changes afterwards', () => {
    const store = memoryStore({
      [APP_STORAGE.theme]: JSON.stringify({
        format: 1,
        value: { style: 'studio', palette: 'studio', keepPalette: false, mode: 'light', textScale: 'default' },
      }),
    });
    const themes = new ThemePreferenceStore(store);
    expect(themes.snapshot()).toMatchObject({ style: 'studio', palette: 'studio' });
    themes.setMode('dark');
    expect(JSON.parse(store.entries()[APP_STORAGE.theme] ?? '').value).toMatchObject({
      style: 'studio',
      palette: 'studio',
      mode: 'dark',
    });
    expect(new ThemePreferenceStore(store).snapshot()).toMatchObject({ style: 'studio', palette: 'studio' });
  });

  test('a stored style without a mode or text size keeps its style, and each missing field reads as its own default', () => {
    const raw = JSON.stringify({ format: 1, value: { style: 'studio', palette: 'studio' } });
    const store = memoryStore({ [APP_STORAGE.theme]: raw });
    expect(new ThemePreferenceStore(store).snapshot()).toMatchObject({
      style: 'studio',
      palette: 'studio',
      mode: 'system',
      textScale: 'default',
    });
    expect(store.entries()[APP_STORAGE.theme]).toBe(raw);
  });

  test('somebody who picks only colours keeps them, and the style is the default of the day (written with it)', () => {
    const store = memoryStore();
    const themes = new ThemePreferenceStore(store);
    themes.setPalette('vintage');
    expect(themes.snapshot()).toMatchObject({ style: 'paint', palette: 'vintage', keepPalette: true });
    // The record names both: the colours are theirs, and the style they saw stays what they saw if the default ever moves.
    expect(JSON.parse(store.entries()[APP_STORAGE.theme] ?? '').value).toEqual({
      style: 'paint',
      palette: 'vintage',
      keepPalette: true,
      mode: 'system',
      textScale: 'default',
    });
  });

  test('a record with no style reads with no error, and neither loading nor adopting it writes anything', () => {
    // The shape an older app version, or a rollback, reads: `style` was always optional in the stored record.
    const raw = JSON.stringify({ format: 1, value: { keepPalette: false, mode: 'dark', textScale: 'default' } });
    expect(ThemePreferenceSchema.safeParse({ keepPalette: false, mode: 'dark', textScale: 'default' }).success).toBe(
      true,
    );
    const store = memoryStore({ [APP_STORAGE.theme]: raw });
    const themes = new ThemePreferenceStore(store);
    expect(themes.snapshot()).toMatchObject({ style: 'paint', palette: 'watercolour', mode: 'dark' });
    themes.adopt();
    new ThemePreferenceStore(store).snapshot();
    // Nothing wrote 'studio' (or anything else) into it.
    expect(store.entries()[APP_STORAGE.theme]).toBe(raw);
  });

  test('an old key is never read', () => {
    const store = memoryStore({ 'fy-theme-v1': JSON.stringify({ family: 'mission', mode: 'dark' }) });
    expect(new ThemePreferenceStore(store).snapshot()).toEqual(DEFAULT_THEME_PREFERENCE);
  });

  test('adopting an unchanged value keeps the snapshot identity', () => {
    const themes = new ThemePreferenceStore(memoryStore());
    const before = themes.snapshot();
    expect(themes.adopt()).toBe(before);
  });
});

describe('theme items', () => {
  const item = ThemeItemSchema.parse({
    id: 'dusk',
    label: 'Dusk',
    style: 'studio',
    dark: { accent: '#ff8800', 'card-radius': '12px', 'font-body': "'Inter', sans-serif" },
  });

  test('tokens become custom properties for the resolved mode', () => {
    expect(themeProperties(item, 'dark')).toEqual({
      '--accent': '#ff8800',
      '--font-body': "'Inter', sans-serif",
      '--card-radius': '12px',
    });
    expect(themeProperties(item, 'light')).toEqual({});
  });

  test('an unknown token or an unsafe value is refused', () => {
    expect(
      ThemeItemSchema.safeParse({ id: 'x', label: 'X', style: 'studio', dark: { position: 'fixed' } }).success,
    ).toBe(false);
    for (const value of ['red; } body { display: none', 'url(https://example.com/x.png)', 'expression(alert(1))']) {
      expect(ThemeItemSchema.safeParse({ id: 'x', label: 'X', style: 'studio', dark: { accent: value } }).success).toBe(
        false,
      );
    }
  });

  test('applying removes what the item does not set', () => {
    const set = new Map<string, string>([['--fg', 'old']]);
    const root = {
      style: {
        setProperty: (name: string, value: string) => void set.set(name, value),
        removeProperty: (name: string) => void set.delete(name),
      },
    };
    // A page that cannot measure a colour leaves the theme's colours out (`contrast-floor.ts`); the sizes and the font are written.
    applyThemeItem(root, item, 'dark', undefined);
    const { '--accent': _colour, ...rest } = themeProperties(item, 'dark');
    expect(Object.fromEntries(set)).toEqual(rest);
    applyThemeItem(root, undefined, 'dark', undefined);
    expect(set.size).toBe(0);
  });
});

test('the app theme reader uses the authoritative Layouts schema and accepts the same tokens', async () => {
  const { ThemeSchema } = await import('@ferretry/plugin-layouts/contract');
  expect(ThemeItemSchema).toBe(ThemeSchema);
  expect(
    ThemeItemSchema.safeParse({
      id: 'probe',
      label: 'Probe',
      style: 'studio',
      light: { bg: 'url(https://example.invalid/probe)' },
    }).success,
  ).toBe(false);
  for (const light of [
    { accent: '#123456', 'font-body': 'sans-serif', 'flow-1': '2rem' },
    { accent: 'red' },
    { unknown: '#123456' },
    { accent: 'url(https://example.com)' },
  ]) {
    const theme = { id: 'dusk', label: 'Dusk', style: 'studio', light };
    expect(ThemeItemSchema.safeParse(theme).success).toBe(ThemeSchema.safeParse(theme).success);
  }
});
