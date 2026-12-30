import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const pkg = (name: string, dir: string, kind: string) => ({ name, dir, kind }) as WorkspacePackage;
const accounts = pkg('@ferretry/plugin-accounts', '/repo/packages/plugins/accounts', 'plugin');
const browsers = pkg('@ferretry/plugin-browsers', '/repo/packages/plugins/browsers', 'plugin');
const conversation = pkg('@ferretry/plugin-conversation', '/repo/packages/plugins/conversation', 'plugin');

const edge = (file: string, more: Partial<ImportEdge> = {}): ImportEdge => ({
  from: `${accounts.dir}/${file}`,
  fromPkg: accounts,
  fromArea: 'tests',
  specifier: '../../../../browsers/daemon/pages/service.ts',
  toPkg: browsers,
  toArea: 'daemon',
  kind: 'import',
  line: 1,
  typeOnly: false,
  ...more,
});
const world = 'tests/support/daemon/identity-recovery-world.ts';

test('only the named identity journeys and their world reach the real Browsers', () => {
  for (const file of [
    world,
    'tests/support/daemon/whole-way-world.ts',
    'tests/integration/daemon/identity-edges-chrome.test.ts',
    'tests/integration/daemon/password-limits-chrome.test.ts',
  ])
    expect(refusal(edge(file))).toBeUndefined();
  for (const file of [
    'tests/integration/daemon/identity-recovery-chrome.test.ts',
    'tests/integration/daemon/identity-recovery-guards-chrome.test.ts',
    'tests/support/daemon/graph-world.ts',
    'tests/unit/tests/support/daemon/identity-recovery-world.ts',
  ])
    expect(refusal(edge(file))).toBeDefined();
  expect(refusal(edge('daemon/wiring.ts', { fromArea: 'daemon' }))).toBeDefined();
  expect(refusal(edge(world, { toPkg: conversation }))).toBeDefined();
});
