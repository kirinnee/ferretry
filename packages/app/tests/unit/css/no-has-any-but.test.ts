/**
 * NO `:has()` ON A PARENT WHOSE RULE ENDS IN "ANY ELEMENT BUT" (the long chat, 2026-12-26: Durian's rules on Friday, then the deck's and
 * Ferretry's quiet line on Saturday). A rule such as `.page:has(> .deck) > :not(.deck)` gives the browser nothing to look for at its end: every
 * row put in or taken out of the chat makes it style the WHOLE chat again (327,864 elements for one scroll where it was 83,380).
 *
 * This reads every style sheet of the repository and is red for such a selector: one whose last step names no tag, class, id or attribute (only `*`
 * and pseudo-classes such as `:not(...)`) and which has a `:has(` in a step before it. The cure is to name the parent: the component sets a class or
 * a data attribute on it when the thing is there, and the rule hangs on that, or the rule says what it means ("> *" first, then the one child by
 * its class). `:has()` on a named element (`label:has(:checked)`) is not this fault, and a `:has()` on the element that is itself painted
 * (`> :not(.a):has(~ .b)`) is the wider kind, looked at in the next round.
 *
 * Beside it: NO `:has()` INSIDE A `:has()`. CSS does not allow it, and a browser then drops the WHOLE rule without a word, while a row that reads the file
 * stays green. The cure: a second `:has()` beside the first, `.a:has(+ .b):not(:has(+ .b button))`.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(import.meta.dir, '../../../../..');

/** The text without comments (the lines stay where they were) and without quoted strings. */
const plain = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//gu, comment => comment.replace(/[^\n]/gu, ' ')).replace(/"[^"\n]*"|'[^'\n]*'/gu, '""');

/** The text split at commas that stand outside brackets. */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = '';
  for (const char of text) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(part);
      part = '';
    } else part += char;
  }
  return [...parts, part];
}

/** The steps of a selector: what stands between combinators outside brackets. */
function steps(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let step = '';
  for (const char of selector) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (depth === 0 && /[\s>+~]/u.test(char)) {
      if (step !== '') out.push(step);
      step = '';
    } else step += char;
  }
  return step === '' ? out : [...out, step];
}

/** A step without its bracketed arguments: `:not(.a:is(b))[c]` is `:not()[]`. */
function withoutArguments(step: string): string {
  let depth = 0;
  let bare = '';
  for (const char of step) {
    if (char === ')' || char === ']') depth -= 1;
    if (depth === 0) bare += char;
    if (char === '(' || char === '[') depth += 1;
  }
  return bare;
}

