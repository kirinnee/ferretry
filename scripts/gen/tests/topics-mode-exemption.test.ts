import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { mergeGrantStoresExemption } from '../../validate/merge-grant-stores-exemption.ts';
import { refusal } from '../../validate/context-imports.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/**
 * One test of Topics may import one file of one other package: Asks' daemon half, because a stand-in for it once hid that Asks had
 * not declared the hook of the Topics switch. A second file or a second test in the list turns this red, and so does a list whose
 * file the test no longer imports.
 */
const ROOT = resolve(import.meta.dir, '../../..');
const ws = loadWorkspace(ROOT);
const TEST = 'tests/unit/topics-mode-real-asks.test.ts';
const FILE = 'daemon/index.ts';

const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const topics = pkgOf('@ferretry/plugin-topics');
const asks = pkgOf('@ferretry/core-asks');

/** The import `from` (a file of Topics) would write to reach `file` of `toPkg`. */
const edge = (from: string, toPkg: WorkspacePackage, file: string): ImportEdge => ({
  from,
  fromPkg: topics,
  fromArea: areaOf(topics, from),
  toPkg,
  toArea: areaOf(toPkg, file),
  specifier: relative(dirname(from), file),
  kind: 'import',
  line: 1,
  typeOnly: false,
});

test('the list names exactly this one test and this one file for Topics, read from its own source', () => {
  const source = readFileSync(resolve(ROOT, 'scripts/validate/merge-grant-stores-exemption.ts'), 'utf8');
  const sections = [...source.matchAll(/^ {2}'@ferretry\/plugin-topics': \{\n([\s\S]*?)^ {2}\},$/gm)];
  expect(sections).toHaveLength(1);
  const code = (sections[0]?.[1] ?? '').replace(/^\s*\/\/.*$/gm, '').trim();
  expect(code).toBe(`'${TEST}': { '@ferretry/core-asks': ['${FILE}'] },`);
});

test('no other file of any package opens to that test, and Asks’ daemon half to no other file of Topics', () => {
  const only = resolve(asks.dir, FILE);
  let judged = 0;
  for (const toPkg of ws.packages) {
    if (toPkg.name === topics.name) continue;
    for (const file of sourceFiles(toPkg)) {
      expect(mergeGrantStoresExemption(edge(resolve(topics.dir, TEST), toPkg, file)), file).toBe(file === only);
      judged += 1;
    }
  }
  expect(judged).toBeGreaterThan(1);
  for (const from of sourceFiles(topics)) {
    const allowed = from === resolve(topics.dir, TEST);
    expect(mergeGrantStoresExemption(edge(from, asks, only)), from).toBe(allowed);
    expect(refusal(edge(from, asks, only)) === undefined, from).toBe(allowed);
  }
});

test('the test really imports that file', () => {
  const used = importsOf(ws, resolve(topics.dir, TEST)).filter(
    it => it.toPkg?.name === asks.name && resolve(dirname(it.from), it.specifier) === resolve(asks.dir, FILE),
  );
  expect(used, `${TEST} no longer imports ${FILE} of Asks: take the row out`).toHaveLength(1);
});
