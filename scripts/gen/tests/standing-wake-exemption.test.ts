import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import {
  STANDING_WAKE_FILES,
  STANDING_WAKE_TEST,
  standingWakeExemption,
} from '../../validate/standing-wake-exemption.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/** One test of Conversation may import three files of Asks. A fourth file or a second test turns this red, and so does a file the test no longer imports. */
const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const conversation = pkgOf('@ferretry/plugin-conversation');
const asks = pkgOf('@ferretry/core-asks');
const from = resolve(conversation.dir, STANDING_WAKE_TEST);
const THREE = ['daemon/lib/drainer.ts', 'daemon/lib/store/outbox-tries.ts', 'tests/support/daemon/asks-db-rig.ts'].map(
  file => resolve(asks.dir, file),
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

test('the list is these three files of Asks and no other file of any package', () => {
  expect(STANDING_WAKE_FILES.map(file => resolve(asks.dir, file))).toEqual(THREE);
  let judged = 0;
  for (const toPkg of ws.packages) {
    if (toPkg.name === conversation.name) continue;
    for (const file of sourceFiles(toPkg)) {
      expect(standingWakeExemption(edge(from, toPkg, file)), file).toBe(THREE.includes(file));
      judged += 1;
    }
  }
  expect(judged).toBeGreaterThan(THREE.length);
});

test('no other file of Conversation may import them', () => {
  for (const source of sourceFiles(conversation))
    for (const file of THREE) expect(standingWakeExemption(edge(source, asks, file)), source).toBe(source === from);
  for (const file of THREE) expect(refusal(edge(from, asks, file)), file).toBeUndefined();
});

test('the test really imports each of them', () => {
  const used = importsOf(ws, from).flatMap(it =>
    it.toPkg?.name === asks.name ? [resolve(dirname(it.from), it.specifier)] : [],
  );
  for (const file of THREE) expect(used, `${file} is not imported any more: take it off the list`).toContain(file);
});
