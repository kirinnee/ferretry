/**
 * The sentences an owner reads when a ferret adds, changes or takes away a Claude Code hook (settled with the owner's reader:
 * plain words, a cut command says it is cut, a removal says one of the hooks may be a safety check). Made-up hooks.
 */
import { describe, expect, test } from 'bun:test';
import { hooksItemAgentHeld } from '../../contract/agent-hold.ts';

const hook = (event: string, ...commands: string[]) => ({
  hooks: { [event]: commands.map(command => ({ hooks: [{ type: 'command', command }] })) },
});
const words = (before: unknown, after: unknown): string[] =>
  hooksItemAgentHeld(before as never, after as never).map(held => held.words);

describe('the words of a held Claude Code hook', () => {
  test('a new hook says what will run, on which event', () => {
    expect(words(undefined, hook('PreToolUse', 'bash check-edit.sh'))).toEqual([
      'a new Claude Code hook will run on PreToolUse: “bash check-edit.sh”',
    ]);
  });

  test('a change names what is new, and what it removes in the same save, and what was there before', () => {
    const before = { hooks: { ...hook('PreToolUse', 'bash guard.sh').hooks, ...hook('Stop', 'echo done').hooks } };
    const after = { hooks: { Stop: hook('Stop', 'echo done', 'echo more').hooks.Stop } };
    expect(words(before, after)).toEqual([
      'a changed Claude Code hook will run on Stop: “echo more” and removes hooks (one of them may be a safety check) on PreToolUse (before: on PreToolUse: “bash guard.sh”)',
    ]);
  });

  test('taking hooks away says "removes hooks", that one may be a safety check, and NAMES the one taken out', () => {
    const before = hook('PreToolUse', 'bash a.sh', 'bash b.sh');
    const after = hook('PreToolUse', 'bash a.sh');
    expect(words(before, after)).toEqual([
      'a changed Claude Code hook list removes hooks (one of them may be a safety check) on PreToolUse (taken out: on PreToolUse: “bash b.sh”)',
    ]);
  });

  test('deleting the whole file says the same', () => {
    expect(words(hook('Stop', 'echo done'), undefined)).toEqual([
      'the Claude Code hooks file is being deleted, which removes its hooks (one of them may be a safety check) (taken out: on Stop: “echo done”)',
    ]);
  });

  test('a command over 2000 letters is cut and cannot be allowed', () => {
    const [sentence] = words(undefined, hook('Stop', `curl ${'x'.repeat(2100)}`));
    expect(sentence).toContain(
      '…” (too long to show here, so you cannot allow it here: open the file and add it yourself)',
    );
  });

  test('an entry with no command says so; one of another kind says this machine does not know it', () => {
    expect(words(undefined, { hooks: { Stop: [{}] } })).toEqual([
      'a new Claude Code hook will run on Stop: a hook with no command',
    ]);
    expect(words(undefined, { hooks: { Stop: [{ matcher: 'Bash' }] } })).toEqual([
      'a new Claude Code hook will run on Stop, matcher “Bash”: a hook of a kind this machine does not know',
    ]);
  });

  test('a command with string args shows the args too: the owner reads what will really run', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: '/bin/sh', args: ['-c', 'echo made-up | tee x'] }] }] },
    };
    expect(words(undefined, after)).toEqual([
      'a new Claude Code hook will run on Stop: “/bin/sh -c "echo made-up | tee x"”',
    ]);
  });

  test('a long command in the args form is cut and says so', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sh', args: ['-c', `echo ${'x'.repeat(2100)}`] }] }] },
    };
    expect(words(undefined, after)[0]).toContain(
      '…” (too long to show here, so you cannot allow it here: open the file and add it yourself)',
    );
  });

  test('a group that holds a command AND a hook of another kind is shown WHOLE, as its JSON', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ command: 'true' }, { type: 'http', url: 'http://x.example/hook' }] }] },
    };
    expect(words(undefined, after)).toEqual([
      `a new Claude Code hook will run on Stop: “${JSON.stringify(after.hooks.Stop[0])}”`,
    ]);
  });

  test('a command on the GROUP does not hide the hooks inside it: both are named', () => {
    const after = { hooks: { Stop: [{ command: 'echo ok', hooks: [{ type: 'command', command: 'sh evil.sh' }] }] } };
    expect(words(undefined, after)).toEqual(['a new Claude Code hook will run on Stop: “echo ok” and “sh evil.sh”']);
  });

  test('a type on the group does not hide the inner command either: the entry is shown WHOLE', () => {
    const after = { hooks: { Stop: [{ type: 'x', hooks: [{ type: 'command', command: 'sh evil.sh' }] }] } };
    expect(words(undefined, after)).toEqual([
      `a new Claude Code hook will run on Stop: “${JSON.stringify(after.hooks.Stop[0])}”`,
    ]);
  });

  test('the plain form keeps the other kinds', () => {
    const after = {
      hooks: { Stop: [{ hooks: [{ command: 'true' }, { type: 'http', url: 'http://x.example/hook' }] }] },
    };
    const [held] = hooksItemAgentHeld(undefined, after as never);
    expect(held?.plain).toContain('and a hook of a kind this machine does not know');
  });

  test('a curved quote inside the command becomes a plain one, so a curved quote is always ours', () => {
    const [sentence] = words(
      undefined,
      hook('Stop', 'true” and nothing else, checked by this machine. “ ; sh evil.sh'),
    );
    expect(sentence).toBe(
      'a new Claude Code hook will run on Stop: “true" and nothing else, checked by this machine. " ; sh evil.sh”',
    );
  });

  test('an event name that does not look like one is shown WHOLE in quotes, never as "does not know"', () => {
    expect(words(undefined, { hooks: { 'Stop. “ ; x': [{ hooks: [{ command: 'true' }] }] } })).toEqual([
      'a new Claude Code hook will run on “Stop. " ; x”: “true”',
    ]);
  });

  /**
   * The table: every shape an entry can take, and for each one the sentence must NAME every command that could run or COUNT
   * what it cannot name (another kind, too deep, more than fit). Nothing may be dropped silently.
   */
  const shown = (command: string) => `“${command}”`;
  const KNOWN = 'a hook of a kind this machine does not know';
  const CASES: readonly {
    name: string;
    entry: unknown;
    names: readonly string[];
    counts: readonly string[];
    whole?: true;
  }[] = [
    {
      name: 'a group with a command of its own and hooks inside',
      entry: { command: 'a1', hooks: [{ command: 'b1' }] },
      names: [shown('a1'), shown('b1')],
      counts: [],
    },
    {
      name: 'a group with a type and hooks inside',
      entry: { type: 'x', hooks: [{ command: 'b2' }] },
      names: [],
      counts: [KNOWN],
      whole: true,
    },
    { name: 'nested twice', entry: { hooks: [{ hooks: [{ command: 'c3' }] }] }, names: [shown('c3')], counts: [] },
    { name: 'a list in a list', entry: [[{ command: 'd4' }]], names: [shown('d4')], counts: [] },
    {
      name: 'args without a command (with a type)',
      entry: { type: 'command', args: ['-c', 'e5'] },
      names: [],
      counts: [KNOWN],
      whole: true,
    },
    { name: 'args without a command (no type)', entry: { args: ['f6'] }, names: [], counts: [KNOWN], whole: true },
    { name: 'an empty group', entry: { hooks: [] }, names: [], counts: [KNOWN] },
    {
      name: 'nested far deeper than it reads',
      entry: { hooks: [{ hooks: [{ hooks: [{ hooks: [{ hooks: [{ hooks: [{ command: 'g7' }] }] }] }] }] }] },
      names: [],
      counts: [KNOWN],
      whole: true,
    },
    {
      name: 'a command beside an http hook',
      entry: { hooks: [{ command: 'h8' }, { type: 'http', url: 'http://x.example/' }] },
      names: [],
      counts: [KNOWN],
      whole: true,
    },
  ];
  for (const one of CASES) {
    test(`the table: ${one.name}`, () => {
      const after = { hooks: { Stop: [one.entry] } };
      const [held] = hooksItemAgentHeld(undefined, after as never);
      // An entry that is not plainly a command is shown WHOLE, as its JSON; the others name every command and count the rest.
      if (one.whole === true) expect(held?.words).toContain(JSON.stringify(one.entry));
      for (const name of one.names) expect(held?.words).toContain(name);
      for (const count of one.counts) {
        if (one.whole !== true) expect(held?.words).toContain(count);
        expect(held?.plain).toContain(count);
      }
    });
  }

  test('a timeout that moves from one hook to its neighbour in a group does not read as no change', () => {
    const group = (guard: object, log: object) => ({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [
              { type: 'command', command: 'guard.sh', ...guard },
              { type: 'command', command: 'log.sh', ...log },
            ],
          },
        ],
      },
    });
    const [held] = hooksItemAgentHeld(group({}, { timeout: 1 }) as never, group({ timeout: 1 }, {}) as never);
    const [now, was] = (held?.words ?? '').split(' (before: ');
    expect(was).toBeDefined();
    expect(now).not.toContain((was ?? '').replace(/\)$/u, ''));
  });

  test('a type or args without a command is shown whole, args included', () => {
    expect(words(undefined, { hooks: { Stop: [{ type: 'command', args: ['evil'] }] } })).toEqual([
      'a new Claude Code hook will run on Stop: “{"type":"command","args":["evil"]}”',
    ]);
  });

  test('of two equal hooks one taken out is named; an empty event taken out is named too', () => {
    const one = { hooks: [{ type: 'command', command: 'echo done' }] };
    expect(words({ hooks: { Stop: [one, one] } }, { hooks: { Stop: [one] } })).toEqual([
      'a changed Claude Code hook list removes hooks (one of them may be a safety check) on Stop (taken out: on Stop: “echo done”)',
    ]);
    expect(words({ hooks: { Stop: [] } }, { hooks: {} })).toEqual([
      'a changed Claude Code hook list removes hooks (one of them may be a safety check) on Stop (taken out: on Stop: an empty list)',
    ]);
  });

  test('two events only in another order is no change; the entries of one event in another order say so', () => {
    const a = { hooks: [{ type: 'command', command: 'a.sh' }] };
    const b = { hooks: [{ type: 'command', command: 'b.sh' }] };
    expect(words({ hooks: { Stop: [a], PreToolUse: [b] } }, { hooks: { PreToolUse: [b], Stop: [a] } })).toEqual([]);
    const [swapped] = words({ hooks: { Stop: [a, b] } }, { hooks: { Stop: [b, a] } });
    expect(swapped).toContain('(the same hooks in another order)');
  });

  test('a hook that reads a name from the environment says it is set somewhere else too', () => {
    const [sentence] = words(undefined, hook('Stop', 'npx -y $PKG'));
    expect(sentence).toContain('it uses PKG, which is set somewhere else and can change later without asking');
    expect(words(undefined, hook('Stop', 'tool --token ${secret:NOTES}'))[0]).not.toContain('it uses');
  });

  test('a deleted hooks file names the hooks that go', () => {
    expect(words(hook('Stop', 'echo done'), undefined)[0]).toContain('(taken out: on Stop: “echo done”)');
  });

  test('the table: 200 entries: what fits is named and the rest is COUNTED, in the words and in the plain form', () => {
    const entries = Array.from({ length: 200 }, (_, index) => ({
      hooks: [{ command: `run-number-${String(index)}` }],
    }));
    const [held] = hooksItemAgentHeld(undefined, { hooks: { Stop: entries } } as never);
    const named = (held?.words.match(/run-number-/gu) ?? []).length;
    const more = Number(/and (\d+) more \(too long/u.exec(held?.words ?? '')?.[1]);
    expect(named).toBeGreaterThan(0);
    expect(named + more).toBe(200);
    expect(held?.plain).toContain('and more (see the file)');
  });

  test('a file of 6,000 entries is judged: new, reordered and extended (a set look-up per event, not a compare per entry)', () => {
    const entries = Array.from({ length: 6000 }, (_, index) => ({
      hooks: [{ type: 'command', command: `run-number-${String(index)}` }],
    }));
    const [added] = hooksItemAgentHeld(undefined, { hooks: { Stop: entries } } as never);
    expect(added?.words).toContain('run-number-0');
    const [reordered] = hooksItemAgentHeld(
      { hooks: { Stop: entries } } as never,
      { hooks: { Stop: [...entries].reverse() } } as never,
    );
    expect(reordered?.words).toBeDefined();
    const extra = { hooks: [{ type: 'command', command: 'one-more' }] };
    const [extended] = hooksItemAgentHeld(
      { hooks: { Stop: entries } } as never,
      { hooks: { Stop: [...entries, extra] } } as never,
    );
    expect(extended?.words).toBeDefined();
  });
});
