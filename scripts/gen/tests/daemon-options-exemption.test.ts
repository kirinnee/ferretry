import { expect, test } from 'bun:test';
import { dirname, relative } from 'node:path';
import { refusal } from '../../validate/context-imports.ts';
import { daemonOptionsExemption } from '../../validate/daemon-options-exemption.ts';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';

const app = { name: '@ferretry/app', dir: '/repo/packages/app', kind: 'shell' } as WorkspacePackage;
const cli = { name: 'fy', dir: '/repo/packages/cli', kind: 'shell' } as WorkspacePackage;
const to = (from: string, file: string): string => relative(dirname(from), `${cli.dir}/${file}`);

test("only the walks' compiled daemon may reach the one place of the daemon's engine options", () => {
  const from = `${app.dir}/tests/realworld/bad-network/compiled-daemon.ts`;
  const target = 'src/lib/daemon/runtime-tuning.ts';
  const allowed: ImportEdge = {
    from,
    fromPkg: app,
    fromArea: 'tests',
    toPkg: cli,
    toArea: 'root',
    specifier: to(from, target),
    kind: 'import',
    line: 1,
    typeOnly: false,
  };

  expect(refusal(allowed)).toBeUndefined();
  for (const denied of [
    { ...allowed, from: `${app.dir}/tests/realworld/bad-network/other.ts` },
    { ...allowed, from: `${app.dir}/src/main.ts`, fromArea: 'root' as const },
    { ...allowed, fromPkg: { ...app, name: '@ferretry/plugin-other' } },
    { ...allowed, toPkg: { ...cli, name: '@ferretry/core-other' } },
    { ...allowed, specifier: to(from, 'src/lib/daemon/supervisor.ts') },
  ]) {
    expect(daemonOptionsExemption(denied)).toBe(false);
    expect(refusal(denied)).toBeDefined();
  }
});
