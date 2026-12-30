import { z } from 'zod';

/**
 * TINYASR, THE LIGHT SPEECH MODEL (`dkaraush/tinyasr`, Apache-2.0): what the page and the daemon both read, so both speak of the same
 * files. It is on this computer for calls and in the browser for dictation. Its program is built by us (`native/tinyasr/build.sh`); its models
 * come from the maker's page, at the one commit below, pinned by size and SHA-256.
 *
 * IT HEARS ONE LANGUAGE AT A TIME and never guesses which: whoever asks for words names the language. A model file ("pack") knows a few.
 */
const MODELS =
  'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models';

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

/** How many ways TinyASR follows at once while it turns sound into words: wide (the maker's own value) loses the fewest words. */
const SEARCHES = [4, 1] as const;

/**
 * THE ONE WAY TINYASR IS ASKED, in the browser and on the machine: wide, and once more narrow only where wide wrote nothing at all (it is silent on
 * some short words that narrow hears; measured 2026-12-30 on 120 single words: 28 empty wide, 17 with the second try). Where both write nothing the
 * answer is empty, and whoever asked says so.
 */
export function tinyHeard<Word>(hear: (search: number) => readonly Word[]): readonly Word[] {
  for (const search of SEARCHES) {
    const words = hear(search);
    if (words.length > 0) return words;
  }
  return [];
}

/** The pack that hears `language`. */
export const tinyPackFor = (language: TinyLanguage): TinyPack =>
  TINY_PACKS.find(pack => pack.languages.includes(language)) as TinyPack;

/** The language of a device (`navigator.language`, "en-GB") when TinyASR hears it, else `undefined`. */
export function tinyLanguageOf(tag: string): TinyLanguage | undefined {
  const read = TinyLanguageSchema.safeParse(tag.toLowerCase().split('-')[0]);
  return read.success ? read.data : undefined;
}
