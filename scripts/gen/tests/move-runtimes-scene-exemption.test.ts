import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import {
  MOVE_RUNTIMES_SCENE,
  MOVE_RUNTIMES_SCENE_FILES,
  moveRuntimesSceneExemption,
} from '../../validate/move-runtimes-scene-exemption.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/** Runtimes' one Chrome scene may import two files of Ferrets. A third file or a second scene turns this red, and so does a file the scene no longer imports. */
const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const runtimes = pkgOf('@ferretry/plugin-runtimes');
const ferrets = pkgOf('@ferretry/core-ferrets');
const scene = resolve(runtimes.dir, MOVE_RUNTIMES_SCENE);
const TWO = MOVE_RUNTIMES_SCENE_FILES.map(file => resolve(ferrets.dir, file));

/** The import `source` (a file of Runtimes) would write to reach `file` of `toPkg`. */
const edge = (source: string, toPkg: WorkspacePackage, file: string): ImportEdge => ({
  from: source,
  fromPkg: runtimes,
  fromArea: areaOf(runtimes, source),
  toPkg,
  toArea: areaOf(toPkg, file),
  specifier: relative(dirname(source), file),
  kind: 'import',
  line: 1,
  typeOnly: false,
});

test('the list is these two files of Ferrets and no other file of any package', () => {
  expect(TWO).toHaveLength(2);
  let judged = 0;
  for (const toPkg of ws.packages) {
    if (toPkg.name === runtimes.name) continue;
    for (const file of sourceFiles(toPkg)) {
      expect(moveRuntimesSceneExemption(edge(scene, toPkg, file)), file).toBe(TWO.includes(file));
      judged += 1;
    }
  }
  expect(judged).toBeGreaterThan(TWO.length);
});

test('no other file of Runtimes may import them', () => {
  for (const source of sourceFiles(runtimes))
    for (const file of TWO)
      expect(moveRuntimesSceneExemption(edge(source, ferrets, file)), source).toBe(source === scene);
  for (const file of TWO) expect(refusal(edge(scene, ferrets, file)), file).toBeUndefined();
});

test('the scene really imports each of them', () => {
  const used = importsOf(ws, scene).flatMap(it =>
    it.toPkg?.name === ferrets.name ? [resolve(dirname(it.from), it.specifier)] : [],
  );
  for (const file of TWO) expect(used, `${file} is not imported any more: take it off the list`).toContain(file);
});
