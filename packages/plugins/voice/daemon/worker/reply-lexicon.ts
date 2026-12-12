import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { EXTRA_WORDS } from '../lib/reply/extra-words.ts';
import { extraLexicon } from '../lib/reply/lexicon-extra.ts';

/** The most a lexicon file may be (the pinned one is 6 MB): a larger file is not read, and the voice runs without extras. */
const MAX_LEXICON_BYTES = 16 * 1_048_576;

/** The second lexicon's file name, beside the first (`lexicon-extra` next to `lexicon`). */
const EXTRA_LEXICON_SUFFIX = '-extra';

/**
 * The `lexicon` setting the reply voice loads with: the pinned lexicon, then (after a comma, which is how sherpa-onnx is
 * given more than one) a second file of the words the first lacks (`lexicon-extra.ts` says why). The second file is made
 * here, fresh at every load and put in place whole, so what sherpa reads is always what this build says and never a leftover.
 * It holds a few thousand lines, derived from the first; nothing is downloaded.
 *
 * If anything in it fails, the answer is the first file alone: the voice then skips those words, as it did before, and
 * never fails to load because of them.
 */
export async function lexiconWithExtras(lexiconPath: string, words: readonly string[] = EXTRA_WORDS): Promise<string> {
  // A comma in the folder name would be read as the end of the first file.
  if (lexiconPath.includes(',')) return lexiconPath;
  const extraPath = `${lexiconPath}${EXTRA_LEXICON_SUFFIX}`;
  try {
    if ((await stat(lexiconPath)).size > MAX_LEXICON_BYTES) return lexiconPath;
    const lines = extraLexicon(await readFile(lexiconPath, 'utf8'), words);
    if (lines === '') return lexiconPath;
    const partial = `${extraPath}.${process.pid}.tmp`;
    await writeFile(partial, lines, { mode: 0o600 });
    await rename(partial, extraPath);
    return `${lexiconPath},${extraPath}`;
  } catch {
    return lexiconPath;
  }
}
