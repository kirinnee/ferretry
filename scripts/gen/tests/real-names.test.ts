/**
 * `real-names`: the guard that keeps a real name out of the repository without holding the name in clear text.
 * Every word used here is INVENTED ("zorblax", "quillon"): the test must not itself carry a real name. What is proven:
 * a listed word is found in any case and inside a compound; a shape is found with no list at all; the repository's own
 * address and a file's counted allowance pass; and, the point of the guard, a RED run prints file, line and rule and
 * never the word or the value, because CI logs are public.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hashWord, hitsIn, judge, wordsOf } from '../../validate/real-names-core.ts';
import { check } from '../../validate/real-names.ts';
import { contextFor } from '../lib/check.ts';

// The shapes are built from parts, so this file does not itself hold one.
const HOST = ['ip', '172', '31', '4', '9'].join('-');
const LAPTOP = ['AMER', 'ZQ7W2K9M4P'].join('-');
const temps: string[] = [];
afterAll(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
});

const HASHES = new Set([hashWord('zorblax'), hashWord('quillon')]);
const lists = (allow: Record<string, number> = {}) => ({ hashes: HASHES, allow: new Map(Object.entries(allow)) });

async function planted(
  files: Record<string, string>,
  words: string[] = ['zorblax'],
  extra: Record<string, string> = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'real-names-'));
  temps.push(root);
  const all: Record<string, string> = {
    ...files,
    'scripts/validate/real-names.hashes.json': JSON.stringify({ hashes: words.map(hashWord) }),
    'scripts/validate/real-names.allow.json': JSON.stringify({ allow: {} }),
    ...extra,
  };
  for (const [path, text] of Object.entries(all)) if (text === '') delete all[path]; // an empty text plants a MISSING file
  for (const [path, text] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

describe('real-names: what it finds', () => {
  test('should find a listed word in any case, in a snake or camel compound, and name only file and line', () => {
    const files = new Map([
      ['a.ts', 'const ok = 1;\nconst x = "ZorBlax";\nconst SUDO_ZORBLAX = 1;\nconst ownerZorblax = 2;\n'],
    ]);
    const found = judge(files, lists());
    expect(found.map(f => f.where)).toEqual(['a.ts:2', 'a.ts:3', 'a.ts:4']);
    for (const f of found) expect(JSON.stringify(f).toLowerCase()).not.toContain('zorblax');
  });

  test('should find two listed words on one line and not a longer word that only contains one', () => {
    expect(hitsIn('quillon and zorblax', HASHES)).toHaveLength(2);
    expect(hitsIn('zorblaxer and quillons', HASHES)).toHaveLength(0);
    expect(wordsOf('ownerZorblax').map(w => w.word)).toEqual(['ownerZorblax', 'owner', 'Zorblax']);
  });

  test('should find a machine host name and a laptop name by their shape, and let an invented host pass', () => {
    const found = hitsIn(
      [`host ${HOST} here`, 'host ip-198-51-17-44 and ip-10-0-0-7 are invented', `laptop ${LAPTOP}`].join('\n'),
      new Set(),
    );
    expect(found).toEqual([
      { line: 1, rule: 'host-name-shape' },
      { line: 3, rule: 'laptop-name-shape' },
    ]);
  });

  test('should let the repository own address through and stop the same word anywhere else', () => {
    const address = 'https://github.com/zorblax/ferretry/pull/1 and zorblax/Ferretry and zorblax\\/ferretry';
    expect(hitsIn(address, HASHES)).toHaveLength(0);
    expect(hitsIn('https://github.com/zorblax/other', HASHES)).toHaveLength(1);
  });

  test('should let a file keep exactly its counted allowance and refuse the hit past it', () => {
    const files = new Map([['b.ts', 'zorblax\nzorblax\nquillon']]);
    expect(judge(files, lists({ 'b.ts': 3 }))).toEqual([]);
    expect(judge(files, lists({ 'b.ts': 2 })).map(f => f.where)).toEqual(['b.ts:3']);
  });

  test('should be red when a file keeps fewer hits than its allowance, so the allowance only goes down', () => {
    const files = new Map([['c.ts', 'zorblax\nplain']]);
    const found = judge(files, lists({ 'c.ts': 2 }));
    expect(found.map(f => f.where)).toEqual(['c.ts']);
    expect(found[0]?.message).toContain('lower the number');
    expect(JSON.stringify(found).toLowerCase()).not.toContain('zorblax');
  });

  test('should be red when an allowance names a file that is not judged', () => {
    const found = judge(new Map([['d.ts', 'plain']]), lists({ 'gone.ts': 1 }));
    expect(found.map(f => f.where)).toEqual(['gone.ts']);
  });
});

describe('real-names: the red output never prints the word', () => {
  test('should print file, line and rule and never the word, from the real command, with exit 1', async () => {
    const root = await planted({
      'src/one.ts': 'export const a = 1;\nexport const owner = "zorblax";\n',
      'src/two.ts': `const host = "${HOST}";\nconst laptop = "${LAPTOP}";\n`,
    });
    const proc = Bun.spawn(['bun', join(import.meta.dir, '..', '..', 'validate', 'real-names.ts'), '--root', root], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const printed = `${out}\n${err}`;
    expect(code).toBe(1);
    expect(printed).toContain('src/one.ts:2');
    expect(printed).toContain('src/two.ts:1');
    expect(printed).toContain('host-name-shape');
    expect(printed).toContain('laptop-name-shape');
    expect(printed.toLowerCase()).not.toContain('zorblax');
    expect(printed).not.toContain('4-9');
    expect(printed).not.toContain(LAPTOP.slice(5));
  });

  test('should pass a root with no hit', async () => {
    const root = await planted({ 'src/clean.ts': 'export const a = "acme";\n' });
    expect(await check.run(contextFor(root))).toEqual([]);
  });
});

describe('real-names: no list is RED, never green', () => {
  const clean = { 'src/clean.ts': 'export const a = 1;\n' };
  const redWith = async (extra: Record<string, string>) => {
    const found = await check.run(contextFor(await planted(clean, ['zorblax'], extra)));
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(f => f.message.includes('no-list'))).toBe(true);
  };

  test('should be red when the hash list is missing', () => redWith({ 'scripts/validate/real-names.hashes.json': '' }));
  test('should be red when the hash list is empty', () =>
    redWith({ 'scripts/validate/real-names.hashes.json': '{"hashes":[]}' }));
  test('should be red when the hash list is not JSON', () =>
    redWith({ 'scripts/validate/real-names.hashes.json': 'nope' }));
  test('should be red when the hash list holds something that is not a hash', () =>
    redWith({ 'scripts/validate/real-names.hashes.json': '{"hashes":["zorblax"]}' }));
  test('should be red when the allowance file is missing', () =>
    redWith({ 'scripts/validate/real-names.allow.json': '' }));
  test('should be red when the allowance file is broken', () =>
    redWith({ 'scripts/validate/real-names.allow.json': '{"allow":[1]}' }));
});

describe('real-names: the lists in this repository', () => {
  test('should hold hashes only, never a word, and 12 hex characters each', async () => {
    const file = join(import.meta.dir, '..', '..', 'validate', 'real-names.hashes.json');
    const parsed = JSON.parse(await Bun.file(file).text()) as { hashes: string[] };
    expect(parsed.hashes.length).toBeGreaterThan(0);
    for (const hash of parsed.hashes) expect(hash).toMatch(/^[0-9a-f]{12}$/u);
  });

  test('should find no real name in this repository beyond each file allowance', async () => {
    const root = join(import.meta.dir, '..', '..', '..');
    expect(await check.run(contextFor(root))).toEqual([]);
  });
});
