import type { HeardWord } from '../../../contract/index.ts';

/** The fields of a sherpa transducer result this reads: each token, its start and its length, in seconds. */
interface TimedResult {
  readonly text?: unknown;
  readonly tokens?: unknown;
  readonly timestamps?: unknown;
  readonly durations?: unknown;
}

/** Parakeet's frames are 80 ms: a token with no length given is taken to last one frame. */
const FRAME_MS = 80;

const numbers = (value: unknown): number[] | undefined =>
  Array.isArray(value) && value.every(item => typeof item === 'number' && Number.isFinite(item)) ? value : undefined;

/**
 * The words of one decode with WHEN each was heard, from the engine's own token times (sherpa reports every token's start, and on
 * Parakeet TDT its length). A token that begins with a space begins a word; any other (the rest of a word, a comma) joins the word
 * before it. Undefined when the result carries no usable times: a caller then has text only and must not cut by time.
 */
export function heardWords(result: TimedResult): HeardWord[] | undefined {
  const tokens =
    Array.isArray(result.tokens) && result.tokens.every(item => typeof item === 'string')
      ? (result.tokens as string[])
      : undefined;
  const starts = numbers(result.timestamps);
  if (tokens === undefined || starts === undefined || starts.length !== tokens.length) return undefined;
  const lengths = numbers(result.durations);
  const words: { text: string; startMs: number; lastMs: number; endMs: number }[] = [];
  tokens.forEach((token, index) => {
    const startMs = Math.round((starts[index] ?? 0) * 1000);
    const endMs = startMs + Math.max(FRAME_MS, Math.round((lengths?.[index] ?? 0) * 1000));
    const current = words.at(-1);
    if (current === undefined || /^\s/u.test(token)) {
      const text = token.trim();
      if (text !== '') words.push({ text, startMs, lastMs: startMs, endMs });
      return;
    }
    words[words.length - 1] = { text: current.text + token.trim(), startMs: current.startMs, lastMs: startMs, endMs };
  });
  return words;
}
