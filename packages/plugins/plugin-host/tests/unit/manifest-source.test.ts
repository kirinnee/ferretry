import { describe, expect, test } from 'bun:test';
import { MAX_MANIFEST_CHARS, readManifest, SDK_BUILDERS } from '../../daemon/lib/manifest-source.ts';
import { starterFiles } from '../../daemon/lib/starter.ts';

const text = (value: Uint8Array | undefined): string => new TextDecoder().decode(value);
const wrap = (body: string): string =>
  `import { definePlugin, route } from '@ferretry/kernel/manifest';\nexport default definePlugin(${body});`;
const problem = (source: string): string => {
  const read = readManifest(source);
  return read.ok ? 'ACCEPTED' : read.error;
};
const value = (body: string): unknown => {
  const read = readManifest(wrap(body));
  if (!read.ok) throw new Error(read.error);
  return read.manifest;
};

describe('manifest.ts is read as data, and built from its tokens', () => {
  test('every starter a person can write is accepted, and builds the manifest the starter declares', () => {
    for (const shape of ['daemon', 'client', 'both'] as const) {
      const read = readManifest(text(starterFiles('standup', shape).get('manifest.ts')));
      expect(read.ok).toBe(true);
    }
    const both = readManifest(text(starterFiles('standup', 'both').get('manifest.ts')));
    expect(both.ok && both.manifest).toMatchObject({
      id: 'standup',
      version: '0.1.0',
      kinds: ['command'],
      actions: { routes: [{ key: 'GET /v1/standup/hello', method: 'GET', path: '/v1/standup/hello' }] },
      ui: { panels: [{ slot: 'main', id: 'standup-panel', order: 90 }] },
    });
  });

  test('literals, builders, comments, template text without substitution and numbers pass', () => {
    const body = `{ // a comment
      id: 'x', /* block */ version: "1.0.0", n: -1.5e3, big: 1_000, ok: true, no: false, nothing: null,
      text: \`two
lines\`, 'quoted-key': [1, 2, { a: route('GET /v1/x/y', { minimum: 'operator' }) },],
    },`;
    expect(value(body)).toEqual({
      id: 'x',
      version: '1.0.0',
      n: -1500,
      big: 1000,
      ok: true,
      no: false,
      nothing: null,
      text: 'two\nlines',
      'quoted-key': [1, 2, { a: { minimum: 'operator', method: 'GET', path: '/v1/x/y', key: 'GET /v1/x/y' } }],
    });
  });

  test('non-ASCII text is allowed inside strings and comments, and only there', () => {
    expect(value("{ author: 'José — 日本語 😀' }\n// naïve\n")).toEqual({ author: 'José — 日本語 😀' });
    expect(problem(wrap('{ /* ünï */ a: 1 }'))).toBe('ACCEPTED');
    expect(problem(wrap('{ é: 1 }'))).toContain('U+00E9 is not allowed');
    expect(problem(wrap('{ a:\u00a01 }'))).toContain('U+00A0 is not allowed');
    expect(problem(wrap('{ a: 😀 }'))).toContain('U+1F600 is not allowed');
    expect(problem(`\ufeff${wrap('{}')}`)).toContain('U+FEFF is not allowed');
    expect(problem(wrap('{ a: 1 } #')).length).toBeGreaterThan(0);
  });

  test('string escapes are read, and the ones nobody needs are refused', () => {
    expect(value(String.raw`{ a: 'a\n\t\r\b\f\v\\\'\"\\\/\0\x41\u0042\u{1F600}', b: "q\"" }`)).toEqual({
      a: 'a\n\t\r\b\f\v\\\'"\\/\0AB😀',
      b: 'q"',
    });
    for (const bad of [
      String.raw`'\q'`,
      String.raw`'\u12'`,
      String.raw`'\u{110000}'`,
      String.raw`'\08'`,
      String.raw`'\x4'`,
    ])
      expect(problem(wrap(`{ a: ${bad} }`))).toContain('escape');
  });

  test('anything a program could compute with is refused', () => {
    const refused: [string, RegExp][] = [
      ['{ a: process.env }', /"\." is not allowed/u],
      ['{ a: x }', /"x" is not allowed/u],
      ['{ a: fetch(1) }', /"fetch" is not allowed/u],
      ['{ a: () => 1 }', /"=" is not allowed/u],
      ['{ a: 1 + 2 }', /"\+" is not allowed/u],
      ['{ a: `$' + '{1}` }', /substitutes/u],
      ['{ ...other }', /"\." is not allowed/u],
      ['{ a: /re/ }', /"\/" is not allowed/u],
      ['{ a: b ? 1 : 2 }', /"\?" is not allowed/u],
      ['{ [process]: 1 }', /"\[" cannot be a name/u],
      ['{ a }', /expected ":"/u],
      ['{ \\u0070rocess: 1 }', /"\\" is not allowed/u],
      ['{ get a() {} }', /expected ":"/u],
      ['{ a: new Function(1) }', /"new" is not allowed/u],
      ['{ a: undefined }', /"undefined" is not allowed/u],
      ['{ a: definePlugin({}) }', /"definePlugin" is not allowed/u],
      ['{ a: this }', /"this" is not allowed/u],
      ['{ a: route }', /"route" is not allowed/u],
      ['{ a: 1 2 }', /expected "\}"/u],
      ['{ 1: 2 }', /"1" cannot be a name/u],
      ['{ a: , }', /"," is not allowed here/u],
      ['{ a: 1e999 }', /not finite/u],
      ['{ a: 1 }}', /nothing may follow|expected/u],
    ];
    for (const [body, why] of refused) expect(problem(wrap(body))).toMatch(why);
  });

  test('a name is written once and never `__proto__`; nesting is bounded', () => {
    expect(problem(wrap('{ a: 1, a: 2 }'))).toContain('"a" is written twice');
    expect(problem(wrap("{ '__proto__': {} }"))).toContain('"__proto__"');
    expect(Object.getOwnPropertyDescriptor(value('{ constructor: 1, toString: 2 }'), 'constructor')?.value).toBe(1);
    expect(problem(wrap('[]'))).toBe('definePlugin( … ) takes the plugin as an object');
    expect(problem(wrap(`{ a: ${'['.repeat(60)}${']'.repeat(60)} }`))).toContain('nests too deeply');
  });
});

