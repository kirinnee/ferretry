import { describe, expect, it } from 'bun:test';
import { highestLine, stopInsideText } from '../support/stop-inside-text.ts';

describe('the watcher of a stop inside a long text', () => {
  it('reads the highest numbered line, plain or JSON-escaped, and never a digit run inside a number', () => {
    expect(highestLine('')).toBe(0);
    expect(highestLine('"text":"1. The sun.\\n2. A bird."')).toBe(2);
    expect(highestLine('7. Late. 12. Later. 3. Early.')).toBe(12);
    expect(highestLine('version 3.5. a lower-case word 41. no capital')).toBe(0);
    expect(highestLine('1000. Too many digits, 999. Fine')).toBe(999);
  });

  it('stops once, at the first poll that sees the minimum', async () => {
    const texts = ['', '1. A.', '1. A. 2. B.', '1. A. 2. B. 3. C.', '1. A. 2. B. 3. C. 4. D.'];
    let poll = 0;
    let stops = 0;
    const result = await stopInsideText({
      read: async () => texts[Math.min(poll++, texts.length - 1)] ?? '',
      stop: () => {
        stops += 1;
      },
      min: 3,
      max: 10,
      everyMs: 1,
    });
    expect(result.kind).toBe('stopped');
    expect(result.kind === 'stopped' ? result.line : -1).toBe(3);
    expect(stops).toBe(1);
  });

  it('says too late and does not stop when the count is already past the maximum', async () => {
    let stops = 0;
    const result = await stopInsideText({
      read: async () => '1. A. 90. Z.',
      stop: () => {
        stops += 1;
      },
      min: 3,
      max: 50,
      everyMs: 1,
    });
    expect(result).toEqual({ kind: 'too-late', line: 90 });
    expect(stops).toBe(0);
  });

  it('gives up with never when the text does not grow in time', async () => {
    let clock = 0;
    const result = await stopInsideText({
      read: async () => '1. A.',
      stop: () => {},
      min: 5,
      max: 50,
      everyMs: 1,
      deadlineMs: 5,
      now: () => (clock += 2),
    });
    expect(result).toEqual({ kind: 'never', line: 1 });
  });
});
