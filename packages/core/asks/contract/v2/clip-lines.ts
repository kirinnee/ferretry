import { clipAtWord } from '../snapshot/agenda-task.ts';

/**
 * A text of several lines that fits `limit`, never cut inside a word and never in the middle of a line: whole lines stay,
 * the lines that do not fit are replaced by one `…` line. A text whose FIRST line alone is too long is cut at a word
 * (`clipAtWord`, which also ends in `…`). A text that fits is returned as it is, trimmed. The words of a notice's `context` use it:
 * a command or a point of a list is complete or it is not there, and the `…` line says that more follows.
 */
export function clipLines(text: string, limit: number): string {
  const lines = text.split(/\r?\n/u).map(line => line.trimEnd());
  const whole = lines.join('\n').trim();
  if (whole.length <= limit) return whole;
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const next = used + (kept.length === 0 ? 0 : 1) + line.length;
    // Room for the `\n…` that ends a list that was cut.
    if (next > limit - 2) break;
    kept.push(line);
    used = next;
  }
  if (kept.length === 0 || kept.join('').trim() === '') return clipAtWord(whole, limit);
  return `${kept.join('\n').trimEnd()}\n…`;
}