describe('the builders', () => {
  test('each builds what the SDK builds', () => {
    const built = value(`{
      routes: [route('POST /v1/x/y/:id', { minimum: 'operator' })],
      verb: verb('x run', { summary: 's' }), bare: verb('x bare'),
      tool: tool('x_tool', { describe: 'd' }),
      screen: screen('x-screen', { path: '/x' }),
      panel: panel('main', { id: 'p', order: 3, extra: 1 }),
      tab: settingsTab('x-tab', { label: 'X' }),
      ask: renderer('ask', { source: 'card' }),
      ref: renderer('reference', { prefix: '&' }),
      action: appAction('x-action', { label: 'X' }),
      cap: cap('fleet', 'use'), capWith: cap('fleet', 'configure', { why: 'r' }),
      audit: audit('x.done'),
    }`) as Record<string, unknown>;
    expect(built).toEqual({
      routes: [{ minimum: 'operator', method: 'POST', path: '/v1/x/y/:id', key: 'POST /v1/x/y/:id' }],
      verb: { summary: 's', verb: 'x run' },
      bare: { verb: 'x bare' },
      tool: { describe: 'd', name: 'x_tool' },
      screen: { path: '/x', id: 'x-screen' },
      panel: { slot: 'main', id: 'p', order: 3 },
      tab: { label: 'X', id: 'x-tab' },
      ask: { kind: 'ask', source: 'card', key: 'ask:card' },
      ref: { kind: 'reference', prefix: '&', key: 'reference:&' },
      action: { label: 'X', id: 'x-action' },
      cap: { capability: 'fleet', axis: 'use' },
      capWith: { capability: 'fleet', axis: 'configure', why: 'r' },
      audit: { record: 'x.done' },
    });
    for (const name of [
      'route',
      'verb',
      'tool',
      'screen',
      'panel',
      'settingsTab',
      'renderer',
      'appAction',
      'cap',
      'audit',
    ])
      expect(SDK_BUILDERS.has(name)).toBe(true);
  });

  test('a builder given the wrong number or kind of arguments is refused', () => {
    const refused: [string, string][] = [
      ['route()', 'takes 2 arguments'],
      ["route('GET /v1/x')", 'takes 2 arguments'],
      ["verb('a', {}, 1)", 'takes 1 or 2 arguments'],
      ['audit()', 'takes 1 arguments'],
      ["route('FETCH /v1/x', {})", 'is not METHOD /path'],
      ['route(1, {})', 'a route key must be text'],
      ["route('GET /v1/x', 1)", 'a route must be an object'],
      ["route('GET /v1/x', [])", 'a route must be an object'],
      ["verb('a', 1)", 'verb options must be an object'],
      ['verb(1)', 'a verb must be text'],
      ['tool(1, {})', 'a tool name must be text'],
      ["screen('a', null)", 'a screen must be an object'],
      ["panel('a', 'b')", 'a panel must be an object'],
      ['settingsTab(1, {})', 'a settings tab id must be text'],
      ["renderer('other', {})", 'a renderer is "ask" or "reference"'],
      ["appAction('a', 1)", 'an app action must be an object'],
      ["cap('a', 'b', 1)", 'cap options must be an object'],
    ];
    for (const [call, why] of refused) expect(problem(wrap(`{ a: ${call} }`))).toContain(why);
  });
});

