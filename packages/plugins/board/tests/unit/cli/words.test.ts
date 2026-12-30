import { describe, expect, test } from 'bun:test';
import type { TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { CliInputError } from '../../../cli/lib/errors.ts';
import { boardWords } from '../../../cli/lib/words.ts';
import manifest from '../../../manifest.ts';

const AWKWARD = 'it\'s "quoted" `tick` $HOME $(date)\nsecond line, ünïcode';
const HELP = '- reads it from standard input';

const take = (input: string, tty = false) => {
  const reads: string[] = [];
  const io = { isTty: tty, stdinIsTty: tty } as unknown as TerminalIo;
  const taker = boardWords(
    {
      readText: async (path: string) => {
        reads.push(path);
        return input;
      },
    },
    io,
    'fy',
  );
  return { taker, reads };
};
const invocation = (args: string[], options: VerbInvocation['options'] = {}): VerbInvocation => ({ args, options });

describe('Board takes the owner’s words from standard input when a single "-" stands in their place', () => {
  test('clarify: the positional words arrive letter for letter, the id and the options stay', async () => {
    const { taker, reads } = take(`${AWKWARD}\n`);
    const got = await taker(invocation(['F12', '-'], { source: 'F8' }), { verb: 'task clarify', from: 1 });
    expect(got.args).toEqual(['F12', AWKWARD]);
    expect(got.options).toEqual({ source: 'F8' });
    expect(reads).toEqual(['-']);
  });

  test('--ask: the option is replaced under the name it was typed in', async () => {
    const { taker } = take(`${AWKWARD}\n`);
    const got = await taker(invocation([], { new: true, ask: '-' }), { verb: 'task triage', options: ['ask'] });
    expect(got.options).toEqual({ new: true, ask: AWKWARD });
    const kebab = await taker(invocation(['F1'], { 'ask-source': '-' }), { verb: 'task new', options: ['askSource'] });
    expect(kebab.options).toEqual({ 'ask-source': AWKWARD });
  });

  test('words typed the old way keep working and standard input is not read', async () => {
    const { taker, reads } = take('unused');
    const typed = invocation(['F12', 'the', 'words', '-'], { reason: 'because' });
    expect(await taker(typed, { verb: 'task note', from: 1, options: ['reason'] })).toBe(typed);
    expect(reads).toEqual([]);
  });

  test('two places that ask are refused with a sentence, and nothing is read', async () => {
    const { taker, reads } = take('words');
    const both = taker(invocation(['F12', '-'], { reason: '-' }), { verb: 'task note', from: 1, options: ['reason'] });
    await expect(both).rejects.toBeInstanceOf(CliInputError);
    await expect(both).rejects.toThrow('--reason and the words both ask for standard input');
    expect(reads).toEqual([]);
  });

  test('a failure that is not a refusal of the words passes through as it is', async () => {
    const broken = boardWords(
      {
        readText: async () => {
          throw new Error('the pipe broke');
        },
      },
      { isTty: false, stdinIsTty: false } as unknown as TerminalIo,
      'fy',
    );
    await expect(broken(invocation(['F12', '-']), { verb: 'task clarify', from: 1 })).rejects.toThrow('the pipe broke');
  });

  test('task new: a brief or a how-to-test that is "-" beside --ask "-" is refused, naming both, reading nothing', async () => {
    for (const [file, flag] of [
      ['briefFile', '--brief-file'],
      ['howToTestFile', '--how-to-test-file'],
    ] as const) {
      const { taker, reads } = take('words');
      const both = taker(invocation(['F1'], { ask: '-', [file]: '-' }), {
        verb: 'task new',
        options: ['ask'],
        files: ['briefFile', 'howToTestFile'],
      });
      await expect(both).rejects.toThrow(`--ask and ${flag} both ask for standard input`);
      expect(reads).toEqual([]);
    }
    // A brief named by path is no reader of standard input.
    const named = await take('words').taker(invocation(['F1'], { ask: '-', briefFile: 'brief.md' }), {
      verb: 'task new',
      options: ['ask'],
      files: ['briefFile', 'howToTestFile'],
    });
    expect(named.options).toEqual({ ask: 'words', briefFile: 'brief.md' });
  });

  test('a file that is "-" reads standard input too: the words cannot also come from it', async () => {
    const { taker, reads } = take('words');
    const both = taker(invocation([], { ask: '-', file: '-' }), {
      verb: 'task triage',
      options: ['ask'],
      files: ['file'],
    });
    await expect(both).rejects.toThrow('--ask and --file both ask for standard input');
    expect(reads).toEqual([]);
    // The short form of the file option is that file too.
    const short = take('words').taker(invocation([], { words: '-', f: '-' }), {
      verb: 'task supersede',
      options: ['words'],
      files: ['file', 'f'],
    });
    await expect(short).rejects.toThrow('--words and -f both ask for standard input');
    // A file named by path is no reader of standard input.
    const named = await take('words').taker(invocation([], { ask: '-', file: 'a.yaml' }), {
      verb: 'task triage',
      options: ['ask'],
      files: ['file'],
    });
    expect(named.options).toEqual({ ask: 'words', file: 'a.yaml' });
  });

  test('the command a refusal shows keeps every word typed before the "-"', async () => {
    const terminal = take('x', true).taker(invocation(['F12', 'work'], { reason: '-' }), {
      verb: 'task stage',
      options: ['reason'],
    });
    await expect(terminal).rejects.toThrow("fy task stage F12 work --reason - <<'EOF'");
  });

  test('nothing piped in, or a terminal, is refused with the here-document shown', async () => {
    const empty = take('\n').taker(invocation(['F12', '-']), { verb: 'task clarify', from: 1 });
    await expect(empty).rejects.toBeInstanceOf(CliInputError);
    await expect(empty).rejects.toThrow("fy task clarify F12 - <<'EOF'");
    const terminal = take('would hang', true);
    await expect(
      terminal.taker(invocation([], { ask: '-' }), { verb: 'task triage', options: ['ask'] }),
    ).rejects.toThrow('nothing is piped in here');
    expect(terminal.reads).toEqual([]);
  });
});

describe('the help of every place that takes such words says so', () => {
  const verbs = manifest.actions.cli;
  const helpOf = (verb: string, flagOrArg: string): string => {
    const declared = verbs.find(each => each.verb === verb);
    const options = (declared?.options ?? []) as readonly { flag: string; help: string }[];
    const args = (declared?.args ?? []) as readonly { name: string; help: string }[];
    return (
      options.find(option => option.flag.split(/[ ,]+/u).includes(flagOrArg))?.help ??
      args.find(arg => arg.name === flagOrArg)?.help ??
      `no ${flagOrArg} on ${verb}`
    );
  };
  test.each([
    ['task new', '--ask'],
    ['task triage', '--ask'],
    ['task answer', '--text'],
    ['task stage', '--reason'],
    ['task comments', 'words'],
    ['task supersede', '--words'],
    ['task skip', 'why'],
    ['task drop', '--reason'],
    ['task bring-back', '--reason'],
    ['task clarify', 'text'],
    ['task note', 'text'],
  ])('%s %s', (verb, place) => {
    expect(helpOf(verb as string, place as string)).toContain(HELP);
  });
});
