/**
 * TINYASR'S LANGUAGE PACKS — which of its three model files speaks which language, and which pack a device
 * language picks. Pure data and two small functions, with no pins and no sizes (those live in
 * `tiny-models.ts`, beside the files they pin), so the settings parser and the screens can name a pack
 * without importing the catalog.
 *
 * Each pack is its own catalog entry and its own dictation engine id, because each is its own download: one
 * model file plus the small voice-activity file. Settings lists ONE TinyASR card, the pack of the language in
 * use (`tinyPackFor`); another language that needs another pack is one more Install press, with its size.
 */

/** The packs, in the order a language is looked up: the first pack that has it wins. */
export const TINY_PACKS = [
  { id: 'tinyasr-en-ru-uk', file: 'en-ru-uk', languages: ['en', 'ru', 'uk'] },
  { id: 'tinyasr-en-es-it-pt', file: 'en-es-it-pt', languages: ['en', 'es', 'it', 'pt'] },
  { id: 'tinyasr-fr-de', file: 'fr-de', languages: ['fr', 'de'] },
] as const;

export type TinyPack = (typeof TINY_PACKS)[number];
export type TinyPackId = TinyPack['id'];

export const TINY_PACK_IDS: readonly TinyPackId[] = TINY_PACKS.map(pack => pack.id);

/** Every language some pack speaks, as a two-letter code, in pack order. */
export const TINY_LANGUAGES: readonly string[] = [...new Set(TINY_PACKS.flatMap(pack => pack.languages))];

export const isTinyPackId = (id: unknown): id is TinyPackId => TINY_PACK_IDS.some(known => known === id);

/** The two-letter language of a BCP 47 tag (`de-CH` is `de`), lowercased; `null` for anything that is not one. */
export const languageOfTag = (tag: string | null | undefined): string | null => {
  const match = /^([a-z]{2,3})(?:[-_]|$)/iu.exec((tag ?? '').trim());
  return match?.[1] === undefined ? null : match[1].toLowerCase();
};

/**
 * The language dictation is heard in: the person's own pick when there is one, else the device's. `null`
 * when neither names a language, which no pack speaks.
 */
export const dictationLanguage = (picked: string | null, deviceTag: string | null | undefined): string | null =>
  picked ?? languageOfTag(deviceTag);

/** The pack that speaks a language, or `null` when TinyASR does not have it. */
export const tinyPackFor = (language: string | null): TinyPack | null =>
  language === null
    ? null
    : (TINY_PACKS.find(pack => (pack.languages as readonly string[]).includes(language)) ?? null);

/** The languages whose speed and mistakes the project has measured itself; the others are said not to be. */
export const MEASURED_LANGUAGES: readonly string[] = ['en', 'de', 'es'];

/** The page's own language tag, or `null` outside a browser. */
export const pageLanguageTag = (): string | null =>
  typeof navigator === 'undefined' ? null : (navigator.language ?? null);

/**
 * The engines a list shows: every model, but ONE TinyASR card — the pack of the language in use — plus the pack that is chosen
 * if the language moved since (so a chosen card never disappears). A language no pack speaks shows no TinyASR card.
 */
export const visibleModels = <T extends { readonly id: string }>(
  models: readonly T[],
  language: string | null,
  chosen: string | null,
): readonly T[] => {
  const pack = tinyPackFor(language)?.id ?? null;
  return models.filter(model => !isTinyPackId(model.id) || model.id === pack || model.id === chosen);
};

/** A two-letter language code written out in English ("German"); the code itself where the browser has no name for it. */
export const languageName = (code: string): string => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** Language codes written out and joined in a sentence: "English", "English and Russian", "English, Russian and Ukrainian". */
export const languageNames = (codes: readonly string[]): string => {
  const names = codes.map(languageName);
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};