/** The arguments of every `:is(` / `:where(` of a step, each as its list of parts (`:is(.a, .b)` has the parts `.a` and `.b`). */
function listsOf(step: string): string[][] {
  const lists: string[][] = [];
  for (const start of step.matchAll(/:(?:is|where)\(/gu)) {
    let depth = 1;
    let at = (start.index ?? 0) + start[0].length;
    const from = at;
    for (; at < step.length && depth > 0; at += 1) {
      if (step[at] === '(' || step[at] === '[') depth += 1;
      if (step[at] === ')' || step[at] === ']') depth -= 1;
    }
    lists.push(splitTop(step.slice(from, at - 1)).map(part => part.trim()));
  }
  return lists;
}

/**
 * Whether a step names nothing of its own: no tag, class, id or attribute, only `*` and pseudo-classes. A `:is(…)` or `:where(…)` names something
 * when EVERY part of its list ends in a step that names something (`:is([data-a], .b)` does; `:is(:not(.c))` does not). `:not(…)` names nothing.
 */
function nameless(step: string): boolean {
  if (withoutArguments(step).replace(/\*|:{1,2}[\w-]+(?:\(\))?/gu, '') !== '') return false;
  return !listsOf(step).some(parts =>
    parts.every(part => {
      const last = steps(part).at(-1);
      return last !== undefined && !nameless(last);
    }),
  );
}

/** Whether a selector ends in "any element but …" (or `*`) after a step that carries a `:has(`. */
export const hasThenAnyBut = (selector: string): boolean => {
  const all = steps(selector);
  const last = all.at(-1);
  return last !== undefined && nameless(last) && all.slice(0, -1).some(step => step.includes(':has('));
};

/** Every such selector of a sheet with the line it starts on, white space made one way. */
export const findHasThenAnyBut = (css: string): Array<{ readonly line: number; readonly selector: string }> => {
  const text = plain(css);
  const found: Array<{ line: number; selector: string }> = [];
  for (const match of text.matchAll(/([^{};]+)\{/gu)) {
    const prelude = match[1] ?? '';
    if (prelude.trim().startsWith('@')) continue;
    const start = (match.index ?? 0) + prelude.length - prelude.trimStart().length;
    const line = text.slice(0, start).split('\n').length;
    for (const part of splitTop(prelude)) {
      const selector = part.trim();
      if (hasThenAnyBut(selector))
        found.push({ line, selector: selector.replace(/\s*([>+~])\s*/gu, '$1').replace(/\s+/gu, ' ') });
    }
  }
  return found;
};

/** The lines of a sheet on which a `:has(` stands within the brackets of another. */
export const findHasInHas = (css: string): number[] => {
  const text = plain(css);
  return [...text.matchAll(/:has\(/gu)].flatMap(({ index = 0 }) => {
    const from = index + ':has('.length;
    let depth = 1;
    let at = from;
    for (; at < text.length && depth > 0; at += 1) {
      if (text[at] === '(') depth += 1;
      if (text[at] === ')') depth -= 1;
    }
    return text.slice(from, at).includes(':has(') ? [text.slice(0, index).split('\n').length] : [];
  });
};

const sheets = (): string[] =>
  [...new Bun.Glob('packages/**/*.css').scanSync({ cwd: repoRoot })].filter(
    path => !/(?:^|\/)(?:node_modules|dist|\.direnv)\//u.test(path),
  );

describe('a :has() on a parent, and a rule that ends in "any element but"', () => {
  it('sees the two rules of the long chat (over several lines, in a list) and a :is() of nothing but "not", and not a :is() that names its parts', () => {
    const css = [
      '.fy-places.fy-page-fill:has(> .fy-deck) > :not(.fy-deck),',
      '.fy-deck > :not(.fy-deck__stage) { margin: 0; }',
      '.fy-system-text:has(> .fy-system-details)',
      '  > :not(.fy-system-line) { flex: none; }',
      '.fy-transcript-content > :not(.fy-transcript-history):has(~ .fy-transcript-staged) { display: none; }',
      ':has(> .fy-voice-chips .fy-voice-chip) .fy-speaker__over { color: red; }',
      'label:has(:checked):where(:not([data-swatch] *)) { color: blue; }',
      '.fy-system-text[data-system-more] > * { flex: none; }',
      '.fy-composer:has(.fy-voice-talk-group) :is([data-composer-interrupt], .fy-composer-slot) { display: none; }',
      '.fy-a:has(.fy-b) > :is(:not(.fy-c)) { display: none; }',
      '.fy-places.fy-page-fill[data-asks-page] > :not(.fy-deck) { flex: none; }',
      '/* .a:has(.b) > :not(.c) { } */',
    ].join('\n');
    expect(findHasThenAnyBut(css)).toEqual([
      { line: 1, selector: '.fy-places.fy-page-fill:has(>.fy-deck)>:not(.fy-deck)' },
      { line: 3, selector: '.fy-system-text:has(>.fy-system-details)>:not(.fy-system-line)' },
      { line: 10, selector: '.fy-a:has(.fy-b)>:is(:not(.fy-c))' },
    ]);
  });

  it('is found nowhere in our style sheets', () => {
    const files = sheets();
    expect(files.length).toBeGreaterThan(100);
    const bad: string[] = [];
    for (const file of files)
      for (const { line, selector } of findHasThenAnyBut(readFileSync(resolve(repoRoot, file), 'utf8')))
        bad.push(
          `${file}:${line}  ${selector}\n    A rule that ends in "any element but" under a :has() makes the browser style the whole chat again for every row that comes or goes. Let the component set a class or a data attribute on the parent and hang the rule on that, or say "> *" first and the one child by its class.`,
        );
    expect(bad.join('\n')).toBe('');
  });
});

describe('a :has() inside a :has()', () => {
  it('is seen over several lines and within a :not(), and two beside each other are none', () => {
    const css = [
      ".a:has(+ [data-b='c']:not(:has(button))) > p { top: 0; }",
      '.a:has(+ .b):not(:has(+ .b button)) > p { top: 0; }',
      '.d:has(',
      '  > .e:has(.f)',
      ') { top: 0; }',
      '/* .a:has(.b:has(.c)) { } */',
    ].join('\n');
    expect(findHasInHas(css)).toEqual([1, 3]);
  });

  it('is found nowhere in our style sheets', () => {
    const bad = sheets().flatMap(file =>
      findHasInHas(readFileSync(resolve(repoRoot, file), 'utf8')).map(
        line => `${file}:${line}  A browser drops this whole rule: write a second :has() beside the first.`,
      ),
    );
    expect(bad.join('\n')).toBe('');
  });
});
