import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { type Lexicon, parseLexicon, type PhonemeWords, phonemeWords } from '../lib/reply/lexicon-extra.ts';

/** The most a lexicon file may be (the pinned one is 6 MB): a larger one is refused, and the voice does not load. */
const MAX_LEXICON_BYTES = 16 * 1_048_576;
/** The most the model's sounds file may be (the pinned one is under 1 KB). */
const MAX_TOKENS_BYTES = 1_048_576;

/** The second lexicon's file name, beside the first (`lexicon-extra` next to `lexicon`). */
const EXTRA_LEXICON_SUFFIX = '-extra';

/** What the reply voice loads with: sherpa's `lexicon` setting, and what the worker rewrites each line with. */
export interface ReplyLexicon {
  /** The pinned lexicon, then (after a comma, which is how sherpa-onnx is given more than one) the second file, if written. */
  readonly setting: string;
  /** The pinned lexicon, held while the voice is loaded (measured: 178,401 words, 28 MB, 100 ms to read). */
  readonly lexicon: Lexicon;
  /** The made-up words of the second file; absent when it could not be written, and unknown words are then spelled. */
  readonly channel?: PhonemeWords;
}

/**
 * Reads the pinned lexicon and the model's sounds, and writes the second lexicon (`lexicon-extra.ts` says why) beside the
 * first, fresh at every load and put in place whole, so what sherpa reads is always what this build says and never a
 * leftover. Nothing is downloaded: both files are the verified ones Install placed.
 *
 * A lexicon that cannot be read fails the load (sherpa could not read it either). A second file that cannot be written
 * leaves the voice on the first alone, with every missing word spelled letter by letter: said, never skipped.
 */
export async function replyLexicon(lexiconPath: string, tokensPath: string): Promise<ReplyLexicon> {
  if ((await stat(lexiconPath)).size > MAX_LEXICON_BYTES)
    throw new Error('the reply voice lexicon is larger than expected');
  const lexicon = parseLexicon(await readFile(lexiconPath, 'utf8'));
  // A comma in the folder name would be read as the end of the first file.
  if (lexiconPath.includes(',')) return { setting: lexiconPath, lexicon };
  const extraPath = `${lexiconPath}${EXTRA_LEXICON_SUFFIX}`;
  try {
    if ((await stat(tokensPath)).size > MAX_TOKENS_BYTES) return { setting: lexiconPath, lexicon };
    const channel = phonemeWords(await readFile(tokensPath, 'utf8'), lexicon);
    if (channel.lines === '') return { setting: lexiconPath, lexicon };
    const partial = `${extraPath}.${process.pid}.tmp`;
    await writeFile(partial, channel.lines, { mode: 0o600 });
    await rename(partial, extraPath);
    return { setting: `${lexiconPath},${extraPath}`, lexicon, channel };
  } catch {
    return { setting: lexiconPath, lexicon };
  }
}
