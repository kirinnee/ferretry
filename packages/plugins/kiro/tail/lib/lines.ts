/** One whole line of a session file and the byte offset (inside the bytes given) at which it begins. */
interface SessionLine {
  readonly text: string;
  readonly offset: number;
}

export interface SplitLines {
  readonly lines: readonly SessionLine[];
  /** Bytes up to and including the last newline. A partial last line is never counted: the next call reads it again. */
  readonly consumed: number;
}

/** Splits bytes into whole lines. Blank lines are dropped. Pure. */
export function splitLines(bytes: Uint8Array): SplitLines {
  const decoder = new TextDecoder();
  const lines: SessionLine[] = [];
  let begin = 0;
  for (let newline = bytes.indexOf(0x0a, begin); newline >= 0; newline = bytes.indexOf(0x0a, begin)) {
    const text = decoder.decode(bytes.subarray(begin, newline));
    if (text.trim() !== '') lines.push({ text, offset: begin });
    begin = newline + 1;
  }
  return { lines, consumed: begin };
}
