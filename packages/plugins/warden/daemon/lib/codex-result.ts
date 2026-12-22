/**
 * What a Codex tool result says about itself, for the loop detector. Codex marks no failed command: its shell
 * output is one text, `Chunk ID`, `Wall time`, `Process exited with code N`, `Original token count`, `Output:` and the
 * output. Only that exact shape is read; any other text is "not a failure" and ends a run (a missed word, never a false one).
 */
const SHELL =
  /^(?:Chunk ID: [^\n]*\n)?Wall time: [^\n]*\nProcess exited with code (-?\d+)\n(?:Original token count: [^\n]*\n)?Output:\n/u;

export interface CodexOutcome {
  readonly failed: boolean;
  /** The text equality is judged on: without the chunk id, wall time and token count, which differ per call. */
  readonly body: string;
}

export function codexOutcome(text: string | undefined): CodexOutcome {
  const head = text === undefined ? null : SHELL.exec(text);
  if (text === undefined || head === null) return { failed: false, body: text ?? '' };
  return { failed: Number(head[1]) !== 0, body: `exit ${head[1]}\n${text.slice(head[0].length)}` };
}
