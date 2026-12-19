import { describe, expect, spyOn, test } from 'bun:test';
import { isChildWord, runChildWord } from '../../../host/hosted/entry.ts';

describe('`fyd` words that make it a program the daemon runs', () => {
  test('a plugin child, `tails` and `work` are child words; any other word is not, so `fyd` goes on to be a daemon', () => {
    for (const word of ['--plugin-child', 'tails', 'work']) expect(isChildWord(['bun', 'fyd', word])).toBe(true);
    for (const argv of [
      ['bun', 'fyd'],
      ['bun', 'fyd', '--version'],
      ['bun', 'fyd', 'tail'],
    ])
      expect(isChildWord(argv)).toBe(false);
  });

  test('`--plugin-child` is answered by the plugin-child runner, which refuses a missing program with usage', async () => {
    const spy = spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    try {
      expect(await runChildWord(['bun', 'fyd', '--plugin-child'])).toBe(64);
    } finally {
      spy.mockRestore();
    }
  });
});
