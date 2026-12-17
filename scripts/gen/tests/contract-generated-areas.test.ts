/**
 * `context-imports` over the real workspace: an IMPORT of the types a contract keeps in its OWN generated folder
 * (`contract/<folder>/generated/<version>/…`, the Codex app-server wire) is an import of the contract, so a half may
 * make it; the files themselves stay the generator's output for every other check, and no other generated folder
 * changes meaning.
 */
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { type ImportEdge, areaOf, resolveSpecifier } from '../lib/imports.ts';
import { loadWorkspace } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const ws = loadWorkspace(join(import.meta.dir, '..', '..', '..'));
const codex = ws.byId('codex');
if (codex === undefined) throw new Error('no codex package');

const edge = (fromFile: string, specifier: string): ImportEdge => {
  const from = join(codex.dir, fromFile);
  return {
    from,
    fromPkg: codex,
    fromArea: areaOf(codex, from),
    specifier,
    line: 1,
    typeOnly: true,
    kind: 'import',
    ...resolveSpecifier(ws, from, specifier),
  };
};

const wire = '../../../contract/app-server/generated/0.174.0/index.ts';

test("an import of a contract's nested generated folder lands in the contract; the files stay generated", () => {
  expect(edge('daemon/lib/app-server/events.ts', wire).toArea).toBe('contract');
  expect(areaOf(codex, join(codex.dir, 'contract/app-server/generated/0.174.0/index.ts'))).toBe('generated');
  expect(areaOf(codex, join(codex.dir, 'contract/app-server/generated/0.174.0/v2/Turn.ts'))).toBe('generated');
});

test("only that folder: the generator's own barrels and a half's generated folder are not the contract", () => {
  expect(edge('daemon/lib/app-server/events.ts', '../../../contract/generated/slots.ts').toArea).toBe('generated');
  expect(edge('app/index.ts', '../daemon/generated/features.ts').toArea).toBe('generated');
});

test('contract/testing is not a place a half may import generated files from', () => {
  expect(edge('daemon/lib/app-server/events.ts', '../../../contract/testing/generated/x.ts').toArea).toBe('generated');
  expect(refusal(edge('daemon/lib/app-server/events.ts', '../../../contract/testing/generated/x.ts'))).toContain(
    'imports its own',
  );
});

test("the daemon half may import the wire types, and another half's generated folder is still refused", () => {
  expect(refusal(edge('daemon/lib/app-server/events.ts', wire))).toBeUndefined();
  expect(refusal(edge('app/index.ts', '../daemon/generated/features.ts'))).toContain('imports its own');
});
