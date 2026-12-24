import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * A test that stubs a method of a DOM prototype and puts it back by plain assignment (`HTMLElement.prototype.scrollTo = saved`)
 * leaves an OWN property there when the method really lived on a parent prototype: from then on it hides what another file
 * in the same process stubs on that parent, and the other file passes or fails by the order the files ran in. The way back is
 * `rememberOwn` (`@ferretry/std/testing/own-property`): the same own property, or none. This file refuses the plain form.
 */

/** `Something.prototype.name = identifier;`, an assignment of a variable (a restore, or a stub kept in a variable). */
const PLAIN_RESTORE =
  /^\s*(?:if \([^)]*\) )?[A-Z]\w*\.prototype\.\w+\s*=\s*(?!(?:undefined|null|true|false|function|async|new)\b)[A-Za-z_$][\w$]*(?:\.[\w$]+)*\s*;/u;

/** The lines of a test file that restore (or assign a variable) by plain assignment, when the file does not use `rememberOwn`. */
const plainRestoreLines = (source: string): number[] => {
  if (source.includes('rememberOwn(')) return [];
  const lines = source.split('\n');
  const hits: number[] = [];
  for (const [index, line] of lines.entries()) if (PLAIN_RESTORE.test(line)) hits.push(index + 1);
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

  it('should leave a stub that is written out, and a file that puts things back with rememberOwn', () => {
    expect(plainRestoreLines('HTMLElement.prototype.scrollTo = function () {};\n')).toEqual([]);
    expect(plainRestoreLines('HTMLElement.prototype.scrollTo = () => undefined;\n')).toEqual([]);
    expect(plainRestoreLines('HTMLElement.prototype.attachShadow = undefined as unknown as never;\n')).toEqual([]);
    expect(
      plainRestoreLines("const back = rememberOwn(Element.prototype, 'x');\nElement.prototype.x = fake;\n"),
    ).toEqual([]);
  });
});

describe('every test file', () => {
  it('should put a stubbed DOM prototype method back with rememberOwn, never by plain assignment', () => {
    const root = resolve(import.meta.dir, '../../../..');
    const listed = Bun.spawnSync(
      ['git', 'ls-files', '-co', '--exclude-standard', '-z', '--', 'packages/*.test.ts', 'packages/*.test.tsx'],
      {
        cwd: root,
      },
    );
    expect(listed.exitCode).toBe(0);
    const files = listed.stdout
      .toString()
      .split('\0')
      .filter(path => path !== '' && !path.includes('/node_modules/'));
    expect(files.length).toBeGreaterThan(500);
    const offences: string[] = [];
    for (const file of files) {
      for (const line of plainRestoreLines(readFileSync(resolve(root, file), 'utf8'))) offences.push(`${file}:${line}`);
    }
    expect(offences).toEqual([]);
  });
});
