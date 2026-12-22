import { expect, test } from 'bun:test';
import { relative } from 'node:path';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const claude = {
  name: '@ferretry/plugin-claude-code',
  dir: '/repo/packages/plugins/claude-code',
  kind: 'plugin',
} as WorkspacePackage;
const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const from = `${claude.dir}/tests/integration/tail-broken-id.test.ts`;
const edge = (file: string, toArea: Area): ImportEdge => ({
  from,
  fromPkg: claude,
  fromArea: 'tests',
  specifier: relative(`${claude.dir}/tests/integration`, `${ferrets.dir}/${file}`),
  toPkg: ferrets,
  toArea,
  kind: 'import',
  line: 1,
  typeOnly: false,
});

for (const [file, area] of [
  ['daemon/lib/tail/runtime.ts', 'daemon'],
  ['daemon/lib/tail-log/writer.ts', 'daemon'],
  ['tests/unit/daemon/tail/masking.ts', 'tests'],
  ['tests/unit/daemon/tail-log/support.ts', 'tests'],
] as const) {
  test(`only the named Claude Code integration test may reach Ferrets ${file}`, () => {
    const allowed = edge(file, area);
    expect(refusal(allowed)).toBeUndefined();
    expect(refusal({ ...allowed, from: `${claude.dir}/tests/integration/other.test.ts` })).toBeDefined();
    expect(refusal({ ...allowed, from: `${claude.dir}/daemon/x.ts`, fromArea: 'daemon' })).toBeDefined();
    expect(refusal({ ...allowed, fromPkg: { ...claude, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...allowed, toPkg: { ...ferrets, name: '@ferretry/core-other' } })).toBeDefined();
  });
}

test('the exemption opens no other Ferrets file', () => {
  expect(refusal(edge('daemon/lib/tail/conversation.ts', 'daemon'))).toBeDefined();
  expect(refusal(edge('daemon/lib/tail-log/reader.ts', 'daemon'))).toBeDefined();
  expect(refusal(edge('tests/unit/tail/support.ts', 'tests'))).toBeDefined();
});
