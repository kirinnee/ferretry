/**
 * WHICH REGULAR EXPRESSIONS A RULE MAY CARRY. A pattern that can backtrack without end is refused when the spec is
 * parsed: the engine (JavaScriptCore) stops a runaway match at its own limit and answers `false` without throwing, so
 * a catch block would never see it and a watch for `ERROR` would read "no match" and sleep through the very line it
 * exists to catch.
 *
 * This is a conservative structural check, not a proof: it refuses what is known to blow up and what is too easy to
 * get wrong, and it is allowed to refuse a harmless pattern. {@link matchesWithin} adds the second line of defence at
 * run time.
 *
 * Refused:
 *  - a back-reference (`\1`, `\k<name>`);
 *  - a group repeated more than once (`+`, `*`, `{2,}`, `{1,5}`) whose body itself repeats or chooses between
 *    alternatives (`(a+)+`, `(a*)*`, `(?:a?){40}`, `(a|aa)+`), unless the alternatives are plain words that start with
 *    different characters (`(?:foo|bar)+`), which cannot overlap;
 *  - more than {@link MAX_OPEN_ENDED_REPEATS} open-ended repeat (`.*a.*b`): measured on this engine, `.*a.*b` on 4,000
 *    characters of `a` took 14 s, and even one repeat is quadratic (`.*b` on 64,000 characters: 3.3 s), which is why an
 *    observation keeps only 16 KiB of text.
 */

/** Open-ended repeats (`*`, `+`, `{n,}`) a pattern may hold: each one multiplies the worst-case work. */
export const MAX_OPEN_ENDED_REPEATS = 1;

interface Frame {
  /** The group body split on top-level `|`; the open part is `current`. */
  readonly alternatives: string[];
  current: string;
  /** True once a repeat appeared inside (or in a group inside) this group. */
  repeats: boolean;
}

interface Closed {
  readonly repeats: boolean;
  readonly alternatives: readonly string[];
}

const PLAIN_WORD = /^[A-Za-z0-9 _-]+$/u;

const hasOverlapRisk = (closed: Closed): boolean => {
  if (closed.alternatives.length < 2) return false;
  const firsts = new Set<string>();
  for (const alternative of closed.alternatives) {
    if (!PLAIN_WORD.test(alternative)) return true;
    const first = alternative[0] ?? '';
    if (firsts.has(first)) return true;
    firsts.add(first);
  }
  return false;
};

/** The size of a repeat written at `index` (`*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`), or `undefined` when none starts there. */
const readRepeat = (pattern: string, index: number): { max: number; length: number } | undefined => {
  const c = pattern[index];
  if (c === '*' || c === '+') return { max: Number.POSITIVE_INFINITY, length: 1 };
  if (c === '?') return { max: 1, length: 1 };
  if (c !== '{') return undefined;
  const close = pattern.indexOf('}', index);
  if (close < 0) return undefined;
  const body = pattern.slice(index + 1, close);
  const m = /^(\d+)(?:(,)(\d*))?$/u.exec(body);
  if (m === null) return undefined;
  const max = m[2] === undefined ? Number(m[1]) : m[3] === '' ? Number.POSITIVE_INFINITY : Number(m[3]);
  return { max, length: close - index + 1 };
};

/** Why `pattern` is refused, in a sentence, or `undefined` when it may be used. Assumes the pattern is valid. */
export const unsafeRegexReason = (pattern: string): string | undefined => {
  const stack: Frame[] = [{ alternatives: [], current: '', repeats: false }];
  const top = (): Frame => stack[stack.length - 1] as Frame;
  let openEnded = 0;
  let last: Closed | 'atom' | undefined;

  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === '\\') {
      const next = pattern[i + 1] ?? '';
      if (/[1-9k]/u.test(next)) return 'a back-reference can backtrack without end';
      top().current += c + next;
      i += 1;
      last = 'atom';
    } else if (c === '[') {
      let j = i + 1;
      while (j < pattern.length && pattern[j] !== ']') j += pattern[j] === '\\' ? 2 : 1;
      top().current += pattern.slice(i, j + 1);
      i = j;
      last = 'atom';
    } else if (c === '(') {
      stack.push({ alternatives: [], current: '', repeats: false });
      // Skip the group marker (`?:`, `?=`, `?!`, `?<name>`, `?<=`, `?<!`) so `?` is not read as a repeat.
      const marker = /^\?(?:<[=!]|<[A-Za-z_][A-Za-z0-9_]*>|[:=!])/u.exec(pattern.slice(i + 1));
      if (marker) i += marker[0].length;
      last = undefined;
    } else if (c === '|') {
      top().alternatives.push(top().current);
      top().current = '';
      last = undefined;
    } else if (c === ')' && stack.length > 1) {
      const frame = stack.pop() as Frame;
      frame.alternatives.push(frame.current);
      top().current += '()';
      top().repeats ||= frame.repeats;
      last = { repeats: frame.repeats, alternatives: frame.alternatives };
    } else {
      const repeat = readRepeat(pattern, i);
      if (repeat === undefined) {
        top().current += c;
        last = 'atom';
        continue;
      }
      if (repeat.max === Number.POSITIVE_INFINITY) openEnded += 1;
      if (last !== undefined && last !== 'atom' && repeat.max > 1 && (last.repeats || hasOverlapRisk(last))) {
        return 'a repeated group that repeats or chooses inside itself can backtrack without end';
      }
      top().repeats = true;
      top().current += '+';
      i += repeat.length - 1;
      // A lazy marker belongs to the repeat just read.
      if (pattern[i + 1] === '?') i += 1;
      last = 'atom';
    }
  }
  if (openEnded > MAX_OPEN_ENDED_REPEATS) {
    return `more than ${MAX_OPEN_ENDED_REPEATS} open-ended repeats make a match slow on long text`;
  }
  return undefined;
};

/** The longest a single match may take before a `false` answer stops being believed. */
export const MATCH_BUDGET_MS = 250;

/**
 * Runs the pattern. `undefined` means "could not tell": the pattern failed to build, or it answered `false` only after
 * a long time (the engine's way of giving up). A `true` answer is always real, however long it took.
 */
export const matchesWithin = (
  pattern: string,
  text: string,
  budgetMs: number = MATCH_BUDGET_MS,
): boolean | undefined => {
  try {
    const started = performance.now();
    const found = new RegExp(pattern, 'u').test(text);
    if (found) return true;
    return performance.now() - started > budgetMs ? undefined : false;
  } catch {
    return undefined;
  }
};
