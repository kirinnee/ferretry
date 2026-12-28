/**
 * A SED SCRIPT, read just far enough to say whether it reaches past the text it edits: `e` starts a program and `w` writes a file, as a command
 * of their own or behind a replacement. What is not a sed script by this reading reaches out, so it asks. Pure, one pass.
 */
import { UNKNOWN } from './places.ts';

export function sedReaches(script: string): boolean {
  // A line number only the shell knows (`$n,+3p`) stands where an address does; a script that is nothing else is unknown whole.
  if (script === UNKNOWN) return true;
  let at = 0;
  const lineEnd = (): void => {
    const end = script.indexOf('\n', at);
    at = end === -1 ? script.length : end;
  };
  /** Past the next `mark` that no backslash stands before. */
  const past = (mark: string): boolean => {
    for (; at < script.length; at += 1) {
      if (script[at] === '\\') at += 1;
      else if (script[at] === mark) {
        at += 1;
        return true;
      }
    }
    return false;
  };
  while (at < script.length) {
    const char = script[at] as string;
    at += 1;
    if (char === UNKNOWN || /[\s;{}\d$,~+!IM]/u.test(char)) continue;
    if (char === '#') lineEnd();
    else if (char === '/') {
      if (!past('/')) return true;
    } else if (char === '\\') {
      const mark = script[at] ?? '';
      at += 1;
      if (!past(mark)) return true;
    } else if (char === 's' || char === 'y') {
      const mark = script[at] ?? '';
      at += 1;
      if (mark === '' || !past(mark) || !past(mark)) return true;
      while (char === 's' && /[gpiImMew\d]/u.test(script[at] ?? '')) {
        if (/[ew]/u.test(script[at] as string)) return true;
        at += 1;
      }
    } else if (/[aicrR]/u.test(char)) {
      // The text goes on behind a line that ends in a backslash.
      do {
        at += 1;
        lineEnd();
      } while (script[at - 1] === '\\' && at < script.length);
    } else if (/[btT:]/u.test(char)) while (at < script.length && !/[;\n}]/u.test(script[at] as string)) at += 1;
    else if (!/[dDgGhHxnNpPqQlz=F]/u.test(char)) return true;
  }
  return false;
}
