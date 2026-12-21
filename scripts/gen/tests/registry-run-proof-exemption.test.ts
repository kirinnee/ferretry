import { expect, test } from 'bun:test';
import { dirname, relative } from 'node:path';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';
import { registryRunInstalledExemption } from '../../validate/registry-run-installed-exemption.ts';
import { registryRunPublishExemption } from '../../validate/registry-run-publish-exemption.ts';
import { registryRunNpmExemption } from '../../validate/registry-run-npm-exemption.ts';
const exemptions = [registryRunInstalledExemption, registryRunPublishExemption, registryRunNpmExemption];

const accounts = {
  name: '@ferretry/plugin-accounts',
  dir: '/repo/packages/plugins/accounts',
  kind: 'plugin',
} as WorkspacePackage;
const cli = { name: 'fy', dir: '/repo/packages/cli', kind: 'shell' } as WorkspacePackage;
const vault = { name: '@ferretry/core-vault', dir: '/repo/packages/core/vault', kind: 'core' } as WorkspacePackage;
const proof = (name: string) => `tests/integration/daemon/registry-run-${name}.test.ts`;
const cases: readonly (readonly [string, WorkspacePackage, Area, string])[] = [
  [proof('installed'), cli, 'tests', 'tests/integration/support/real-daemon.ts'],
  [proof('installed-publish'), cli, 'tests', 'tests/integration/support/real-daemon.ts'],
  ...[
    'daemon/lib/secrets/use.ts',
    'daemon/lib/secrets/child-environments.ts',
    'daemon/lib/secrets/redaction.ts',
    'daemon/lib/secrets/vault.ts',
    'daemon/adapters/secrets/kernel-secret-child-runner.ts',
  ].map(file => [proof('npm'), vault, 'daemon', file] as const),
  [proof('npm'), vault, 'tests', 'tests/unit/daemon/support.ts'],
];

for (const [file, toPkg, toArea, target] of cases) {
  test(`only registry proof ${file} may reach ${toPkg.name}/${target}`, () => {
    const from = `${accounts.dir}/${file}`;
    const allowed: ImportEdge = {
      from,
      fromPkg: accounts,
      fromArea: 'tests',
      toPkg,
      toArea,
      specifier: relative(dirname(from), `${toPkg.dir}/${target}`),
      kind: 'import',
      line: 1,
      typeOnly: false,
    };
    expect(refusal(allowed)).toBeUndefined();
    expect(refusal({ ...allowed, typeOnly: true })).toBeUndefined();
    for (const denied of [
      { ...allowed, from: `${accounts.dir}/tests/integration/daemon/other.test.ts` },
      { ...allowed, from: `${accounts.dir}/daemon/registry.ts`, fromArea: 'daemon' as const },
      { ...allowed, fromPkg: { ...accounts, name: '@ferretry/plugin-other' } },
      { ...allowed, toPkg: { ...toPkg, name: '@ferretry/core-other' } },
      { ...allowed, specifier: relative(dirname(from), `${toPkg.dir}/daemon/other.ts`) },
      { ...allowed, toArea: 'root' as const },
    ]) {
      expect(exemptions.some(exempt => exempt(denied))).toBe(false);
      expect(refusal(denied)).toBeDefined();
    }
  });
}
