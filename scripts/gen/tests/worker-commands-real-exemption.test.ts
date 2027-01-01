import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import { WORKER_REAL_FILES, workerCommandsRealExemption } from '../../validate/worker-commands-real-exemption.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/** Three integration files of the command line may import four files of Remotes. A fifth file, or another test, turns this red, and so does one they no longer import. */
const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const remotes = pkgOf('@ferretry/plugin-remotes');
const these = WORKER_REAL_FILES.map(file => resolve(ws.root, file));
const [here = ''] = these;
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
  for (const one of these) expect(sources).toContain(one);
  for (const source of sources)
    for (const file of FOUR)
      expect(workerCommandsRealExemption(edge(source, remotes, file)), source).toBe(these.includes(source));
});

test('together they import all four today', () => {
  const used = these.flatMap(one =>
    importsOf(ws, one)
      .filter(each => workerCommandsRealExemption(each))
      .map(each => resolve(dirname(one), each.specifier)),
  );
  expect([...new Set(used)].sort()).toEqual(FOUR);
});
