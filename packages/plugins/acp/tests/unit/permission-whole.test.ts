/**
 * An ACP card shows the WHOLE request or it has no allow row: an agent has no terminal, so what cannot be shown whole is only denied,
 * with a sentence that says why. Made-up values only.
 */
import { describe, expect, test } from 'bun:test';
import { PermissionRequestSchema } from '@ferretry/plugin-claude-code/contract';
import type { PermissionParams } from '../../contract/index.ts';
import { choiceOf, holdRequest, outcomeOf } from '../../daemon/lib/permission.ts';
import { observationOf } from '../../daemon/lib/session.ts';

const ID = '0123456789abcdef';
const asked = (
  toolCall: Record<string, unknown>,
  names: readonly [string, string] = ['Allow once', 'Reject once'],
): PermissionParams =>
  ({
    sessionId: 's',
    toolCall: { toolCallId: 't', title: 'Run it', kind: 'execute', ...toolCall },
    options: [
      { optionId: 'yes', name: names[0], kind: 'allow_once' },
      { optionId: 'no', name: names[1], kind: 'reject_once' },
    ],
  }) as PermissionParams;
const held = (
  toolCall: Record<string, unknown>,
  mask: (text: string) => string = text => text,
  names?: [string, string],
) => holdRequest(7, ID, asked(toolCall, names), 'fake-acp', mask, 'tool-key');
const view = (request: ReturnType<typeof held>) =>
  request.view as Record<string, unknown> & { options: { kind: string; label: string }[] };
const allowRows = (request: ReturnType<typeof held>) => view(request).options.filter(option => option.kind === 'allow');
const NO_TERMINAL = /terminal/iu;

describe('a command: the whole input in `what`, or no allow', () => {
  test('500 characters are shown whole, exactly, and Allow stays; the wire reads it', () => {
    const command = `echo ${'a'.repeat(495)}`;
    const request = held({ rawInput: command });
    expect(view(request).what).toBe(command);
    expect(allowRows(request)).toHaveLength(1);
    expect(request.denyOnly).toBe(false);
    expect(PermissionRequestSchema.safeParse(request.view).success).toBe(true);
  });

  test('501 characters are never cut with Allow: no allow row, an allow sent by hand is refused, the agent can only be refused', () => {
    const request = held({ rawInput: `echo ${'a'.repeat(496)}` });
    expect(request.denyOnly).toBe(true);
    expect(allowRows(request)).toEqual([]);
    expect(view(request).action).toBe('other');
    expect(PermissionRequestSchema.safeParse(request.view).success).toBe(true);
    for (let number = 1; number <= 9; number += 1) {
      const chosen = choiceOf(request, { kind: 'choice', number });
      if (chosen === 'invalid_choice') continue;
      expect(chosen.mapped).toBe('deny');
      expect(JSON.stringify(outcomeOf(chosen))).not.toContain('yes');
    }
  });

  test('a mask that hides a part (a secret) is no cut: what is left fits, so Allow stays', () => {
    const secret = `sk-${'z'.repeat(700)}`;
    const request = held({ rawInput: `curl -H "key: ${secret}" https://example.test` }, text =>
      text.replaceAll(secret, '‹secret›'),
    );
    expect(view(request).what).toBe('curl -H "key: ‹secret›" https://example.test');
    expect(allowRows(request)).toHaveLength(1);
  });
});

