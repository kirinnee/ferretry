import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import {
  RULES_ITEM_SCENE,
  RULES_ITEM_SCENE_FILES,
  rulesItemSceneExemption,
} from '../../validate/rules-item-scene-exemption.ts';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const pkg = ws.byName(name);
  if (pkg === undefined) throw new Error(`no package ${name}`);
  return pkg;
};
const app = pkgOf('@ferretry/app');
const scene = resolve(app.dir, RULES_ITEM_SCENE);
const allowed = RULES_ITEM_SCENE_FILES.map(([name, file]) => resolve(pkgOf(name).dir, file));
const edge = (source: string, toPkg: WorkspacePackage, file: string): ImportEdge => ({
  from: source,
  fromPkg: app,
  fromArea: areaOf(app, source),
  toPkg,
  toArea: areaOf(toPkg, file),
  specifier: relative(dirname(source), file),
  kind: 'import',
  line: 1,
  typeOnly: false,
});

test('only the nine named real composition pieces are reachable by this one scene', () => {
  expect(allowed).toHaveLength(9);
  for (const target of ws.packages) {
    if (target.name === app.name) continue;
    for (const file of sourceFiles(target))
      expect(rulesItemSceneExemption(edge(scene, target, file)), file).toBe(allowed.includes(file));
  }
});

test('no other shell file can use the scene exemption, including production code', () => {
  for (const source of sourceFiles(app))
    for (const [name, file] of RULES_ITEM_SCENE_FILES) {
      const target = pkgOf(name);
      expect(rulesItemSceneExemption(edge(source, target, resolve(target.dir, file))), source).toBe(source === scene);
    }
});

test('the real scene uses every listed piece and the architecture check accepts each edge', () => {
  const edges = importsOf(ws, scene).filter(it => allowed.includes(resolve(dirname(it.from), it.specifier)));
  expect(edges).toHaveLength(9);
  for (const it of edges) expect(refusal(it), it.specifier).toBeUndefined();
});
