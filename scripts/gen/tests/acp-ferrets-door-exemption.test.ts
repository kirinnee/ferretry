import { expect, test } from 'bun:test';
import { relative } from 'node:path';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const acp = { name: '@ferretry/plugin-acp', dir: '/repo/packages/plugins/acp', kind: 'plugin' } as WorkspacePackage;
const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const edge = (file: string): ImportEdge => ({
  from: `${acp.dir}/tests/integration/stop-held-through-ferrets.test.ts`,
  fromPkg: acp,
  fromArea: 'tests',
  specifier: relative(`${acp.dir}/tests/integration`, `${ferrets.dir}/${file}`),
  toPkg: ferrets,
  toArea: 'daemon',
  kind: 'import',
  line: 1,
  typeOnly: false,
});

for (const file of ['daemon/lib/ferrets/harness-facade.ts', 'daemon/lib/ferrets/stop-first.ts']) {
  test(`only the named ACP integration test may reach Ferrets ${file}`, () => {
    const allowed = edge(file);
    expect(refusal(allowed)).toBeUndefined();
    expect(refusal({ ...allowed, from: `${acp.dir}/tests/integration/other.test.ts` })).toBeDefined();
    expect(refusal({ ...allowed, from: `${acp.dir}/daemon/x.ts`, fromArea: 'daemon' })).toBeDefined();
    expect(refusal({ ...allowed, fromPkg: { ...acp, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...allowed, toPkg: { ...ferrets, name: '@ferretry/core-other' } })).toBeDefined();
  });
}

test('the exemption opens no other Ferrets file', () => {
  expect(refusal(edge('daemon/lib/ferrets/service.ts'))).toBeDefined();
});
