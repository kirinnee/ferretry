/**
 * WHICH DOLLAR SIGNS MAKE A FORMULA (`app/hypermedia/durian-shims/dollars.ts`), over the installed reader itself: the lines are what ferrets write of prices,
 * shells and paths, and each is asked as Durian's core asks it, from left to right, past escapes and code.
 */
import { describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { onlyFormulas } from '../../../../app/hypermedia/durian-shims/dollars.ts';

interface Mark {
  readonly end: number;
  readonly data?: { readonly tex: string; readonly display: boolean };
  readonly problem?: string;
}
interface Inline {
  readonly prepare: (page: unknown) => unknown;
  readonly raw: {
    readonly chars: string;
    readonly match: (
      src: string,
      pos: number,
      max: number,
      state: unknown,
      budget: unknown,
      block: boolean,
    ) => Mark | null;
  };
}
const durian = dirname(
  createRequire(join(import.meta.dir, '../../../../package.json')).resolve('durian-markdown/package.json'),
);
const theirs = ((await import(join(durian, 'src/parts/math/inline.ts'))) as { readonly default: Inline }).default;
const ours = onlyFormulas(theirs);

/** The formulas of `text` as `part` reads them, and what it says is wrong. */
function read(part: Inline, text: string) {
  const state = part.prepare({ limits: { mathChars: 1_500, mathNodes: 20_000, mathFormulas: 150 } });
  const budget = { charge: () => undefined };
  const formulas: string[] = [];
  const problems: string[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '`') at = Math.max(at, text.indexOf('`', at + 1));
    else if (text[at] === '$') {
      const mark = part.raw.match(text, at, text.length, state, budget, false);
      if (mark === null) continue;
      if (mark.data !== undefined) formulas.push(mark.data.tex);
      if (mark.problem !== undefined) problems.push(mark.problem);
      at = mark.end - 1;
    }
  }
  return { formulas, problems };
}

describe('words stay words', () => {
  for (const line of [
    'It costs $5 and $10.',
    'from $5-$10, or 5$-10$ there',
    'It went from $5 to 10$ in a week.',
    'US$5 is not A$b$ here',
    'Set $HOME and $PATH first.',
    'export PATH=$HOME/bin:$PATH',
    'cp "$SRC"/"$NAME" and $A$B',
    'cd $ROOT/$(basename x)',
    ['cd $ROOT/$', '{NAME}'].join(''),
    'kill $$ and echo $$ there',
    'A lone $ and a pair $$ of them.',
    'It is `$x$` in code and \\$y\\$ escaped.',
    'a "$" in front and a "$" behind',
    'a “$” in front and a “$” behind',
    'the sign ($) here and the sign ($) there',
    "between '$', and '$'",
  ])
    it(line, () => expect(read(ours, line)).toEqual({ formulas: [], problems: [] }));

  it('which Durian alone would not do: these are formulas to it', () => {
    for (const line of [
      'export PATH=$HOME/bin:$PATH',
      'kill $$ and echo $$ there',
      'It went from $5 to 10$ in a week.',
      'a "$" in front and a "$" behind',
      'the sign ($) here and the sign ($) there',
    ])
      expect(read(theirs, line).formulas, line).toHaveLength(1);
  });
});

describe('a formula is read', () => {
  for (const [line, ...formulas] of [
    ['The area is $A = \\pi r^2$.', 'A = \\pi r^2'],
    ['so $x$, ($y$) and the $z$-axis', 'x', 'y', 'z'],
    ['"$n$": **$k$** or $5x$', 'n', 'k', '5x'],
    ['at $(a, b)$ or in $[0, 1]$', '(a, b)', '[0, 1]'],
    ['$HOME is set, and $x$ is not a shell word', 'x'],
    ['$$\nE = mc^2\n$$', 'E = mc^2'],
    ['as follows:\n$$\nx^2\n$$\nand so on', 'x^2'],
    ['1. $$a + b$$.', 'a + b'],
    ['> - $$a + b$$', 'a + b'],
  ] as const)
    it(JSON.stringify(line), () => expect(read(ours, line)).toEqual({ formulas: [...formulas], problems: [] }));
});

it('one that cannot be read stays as written, and the check is told why', () => {
  const { formulas, problems } = read(ours, 'So $\\frac{1}{$ there');
  expect(formulas).toEqual([]);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('of the formula');
});

it('more than the page may hold are left as they are, and that is said too', () => {
  const part = {
    raw: {
      chars: '$',
      match: (_src: string, _pos: number, max: number) => ({
        end: max,
        problem: 'more than 150',
        level: 'error' as const,
      }),
    },
  };
  expect(onlyFormulas(part).raw.match('$x$', 0, 3)).toEqual({ end: 3, problem: 'more than 150', level: 'error' });
  const plain: { readonly raw?: typeof part.raw } = {};
  expect(onlyFormulas(plain)).toBe(plain);
});
