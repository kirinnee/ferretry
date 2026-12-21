import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const here = (path: string): string => new URL(`../../${path}`, import.meta.url).pathname;

test('daemon/index.ts stays within the line cap its composition.tsv declares: the merge wiring lives in its own file', () => {
  const declared = readFileSync(here('composition.tsv'), 'utf8')
    .split('\n')
    .map(line => line.split('\t'))
    .find(cells => cells[0] === 'oversize' && cells[1] === 'daemon/index.ts');
  const cap = Number(declared?.[2]);
  expect(Number.isInteger(cap)).toBe(true);
  expect(readFileSync(here('daemon/index.ts'), 'utf8').split('\n').length - 1).toBeLessThanOrEqual(cap);
  expect(readFileSync(here('daemon/index.ts'), 'utf8')).not.toContain('new MergeConsent(');
});