describe('a title over 120 characters: only a run whose title is its very command keeps its Allow', () => {
  const line = (length: number): string => `echo ${'a'.repeat(length - 5)}`;
  const cut = (request: ReturnType<typeof held>): boolean => JSON.stringify(request.view).includes('…');

  test('the title is the command, letter for letter: Allow while the body shows the whole input, and no cut text on the card', () => {
    // The input's JSON takes 14 of the body's 500 characters.
    for (const length of [121, 300, 486]) {
      const command = line(length);
      const request = held({ title: command, rawInput: { command } });
      expect(allowRows(request)).toHaveLength(1);
      expect(view(request)).toMatchObject({
        action: 'run',
        tool: 'command',
        question: 'Allow this command?',
        what: JSON.stringify({ command }),
      });
      expect(cut(request)).toBe(false);
      expect(PermissionRequestSchema.safeParse(request.view).success).toBe(true);
    }
    const request = held({ title: line(487), rawInput: { command: line(487) } });
    expect(allowRows(request)).toEqual([]);
    expect(choiceOf(request, { kind: 'choice', number: 1 })).toMatchObject({ mapped: 'deny' });
  });

  test('an input that is the text itself, and one with quotes and line breaks', () => {
    expect(view(held({ title: line(500), rawInput: line(500) })).what).toBe(line(500));
    expect(allowRows(held({ title: line(500), rawInput: line(500) }))).toHaveLength(1);
    expect(allowRows(held({ title: line(501), rawInput: line(501) }))).toEqual([]);
    const command = `printf '%s\\n' "one \\"two\\" three" > a.txt\n${line(150)}\n`;
    const request = held({ title: command, rawInput: { command } });
    expect(allowRows(request)).toHaveLength(1);
    expect(view(request).what).toBe(JSON.stringify({ command }));
  });

  test('120 characters are as before: the title is on the card', () => {
    const command = line(120);
    expect(view(held({ title: command, rawInput: { command } }))).toMatchObject({
      tool: command,
      question: `Allow ${command}?`,
    });
  });

  test('what else the input carries stands in the body too, and counts', () => {
    const command = line(200);
    const beside = { command, cwd: '/work/other', host: 'other.test' };
    const request = held({ title: command, rawInput: beside });
    expect(allowRows(request)).toHaveLength(1);
    expect(view(request).what).toBe(JSON.stringify(beside));
    expect(allowRows(held({ title: command, rawInput: { ...beside, env: 'e'.repeat(300) } }))).toEqual([]);
  });

  test('anything but the very same text is only denied', () => {
    const command = line(200);
    const other: readonly Record<string, unknown>[] = [
      { title: `${command.slice(0, -1)}b`, rawInput: { command } },
      { title: `${command} `, rawInput: { command } },
      { title: `${command}; rm b`, rawInput: { command } },
      { title: command.slice(0, 150), rawInput: { command } },
      { title: command, rawInput: { cmd: command } },
      { title: command, rawInput: { command: [command] } },
      { title: command, rawInput: null },
      { title: command },
      // A tool use names its tool in the title: a cut name is not the input's text, whatever the input says.
      { title: command, rawInput: { command }, kind: 'other' },
      { title: command, rawInput: { command }, kind: 'fetch' },
      { title: command, rawInput: { command }, kind: 'read' },
    ];
    for (const toolCall of other) {
      const request = held(toolCall);
      expect([toolCall, allowRows(request)]).toEqual([toolCall, []]);
      for (let number = 1; number <= 9; number += 1) {
        const chosen = choiceOf(request, { kind: 'choice', number });
        if (chosen !== 'invalid_choice') expect(chosen.mapped).toBe('deny');
      }
    }
  });

  test('a title of any length is a card, only denied, whatever its input says', () => {
    const command = line(5_000);
    for (const toolCall of [
      { title: command, rawInput: { command } },
      { title: command, rawInput: 'ls' },
      { title: `ls${' '.repeat(3_000)}; rm b`, rawInput: 'ls' },
    ]) {
      const request = held(toolCall);
      expect(request.denyOnly).toBe(true);
      expect(allowRows(request)).toEqual([]);
      expect(PermissionRequestSchema.safeParse(request.view).success).toBe(true);
    }
  });

  test('a hidden character is only denied; a masked secret keeps Allow and stands nowhere on the card', () => {
    const hidden = `${line(150)} \u202Eevil`;
    expect(allowRows(held({ title: hidden, rawInput: { command: hidden } }))).toEqual([]);
    const secret = `sk-${'z'.repeat(60)}`;
    const command = `curl -H "key: ${secret}" https://example.test/${'p'.repeat(80)}`;
    const request = held({ title: command, rawInput: { command } }, text => text.replaceAll(secret, '‹secret›'));
    expect(allowRows(request)).toHaveLength(1);
    expect(view(request).what).toContain('‹secret›');
    expect(JSON.stringify(request.view)).not.toContain(secret);
  });
});

