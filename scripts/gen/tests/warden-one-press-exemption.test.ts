import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { areaOf, type ImportEdge, importsOf } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';
import { wardenOnePressExemption } from '../../validate/warden-one-press-exemption.ts';

/**
 * The one-press act test may reach exactly nine files of three other packages, no more: the list is read from the exemption's own
 * source (so a tenth file turns this red), every real file of those packages but the nine is refused, no other test and no product
 * file gets in, and each of the nine is REALLY imported by that test (so a dropped import turns it red).
 */
const ROOT = resolve(import.meta.dir, '../../..');
const ws = loadWorkspace(ROOT);
const TEST = 'tests/integration/one-press-act.test.ts';

const NINE: readonly (readonly [string, string])[] = [
  ['@ferretry/plugin-access', 'daemon/lib/proof/binary.ts'],
  ['@ferretry/plugin-access', 'daemon/step-up-provider.ts'],
  ['@ferretry/plugin-access', 'tests/support/daemon/step-up-fixture.ts'],
  ['@ferretry/plugin-access', 'tests/support/daemon/passkey-authenticator.ts'],
  ['@ferretry/core-gate', 'daemon/lib/api/admission.ts'],
  ['@ferretry/core-gate', 'daemon/lib/step-up/witness.ts'],
  ['@ferretry/core-gate', 'tests/unit/daemon/support.ts'],
  ['@ferretry/plugin-logins', 'daemon/lib/changes/port.ts'],
  ['@ferretry/plugin-logins', 'daemon/lib/changes/service.ts'],
];

const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const warden = pkgOf('@ferretry/plugin-warden');
const fromFile = resolve(warden.dir, TEST);

const edgeTo = (toPkg: WorkspacePackage, file: string, over: Partial<ImportEdge> = {}): ImportEdge => ({
  from: fromFile,
  fromPkg: warden,
  fromArea: 'tests',
  toPkg,
  toArea: areaOf(toPkg, resolve(toPkg.dir, file)),
  specifier: relative(dirname(fromFile), resolve(toPkg.dir, file)),
  kind: 'import',
  line: 1,
  typeOnly: false,
  ...over,
});

test('the exemption names exactly these nine files, read from its own source: a tenth makes this red', () => {
  const source = readFileSync(resolve(ROOT, 'scripts/validate/warden-one-press-exemption.ts'), 'utf8');
  const listed = [...source.matchAll(/\[\s*'(@ferretry\/[^']+)',\s*'([^']+)'\s*\]/g)].map(
    match => [match[1], match[2]] as const,
  );
  expect(listed).toEqual([...NINE]);
  expect(source).toContain(`const TEST = '${TEST}';`);
});

for (const [name, file] of NINE) {
  test(`only the one-press act test may reach ${name}/${file}`, () => {
    const toPkg = pkgOf(name);
    const allowed = edgeTo(toPkg, file);
    expect(wardenOnePressExemption(allowed)).toBe(true);
    expect(refusal(allowed)).toBeUndefined();
    expect(refusal({ ...allowed, typeOnly: true })).toBeUndefined();
    for (const denied of [
      { ...allowed, from: resolve(warden.dir, 'tests/integration/other.test.ts') },
      { ...allowed, from: resolve(warden.dir, 'tests/unit/one-press-act.test.ts') },
      { ...allowed, from: resolve(warden.dir, 'daemon/lib/one-press-route.ts'), fromArea: 'daemon' as const },
      { ...allowed, fromArea: 'daemon' as const },
      { ...allowed, fromPkg: pkgOf('@ferretry/plugin-runtimes') },
      { ...allowed, toPkg: pkgOf('@ferretry/plugin-runtimes') },
      { ...allowed, specifier: `${allowed.specifier}.other` },
    ]) {
      expect(wardenOnePressExemption(denied)).toBe(false);
      expect(refusal(denied)).toBeDefined();
    }
  });
}

test('any other file of those three packages is refused: only the nine pass', () => {
  const allowedFiles = new Set(NINE.map(([name, file]) => resolve(pkgOf(name).dir, file)));
  let judged = 0;
  for (const name of new Set(NINE.map(([pkg]) => pkg))) {
    const toPkg = pkgOf(name);
    for (const file of sourceFiles(toPkg, { tests: true })) {
      const edge = edgeTo(toPkg, relative(toPkg.dir, file));
      expect(wardenOnePressExemption(edge), file).toBe(allowedFiles.has(file));
      judged += 1;
    }
  }
  expect(judged).toBeGreaterThan(NINE.length);
});

test('each of the nine is really imported by the one-press act test', () => {
  const edges = importsOf(ws, fromFile);
  for (const [name, file] of NINE) {
    const toPkg = pkgOf(name);
    const real = edges.filter(
      edge =>
        edge.toPkg?.name === name &&
        edge.external === undefined &&
        resolve(dirname(edge.from), edge.specifier) === resolve(toPkg.dir, file),
    );
    expect(real.length, `${name}/${file} is no longer imported by ${TEST}`).toBeGreaterThan(0);
    for (const edge of real) expect(wardenOnePressExemption(edge)).toBe(true);
  }
});
