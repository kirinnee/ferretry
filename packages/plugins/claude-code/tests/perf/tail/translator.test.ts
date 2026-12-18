import { expect, test } from 'bun:test';
import { bytesOf, line, read } from '../../unit/tail/support.ts';

/**
 * A user message made only of command tags that then ends in a stray character is the person's words, and the
 * translator answers it in time that grows with its length. Anyone (or an agent) can type a kilobyte of it, so a
 * matcher that tries every split of the tag pairs would hold the daemon's thread for minutes.
 */
const pairs = (count: number, body: string, tag = 'command-args'): string => `<${tag}>${body}</${tag}>`.repeat(count);

test('a long run of command-tag pairs that never ends cleanly is answered in under a second, as the person’s words', () => {
  for (const text of [`${pairs(40, '', 'command-name')}X`, `${pairs(2000, 'a'.repeat(50))}X`]) {
    const bytes = bytesOf(line('user', { message: { content: text } }));
    const times: number[] = [];
    for (let round = 0; round < 3; round++) {
      const started = performance.now();
      const out = read(bytes);
      times.push(performance.now() - started);
      expect<unknown>(out.records.map(record => record.text)).toEqual([text]);
    }
    expect<number>(Math.min(...times)).toBeLessThan(1000);
  }
});
