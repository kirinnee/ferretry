import { type Reading, idPrefixOf } from './durian-reader.ts';
import { readsOnThisThread } from './limits.ts';
import { readMessage } from './parse-message.ts';

/**
 * A SMALL WORK TEXT, READ IN THE RENDER THAT DRAWS IT. The ONE place the page's own thread reads text with Durian's parser,
 * and only for a Work text (an agenda tab, a task's spec) of at most `WORK_SYNC_PARSE_BYTES`: a few kilobytes a person wrote,
 * which Durian reads in well under a frame. It exists because a worker's answer comes after the first paint, and what the
 * reader sees is then redrawn at another height; a text read here is drawn once, in its final shape, with no stage, no timer and
 * no stand-in. The chat never comes through here (`use-durian-reading.ts` asks for it only when a surface says so, and a
 * message that is still arriving never does), so r12 H11 stands for every transcript.
 *
 * It is the same parser, the same limits and the same answer as the worker's (`readMessage`): the same text gives the same
 * {@link Reading}, and a text the parser refuses or throws on is plain text exactly as the worker would say. The answer is kept
 * by the text itself, so a re-render never parses again.
 */

/** The most texts kept: a screen holds a handful, so this is generous; each is at most the bound. */
const KEPT = 64;
const kept = new Map<string, Reading>();

/** The reading of a Work text, made now. Pure in its text; never throws. */
function made(text: string, reader: typeof readMessage): Reading {
  try {
    const read = reader(text, idPrefixOf(text));
    return read === null
      ? { kind: 'plain', reason: 'text' }
      : { kind: 'rich', read, source: text, prefix: idPrefixOf(text) };
  } catch {
    return { kind: 'plain', reason: 'failed' };
  }
}

/** What a Work text is, read here (`reader` is only ever another in a test, to make the parse fail): `undefined` when it is too long to be read on this thread (the worker has it). */
export function readWorkText(text: string, reader: typeof readMessage = readMessage): Reading | undefined {
  if (!readsOnThisThread(text)) return undefined;
  const known = kept.get(text);
  if (known !== undefined) {
    // Most recently used last.
    kept.delete(text);
    kept.set(text, known);
    return known;
  }
  const reading = made(text, reader);
  kept.set(text, reading);
  // Map keeps insertion order: the first key is the least recently used.
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string);
  return reading;
}
