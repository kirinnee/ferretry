import { expect, test } from 'bun:test';
import { dirname, relative } from 'node:path';
import type { Area, ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';
import { importPasskeyProofExemption } from '../../validate/import-passkey-proof-exemption.ts';

const access = {
  name: '@ferretry/plugin-access',
  dir: '/repo/packages/plugins/access',
  kind: 'plugin',
} as WorkspacePackage;
const app = { name: '@ferretry/app', dir: '/repo/packages/app', kind: 'shell' } as WorkspacePackage;
const accounts = {
  name: '@ferretry/plugin-accounts',
  dir: '/repo/packages/plugins/accounts',
  kind: 'plugin',
} as WorkspacePackage;
const cases: readonly (readonly [WorkspacePackage, Area, string])[] = [
  [app, 'root', 'src/client/daemon-client.ts'],
  [app, 'tests', 'tests/unit/client/fixtures.ts'],
  [accounts, 'tests', 'tests/unit/daemon/lib.ts'],
  [accounts, 'tests', 'tests/unit/daemon/support.ts'],
  [accounts, 'daemon', 'daemon/lib/import/stages.ts'],
  [accounts, 'daemon', 'daemon/routes/imports.ts'],
];

for (const [toPkg, toArea, target] of cases) {
  test(`only the import passkey proof may reach ${toPkg.name}/${target}`, () => {
    const from = `${access.dir}/tests/unit/app/step-up-shell.test.tsx`;
    const allowed: ImportEdge = {
      from,
      fromPkg: access,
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
      { ...allowed, from: `${access.dir}/tests/unit/app/other.test.tsx` },
      { ...allowed, from: `${access.dir}/app/import.ts`, fromArea: 'app' as const },
      { ...allowed, fromPkg: { ...access, name: '@ferretry/plugin-other' } },
      { ...allowed, toPkg: { ...toPkg, name: '@ferretry/plugin-other' } },
      { ...allowed, specifier: relative(dirname(from), `${toPkg.dir}/daemon/other.ts`) },
      { ...allowed, toArea: (toArea === 'root' ? 'app' : 'root') as Area },
    ]) {
      expect(importPasskeyProofExemption(denied)).toBe(false);
      expect(refusal(denied)).toBeDefined();
    }
  });
}
