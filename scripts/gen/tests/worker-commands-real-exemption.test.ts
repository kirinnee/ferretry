import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import { workerCommandsRealExemption } from '../../validate/worker-commands-real-exemption.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/** One integration file of the command line may import four files of Remotes. A fifth file, or a second test, turns this red, and so does one it no longer imports. */
const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const remotes = pkgOf('@ferretry/plugin-remotes');
const here = resolve(ws.root, 'packages/cli/tests/integration/worker-commands-real-daemon.test.ts');
const cli = ws.packages.find(each => here.startsWith(`${each.dir}/`)) as WorkspacePackage;
const FOUR = [
  'agent/commands/owner.ts',
  'agent/key-file.ts',
  'tests/support/owner-passkey.ts',
  'tests/support/real-command-worker.ts',
].map(file => resolve(remotes.dir, file));

const edge = (source: string, toPkg: WorkspacePackage, file: string): ImportEdge => ({
  from: source,
  fromPkg: cli,
  fromArea: areaOf(cli, source),
  toPkg,
  toArea: areaOf(toPkg, file),
  specifier: relative(dirname(source), file),
  kind: 'import',
  line: 1,
  typeOnly: false,
});

test('the list is these four files of Remotes and no other', () => {
  const files = sourceFiles(remotes);
  expect(files.filter(file => workerCommandsRealExemption(edge(here, remotes, file))).sort()).toEqual(FOUR);
  for (const file of FOUR) expect(refusal(edge(here, remotes, file)), file).toBeUndefined();
});

test('no other file of the command line may import them', () => {
  const sources = sourceFiles(cli);
  expect(sources).toContain(here);
  for (const source of sources)
    for (const file of FOUR)
      expect(workerCommandsRealExemption(edge(source, remotes, file)), source).toBe(source === here);
});

test('the file imports all four today', () => {
  const used = importsOf(ws, here).filter(each => workerCommandsRealExemption(each));
  expect(used.map(each => resolve(dirname(here), each.specifier)).sort()).toEqual(FOUR);
});
