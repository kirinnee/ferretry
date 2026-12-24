import { expect, test } from 'bun:test';
import { saysRepeats } from '../../../contract/index.ts';

test('a plan repeats when it has the heading, readable or not, and not when it only says the word', () => {
  expect(saysRepeats('## Goal\nx\n\n## Repeats\n- When: every night\n')).toBe(true);
  expect(saysRepeats('## Goal\nx\n\n## Repeats\nnow and then\n')).toBe(true);
  expect(saysRepeats('## Goal\nThis repeats every night.\n')).toBe(false);
  expect(saysRepeats('## Goal\nx\n\n### Repeats\ny\n')).toBe(false);
});