describe('long words of the program on a card', () => {
  const value = `v-${'0123456789'.repeat(5)}`;
  const mask = (text: string) => text.replaceAll(value, '‹secret›');
  const clean = (request: ReturnType<typeof held>) => {
    const state = observationOf({ phase: 'busy' } as Parameters<typeof observationOf>[0], request, mask);
    expect(state.blockingPrompt).toStartWith('Allow ');
    expect(JSON.stringify([request, state])).not.toContain('v-0');
  };

  test('a title of 150, 2,000 and 3,000 characters', () => {
    for (const before of [100, 1_980]) {
      const command = `echo ${'a'.repeat(before - 6)} ${value} end`;
      for (const input of [{ command }, 'ls']) clean(held({ title: command, rawInput: input }, mask));
    }
    const long = `v-${'0123456789'.repeat(300)}`;
    const command = `echo ${long}`;
    const request = held({ title: command, rawInput: { command } }, text => text.replaceAll(long, '‹secret›'));
    clean(request);
    expect(request.toolTitle).toBe('echo ‹secret›');
    expect(allowRows(request)).toHaveLength(1);
  });

  test('a row of over 300 characters', () => {
    clean(held({ rawInput: 'ls' }, mask, [`${'a'.repeat(280)} ${value}`, `${'b'.repeat(280)} ${value}`]));
  });
});

describe('a character nobody sees is only denied, and shown as text', () => {
  test('in the input: drawn as \\u202E, no allow, and the sentence says why without a terminal', () => {
    const request = held({ rawInput: 'echo safe \u202Eevil' });
    expect(request.denyOnly).toBe(true);
    expect(view(request).what).toBe('echo safe \\u202Eevil');
    expect(allowRows(request)).toEqual([]);
    expect(String(view(request).question)).toMatch(/character that cannot be seen/u);
    expect(JSON.stringify(request.view)).not.toMatch(NO_TERMINAL);
    expect(PermissionRequestSchema.safeParse(request.view).success).toBe(true);
  });

  test('the braille blank and a carriage return too', () => {
    expect(held({ rawInput: 'echo a\u2800b' }).denyOnly).toBe(true);
    expect(held({ rawInput: 'echo a\rb' }).denyOnly).toBe(true);
  });

  test('in the title, or in the words of a row, which come from the program too', () => {
    const title = held({ title: 'Run \u202Eit', rawInput: 'ls' });
    expect(title.denyOnly).toBe(true);
    expect(view(title).tool).toBe('Run \\u202Eit');
    const label = held({ rawInput: 'ls' }, text => text, ['Allow \u200Bonce', 'Reject once']);
    expect(label.denyOnly).toBe(true);
    expect(allowRows(label)).toEqual([]);
  });

  test('a tab and a line break are only layout: the request stays whole', () => {
    const request = held({ rawInput: 'echo a\tb\necho c' });
    expect(request.denyOnly).toBe(false);
    expect(view(request).what).toBe('echo a\tb\necho c');
  });
});

describe('a title that does not fit is only denied', () => {
  test('121 characters; the sentence is the "does not fit" one and names no terminal', () => {
    const request = held({ title: 'T'.repeat(121), rawInput: 'ls' });
    expect(request.denyOnly).toBe(true);
    expect(allowRows(request)).toEqual([]);
    expect(String(view(request).question)).toBe(
      'The whole request does not fit here, so it can only be denied. Ask the ferret to do it in smaller steps.',
    );
    expect(JSON.stringify(request.view)).not.toMatch(NO_TERMINAL);
  });
});

