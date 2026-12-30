import { z } from 'zod';

/**
 * TINYASR, THE LIGHT SPEECH MODEL (`dkaraush/tinyasr`, Apache-2.0): what the page and the daemon both read, so both speak of the same
 * files. It is on this computer for calls and in the browser for dictation. Its program is built by us (`native/tinyasr/build.sh`); its models
 * come from the maker, at the one commit below, pinned by size and SHA-256.
 *
 * IT HEARS ONE LANGUAGE AT A TIME and never guesses which: whoever asks for words names the language. A model file ("pack") knows a few.
 */
export const TINY_COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
const MODELS = `https://raw.githubusercontent.com/dkaraush/tinyasr/${TINY_COMMIT}/models`;

export interface TinyFile {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** A pack: its languages by their two letters, as `navigator.language` begins. */
export interface TinyPack extends TinyFile {
  readonly id: string;
  readonly languages: readonly TinyLanguage[];
}

/** The languages of the packs below. A page sends one of these and nothing else; any other language is heard by another model. */
export const TinyLanguageSchema = z.enum(['en', 'ru', 'uk', 'es', 'it', 'pt', 'fr', 'de']);
export type TinyLanguage = z.infer<typeof TinyLanguageSchema>;

/** Every pack we know. Each language is in ONE of them: the maker has English in two, and which one hears it is decided here. */
export const TINY_PACKS: readonly TinyPack[] = [
  {
    id: 'en-ru-uk',
    languages: ['en', 'ru', 'uk'],
    url: `${MODELS}/en-ru-uk.tzf.gz`,
    bytes: 33_400_935,
    sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
  },
  {
    id: 'en-es-it-pt',
    languages: ['es', 'it', 'pt'],
    url: `${MODELS}/en-es-it-pt.tzf.gz`,
    bytes: 32_201_841,
    sha256: '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20',
  },
  {
    id: 'fr-de',
    languages: ['fr', 'de'],
    url: `${MODELS}/fr-de.tzf.gz`,
    bytes: 32_274_593,
    sha256: 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226',
  },
];

/** The voice finder (Silero, MIT) TinyASR cuts long sound with: every pack needs it. */
export const TINY_FINDER: TinyFile = {
  url: `${MODELS}/silero_vad.onnx.gz`,
  bytes: 1_936_861,
  sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
};

/**
 * How many ways TinyASR follows at once while it turns sound into words. The maker's own value (4) wrote nothing at all for some sentences and for one
 * short word in four (measured 2026-12-29 and 30); 1 is also the fastest.
 */
export const TINY_SEARCH = 1;

/** The pack that hears `language`. */
export const tinyPackFor = (language: TinyLanguage): TinyPack =>
  TINY_PACKS.find(pack => pack.languages.includes(language)) as TinyPack;

/** The language of a device (`navigator.language`, "en-GB") when TinyASR hears it, else `undefined`. */
export function tinyLanguageOf(tag: string): TinyLanguage | undefined {
  const read = TinyLanguageSchema.safeParse(tag.toLowerCase().split('-')[0]);
  return read.success ? read.data : undefined;
}
