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

describe('`fyd tails allow | deny | allowed`', () => {
  test('are child words answered by the consent commands, not by a hosted Tail host', async () => {
    const spy = spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    try {
      for (const word of ['allow', 'deny', 'allowed']) {
        expect(isChildWord(['bun', 'fyd', 'tails', word])).toBe(true);
        expect(await runChildWord(['bun', 'fyd', 'tails', word, '--bogus'])).toBe(64);
      }
      expect(spy.mock.calls.join('')).toContain('Usage: fyd tails allow');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('`fyd tails link`', () => {
  test('is the Tail host run on its own machine: still a child word, answered by the link command', async () => {
    expect(isChildWord(['bun', 'fyd', 'tails', 'link'])).toBe(true);
    const spy = spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    try {
      expect(await runChildWord(['bun', 'fyd', 'tails', 'link', '--bogus'])).toBe(64);
    } finally {
      spy.mockRestore();
    }
  });
});
