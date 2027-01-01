import { expect, test } from 'bun:test';
import { dirname, relative, resolve } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import { areaOf, type ImportEdge } from '../lib/imports.ts';
import { loadWorkspace, sourceFiles, type WorkspacePackage } from '../lib/workspace.ts';

/** The walk of the Board's answer and the Warden's words may reach exactly two files of the Board; nobody else may, and nothing else. */
const ws = loadWorkspace(resolve(import.meta.dir, '../../..'));
const pkgOf = (name: string): WorkspacePackage => {
  const found = ws.byName(name);
  if (found === undefined) throw new Error(`no package ${name}`);
  return found;
};
const warden = pkgOf('@ferretry/plugin-warden');
const board = pkgOf('@ferretry/plugin-board');
const WALK = 'tests/unit/why-stands-walk.test.ts';
const TWO = ['daemon/lib/board/index.ts', 'tests/support/board.ts'];

const edgeTo = (file: string, source = WALK): ImportEdge => {
  const from = resolve(warden.dir, source);
  const target = resolve(board.dir, file);
  return {
    from,
    fromPkg: warden,
    fromArea: areaOf(warden, from),
    toPkg: board,
    toArea: areaOf(board, target),
    specifier: relative(dirname(from), target),
    kind: 'import',
    line: 1,
    typeOnly: false,
  };
};

test('the walk may import its two files of the Board, and no other test and no product file may', () => {
  for (const file of TWO) {
    expect(refusal(edgeTo(file))).toBeUndefined();
    expect(refusal(edgeTo(file, 'tests/unit/stuck-work.test.ts'))).toContain('another package');
    expect(refusal(edgeTo(file, 'daemon/lib/stuck-work.ts'))).toContain('another package');
  }
});

test('every other file of the Board’s daemon and tests stays closed to it', () => {
  const open = sourceFiles(board)
    .map(file => relative(board.dir, file))
    .filter(file => /^(daemon|tests)\//u.test(file) && refusal(edgeTo(file)) === undefined);
  expect(open.sort()).toEqual([...TWO].sort());
});
