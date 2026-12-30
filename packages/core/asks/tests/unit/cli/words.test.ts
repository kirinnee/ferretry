import { describe, expect, test } from 'bun:test';
import type { TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import type { AsksController } from '../../../cli/lib/controller.ts';
import { itemVerbs } from '../../../cli/lib/item-verbs.ts';
import type { Flags } from '../../../cli/lib/verb-flags.ts';
import manifest from '../../../manifest.ts';

const AWKWARD = 'it\'s "quoted" `tick` $HOME $(date)\nsecond line, ünïcode';
const HELP = '- reads it from standard input';

/** The item verbs over a shell whose standard input holds `input`; the controller only keeps the flags it was handed. */
const rig = (input: string, tty = false) => {
  const reads: string[] = [];
  const err: string[] = [];
  const seen: { id: string | undefined; flags: Flags }[] = [];
  const io = { out: () => undefined, err: (text: string) => void err.push(text), isTty: tty, stdinIsTty: tty };
  const { item } = itemVerbs(
    {
      client: { call: async () => undefined } as never,
      io: io as unknown as TerminalIo,
      env: { FY_SESSION_ID: 'lead' },
      readText: async (path: string) => {
        reads.push(path);
        return input;
      },
    },
    () =>
      ({
        resolve: async (id: string, flags: Flags) => void seen.push({ id, flags }),
        dismiss: async (id: string, flags: Flags) => void seen.push({ id, flags }),
      }) as unknown as AsksController,
  );
  const done = item('done', async (c, [id], f) => void (await c.resolve(id as string, f)));
  const dismiss = item('dismiss', async (c, [id], f) => void (await c.dismiss(id as string, f)));
  return { done, dismiss, reads, err, seen };
};
/** The flags the controller was handed on its first call. */
const handed = (world: { seen: { flags: Flags }[] }): Record<string, unknown> =>
  (world.seen[0]?.flags ?? {}) as Record<string, unknown>;
const raw = (...words: string[]): VerbInvocation => ({ args: ['A1'], options: {}, raw: ['A1', ...words] });

describe('agenda done and dismiss take the words from standard input when a single "-" stands in their place', () => {
  test('--answer, --other, --clarify, --result, --reason and --note each arrive letter for letter', async () => {
    for (const flag of ['answer', 'other', 'clarify', 'result', 'reason', 'note']) {
      const world = rig(`${AWKWARD}\n`);
      expect(await world.done(raw(`--${flag}`, '-'))).toBe(0);
      expect(handed(world)[flag]).toBe(AWKWARD);
      expect(world.reads).toEqual(['-']);
    }
    const dismissed = rig(`${AWKWARD}\n`);
    expect(await dismissed.dismiss(raw('--note', '-'))).toBe(0);
    expect(handed(dismissed).note).toBe(AWKWARD);
  });

  test('words typed the old way keep working and standard input is not read', async () => {
    const world = rig('unused');
    expect(await world.done(raw('--answer', 'use staging'))).toBe(0);
    expect(handed(world).answer).toBe('use staging');
    expect(world.reads).toEqual([]);
  });

  test('two places that ask, nothing piped in, and a terminal are refused with a sentence and exit 1', async () => {
    const two = rig('words');
    expect(await two.done(raw('--answer', '-', '--note', '-'))).toBe(1);
    expect(two.err.join('')).toContain('--note and --answer both ask for standard input');
    expect(two.seen).toEqual([]);
    const empty = rig('\n');
    expect(await empty.done(raw('--answer', '-'))).toBe(1);
    expect(empty.err.join('')).toContain('standard input is empty');
    const terminal = rig('would hang', true);
    expect(await terminal.done(raw('--answer', '-'))).toBe(1);
    expect(terminal.err.join('')).toContain("fy agenda done A1 --answer - <<'EOF'");
    expect(terminal.reads).toEqual([]);
  });
});

describe('the help of every place that takes such words says so', () => {
  const verbs = manifest.actions.cli;
  const helpOf = (verb: string, flagOrArg: string): string => {
    const base = (line: string): string => line.split(' <')[0] as string;
    const declared = verbs.find(each => base(each.verb) === base(verb));
    const options = (declared?.options ?? []) as readonly { flag: string; help: string }[];
    const args = (declared?.args ?? []) as readonly { name: string; help: string }[];
    return (
      options.find(option => option.flag.split(/[ ,|]+/u).includes(flagOrArg))?.help ??
      args.find(arg => arg.name === flagOrArg)?.help ??
      `no ${flagOrArg} on ${verb}`
    );
  };
  test.each([
    ['agenda done <id>', '--note'],
    ['agenda done <id>', '--reason'],
    ['agenda done <id>', '--result'],
    ['agenda done <id>', '--clarify'],
    ['agenda done <id>', '--answer'],
    ['agenda done <id>', '--other'],
    ['agenda dismiss <id>', '--note'],
    ['agenda rule add <words...>', 'words'],
    ['agenda rule replace <id> <words...>', 'words'],
    ['topic agenda answer <id>', '--reply'],
    ['topic agenda answer <id>', '--text'],
    ['agenda doc answer <id>', '--reply'],
    ['agenda doc answer <id>', '--text'],
  ])('%s %s', (verb, place) => {
    expect(helpOf(verb as string, place as string)).toContain(HELP);
  });
});
