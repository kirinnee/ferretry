/** The pure part of reading a process's start from `/proc/<pid>/stat`: the 22nd field, counted after the program's name. */

/**
 * The start of a process, in clock ticks since boot, as a decimal string, from the text of its `/proc/<pid>/stat`.
 * The name sits in brackets and may hold spaces and brackets itself, so the fields are counted after the LAST `)`.
 * Undefined when the text is not a stat line (never a guess).
 */
export function startTicksOf(stat: string): string | undefined {
  const close = stat.lastIndexOf(')');
  if (close < 0) return undefined;
  // After the name: state (3rd field), then fields 4..; the start is the 22nd, i.e. the 20th word after the name.
  const fields = stat
    .slice(close + 1)
    .trim()
    .split(/\s+/u);
  const start = fields[19];
  return start !== undefined && /^\d+$/u.test(start) ? start : undefined;
}
