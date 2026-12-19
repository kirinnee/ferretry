// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (truncate_middle, tool_bash) — MIT, Copyright (c) Microsoft Corporation. Changes: lengths count code points like Python, so a cut falls where upstream's falls.

/** Characters as Python counts them: code points, not UTF-16 units. */
function points(text: string): string[] {
  return Array.from(text);
}

/** A tool result longer than `limit` characters keeps its first half and last half; the middle says how much was cut and where the full text is. */
export function truncateMiddle(text: string, limit: number, fullPath: string | null): string {
  if (limit <= 0) return text;
  const all = points(text);
  if (all.length <= limit) return text;
  const head = Math.floor(limit / 2);
  const tail = limit - head;
  const removed = all.length - head - tail;
  const where = fullPath ? `; full output: ${fullPath}` : '';
  return `${all.slice(0, head).join('')}\n…[${removed} chars truncated${where}]…\n${all.slice(all.length - tail).join('')}`;
}

/** Output files above this are read as the first and last `BIG_OUTPUT_PART` bytes. */
export const BIG_OUTPUT_LIMIT = 4_000_000;
export const BIG_OUTPUT_PART = 2_000_000;

/** The bytes the model's result is built from: the whole file, or its head and tail with a marker between them. */
export function bigOutputMarker(size: number, path: string): string {
  return `\n…[${size - BIG_OUTPUT_LIMIT} bytes omitted here; full output: ${path}]…\n`;
}
