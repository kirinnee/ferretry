import type { WorkerMessage, ReadRequest } from './durian-wire.ts';
import { readMessage } from './parse-message.ts';
import { readWords } from './prose-words.ts';

/** A little of what reads slowest the first time. */
export const WARM_TEXT = [
  '```chart\nkind: line\nx: [1, 2]\nseries:\n  - { name: a, data: [1, 2] }\n```',
  '```state\na -> b\n```',
].join('\n\n');

/** Read once by every new worker before it says `ready`: the first text of a page, and the one after a slow text, would pay for it else. */
export const warmUp = (read: typeof readMessage = readMessage): void =>
  void answer({ kind: 'read', id: 0, source: WARM_TEXT, idPrefix: 'warm-', arriving: false }, read);

/**
 * THE WORKER'S ONE JOB, as a function: read one message and say what came of it. Total: it never throws (a parse that
 * throws is "failed", which the page shows as text), and its answer is plain data (`durian-wire.ts`). `read` is the
 * reader the message goes through, which only a test replaces (the page's own is `readMessage`).
 *
 * THE DURIAN RULE HOLDS HERE BECAUSE IT HOLDS THERE: `readMessage` reads with no front matter, holds what is not drawn as code and
 * hands Durian our URL policy and caps. Nothing else in the product calls Durian's `parse`.
 */
export function answer(request: ReadRequest, read: typeof readMessage = readMessage): WorkerMessage {
  try {
    const words = readWords(request.words ?? '');
    const result = read(request.source, request.idPrefix, request.arriving, undefined, request.file === true, words);
    return result === null ? { kind: 'text', id: request.id } : { kind: 'read', id: request.id, doc: result.doc };
  } catch {
    return { kind: 'failed', id: request.id };
  }
}
