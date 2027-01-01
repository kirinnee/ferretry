import { describe, expect, it } from 'bun:test';
import { formulaEndAt } from '../../src/drawn-parts.ts';

/** WHICH DOLLAR SIGNS MAKE A FORMULA: a price, a shell and a path are words. */
const formulas = (line: string): readonly string[] => {
  const out: string[] = [];
  for (let at = line.indexOf('$'); at >= 0; at = line.indexOf('$', at)) {
    const end = formulaEndAt(line, at);
    if (end !== undefined) out.push(line.slice(at, end));
    at = end ?? at + 1;
  }
  return out;
};

describe('the formulas of a line', () => {
  it('stand between two dollar signs', () => {
    expect(formulas('The area $A = \\pi r^2$, and $x$.')).toEqual(['$A = \\pi r^2$', '$x$']);
    expect(formulas('$a\\$b$')).toEqual(['$a\\$b$']);
  });

  it('are no price, no shell, no path and no sign that is spoken of', () => {
    for (const words of [
      'It costs $5 and $10.',
      'From $5 to 10$ in a week.',
      'Set $HOME and $PATH, or PATH=$HOME/bin:$PATH.',
      'kill $$ and echo $$ there',
      'run $(pwd) and $(ls) there',
      'a "$" and a "$"',
      '$ a $',
      '$never closed',
    ])
      expect(formulas(words), words).toEqual([]);
    expect(formulas('$HOME is set, and $x$')).toEqual(['$x$']);
  });
});
