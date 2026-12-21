import { expect, test } from 'bun:test';
import { relative } from 'node:path';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const warden = {
  name: '@ferretry/plugin-warden',
  dir: '/repo/packages/plugins/warden',
  kind: 'plugin',
} as WorkspacePackage;
const mcp = { name: '@ferretry/plugin-mcp', dir: '/repo/packages/plugins/mcp', kind: 'plugin' } as WorkspacePackage;

for (const [source, target, toArea] of [
  ['tests/support/mcp-wrapper.ts', 'daemon/adapters/wrapper-process.ts', 'daemon'],
  ['tests/support/mcp-wrapper.ts', 'daemon/lib/wrapper/lane.ts', 'daemon'],
  ['tests/unit/proof/scenarios/limits-12.test.ts', 'daemon/lib/launch-parts.ts', 'daemon'],
  ['tests/unit/proof/scenarios/limits-12.test.ts', 'daemon/lib/wrapper/directory.ts', 'daemon'],
  ['tests/unit/proof/scenarios/limits-12.test.ts', 'tests/support/wrapper-fakes.ts', 'tests'],
] as const) {
  test(`only ${source} may reach MCP ${target} for the real gateway proof`, () => {
    const from = `${warden.dir}/${source}`;
    const edge: ImportEdge = {
      from,
      fromPkg: warden,
      fromArea: 'tests',
      specifier: relative(from.slice(0, from.lastIndexOf('/')), `${mcp.dir}/${target}`),
      toPkg: mcp,
      toArea,
      kind: 'import',
      line: 1,
      typeOnly: false,
    };
    expect(refusal(edge)).toBeUndefined();
    expect(refusal({ ...edge, typeOnly: true })).toBeUndefined();
    expect(refusal({ ...edge, from: `${warden.dir}/tests/unit/other.test.ts` })).toBeDefined();
    expect(refusal({ ...edge, fromArea: 'daemon' })).toBeDefined();
    expect(refusal({ ...edge, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...edge, toPkg: { ...mcp, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...edge, toArea: (toArea === 'tests' ? 'daemon' : 'tests') as Area })).toBeDefined();
    expect(refusal({ ...edge, specifier: edge.specifier.replace(/[^/]+$/, 'other.ts') })).toBeDefined();
  });
}
