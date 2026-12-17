import { describe, expect, test } from 'bun:test';
import { prepareManifest, SDK_BUILDERS } from '../../daemon/lib/manifest-source.ts';
import { starterFiles } from '../../daemon/lib/starter.ts';

const text = (value: Uint8Array | undefined): string => new TextDecoder().decode(value);
const problem = (source: string): string => {
  const prepared = prepareManifest(source);
  return 'problem' in prepared ? prepared.problem : 'ACCEPTED';
};
const wrap = (body: string): string =>
  `import { definePlugin, route } from '@ferretry/kernel/manifest';\nexport default definePlugin(${body});`;

describe('manifest.ts must be data', () => {
  test('every starter a person can write is accepted', () => {
    for (const shape of ['daemon', 'client', 'both'] as const) {
      const prepared = prepareManifest(text(starterFiles('standup', shape).get('manifest.ts')));
      expect('expression' in prepared).toBe(true);
    }
  });

  test('literals, builders, comments, template text without substitution and numbers pass', () => {
    const body = `{ // a comment
      id: 'x', /* block */ version: "1.0.0", n: -1.5e3, ok: true, no: false, nothing: null,
      text: \`two
lines\`, 'quoted-key': [1, 2, { a: route('GET /v1/x/y', { minimum: 'operator' }) }],
    }`;
    expect(problem(wrap(body))).toBe('ACCEPTED');
  });

  test('anything a program could compute with is refused', () => {
    const refused: [string, RegExp][] = [
      ['{ a: process.env }', /"\." is not allowed|"process"/u],
      ['{ a: x }', /"x" is not allowed/u],
      ['{ a: fetch(1) }', /"fetch" is not allowed/u],
      ['{ a: () => 1 }', /"=" is not allowed/u],
      ['{ a: 1 + 2 }', /"\+" is not allowed/u],
      ['{ a: `${1}` }', /substitutes/u],
      ['{ ...other }', /"\." is not allowed/u],
      ['{ a: /re/ }', /"\/" is not allowed/u],
      ['{ a: b ? 1 : 2 }', /"b" is not allowed|"\?" is not allowed/u],
      ['{ [process]: 1 }', /"process" is not allowed/u],
      ['{ a }', /"a" is not allowed/u],
      ['{ \\u0070rocess: 1 }', /"\\" is not allowed/u],
      ['{ get a() {} }', /"get" is not allowed/u],
      ['{ a: new Function(1) }', /"new" is not allowed/u],
    ];
    for (const [body, why] of refused) expect(problem(wrap(body))).toMatch(why);
  });

  test('only the SDK may be imported, and only its builders', () => {
    expect(problem("import fs from 'node:fs';\nexport default definePlugin({});")).toContain(
      'may hold only the SDK import',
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
    expect(SDK_BUILDERS.has('definePlugin')).toBe(true);
  });

  test('the file is the import and one default export, nothing else', () => {
    expect(problem('export const x = 1;\nexport default definePlugin({});')).toMatch(/not allowed|may hold only/u);
    expect(problem('const a = 1;')).toContain('must export the plugin');
    expect(problem("export default { id: 'x' };")).toContain('single definePlugin');
    expect(problem('export default definePlugin({}); definePlugin({})')).toContain('one expression');
    expect(problem('export default definePlugin({})')).toBe('ACCEPTED');
    expect(problem('export default definePlugin({}) (x)')).toMatch(/not allowed|single/u);
  });

  test('open comments and strings are refused', () => {
    expect(problem(wrap('{ /* never closed }'))).toContain('comment is never closed');
    expect(problem(wrap("{ a: 'x\n}"))).toContain('string runs past');
    expect(problem(wrap('{ a: `never closed }'))).toContain('never closed');
    expect(problem(wrap("{ a: 'x\\"))).toContain('never closed');
  });

  test('the expression handed on is the default export, without its semicolon', () => {
    const prepared = prepareManifest(wrap("{ id: 'x' }"));
    expect(prepared).toEqual({ expression: "definePlugin({ id: 'x' })" });
  });
});
