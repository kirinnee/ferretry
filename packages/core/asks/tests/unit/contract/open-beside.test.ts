import { expect, test } from 'bun:test';
import { type OpenBeside, openBesideText } from '../../../contract/v2/index.ts';

test('the list an older daemon sends is still read: the count, each line, how many more, and the command', () => {
  const beside: OpenBeside = { count: 3, items: [{ id: 'A8', from: 'amber', title: 'Lamp', words: 'It is dark.' }] };
  const printed = openBesideText('A9', beside);
  expect(printed).toStartWith(
    'Open with the owner from other ferrets of your project (3), the likeliest first:\nA8 «Lamp» (amber): "It is dark."',
  );
  expect(printed).toContain('\nand 2 more\n');
  expect(printed).toContain('fy agenda merge A9 --into <its number> --same --why "<reason>"');
  expect(openBesideText('A9', { ...beside, count: 1, more: true }, true)).toContain('(1 or more)');
});
