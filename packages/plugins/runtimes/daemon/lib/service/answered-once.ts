/** How many questions are asked before {@link answeredOnce} decides whether remembering the answers pays. */
export const PROBE_QUESTIONS = 256;

/** The share of the probe that must be answered from memory for remembering to go on: half. */
const MIN_REPEATED_IN_PROBE = PROBE_QUESTIONS / 2;

/**
 * A judgment that is the same every time it is asked, answered once per distinct input within one pass, for as long as
 * that pays.
 *
 * The nets read a text one line or one word at a time, and a text of 256 KiB can be mostly the same few lines and words
 * over again (a generated file, a flag repeated for each value). Each judge given here is a pure function of the text
 * it is read with (and of the word before it, when a word is judged with its neighbour), so asking it again for what it
 * has already judged costs a lookup, not a second read. But a lookup is not free, and a text whose lines all differ
 * never finds an answer to reuse: the first {@link PROBE_QUESTIONS} questions say which kind of text this is, and when
 * fewer than half was a repeat, the memory is dropped and the judge is asked directly from then on. The memory
 * is the pass's own: it is dropped with the function this returns, never kept between passes.
 *
 * Pure.
 */
export function answeredOnce<V>(judge: (text: string, before?: string) => V): Answers<V> {
  let answers: Map<string | undefined, Map<string, V>> | undefined = new Map();
  let asked = 0;
  let repeated = 0;
  const ask = (text: string, before?: string): V => {
    if (answers === undefined) return judge(text, before);
    const known = answers.get(before) ?? new Map<string, V>();
    answers.set(before, known);
    asked += 1;
    const seen = known.has(text);
    const answer = seen ? (known.get(text) as V) : judge(text, before);
    if (seen) repeated += 1;
    else known.set(text, answer);
    if (asked === PROBE_QUESTIONS && repeated < MIN_REPEATED_IN_PROBE) answers = undefined;
    return answer;
  };
  return Object.defineProperty(ask, 'remembering', { get: () => answers !== undefined }) as Answers<V>;
}

/**
 * What {@link answeredOnce} gives back: the judgment, and whether it still remembers answers. Once it does not (the
 * probe found a text that does not repeat), a caller that asks it for every word of a long text can call the plain
 * judge from there on and pay for no wrapper at all.
 */
export type Answers<V> = ((text: string, before?: string) => V) & { readonly remembering: boolean };