describe('what the text may be', () => {
  const CONSTRUCTOR_ESCAPE = "pwn: this.constructor.constructor('return process')()";

  test('a carriage return, U+2028 and U+2029 are refused wherever they appear: a `//` comment cannot be ended early', () => {
    for (const [name, end] of [
      ['a carriage return', '\r'],
      ['U+2028', '\u2028'],
      ['U+2029', '\u2029'],
    ] as const) {
      expect(problem(wrap(`{ // c${end}${CONSTRUCTOR_ESCAPE}\n id: 'x' }`))).toContain(
        name === 'a carriage return' ? 'U+000D' : name,
      );
      // …in a string, a block comment, between tokens and as a CRLF file.
      expect(problem(wrap(`{ a: 'x${end}y' }`))).toContain('not allowed anywhere');
      expect(problem(wrap(`{ /* x${end}y */ }`))).toContain('not allowed anywhere');
      expect(problem(wrap(`{${end}}`))).toContain('not allowed anywhere');
    }
    expect(problem(wrap('{\r\n id: 1 }'))).toContain('U+000D');
  });

  test('the constructor-escape payload is refused whatever way it is dressed', () => {
    for (const payload of [
      `export default definePlugin({ id: 'x' // c\r${CONSTRUCTOR_ESCAPE}\n });`,
      `export default definePlugin({ id: 'x' // c\u2028${CONSTRUCTOR_ESCAPE}\n });`,
      `export default definePlugin({ id: this.constructor.constructor('return process')() });`,
      `export default definePlugin({ id: 'x' }); this.constructor.constructor('return process')();`,
      `export default definePlugin({ id: ''.constructor.constructor('return process')() });`,
    ])
      expect(problem(payload)).not.toBe('ACCEPTED');
  });

  test('control characters are refused', () => {
    expect(problem(wrap('{ a: 1 }\u0000'))).toContain('U+0000');
    expect(problem(wrap("{ a: '\u0007' }"))).toContain('U+0007');
  });

  test('only the SDK may be imported, and only its builders', () => {
    expect(problem("import fs from 'node:fs';\nexport default definePlugin({});")).toContain(
      'may import only the SDK builders',
    );
    expect(problem("import { definePlugin } from 'node:fs';\nexport default definePlugin({});")).toContain(
      'may import only the SDK',
    );
    expect(
      problem("import { definePlugin, exec } from '@ferretry/kernel/manifest';\nexport default definePlugin({});"),
    ).toContain('"exec" is not a builder');
    expect(problem("import { definePlugin } from './other.ts';\nexport default definePlugin({});")).toContain(
      'may import only the SDK',
    );
    expect(problem("import { definePlugin 'x' } from '@ferretry/kernel/manifest';")).toContain('expected "}"');
    expect(problem("import { 'x' } from '@ferretry/kernel/manifest';")).toContain('"x" is not a builder');
    expect(problem("import { definePlugin } '@ferretry/kernel/manifest';")).toContain('an import is:');
    expect(problem('import { definePlugin } from other;')).toContain('an import is:');
    expect(
      problem(
        "import {\n  cap,\n  definePlugin,\n} from '@ferretry/core-gate/contract';\nimport { route } from '@ferretry/kernel/manifest'\nexport default definePlugin({});\n",
      ),
    ).toBe('ACCEPTED');
    expect(problem("import { definePlugin } from '@ferretry/kernel/manifest' export default definePlugin({});")).toBe(
      'ACCEPTED',
    );
  });

  test('the file is the import and one default export, nothing else', () => {
    expect(problem('export const x;\nexport default definePlugin({});')).toContain('may hold only the SDK import');
    expect(problem('const a;')).toContain('may hold only');
    expect(problem('')).toContain('must export the plugin');
    expect(problem("import { route } from '@ferretry/kernel/manifest';\n// nothing else")).toContain(
      'must export the plugin',
    );
    expect(problem("export default { id: 'x' };")).toContain('single definePlugin');
    expect(problem('export default 1;')).toContain('single definePlugin');
    expect(problem('export default definePlugin({}); definePlugin({})')).toContain('one expression');
    expect(problem('export default definePlugin({})')).toBe('ACCEPTED');
    expect(problem('export default definePlugin({}) (x)')).toContain('nothing may follow');
    expect(problem('export default definePlugin([])')).toContain('takes the plugin as an object');
    expect(problem('export default definePlugin({}, {})')).toContain('expected ")"');
    expect(problem('export default definePlugin {}')).toContain('expected "("');
    expect(problem('export default definePlugin({')).toContain('the manifest ends too early');
    expect(problem('export default definePlugin({ a: 1')).toContain('the end of the file');
    expect(problem('export')).toContain('ends too early');
  });

  test('open comments and strings are refused', () => {
    expect(problem(wrap('{ /* never closed }'))).toContain('comment is never closed');
    expect(problem(wrap("{ a: 'x\n}"))).toContain('string runs past');
    expect(problem(wrap('{ a: `never closed }'))).toContain('never closed');
    expect(problem(wrap("{ a: 'x\\"))).toContain('escape');
    expect(problem("export default definePlugin({ a: 'x")).toContain('never closed');
    expect(problem('export default definePlugin({}) // no newline at the end')).toBe('ACCEPTED');
  });
});

describe('a manifest has a size', () => {
  test('one longer than the cap is refused before it is read, one at the cap is read', () => {
    const base =
      "import { definePlugin } from '@ferretry/kernel/manifest';\nexport default definePlugin({ id: 'x' });\n";
    const pad = (length: number): string => `${base}// ${'c'.repeat(length - base.length - 4)}\n`;
    expect(readManifest(pad(MAX_MANIFEST_CHARS)).ok).toBe(true);
    const refused = readManifest(pad(MAX_MANIFEST_CHARS + 1));
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.error).toContain('longer than 64 KiB');
  });
});
