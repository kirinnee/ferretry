/**
 * THE ANSWER THAT IS A FILE, with the bearer taken out. GitHub sends a file as one long base64 string, and the Vault check of ONE string
 * (`maskJson`) gives up on a long one, so a long file was never passed on. That check still comes first, and what it finds is found. Then:
 *
 *   - the file as it really is, decoded, is read too: it is what a person will read (a credential folded over two lines is whole here);
 *   - where the check gave up on the whole string, it reads the string as GitHub sent it in WINDOWS that overlap by many times the longest
 *     credential, as `log-mask.ts` does for a log. The decoded file is always read so.
 *
 * A find in either, or a window the check gives up on, replaces the WHOLE content: nothing is let through unchecked. Every other field of
 * the answer, and every answer that is not such a file, is checked as before. When only the TIME runs out the answer is refused instead (it
 * throws): a replaced content is an answer, and whoever keeps answers would keep that one for good, for one slow moment of the computer. A file of a million characters takes about a second, so the
 * daemon gets its turn between two windows.
 */
import { type EchoMask, maskJson, maskText, windowOverlap } from '@ferretry/core-vault/contract';

export interface FileMaskLimits {
  /** How much of the text one check reads. */
  readonly window: number;
  /** The most time the checks of one text may take, in milliseconds; what the daemon does between them does not count. */
  readonly budgetMs: number;
  /** The clock, in milliseconds. */
  readonly now: () => number;
  /** Gives the daemon its turn between two windows; what it takes does not count in `budgetMs`. */
  readonly breathe: () => Promise<void>;
}

export const FILE_MASK_LIMITS: Omit<FileMaskLimits, 'breathe'> = {
  window: 12 * 1024,
  budgetMs: 5_000,
  now: () => performance.now(),
};

/** The most GitHub sends of a file in such an answer. */
const MAX_FILE_BYTES = 1024 * 1024;

/** Whether `text` holds the credential, or may: a window the check gives up on answers yes. Throws when the time runs out. */
export async function mayHold(text: string, around: EchoMask, limits: FileMaskLimits): Promise<boolean> {
  // The check ignores whitespace, so a run of it is one space here: no amount of folding pushes a credential out of the overlap.
  const scan = text.replaceAll(/\s+/gu, ' ');
  if (around.sent.length === 0) return false;
  const overlap = windowOverlap(around);
  const window = Math.max(limits.window, 2 * overlap);
  let spent = 0;
  for (let at = 0; ; at += window - overlap) {
    const started = limits.now();
    const part = scan.slice(at, at + window);
    if (maskText(part, around) !== part) return true;
    if (at + window >= scan.length) return false;
    spent += limits.now() - started;
    if (spent > limits.budgetMs) throw new Error('too long to check in the time it may take');
    await limits.breathe();
  }
}

/**
 * The content of a file's answer, when the answer is one and its content is text; else undefined, and it is checked in one piece. STRICT:
 * only base64 that comes out the same when it is written again (line ends apart), so what is checked here is what a reader decodes later.
 */
function fileText(answer: unknown): { readonly content: string; readonly text: string } | undefined {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return undefined;
  const { type, encoding, content } = answer as Record<string, unknown>;
  if (type !== 'file' || encoding !== 'base64' || typeof content !== 'string') return undefined;
  const bytes = Buffer.from(content, 'base64');
  if (bytes.byteLength > MAX_FILE_BYTES || bytes.toString('base64') !== content.replaceAll(/[\r\n]/gu, ''))
    return undefined;
  try {
    return { content, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return undefined;
  }
}

/** The answer checked in one piece, or undefined when the check gave up on it. */
function maskWhole(text: string, around: EchoMask): Record<string, unknown> | undefined {
  try {
    return JSON.parse(maskJson(text, around)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** One JSON answer, parsed and checked. Throws as `maskJson` does: not JSON, or too much to check. */
export async function maskAnswer(text: string, around: EchoMask, limits: FileMaskLimits): Promise<unknown> {
  const answer: unknown = JSON.parse(text);
  const file = fileText(answer);
  if (file === undefined) return JSON.parse(maskJson(text, around));
  const whole = maskWhole(text, around);
  const rest =
    whole ?? (JSON.parse(maskJson(JSON.stringify({ ...(answer as object), content: '' }), around)) as object);
  const found = whole === undefined ? await mayHold(file.content, around, limits) : whole.content !== file.content;
  const held = found || (await mayHold(file.text, around, limits));
  return { ...rest, content: held ? around.mask : file.content };
}
