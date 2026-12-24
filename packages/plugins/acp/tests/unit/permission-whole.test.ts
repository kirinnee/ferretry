/**
 * An ACP card shows the WHOLE request or it has no allow row: an agent has no terminal, so what cannot be shown whole is only denied,
 * with a sentence that says why. Made-up values only.
 */
import { describe, expect, test } from 'bun:test';
import { PermissionRequestSchema } from '@ferretry/plugin-claude-code/contract';
import type { PermissionParams } from '../../contract/index.ts';
import { choiceOf, holdRequest, outcomeOf } from '../../daemon/lib/permission.ts';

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
) => holdRequest(7, ID, asked(toolCall, names), 'fake-acp', mask);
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
    expect(view(request).detail).toBe('mode: replace, line: 12; old_string 40, new_string 210 characters, not shown');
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
