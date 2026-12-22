import { expect, test } from 'bun:test';
import { relative } from 'node:path';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const warden = {
  name: '@ferretry/plugin-warden',
  dir: '/repo/packages/plugins/warden',
  kind: 'plugin',
} as WorkspacePackage;
const mcp = { name: '@ferretry/plugin-mcp', dir: '/repo/packages/plugins/mcp', kind: 'plugin' } as WorkspacePackage;
const SCENARIO = 'tests/unit/proof/scenarios/limits-10.test.ts';

for (const target of ['daemon/lib/launch-parts.ts', 'daemon/features/sign-in-asks/index.ts'] as const) {
  test(`only the limits-10 scenario may reach MCP ${target} for the real sign-in request proof`, () => {
    const from = `${warden.dir}/${SCENARIO}`;
    const edge: ImportEdge = {
      from,
      fromPkg: warden,
      fromArea: 'tests',
      specifier: relative(from.slice(0, from.lastIndexOf('/')), `${mcp.dir}/${target}`),
      toPkg: mcp,
      toArea: 'daemon',
      kind: 'import',
      line: 1,
      typeOnly: false,
    };
    expect(refusal(edge)).toBeUndefined();
    expect(refusal({ ...edge, from: `${warden.dir}/tests/unit/proof/scenarios/limits-11.test.ts` })).toBeDefined();
    expect(refusal({ ...edge, from: `${warden.dir}/tests/unit/other.test.ts` })).toBeDefined();
    expect(refusal({ ...edge, fromArea: 'daemon' })).toBeDefined();
    expect(refusal({ ...edge, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...edge, toPkg: { ...mcp, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...edge, toArea: 'tests' })).toBeDefined();
    expect(refusal({ ...edge, specifier: edge.specifier.replace(/[^/]+$/, 'other.ts') })).toBeDefined();
  });
}