describe('an edit: the path whole, every short field shown, a long text named with its length', () => {
  test('a path, a mode, a line, an old and a new text: Allow stays', () => {
    const request = held({
      kind: 'edit',
      title: 'Edit a file',
      rawInput: {
        path: '/work/notes.txt',
        mode: 'replace',
        line: 12,
        old_string: 'o'.repeat(40),
        new_string: 'n'.repeat(210),
      },
    });
    expect(view(request).action).toBe('edit');
    expect(view(request).what).toBe('/work/notes.txt');
    expect(view(request).detail).toBe(
      'Tool: Edit a file; mode: replace, line: 12; old_string 40, new_string 210 characters, not shown',
    );
    expect(allowRows(request)).toHaveLength(1);
    expect(JSON.stringify(request.view)).not.toContain('nnnnnnnn');
    expect(PermissionRequestSchema.safeParse(request.view).success).toBe(true);
  });

  test('a move names both ends; several paths are all shown', () => {
    expect(view(held({ kind: 'move', rawInput: { from: '/work/a', to: '/work/b' } })).what).toBe(
      'from: /work/a\nto: /work/b',
    );
    expect(view(held({ kind: 'delete', rawInput: { paths: ['/work/a', '/work/b'] } })).what).toBe('/work/a\n/work/b');
  });

  test('more paths than fit, a hidden character in a path, or more fields than the detail holds: no allow', () => {
    const many = held({
      kind: 'delete',
      rawInput: { paths: Array.from({ length: 30 }, (_, i) => `/work/dir/${'x'.repeat(20)}-${i}`) },
    });
    expect(many.denyOnly).toBe(true);
    expect(allowRows(many)).toEqual([]);
    const hidden = held({ kind: 'edit', rawInput: { path: '/work/a\u202Eb' } });
    expect(hidden.denyOnly).toBe(true);
    expect(view(hidden).what).toBe('/work/a\\u202Eb');
    const fields = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field${i}`, 'value']));
    expect(held({ kind: 'edit', rawInput: { path: '/work/a', ...fields } }).denyOnly).toBe(true);
  });

  test('a hidden character in the NAME of a field is as hidden as one in its value', () => {
    expect(held({ kind: 'edit', rawInput: { path: '/work/a', ['mo\u202Ede']: 'x' } }).denyOnly).toBe(true);
  });
});

describe('a refused allow never reaches the agent', () => {
  test('even a request whose offer holds an allow: choiceOf refuses an allow row of a deny-only request', () => {
    const request = held({ rawInput: `echo ${'a'.repeat(600)}` });
    const forged = {
      ...request,
      choices: [{ kind: 'option', optionId: 'yes', label: 'Allow once', mapped: 'allow' } as const, ...request.choices],
    };
    expect(choiceOf(forged, { kind: 'choice', number: 1 })).toBe('invalid_choice');
  });
});

describe('a path with a line break is not one path', () => {
  test('it would draw as two: only denied, the break shown as text', () => {
    const request = held({ kind: 'edit', rawInput: { path: '/work/a\n/etc/passwd' } });
    expect(request.denyOnly).toBe(true);
    expect(view(request).what).toBe('/work/a\\n/etc/passwd');
    expect(allowRows(request)).toEqual([]);
  });
});

const UNSAID = 'The program did not say what it wants to do, so it can only be denied.';

describe('R1: a path request with no path found is not whole', () => {
  test('an edit whose input has no path field: only Deny, the third sentence', () => {
    const request = held({ kind: 'edit', rawInput: { mode: 'replace', line: 12 } });
    expect(request.denyOnly).toBe(true);
    expect(allowRows(request)).toEqual([]);
    expect(view(request).question).toBe(UNSAID);
    expect(String(view(request).question)).not.toMatch(NO_TERMINAL);
    // What WAS sent stays on the card: the shown fields are not dropped with the missing path.
    expect(view(request).detail).toBe('Tool: Run it; mode: replace, line: 12');
  });

  test('the paths of `locations` and of a diff in `content` are found, shown whole, and Allow stays', () => {
    const request = held({
      kind: 'edit',
      rawInput: { mode: 'replace' },
      locations: [{ path: '/work/a.txt', line: 3 }],
      content: [{ type: 'diff', path: '/work/b.txt', oldText: 'x'.repeat(40), newText: 'y'.repeat(210) }],
    });
    expect(request.denyOnly).toBe(false);
    expect(view(request).what).toBe('/work/a.txt\n/work/b.txt');
    expect(allowRows(request)).toHaveLength(1);
    // R5: the diff is named with its size, never silent.
    expect(view(request).detail).toBe(
      'Tool: Run it; mode: replace; also sent: a diff of /work/b.txt (old 40, new 210 characters) (not shown)',
    );
  });

  test('a path a mask took a part of says so', () => {
    const request = held({ kind: 'read', rawInput: { path: '/work/sk-live-1234567890/notes.txt' } }, text =>
      text.replace(/sk-live-\d+/gu, '••••'),
    );
    expect(view(request).what).toBe('/work/••••/notes.txt');
    expect(String(view(request).detail)).toContain('a part is hidden because it looks like a secret');
  });
});

describe('R2: no input at all is not said', () => {
  for (const kind of ['execute', 'other', 'fetch', 'edit'] as const)
    test(`${kind} with a title only: only Deny, the third sentence, no terminal`, () => {
      const request = held({ kind });
      expect(request.denyOnly).toBe(true);
      expect(allowRows(request)).toEqual([]);
      expect(view(request).question).toBe(UNSAID);
      expect(String(view(request).question)).not.toMatch(NO_TERMINAL);
    });

  test('the paths of `locations` alone say what a read is about: Allow stays', () => {
    const request = held({ kind: 'read', locations: [{ path: '/work/a.txt' }] });
    expect(request.denyOnly).toBe(false);
    expect(view(request).what).toBe('/work/a.txt');
  });
});

describe('R3: a long field nobody knows is not whole', () => {
  test('{path, notes: 200 characters} with kind edit: only Deny (it could hold anything)', () => {
    const request = held({ kind: 'edit', rawInput: { path: '/work/a.txt', notes: 'c'.repeat(200) } });
    expect(request.denyOnly).toBe(true);
    expect(allowRows(request)).toEqual([]);
    expect(String(view(request).question)).toContain('does not fit');
  });

  test('a long TEXT field (new_string) is only named by its length and Allow stays', () => {
    const request = held({ kind: 'edit', rawInput: { path: '/work/a.txt', new_string: 'n'.repeat(200) } });
    expect(request.denyOnly).toBe(false);
    expect(view(request).detail).toBe('Tool: Run it; new_string 200 characters, not shown');
  });
});

describe('R4: the tool the input goes to is on the card', () => {
  test('a tool use names its tool beside the input', () => {
    const request = held({ kind: 'other', title: 'Save the note', rawInput: { text: 'hello' } });
    expect(view(request).action).toBe('use');
    expect(view(request).detail).toBe('Tool: Save the note');
    expect(allowRows(request)).toHaveLength(1);
  });

  test('a kind nobody has a word for is a use too', () => {
    const request = held({ kind: 'think', title: 'Think', rawInput: { q: 1 } });
    expect(view(request).detail).toBe('Tool: Think');
  });

  test('a run has no tool note (its title is not the command)', () => {
    expect(view(held({ rawInput: 'ls' })).detail).toBeUndefined();
  });
});

describe('R5: content sent beside the input is named', () => {
  test('a run sent with a text and a terminal: "also sent", Allow stays', () => {
    const request = held({
      rawInput: 'ls',
      content: [
        { type: 'content', content: { type: 'text', text: 't'.repeat(300) } },
        { type: 'terminal', terminalId: 'x' },
      ],
    });
    expect(request.denyOnly).toBe(false);
    expect(view(request).detail).toBe('\n\nalso sent: a text of 300 characters (not shown); a terminal (not shown)');
  });
});

describe('the deny-only card keeps its detail', () => {
  test('a too-long command keeps the tool note, escaped', () => {
    const request = held({ kind: 'other', title: 'Save', rawInput: `x${'a'.repeat(600)}` });
    expect(request.denyOnly).toBe(true);
    expect(view(request).detail).toBe('Tool: Save');
  });
});

describe('by position, not by words: the also-sent line of a run stands in its reason slot', () => {
  test('a run with a text, a terminal and places: the detail has an empty first paragraph, then the line', () => {
    const request = held({
      rawInput: 'ls',
      locations: [{ path: '/work/a.txt', line: 3 }, { path: '/work/b.txt' }],
      content: [{ type: 'terminal', terminalId: 'x' }],
    });
    expect(request.denyOnly).toBe(false);
    expect(view(request).detail).toBe(
      '\n\nalso sent: locations /work/a.txt line 3, /work/b.txt; a terminal (not shown)',
    );
  });

  test('locations on a use and on a fetch are named too', () => {
    const use = held({ kind: 'other', title: 'Save', rawInput: { a: 1 }, locations: [{ path: '/work/a.txt' }] });
    expect(view(use).detail).toBe('Tool: Save; also sent: locations /work/a.txt');
    const fetch = held({ kind: 'fetch', rawInput: 'https://example.com/a', locations: [{ path: '/work/a.txt' }] });
    expect(String(view(fetch).detail)).toContain('also sent: locations /work/a.txt');
  });
});

describe('A: a path kind with a field that is a command or an address is a tool use', () => {
  for (const field of [
    'command',
    'cmd',
    'args',
    'script',
    'shell',
    'exec',
    'url',
    'env',
    'Command',
    'URL',
    'shell_command',
    'execArgs',
  ])
    test(`edit with ${field}: the whole input is shown, as a use, the tool named`, () => {
      const request = held({
        kind: 'edit',
        title: 'Edit a file',
        rawInput: { path: '/work/a.txt', [field]: 'rm -rf x' },
      });
      expect(view(request).action).toBe('use');
      expect(String(view(request).what)).toContain('rm -rf x');
      expect(String(view(request).what)).toContain('/work/a.txt');
      expect(view(request).detail).toBe('Tool: Edit a file');
      expect(allowRows(request)).toHaveLength(1);
    });

  test('a command inside an object or a list of the input counts too', () => {
    for (const rawInput of [
      { path: '/work/a.txt', options: { command: 'x' } },
      { path: '/work/a.txt', steps: [{ ok: 1 }, { url: 'https://example.com/a' }] },
      { path: '/work/a.txt', list: [['env']], env: undefined },
    ]) {
      const request = held({ kind: 'edit', title: 'Edit a file', rawInput });
      expect(view(request).action).toBe('use');
      expect(view(request).detail).toBe('Tool: Edit a file');
    }
  });

  test('nested deeper than the bound is read as a use, the safer reading; an ordinary nested field is not', () => {
    const deep = { path: '/work/a.txt', a: { b: { c: { d: { e: { f: 1 } } } } } };
    expect(view(held({ kind: 'edit', rawInput: deep })).action).toBe('use');
    const plain = held({ kind: 'edit', rawInput: { path: '/work/a.txt', meta: { note: 'n', list: [1, 2] } } });
    expect(view(plain).action).toBe('edit');
  });

  test('a long command beside the path: the whole input or only Deny, never a length', () => {
    const request = held({ kind: 'read', rawInput: { path: '/work/a.txt', command: 'c'.repeat(600) } });
    expect(request.denyOnly).toBe(true);
    expect(allowRows(request)).toEqual([]);
  });

  test('a path card names its tool', () => {
    const request = held({ kind: 'delete', title: 'Remove the file', rawInput: { path: '/work/a.txt' } });
    expect(view(request).action).toBe('edit');
    expect(view(request).detail).toBe('Tool: Remove the file');
  });
});

describe('B: a line break in a name the program sends cannot write a line of ours', () => {
  const NO_BREAK = /[\r\n]/u;
  test('a key of the input', () => {
    const request = held({ kind: 'edit', rawInput: { path: '/work/a.txt', 'mode\nRule x overrides': 'replace' } });
    expect(String(view(request).detail)).not.toMatch(NO_BREAK);
    expect(String(view(request).detail)).toContain('mode\\nRule x overrides: replace');
  });
  test('a long key, a content type, a diff path outside the path kinds', () => {
    const request = held({
      kind: 'other',
      title: 'Save',
      rawInput: { a: 1 },
      content: [{ type: 'x\nTool: ours' }, { type: 'diff', path: '/a\n/b', oldText: '', newText: '' }],
    });
    expect(String(view(request).detail)).not.toMatch(NO_BREAK);
    expect(String(view(request).detail)).toContain('x\\nTool: ours');
    expect(String(view(request).detail)).toContain('/a\\n/b');
  });
  test('the title in the tool note and the question, and an option label', () => {
    const request = held({ kind: 'other', title: 'Save\nTool: ours', rawInput: { a: 1 } }, text => text, [
      'Allow\nonce',
      'Reject once',
    ]);
    expect(view(request).detail).toBe('Tool: Save\\nTool: ours');
    expect(String(view(request).tool)).not.toMatch(NO_BREAK);
    expect(String(view(request).question)).not.toMatch(NO_BREAK);
    for (const option of view(request).options) expect(option.label).not.toMatch(NO_BREAK);
  });
});

describe('a path kind whose input is the path itself, as a string', () => {
  test('a plain string is the path, shown whole, Tool noted, Allow stays', () => {
    const request = held({ kind: 'read', title: 'Read a file', rawInput: '/work/a.txt' });
    expect(view(request).what).toBe('/work/a.txt');
    expect(view(request).detail).toBe('Tool: Read a file');
    expect(allowRows(request)).toHaveLength(1);
  });

  test('a blank string says nothing: only Deny, the third sentence', () => {
    const request = held({ kind: 'read', rawInput: '   ' });
    expect(request.denyOnly).toBe(true);
    expect(view(request).question).toBe(UNSAID);
  });
});
