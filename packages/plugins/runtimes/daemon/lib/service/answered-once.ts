/**
 * A judgment that is the same every time it is asked, answered once per distinct input within one pass.
 *
 * The nets read a text one line or one word at a time, and a text of 256 KiB is mostly the same few lines and words
 * over again (a generated file, a flag repeated for each value). Each judge given here is a pure function of the text
 * it is read with (and of the word before it, when a word is judged with its neighbour), so asking it again for what it
 * has already judged costs a lookup, not a second read. The memory is the pass's own: it is dropped with the function
 * this returns, never kept between passes.
 *
 * Pure.
 */
export function answeredOnce<V>(judge: (text: string, before?: string) => V): (text: string, before?: string) => V {
  const answers = new Map<string | undefined, Map<string, V>>();
  return (text, before) => {
    const known = answers.get(before) ?? new Map<string, V>();
    answers.set(before, known);
    const answer = known.has(text) ? (known.get(text) as V) : judge(text, before);
    known.set(text, answer);
    return answer;
  };
}
