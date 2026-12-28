import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * A test that stubs a method of a DOM prototype and puts it back by plain assignment (`HTMLElement.prototype.scrollTo = saved`)
 * leaves an OWN property there when the method really lived on a parent prototype: from then on it hides what another file
 * in the same process stubs on that parent, and the other file passes or fails by the order the files ran in. The way back is
 * `rememberOwn` (`@ferretry/std/testing/own-property`): the same own property, or none. This file refuses the plain form.
 */

/**
 * `Element.prototype.name = identifier;`, an assignment of a variable (a restore, or a stub kept in a variable), on a DOM class
 * whose methods mostly live on a PARENT prototype. Classes that own their methods (Buffer, String, Storage) are not meant.
 */
const PLAIN_RESTORE =
  /^\s*(?:if \([^)]*\) )?(?:HTML\w*Element|SVG\w*Element|Element|Node|CharacterData|Range|Document|EventTarget)\.prototype\.\w+\s*=\s*(?!(?:undefined|null|true|false|function|async|new)\b)[A-Za-z_$][\w$]*(?:\.[\w$]+)*\s*;/u;

/** A name that holds such a prototype (`const proto = HTMLElement.prototype as …;`): an assignment through it is the same slip. */
const KEPT_PROTOTYPE =
  /\b(?:const|let)\s+(\w+)(?:\s*:[^=]+)?\s*=\s*(?:window\.)?(?:HTML\w*Element|SVG\w*Element|Element|Node|CharacterData|Range|Document|EventTarget)\.prototype\b(?!\.)/gu;

/** The assignment of a variable through one of these names. */
const restoreThrough = (names: readonly string[]): RegExp =>
  new RegExp(
    `^\\s*(?:(?:else )?if \\([^)]*\\) |else )?(?:${names.join('|')})\\.\\w+\\s*=\\s*(?!(?:undefined|null|true|false|function|async|new)\\b)[A-Za-z_$][\\w$]*(?:\\.[\\w$]+)*\\s*;`,
    'u',
  );

/** The lines of a test file that restore (or assign a variable) by plain assignment, when the file does not use `rememberOwn`. */
const plainRestoreLines = (source: string): number[] => {
  if (source.includes('rememberOwn(')) return [];
  const lines = source.split('\n');
  const names = [...new Set([...source.matchAll(KEPT_PROTOTYPE)].map(([, name = '']) => name))];
  const through = names.length === 0 ? undefined : restoreThrough(names);
  const hits: number[] = [];
  for (const [index, line] of lines.entries())
    if (PLAIN_RESTORE.test(line) || through?.test(line) === true) hits.push(index + 1);
  return hits;
};

describe('plainRestoreLines', () => {
  it('should flag a plain restore of a prototype method', () => {
    expect(
      plainRestoreLines('const was = HTMLElement.prototype.scrollTo;\nHTMLElement.prototype.scrollTo = was;\n'),
    ).toEqual([2]);
    expect(
      plainRestoreLines('  if (original !== undefined) HTMLElement.prototype.getBoundingClientRect = original;\n'),
    ).toEqual([1]);
    expect(plainRestoreLines('    Element.prototype.scrollIntoView = originals.scrollIntoView;\n')).toEqual([1]);
  });

  it('should flag a plain restore through a name that holds the prototype', () => {
    const kept =
      'const proto = HTMLElement.prototype as { scrollIntoView?: () => void };\nconst was = proto.scrollIntoView;\n';
    expect(plainRestoreLines(`${kept}else proto.scrollIntoView = was;\n`)).toEqual([3]);
    expect(
      plainRestoreLines(`${kept}proto.scrollIntoView = function () {};\nproto.scrollIntoView = () => undefined;\n`),
    ).toEqual([]);
    expect(plainRestoreLines('const proto = Storage.prototype;\nproto.getItem = was;\n')).toEqual([]);
    expect(plainRestoreLines('const width = HTMLElement.prototype.offsetWidth;\nwidth.value = was;\n')).toEqual([]);
  });

  it('should leave a stub that is written out, and a file that puts things back with rememberOwn', () => {
    expect(plainRestoreLines('HTMLElement.prototype.scrollTo = function () {};\n')).toEqual([]);
    expect(plainRestoreLines('    String.prototype.localeCompare = original;\n')).toEqual([]); // an own method: a plain restore is right
    expect(plainRestoreLines('HTMLElement.prototype.scrollTo = () => undefined;\n')).toEqual([]);
    expect(plainRestoreLines('HTMLElement.prototype.attachShadow = undefined as unknown as never;\n')).toEqual([]);
    expect(
      plainRestoreLines("const back = rememberOwn(Element.prototype, 'x');\nElement.prototype.x = fake;\n"),
    ).toEqual([]);
  });
});

/** Every `*.test.ts(x)` below a folder, not entering node_modules or a build folder. */
const testFilesUnder = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'dist' ? [] : testFilesUnder(join(folder, entry.name));
    }
    return /\.test\.tsx?$/u.test(entry.name) ? [join(folder, entry.name)] : [];
  });

describe('every test file', () => {
  it('should put a stubbed DOM prototype method back with rememberOwn, never by plain assignment', () => {
    const root = resolve(import.meta.dir, '../../../..');
    const files = testFilesUnder(join(root, 'packages')).map(path => path.slice(root.length + 1));
    expect(files.length).toBeGreaterThan(500);
    const offences: string[] = [];
    for (const file of files) {
      for (const line of plainRestoreLines(readFileSync(resolve(root, file), 'utf8'))) offences.push(`${file}:${line}`);
    }
    expect(offences).toEqual([]);
  });
});
