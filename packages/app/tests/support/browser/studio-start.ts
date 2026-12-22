/**
 * SCENES START ON STUDIO. A device that never chose a look now starts on Paint with Watercolour, but a scene that is about
 * something else (a page's layout, a dialog, a pairing step) was written against the plain look and measures it. Such a
 * scene names Studio by seeding the record a person who picked Studio would have, unless the page asks for the look a
 * fresh browser gets with `?look=default` (the pictures of the default look, and the tests about it).
 */
import { type KeyValueStore, writeRecord } from '../../../src/storage/records.ts';
import { THEME_PREFERENCES_KEY } from '../../../src/theme/preferences.ts';

export function startOnStudio(storage: KeyValueStore): void {
  if (new URLSearchParams(window.location.search).get('look') === 'default') return;
  if (storage.getItem(THEME_PREFERENCES_KEY) !== null) return;
  writeRecord(storage, THEME_PREFERENCES_KEY, {
    style: 'studio',
    palette: 'studio',
    keepPalette: false,
    mode: 'system',
    textScale: 'default',
  });
}
