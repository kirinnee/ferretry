import { describe, expect, test } from 'bun:test';
import { settled } from '../../../daemon/lib/repo-files/pin-settle.ts';

/**
 * The pin joins the repository's settings files into ONE file (docs/repo-trust.md › The pin). MEASURED with the real Claude (2.1.327): joined,
 * an exception rule of one file opens what another file denies, the first of equal rules is kept (live the last counts), and an odd value
 * breaks the whole file. These tables are the rule that cures it, in the pin only.
 */

const D = 'Read(private/*.txt)';
const E = 'Read(!private/open.txt)';
const doc = (permissions: Record<string, unknown>, rest: Record<string, unknown> = {}) => ({ ...rest, permissions });
const items = (...documents: Record<string, unknown>[]) =>
  documents.map((document, at) => ({ file: ['a.json', 'b.local.json', 'c (main checkout)'][at] as string, document }));
const permissionsOf = (result: ReturnType<typeof settled>) => result.documents.map(document => document.permissions);

describe('an exception rule opens only what its own file denies: more than one holder leaves every exception out', () => {
  test('ONE holder: the pin is exactly what live is, the exception stays', () => {
    const one = doc({ deny: [D, E] });
    const result = settled(items(one));
    expect(result.documents).toEqual([one]);
    expect(result.leftOut).toBeUndefined();
  });

  test('a second file with no deny or ask (only allow, or nothing) is not a holder', () => {
    const result = settled(items(doc({ deny: [D, E] }), doc({ allow: ['Bash(ls:*)'] }), { env: { A: '1' } }));
    expect(result.leftOut).toBeUndefined();
    expect(permissionsOf(result)[0]).toEqual({ deny: [D, E] });
  });

  test.each([
    ['deny in one, the exception in the other', doc({ deny: [D] }), doc({ deny: [E] })],
    ['the exception first', doc({ deny: [E] }), doc({ deny: [D] })],
    ['an ASK exception against the other file’s deny', doc({ deny: [D] }), doc({ ask: [E] })],
    ['an ask in one, a deny exception in the other', doc({ ask: [D] }), doc({ deny: [E] })],
    ['both deny the same thing and one opens part of it', doc({ deny: [D] }), doc({ deny: [D, E] })],
    ['a second file that denies only a command', doc({ deny: [D, E] }), doc({ deny: ['Bash(x:*)'] })],
    ['any tool, even an ask for a command, is a holder', doc({ deny: [D, E] }), doc({ ask: ['Bash(y)'] })],
  ])('%s', (_name, first, second) => {
    const result = settled(items(first, second));
    const rules = permissionsOf(result).flatMap(permissions => {
      const p = permissions as { deny?: string[]; ask?: string[] };
      return [...(p.deny ?? []), ...(p.ask ?? [])];
    });
    expect(rules.filter(rule => rule.startsWith('Read(!'))).toEqual([]);
    expect(result.leftOut?.count).toBeGreaterThan(0);
  });

  test('every spelling of an exception is left out; an escaped one, another tool and an allow are not', () => {
    const result = settled(
      items(
        doc({
          deny: [
            'Read(!x)',
            'Read(!/x)',
            'Read(!~/x)',
            'Read(!//x)',
            'Edit(!x)',
            'Read(\\!x)',
            'Bash(!x)',
            'WebFetch(!x)',
            D,
          ],
        }),
        doc({ ask: ['Edit(y)'], allow: ['Read(!z)'] }),
      ),
    );
    expect(permissionsOf(result)[0]).toEqual({ deny: ['Read(\\!x)', 'Bash(!x)', 'WebFetch(!x)', D] });
    expect(permissionsOf(result)[1]).toEqual({ ask: ['Edit(y)'], allow: ['Read(!z)'] });
    expect(result.leftOut).toEqual({ count: 5, files: ['a.json'] });
  });

  test('what is left out is named by file and number, and a file that lost none is not named', () => {
    const result = settled(items(doc({ deny: [D, E] }), doc({ deny: ['Bash(x)'] }), doc({ ask: [E] })));
    expect(result.leftOut).toEqual({ count: 2, files: ['a.json', 'c (main checkout)'] });
    expect(JSON.stringify(result.leftOut)).not.toContain('private');
  });

  test('a rule other than an exception, and every other key of the document, ride unchanged and in order', () => {
    const result = settled(
      items(doc({ deny: ['Bash(a)', E, 'Read(b)'], defaultMode: 'plan' }, { env: { A: '1' } }), doc({ deny: [D] })),
    );
    expect(result.documents[0]).toEqual({
      env: { A: '1' },
      permissions: { deny: ['Bash(a)', 'Read(b)'], defaultMode: 'plan' },
    });
  });
});

describe('the first of equal rules is kept by the join, live the LAST counts: each list keeps the last', () => {
  test('[deny, exception, deny] ends [exception, deny]', () => {
    const result = settled(items(doc({ deny: [D, E, D], ask: ['A', 'B', 'A'] })));
    expect(permissionsOf(result)[0]).toEqual({ deny: [E, D], ask: ['B', 'A'] });
  });

  test('a document with no repeats is returned as the same object', () => {
    const one = doc({ deny: [D, E] }, { model: 'x' });
    expect(settled(items(one)).documents[0]).toBe(one);
  });
});

describe('an odd value is left out of the pin (it would replace the other file’s list, or break the whole run)', () => {
  test.each([
    ['"deny": null', { permissions: { deny: null, ask: ['a'] } }, { permissions: { ask: ['a'] } }],
    ['"deny": "x"', { permissions: { deny: 'x' } }, { permissions: {} }],
    ['"allow": "x" with a valid deny', { permissions: { allow: 'x', deny: ['a'] } }, { permissions: { deny: ['a'] } }],
    ['an allow list beside an odd deny', { permissions: { allow: ['ok'], deny: 5 } }, { permissions: {} }],
    ['"permissions": null', { permissions: null, env: { A: '1' } }, { env: { A: '1' } }],
    ['"permissions": []', { permissions: [] }, {}],
    ['a deny list holding a non-string', { permissions: { deny: ['a', 7, null] } }, { permissions: { deny: ['a'] } }],
    ['"hooks": "x"', { hooks: 'x', env: { A: '1' } }, { env: { A: '1' } }],
    ['"hooks": [] ', { hooks: [] }, {}],
    [
      'one event that is no list',
      { hooks: { PreToolUse: 'x', Stop: [{ hooks: [] }] } },
      { hooks: { Stop: [{ hooks: [] }] } },
    ],
    ['"model": 3', { model: 3, env: { A: '1' } }, { env: { A: '1' } }],
  ])('%s', (_name, odd, expected) => {
    expect(settled(items(odd)).documents[0]).toEqual(expected);
  });

  test('a valid hooks, model, env, unknown key and defaultMode are kept as they are', () => {
    const good = {
      model: 'm',
      env: { A: '1' },
      zzUnknown: { a: 1 },
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'x' }] }] },
      permissions: { defaultMode: 'plan', deny: [D], allow: ['Read(ok)'] },
    };
    expect(settled(items(good)).documents[0]).toBe(good);
  });

  test('the odd file’s valid deny and ask still count as holders', () => {
    const result = settled(items(doc({ deny: [D, E] }), doc({ deny: null, ask: ['Bash(x)'] })));
    expect(result.leftOut?.count).toBe(1);
  });

  test('the input is never changed', () => {
    const input = doc({ deny: [D, E, D], allow: 'x' });
    const copy = structuredClone(input);
    settled(items(input, doc({ deny: ['Bash(y)'] })));
    expect(input).toEqual(copy);
  });
});
