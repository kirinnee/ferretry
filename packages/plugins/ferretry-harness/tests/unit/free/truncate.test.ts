import { describe, expect, test } from 'bun:test';
import { bigOutputMarker, truncateMiddle } from '../../../agent/modes/free/lib/truncate.ts';
import { formatBashResult, withoutCommandEcho } from '../../../agent/modes/free/lib/bash-result.ts';

const PATH = '/h/sessions/a/log/outputs/t001_c1.txt';

/** 50 000 characters, every position distinct enough to show where a cut fell. */
const fixture = Array.from({ length: 50_000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');

describe('truncate_middle matches upstream (agent.py:540-547)', () => {
  test('a result at the limit is returned untouched', () => {
    const text = 'x'.repeat(40_000);
    expect(truncateMiddle(text, 40_000, PATH)).toBe(text);
  });

  test('50 000 characters at the 40 000 limit: head 20 000, marker, tail 20 000', () => {
    const cut = truncateMiddle(fixture, 40_000, PATH);
    expect(cut).toBe(
      `${fixture.slice(0, 20_000)}\n…[10000 chars truncated; full output: ${PATH}]…\n${fixture.slice(-20_000)}`,
    );
    expect(cut.length).toBe(40_000 + `\n…[10000 chars truncated; full output: ${PATH}]…\n`.length);
  });

  test('an odd limit gives the tail the extra character, as limit - limit//2', () => {
    const cut = truncateMiddle('abcdefghij', 5, null);
    expect(cut).toBe('ab\n…[5 chars truncated]…\nhij');
  });

  test('no path: the marker names none', () => {
    expect(truncateMiddle('abcdefghij', 4, null)).toBe('ab\n…[6 chars truncated]…\nij');
  });

  test('a limit of zero or less never cuts', () => {
    expect(truncateMiddle(fixture, 0, PATH)).toBe(fixture);
    expect(truncateMiddle(fixture, -1, PATH)).toBe(fixture);
  });

  test('characters are code points, as in Python: an emoji is one, never half', () => {
    const text = '😀'.repeat(20);
    expect(truncateMiddle(text, 10, null)).toBe(`${'😀'.repeat(5)}\n…[10 chars truncated]…\n${'😀'.repeat(5)}`);
  });
});

describe('the closing line of a bash result (agent.py:1550-1571)', () => {
  const base = { exitCode: 0, killed: false, timeoutS: 120, seconds: 0.04, outputPath: PATH };

  test('output, then [exit N, T s]', () => {
    expect(formatBashResult({ ...base, text: 'hello\n' })).toBe('hello\n[exit 0, 0.0s]');
  });

  test('no output: just the exit line', () => {
    expect(formatBashResult({ ...base, text: '', exitCode: 3, seconds: 1.26 })).toBe('[exit 3, 1.3s]');
    expect(formatBashResult({ ...base, text: '  \n\n' })).toBe('[exit 0, 0.0s]');
  });

  test('a killed command says so instead of an exit code', () => {
    expect(formatBashResult({ ...base, text: 'partial', killed: true, timeoutS: 7 })).toBe(
      'partial\n[killed after 7s timeout]',
    );
  });

  test('trailing newlines of the output collapse to one', () => {
    expect(formatBashResult({ ...base, text: 'a\n\n\n' })).toBe('a\n[exit 0, 0.0s]');
  });

  test('a long output is cut in the middle at 40 000 and still ends with the exit line', () => {
    const result = formatBashResult({ ...base, text: fixture });
    expect(result.startsWith(fixture.slice(0, 20_000))).toBe(true);
    expect(result).toContain(`…[10000 chars truncated; full output: ${PATH}]…`);
    expect(result.endsWith(`${fixture.slice(-20_000)}\n[exit 0, 0.0s]`)).toBe(true);
  });

  test('the command line the output file starts with is not repeated to the model', () => {
    expect(withoutCommandEcho('$ ls\nfile\n', 'ls')).toBe('file\n');
    expect(withoutCommandEcho('file\n', 'ls')).toBe('file\n');
  });

  test('the marker for a file above 4 MB names the omitted bytes and the full file', () => {
    expect(bigOutputMarker(5_000_000, PATH)).toBe(`\n…[1000000 bytes omitted here; full output: ${PATH}]…\n`);
  });
});
