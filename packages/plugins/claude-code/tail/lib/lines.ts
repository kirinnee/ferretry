/** One whole line of a transcript and the byte offset (inside the bytes given) at which it begins. */
interface TranscriptLine {
  readonly text: string;
  readonly offset: number;
  /** The line's own bytes, its newline not counted. */
  readonly length: number;
}

export interface SplitLines {
  readonly lines: readonly TranscriptLine[];
  /** Bytes up to and including the last newline. A partial last line is never counted: the next call reads it again. */
  readonly consumed: number;
}

/** Splits bytes into whole lines. Blank lines are dropped. Pure. */
export function splitLines(bytes: Uint8Array): SplitLines {
  const decoder = new TextDecoder();
  const lines: TranscriptLine[] = [];
  let begin = 0;
  for (let newline = bytes.indexOf(0x0a, begin); newline >= 0; newline = bytes.indexOf(0x0a, begin)) {
    const text = decoder.decode(bytes.subarray(begin, newline));
    if (text.trim() !== '') lines.push({ text, offset: begin, length: newline - begin });
    begin = newline + 1;
  }
  return { lines, consumed: begin };
}
