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
const ferrets = {
  name: '@ferretry/core-ferrets',
  dir: '/repo/packages/core/ferrets',
  kind: 'core',
} as WorkspacePackage;
const tidy = { name: '@ferretry/plugin-tidy', dir: '/repo/packages/plugins/tidy', kind: 'plugin' } as WorkspacePackage;
const from = `${warden.dir}/tests/integration/worktree-trash-proof.test.ts`;
const edge = (toPkg: WorkspacePackage, file: string, toArea: Area): ImportEdge => ({
  from,
  fromPkg: warden,
  fromArea: 'tests',
  specifier: relative(`${warden.dir}/tests/integration`, `${toPkg.dir}/${file}`),
  toPkg,
  toArea,
  kind: 'import',
  line: 1,
  typeOnly: false,
});

for (const [pkg, file, area] of [
  [ferrets, 'daemon/modules/worktrees.ts', 'daemon'],
  [ferrets, 'daemon/adapters/worktrees/quarantine.ts', 'daemon'],
  [ferrets, 'daemon/lib/worktrees/ferret-folders.ts', 'daemon'],
  [ferrets, 'daemon/lib/worktrees/trash-policy.ts', 'daemon'],
  [ferrets, 'daemon/lib/worktrees/types.ts', 'daemon'],
  [ferrets, 'tests/support/daemon/worktree-world.ts', 'tests'],
  [ferrets, 'tests/integration/daemon/support/repository.ts', 'tests'],
  [tidy, 'daemon/lib/worktrees/service.ts', 'daemon'],
] as const) {
  test(`only the named Warden proof may reach ${pkg.name} ${file}`, () => {
    const allowed = edge(pkg, file, area);
    expect(refusal(allowed)).toBeUndefined();
    expect(refusal({ ...allowed, typeOnly: true })).toBeUndefined();
    expect(refusal({ ...allowed, from: `${warden.dir}/tests/integration/other.test.ts` })).toBeDefined();
    expect(refusal({ ...allowed, from: `${warden.dir}/daemon/trash.ts`, fromArea: 'daemon' })).toBeDefined();
    expect(refusal({ ...allowed, fromPkg: { ...warden, name: '@ferretry/plugin-other' } })).toBeDefined();
    expect(refusal({ ...allowed, toPkg: { ...pkg, name: '@ferretry/other' } })).toBeDefined();
    expect(refusal({ ...allowed, specifier: `${allowed.specifier}.other` })).toBeDefined();
  });
}
