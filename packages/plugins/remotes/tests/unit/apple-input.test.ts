import { describe, expect, test } from 'bun:test';
import { keyWord, KEYS, swipeWords, textWords, udidOf } from '../../agent/drivers/apple/input.ts';
import { readTree } from '../../agent/drivers/apple/tree.ts';

describe('what may reach xcrun and idb', () => {
  test('a simulator id is a UUID, and nothing else', () => {
    expect(udidOf('11111111-AAAA-bbbb-CCCC-111111111111')).toEqual({
      ok: true,
      value: '11111111-AAAA-bbbb-CCCC-111111111111',
    });
    for (const bad of ['', 'booted', '--all', '-1', '1111-aaaa', '11111111-AAAA-BBBB-CCCC-11111111111; reboot'])
      expect(udidOf(bad).ok).toBe(false);
  });

  test('text goes after `--`, so text that looks like a flag is data', () => {
    expect(textWords('--udid 1; rm -rf /')).toEqual({ ok: true, value: ['--', '--udid 1; rm -rf /'] });
  });

  test.each([
    ['nothing', ''],
    ['a newline', 'a\nb'],
    ['a character outside plain keyboard text', 'café'],
    ['a NUL', 'a\u0000b'],
    ['more than the limit', 'x'.repeat(201)],
  ])('refuses %s with one sentence', (_name, typed) => {
    const result = textWords(typed);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.sentence).not.toContain('\n');
  });

  test('buttons come from a table', () => {
    expect(keyWord('home')).toEqual({ ok: true, value: 'HOME' });
    expect(Object.keys(KEYS)).toEqual(['home', 'lock', 'siri', 'side']);
    expect(keyWord('HOME; reboot').ok).toBe(false);
  });

  test('a swipe is checked whole numbers and a bounded duration', () => {
    expect(swipeWords([1, 2], [3, 4], 0.3)).toEqual({ ok: true, value: ['1', '2', '3', '4', '--duration', '0.3'] });
    expect(swipeWords([1, 2], [3, -4], 0.3).ok).toBe(false);
    expect(swipeWords([1.5, 2], [3, 4], 0.3).ok).toBe(false);
    expect(swipeWords([1, 2], [3, 4], 0).ok).toBe(false);
    expect(swipeWords([1, 2], [3, 4], 60).ok).toBe(false);
    expect(swipeWords([1, 2], [3, 4], Number.NaN).ok).toBe(false);
  });
});

describe("the screen's text tree", () => {
  const dump = JSON.stringify([
    { AXLabel: 'Sign in', type: 'Button', enabled: true, frame: { x: 10.4, y: 20.6, width: 100, height: 44 } },
    { AXLabel: null, AXValue: 'Hello\u0007 world', type: 'StaticText', AXUniqueId: 'greeting' },
    { type: 'Other', frame: { x: 0, y: 0, width: 1, height: 1 } },
    { AXLabel: 'Off', type: 'Button', enabled: false },
  ]);

  test('keeps what says or does something, as plain data', () => {
    expect(readTree(dump)).toEqual({
      ok: true,
      value: [
        { text: '', description: 'Sign in', id: '', kind: 'Button', bounds: '10,21,100,44', clickable: true },
        { text: 'Hello  world', description: '', id: 'greeting', kind: 'StaticText', bounds: '', clickable: false },
        { text: '', description: 'Off', id: '', kind: 'Button', bounds: '', clickable: false },
      ],
    });
  });

  test('caps the node count', () => {
    const many = JSON.stringify(Array.from({ length: 600 }, (_, at) => ({ AXLabel: `n${String(at)}` })));
    const read = readTree(many);
    expect(read.ok && read.value.length).toBe(500);
  });

  test.each([
    ['not JSON', 'Error: boom'],
    ['JSON of another shape', '{"a":1}'],
  ])('%s is one sentence', (_name, text) => {
    const read = readTree(text);
    expect(read.ok).toBe(false);
  });
});
