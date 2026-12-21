import { describe, expect, test } from 'bun:test';
import { eachLine } from '../../tail/lib/lines.ts';

async function* chunks(...parts: Array<Uint8Array | string>): AsyncGenerator<Uint8Array | string> {
  for (const part of parts) yield part;
}

describe('reading a wrapper’s output by line', () => {
  test('a character cut between two chunks is whole in its line', async () => {
    const bytes = new TextEncoder().encode('{"x":"€"}\nnext\n');
    const cut = bytes.indexOf(0xe2) + 1;
    const lines: string[] = [];
    await eachLine(chunks(bytes.slice(0, cut), bytes.slice(cut, cut + 1), bytes.slice(cut + 1)), line =>
      lines.push(line),
    );
    expect(lines).toEqual(['{"x":"€"}', 'next']);
  });

  test('a line split across chunks is joined, text chunks are taken as they are, and an unfinished last line is not a line', async () => {
    const lines: string[] = [];
    await eachLine(chunks('one\ntw', new TextEncoder().encode('o\nthr'), 'ee'), line => lines.push(line));
    expect(lines).toEqual(['one', 'two']);
  });
});
