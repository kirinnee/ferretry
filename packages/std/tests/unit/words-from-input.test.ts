import { describe, expect, test } from 'bun:test';
import { wordsFromInput, WordsInputRefusal, wordsTaker } from '../../src/words-from-input.ts';

/** A shell whose standard input holds `text`, and that counts how often it was read. */
const shell = (text: string, tty = false) => {
  const reads: string[] = [];
  return {
    reads,
    io: { isTty: tty, stdinIsTty: tty },
    readText: async (path: string) => {
      reads.push(path);
      return text;
    },
  };
};
const source = (text: string, tty = false) => {
  const reads: number[] = [];
  return {
    reads,
    readStdin: async () => {
      reads.push(1);
      return text;
    },
    stdinIsTty: tty,
  };
};

const AWKWARD = 'it\'s "quoted" `tick` $HOME $(date) \\ and\nsecond line, ünïcode';

describe('words that come in whole', () => {
  test('words typed the old way are as given and standard input is never read', async () => {
    const input = source('unused');
    const read = await wordsFromInput(input, 'fy x -', [
      { name: '--ask', value: 'typed words' },
      { name: '--other', value: undefined },
    ]);
    expect(read).toEqual(['typed words', undefined]);
    expect(input.reads).toEqual([]);
  });

  test('a single "-" is what standard input holds, letter for letter, with only the last line break cut', async () => {
    const input = source(`${AWKWARD}\n`);
    expect(await wordsFromInput(input, 'fy x -', [{ name: '--ask', value: '-' }])).toEqual([AWKWARD]);
    expect(input.reads).toEqual([1]);
    expect(await wordsFromInput(source(`${AWKWARD}\r\n`), 'fy x -', [{ name: '--ask', value: '-' }])).toEqual([
      AWKWARD,
    ]);
    // Two line breaks: one is cut, the other is the words'.
    expect(await wordsFromInput(source('a\n\n'), 'fy x -', [{ name: '--ask', value: '-' }])).toEqual(['a\n']);
    // Nothing else is touched: spaces at the ends stay.
    expect(await wordsFromInput(source('  a  \n'), 'fy x -', [{ name: '--ask', value: '-' }])).toEqual(['  a  ']);
  });

  test('the other places keep what they were given', async () => {
    const read = await wordsFromInput(source('from input\n'), 'fy x -', [
      { name: '--source', value: 'F8' },
      { name: 'the words', value: '-' },
    ]);
    expect(read).toEqual(['F8', 'from input']);
  });

  test('two places that ask for standard input are refused before it is read', async () => {
    const input = source('words');
    const refusal = wordsFromInput(input, 'fy x -', [
      { name: '--ask', value: '-' },
      { name: '--reason', value: '-' },
    ]);
    await expect(refusal).rejects.toBeInstanceOf(WordsInputRefusal);
    await expect(refusal).rejects.toThrow('--ask and --reason both ask for standard input');
    expect(input.reads).toEqual([]);
  });

  test('nothing on standard input is refused with the way to give it', async () => {
    for (const empty of ['', '\n', '  \n']) {
      const refusal = wordsFromInput(source(empty), 'fy task clarify F12 -', [{ name: 'the words', value: '-' }]);
      await expect(refusal).rejects.toThrow('standard input is empty');
      await expect(refusal).rejects.toThrow("fy task clarify F12 - <<'EOF'");
    }
  });

  test('a terminal on standard input is refused, never read, with the here-document shown', async () => {
    const input = source('would hang', true);
    const refusal = wordsFromInput(input, 'fy agenda rule add -', [{ name: 'the words', value: '-' }]);
    await expect(refusal).rejects.toThrow('nothing is piped in here');
    await expect(refusal).rejects.toThrow("fy agenda rule add - <<'EOF'\n<the words>\nEOF");
    expect(input.reads).toEqual([]);
  });
});

describe('the taker a verb uses', () => {
  test('flags: only the named entries that are a single "-" are read, the rest stands', async () => {
    const world = shell('the whole\nsentence `x`\n');
    const taken = await wordsTaker(world).flags(
      { answer: '-', note: 'typed', other: '-x', json: true },
      ['answer', 'note', 'other'],
      'fy agenda done A1',
    );
    expect(taken).toEqual({ answer: 'the whole\nsentence `x`', note: 'typed', other: '-x', json: true });
    expect(world.reads).toEqual(['-']);
  });

  test('flags: two entries that ask are refused, and a place beside them that asks counts too', async () => {
    const world = shell('words');
    await expect(wordsTaker(world).flags({ answer: '-', note: '-' }, ['answer', 'note'], 'fy x')).rejects.toThrow(
      '--answer and --note both ask for standard input',
    );
    await expect(wordsTaker(world).flags({ ask: '-' }, ['ask'], 'fy x', 'the words')).rejects.toThrow(
      '--ask and the words both ask for standard input',
    );
    expect(world.reads).toEqual([]);
  });

  test('flags: nothing asks, nothing is read; a name written in kebab case shows as typed', async () => {
    const world = shell('unused');
    const held = { answer: 'typed' };
    expect(await wordsTaker(world).flags(held, ['answer'], 'fy x')).toBeUndefined();
    expect(world.reads).toEqual([]);
    await expect(wordsTaker(shell('', true)).flags({ askSource: '-' }, ['askSource'], 'fy x')).rejects.toThrow(
      '--ask-source is "-"',
    );
  });

  test('positional: typed words are joined, a single "-" is standard input, "-" among other words is a word', async () => {
    const world = shell('their whole sentence\n');
    const taker = wordsTaker(world);
    expect(await taker.positional(['stop', 'asking'], 'fy x')).toBe('stop asking');
    expect(await taker.positional(['-', 'x'], 'fy x')).toBe('- x');
    expect(world.reads).toEqual([]);
    expect(await taker.positional(['-'], 'fy x')).toBe('their whole sentence');
    expect(world.reads).toEqual(['-']);
  });

  test('a shell that cannot read standard input says so', async () => {
    const taker = wordsTaker({ io: { isTty: false } });
    await expect(taker.positional(['-'], 'fy x')).rejects.toThrow('standard input cannot be read here');
  });
});
