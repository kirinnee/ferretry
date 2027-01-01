import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import { NOTICE_WORDS_TEST, NOTICE_WRITERS, noticeWordsExemption } from '../../validate/notice-words-exemption.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/** One test of Conversation may import the files that word a notice. A second test turns this red, and so does a file the test no longer imports. */
const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const conversation = pkgOf('@ferretry/plugin-conversation');
const from = resolve(conversation.dir, NOTICE_WORDS_TEST);
const writers = Object.entries(NOTICE_WRITERS).flatMap(([name, files]) =>
  files.map(file => ({ pkg: pkgOf(name), file: resolve(pkgOf(name).dir, `daemon/lib/${file}.ts`) })),
);

/** The import `source` (a file of Conversation) would write to reach `file` of `toPkg`. */
const edge = (source: string, toPkg: WorkspacePackage, file: string): ImportEdge => ({
  from: source,
  fromPkg: conversation,
  fromArea: areaOf(conversation, source),
  toPkg,
  toArea: areaOf(toPkg, file),
  specifier: relative(dirname(source), file),
  kind: 'import',
  line: 1,
  typeOnly: false,
});

test('the list is the files that word a notice and no other file of any package', () => {
  const listed = new Set(writers.map(({ file }) => file));
  let judged = 0;
  for (const toPkg of ws.packages) {
    if (toPkg.name === conversation.name) continue;
    for (const file of sourceFiles(toPkg)) {
      expect(noticeWordsExemption(edge(from, toPkg, file)), file).toBe(listed.has(file));
      judged += 1;
    }
  }
  expect(judged).toBeGreaterThan(listed.size);
});

test('no other file of Conversation may import them', () => {
  for (const source of sourceFiles(conversation))
    for (const { pkg, file } of writers)
      expect(noticeWordsExemption(edge(source, pkg, file)), source).toBe(source === from);
  for (const { pkg, file } of writers) expect(refusal(edge(from, pkg, file)), file).toBeUndefined();
});

test('the test really imports each of them', () => {
  const used = importsOf(ws, from).map(it => resolve(dirname(it.from), it.specifier));
  for (const { file } of writers)
    expect(used, `${file} is not imported any more: take it off the list`).toContain(file);
});
