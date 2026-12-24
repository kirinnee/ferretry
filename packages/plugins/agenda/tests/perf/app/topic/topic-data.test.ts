/**
 * THE DATA PAGE'S READ STAYS CHEAP (topic pages, read 1 must-fix 7): the views block is read on the main thread of a phone, so a line
 * under the 100 KB bound must never cost more than a blink. The correctness half is `tests/unit/app/topic/topic-data.test.ts`.
 * The numbers are this rig's (one process, a server): the bound is generous on purpose, the failure it catches is a pattern that grows with the
 * square of the line (3.4 s for 99,000 spaces before the fix).
 */

import { describe, expect, it } from 'bun:test';
import { parseDataPage } from '../../../../app/lib/topic-data.ts';

const SPEED = '| Build | Go |\n| --- | --: |\n| a | 1 |\n';
const page = (block: string): string => `${SPEED}\n\`\`\`views\n${block}\n\`\`\`\n`;
const time = (body: string): number => {
  const from = performance.now();
  parseDataPage(body);
  return performance.now() - from;
};

describe('reading a data page', () => {
  it('reads a views line of 99,000 spaces (a title, a comment, a bare dash with a line separator) in no time', () => {
    expect(time(page(`- id: a\n  as: table\n  title: x${' '.repeat(99_000)}y`))).toBeLessThan(250);
    expect(time(page(`- id: a\n  as: table\n  title: x${' '.repeat(99_000)}#`))).toBeLessThan(250);
    expect(time(page(`-${' '.repeat(40_000)}\u2028${' '.repeat(40_000)}`))).toBeLessThan(250);
  });

  it('reads a table of 500 rows and 20 columns well inside a blink', () => {
    const names = Array.from({ length: 20 }, (_, at) => `c${String(at)}`);
    const row = names.map((_, at) => String(at)).join(' | ');
    const body = `| ${names.join(' | ')} |\n| ${names.map(() => '---').join(' | ')} |\n${Array.from({ length: 500 }, () => `| ${row} |`).join('\n')}\n`;
    expect(time(body)).toBeLessThan(250);
  });
});
