import { describe, expect, test } from 'bun:test';
import { leftOutSentences, type PinLeftOut, settled } from '../../../daemon/lib/repo-files/pin-settle.ts';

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
    expect(result.leftOut?.exceptions.count).toBeGreaterThan(0);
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
    expect(result.leftOut).toEqual({ exceptions: { count: 5, files: ['a.json'] }, invalid: [] });
  });

  test('what is left out is named by file and number, and a file that lost none is not named', () => {
    const result = settled(items(doc({ deny: [D, E] }), doc({ deny: ['Bash(x)'] }), doc({ ask: [E] })));
    expect(result.leftOut).toEqual({ exceptions: { count: 2, files: ['a.json', 'c (main checkout)'] }, invalid: [] });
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
    expect(result.leftOut?.exceptions.count).toBe(1);
  });

  test('every value left out is reported by file and field, never by its value; a document that lost anything loses its allow', () => {
    const result = settled(
      items(
        doc({ deny: [D], allow: ['Read(ok)'] }, { hooks: 'x', model: 3 }),
        doc({ deny: null, allow: ['Read(ok)'] }, { hooks: { PreToolUse: 'x', Stop: [] } }),
        doc({ deny: ['Bash(z)'], allow: ['Read(ok)'] }),
      ),
    );
    expect(result.leftOut?.invalid).toEqual([
      { file: 'a.json', field: 'model' },
      { file: 'a.json', field: 'hooks' },
      { file: 'b.local.json', field: 'hooks' },
      { file: 'b.local.json', field: 'permissions.deny' },
    ]);
    // A broken hooks or model costs the document its allow too; a clean document keeps it.
    expect(result.documents.map(document => (document.permissions as { allow?: string[] }).allow)).toEqual([
      undefined,
      undefined,
      ['Read(ok)'],
    ]);
    expect(JSON.stringify(result.leftOut)).not.toContain('"x"');
  });

  test('a broken value alone is reported too, with no exception left out', () => {
    const result = settled(items(doc({ deny: [D] }, { model: 3 })));
    expect(result.leftOut).toEqual({
      exceptions: { count: 0, files: [] },
      invalid: [{ file: 'a.json', field: 'model' }],
    });
    expect(leftOutSentences(result.leftOut as never)).toEqual([
      'The value of model in a.json is not valid and was left out.',
    ]);
  });

  test('the sentences say 1 rule and 2 rules, never rule(s)', () => {
    const one = settled(items(doc({ deny: [D, E] }), doc({ deny: ['Bash(x)'] }))).leftOut;
    const two = settled(items(doc({ deny: [D, E, 'Read(!z)'] }), doc({ deny: ['Bash(x)'] }))).leftOut;
    expect(leftOutSentences(one as never)[0]).toContain('1 rule starting with ! (an exception to a deny or ask)');
    expect(leftOutSentences(one as never)[0]).toContain('was left out');
    expect(leftOutSentences(two as never)[0]).toContain('2 rules starting with ! (exceptions to a deny or ask)');
    expect(leftOutSentences(two as never)[0]).toContain('were left out');
    expect(leftOutSentences(two as never).join(' ')).not.toContain('rule(s)');
  });

  test('one file never wipes another file’s object or list, at any depth, whatever the field', () => {
    const first = {
      sandbox: { enabled: true, filesystem: { denyRead: ['/a'] } },
      env: { A: '1' },
      permissions: { deny: [D] },
      zzOwn: { list: [1] },
    };
    const second = { sandbox: null, env: 5, permissions: { deny: ['Bash(x)'] }, zzOwn: { list: 'x' } };
    const result = settled(items(first, second));
    expect(result.documents[1]).toEqual({ permissions: { deny: ['Bash(x)'] }, zzOwn: {} });
    // Fixed words only (env, sandbox): the repository's own keys are all "a setting".
    expect(result.leftOut?.invalid).toEqual([
      { file: 'b.local.json', field: 'env' },
      { file: 'b.local.json', field: 'sandbox' },
      { file: 'b.local.json', field: 'a setting' },
    ]);
    // Names of the repository's own keys (an unknown key, an env variable, an event) are never in a report.
    expect(JSON.stringify(result.leftOut)).not.toContain('zzOwn');
    expect(JSON.stringify(result.leftOut)).not.toContain('list');
  });

  test('more than six values left out are counted, not listed one by one', () => {
    const invalid = Array.from({ length: 8 }, (_, at) => ({ file: `f${at}.json`, field: 'hooks' }));
    const said = leftOutSentences({ exceptions: { count: 0, files: [] }, invalid });
    expect(said).toHaveLength(7);
    expect(said[6]).toBe('2 more values were left out for the same reason.');
    expect(said.join(' ')).not.toContain('f6.json');
  });

  test('a nested wipe under a key of the repository says "a setting": the key appears nowhere in what is said', () => {
    const first = { MY_SECRET_KEY: { a: {}, list: [1] } };
    const second = { MY_SECRET_KEY: { a: null, list: 'x' } };
    const result = settled(items(first, second));
    expect(result.documents[1]).toEqual({ MY_SECRET_KEY: {} });
    expect(result.leftOut?.invalid).toEqual([{ file: 'b.local.json', field: 'a setting' }]);
    const said = leftOutSentences(result.leftOut as PinLeftOut).join(' ');
    expect(said).not.toContain('MY_SECRET_KEY');
    expect(said).not.toContain('list');
  });

  test('a scalar where no earlier file holds an object is that file’s own business, but a known shape is checked on its own', () => {
    const lone = { zz: 'x', other: null };
    expect(settled(items(lone)).documents[0]).toBe(lone);
    const broken = settled(items({ permissions: { deny: [D] }, env: 5, sandbox: null }));
    expect(broken.documents[0]).toEqual({ permissions: { deny: [D] } });
    expect(broken.leftOut?.invalid).toEqual([
      { file: 'a.json', field: 'env' },
      { file: 'a.json', field: 'sandbox' },
    ]);
  });

  test.each([
    ['a sandbox that is a list', { sandbox: [] }, {}, 'sandbox'],
    ['a sandbox.filesystem that is a list', { sandbox: { filesystem: [] } }, { sandbox: {} }, 'sandbox'],
    ['a sandbox.network that is a list', { sandbox: { network: [] } }, { sandbox: {} }, 'sandbox'],
    [
      'a denyRead that is an object',
      { sandbox: { filesystem: { denyRead: {} } } },
      { sandbox: { filesystem: {} } },
      'sandbox',
    ],
    [
      'a denyWrite with a non-text entry keeps the text ones',
      { sandbox: { filesystem: { denyWrite: ['/a', 3] } } },
      { sandbox: { filesystem: { denyWrite: ['/a'] } } },
      'sandbox',
    ],
    [
      'a denyRead with a null entry keeps the text ones',
      { sandbox: { filesystem: { denyRead: ['/a', null, '/b'] } } },
      { sandbox: { filesystem: { denyRead: ['/a', '/b'] } } },
      'sandbox',
    ],
    ['an env that is a list', { env: [] }, {}, 'env'],
  ])('a broken known shape is left out, alone: %s', (_name, value, expected, field) => {
    const result = settled(items(value));
    expect(result.documents[0]).toEqual(expected);
    expect(result.leftOut?.invalid).toEqual([{ file: 'a.json', field }]);
  });

  test('a broken value in the LOWER file never pushes out the real one of the higher file', () => {
    const real = {
      sandbox: { enabled: true, filesystem: { denyRead: ['/a'] }, network: { allowedDomains: ['x'] } },
      env: { A: '1' },
    };
    const lower = { sandbox: [], env: [] };
    const higher = settled(items(lower, real));
    expect(higher.documents[1]).toBe(real);
    const lowerFs = settled(items({ sandbox: { filesystem: [], network: [] } }, real));
    expect(lowerFs.documents[1]).toBe(real);
    const lowerDeny = settled(items({ sandbox: { filesystem: { denyRead: {} } } }, real));
    expect(lowerDeny.documents[1]).toBe(real);
  });

  test('a key named __proto__ or constructor is an ordinary key: it never counts as an earlier value and never changes a prototype', () => {
    const first = JSON.parse('{"__proto__": {"sandbox": []}, "constructor": {"a": []}}') as Record<string, unknown>;
    const second = JSON.parse('{"sandbox": {"enabled": true}, "constructor": {"a": ["x"]}}') as Record<string, unknown>;
    const result = settled(items(first, second));
    expect(result.documents[1]).toEqual(second);
    expect(result.leftOut).toBeUndefined();
    const own = JSON.parse('{"__proto__": {"x": 1}}') as Record<string, unknown>;
    const after = settled(items(own, own)).documents[1] as Record<string, unknown>;
    expect(Object.hasOwn(after, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(after)).toBe(Object.prototype);
  });

  test('a value that replaces an earlier SCALAR with an object or a list is left alone', () => {
    const result = settled(items({ zz: 'x', model: 'm' }, { zz: { a: 1 }, model: 'n' }));
    expect(result.documents[1]).toEqual({ zz: { a: 1 }, model: 'n' });
    expect(result.leftOut).toBeUndefined();
  });

  test.each([
    ['an event whose list holds a string', { PreToolUse: ['x'] }],
    ['a matcher that is no text', { PreToolUse: [{ matcher: 5, hooks: [] }] }],
    ['a group whose hooks is no list', { PreToolUse: [{ matcher: 'Bash', hooks: 'x' }] }],
    ['a handler with a type that is no text', { PreToolUse: [{ hooks: [{ type: 5, command: 'x' }] }] }],
    ['a command handler without a command', { PreToolUse: [{ hooks: [{ type: 'command' }] }] }],
    ['a command that is no text', { PreToolUse: [{ hooks: [{ type: 'command', command: 7 }] }] }],
    ['an if that is no text', { PreToolUse: [{ hooks: [{ type: 'command', command: 'x', if: 3 }] }] }],
    ['a timeout that is no number', { PreToolUse: [{ hooks: [{ type: 'command', command: 'x', timeout: 'a' }] }] }],
    ['a handler of an unknown type', { PreToolUse: [{ hooks: [{ type: 'weird', command: 'x' }] }] }],
    ['a prompt handler without a prompt', { PreToolUse: [{ hooks: [{ type: 'prompt' }] }] }],
    ['an agent handler without a prompt', { PreToolUse: [{ hooks: [{ type: 'agent' }] }] }],
    ['an http handler without a url', { PreToolUse: [{ hooks: [{ type: 'http' }] }] }],
    ['an mcp_tool handler without a server', { PreToolUse: [{ hooks: [{ type: 'mcp_tool', tool: 't' }] }] }],
    ['an mcp_tool handler without a tool', { PreToolUse: [{ hooks: [{ type: 'mcp_tool', server: 's' }] }] }],
    [
      'a timeout of 0 (live Claude skips the handler)',
      { PreToolUse: [{ hooks: [{ type: 'command', command: 'x', timeout: 0 }] }] },
    ],
    [
      'a timeout that reads as Infinity (1e999)',
      { PreToolUse: [{ hooks: [{ type: 'command', command: 'x', timeout: Number.POSITIVE_INFINITY }] }] },
    ],
    [
      'a timeout of -1 (live Claude skips the handler)',
      { PreToolUse: [{ hooks: [{ type: 'command', command: 'x', timeout: -1 }] }] },
    ],
  ])('a hook of the wrong shape is left out, as one thing: %s', (_name, hooks) => {
    const good = { type: 'command', command: 'echo ok' };
    const result = settled(items({ hooks: { ...hooks, Stop: [{ hooks: [good] }] } }));
    const kept = result.documents[0]?.hooks as Record<string, { hooks: unknown[] }[]>;
    expect(kept.Stop).toEqual([{ hooks: [good] }]);
    expect(JSON.stringify(kept.PreToolUse ?? [])).not.toMatch(/"x"|\b7\b|"type":5/u);
    expect(result.leftOut?.invalid).toEqual([{ file: 'a.json', field: 'hooks' }]);
  });

  test.each([
    ['command', { type: 'command', command: 'echo ok' }],
    ['command with args', { type: 'command', command: 'echo', args: ['a', 'b'], timeout: 5, if: 'Read(*)' }],
    ['http', { type: 'http', url: 'https://example.invalid/hook', headers: { A: 'b' } }],
    ['mcp_tool', { type: 'mcp_tool', server: 's', tool: 't', input: { a: 1 } }],
    ['prompt', { type: 'prompt', prompt: 'is this fine?' }],
    ['agent', { type: 'agent', prompt: 'check it', timeout: 30 }],
  ])('a good %s handler is carried byte for byte', (_type, handler) => {
    const document = { hooks: { PreToolUse: [{ matcher: 'Read', hooks: [handler] }] } };
    const result = settled(items(document));
    expect(result.documents[0]).toBe(document);
    expect(JSON.stringify(result.documents[0])).toBe(JSON.stringify(document));
    expect(result.leftOut).toBeUndefined();
  });

  test('permissions.additionalDirectories that is no list of text is left out, the rest of permissions stays', () => {
    const result = settled(items({ permissions: { deny: [D], additionalDirectories: 'x' } }));
    expect(result.documents[0]).toEqual({ permissions: { deny: [D] } });
    expect(result.leftOut?.invalid).toEqual([{ file: 'a.json', field: 'permissions.additionalDirectories' }]);
  });

  test('a good hook, with matcher, if and timeout, is kept as it is', () => {
    const good = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [
              { type: 'command', command: 'x', if: 'Bash(ls)', timeout: 5 },
              { type: 'prompt', prompt: 'p' },
            ],
          },
        ],
      },
    };
    expect(settled(items(good)).documents[0]).toBe(good);
  });

  test('a malformed rule text is no odd value: it is kept (measured: Claude loses only that rule)', () => {
    const odd = doc({ deny: ['Bash(ls) x', '', 'Read('] });
    expect(settled(items(doc({ deny: [D] }), odd)).documents[1]).toBe(odd);
  });

  test('a repository cannot hold the daemon up with a long list of rules (linear, not quadratic)', () => {
    const many = Array.from({ length: 200_000 }, (_, at) => `Read(f${at % 50_000})`);
    // Bounded by work, not by a clock: a pass per rule over 200,000 rules finishes, a pass per rule over the whole list would not (the unit timeout).
    const result = settled(items(doc({ deny: many, ask: many })));
    const kept = (result.documents[0]?.permissions ?? {}) as { deny?: string[] };
    expect(kept.deny).toHaveLength(50_000);
    expect(kept.deny?.[49_999]).toBe('Read(f49999)');
  });

  test('the input is never changed', () => {
    const input = doc({ deny: [D, E, D], allow: 'x' });
    const copy = structuredClone(input);
    settled(items(input, doc({ deny: ['Bash(y)'] })));
    expect(input).toEqual(copy);
  });
});
