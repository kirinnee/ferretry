import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import type { WorkspacePackage } from '../lib/workspace.ts';
import { refusal } from '../../validate/context-imports.ts';

const plugin = (id: string) =>
  ({ name: `@ferretry/plugin-${id}`, dir: `/repo/packages/plugins/${id}`, kind: 'plugin' }) as WorkspacePackage;
const runtimes = plugin('runtimes');

/** A test of one plugin that starts the real daemon of Runtimes' own first-run SITs. */
const edge = (id: string, file: string, more: Partial<ImportEdge> = {}): ImportEdge => ({
  from: `${plugin(id).dir}/tests/${file}`,
  fromPkg: plugin(id),
  fromArea: 'tests',
  specifier: '../../../runtimes/tests/support/fresh-daemon.ts',
  toPkg: runtimes,
  toArea: 'tests',
  kind: 'import',
  line: 1,
  typeOnly: false,
  ...more,
});

const allowed = [
  ['onboarding', 'sit/builtin-first-run.sit.test.ts'],
  ['ferretry-harness', 'sit/first-task.sit.test.ts'],
  ['codex', 'sit/report-hooks-real-daemon.test.ts'],
  ['git-accounts', 'support/linked-machine.ts'],
] as const;

test('only the three named SITs and Git accounts’ linked machine may start the real first-run daemon of Runtimes', () => {
  for (const [id, file] of allowed) expect(refusal(edge(id, file))).toBeUndefined();
  for (const [id, file] of [
    ['codex', 'sit/report-hooks.test.ts'],
    ['codex', 'sit/launch-first-turn.test.ts'],
    ['codex', 'integration/report-hooks-real-daemon.test.ts'],
    ['codex', 'support/launch-world.ts'],
    ['claude-code', 'sit/report-hooks-real-daemon.test.ts'],
    ['onboarding', 'sit/first-task.sit.test.ts'],
    ['git-accounts', 'sit/own-gh.sit.test.ts'],
    ['projects', 'support/linked-machine.ts'],
  ] as const)
    expect(refusal(edge(id, file)), `${id} ${file}`).toBeDefined();
});

test('those four may import that one file of Runtimes and no other', () => {
  for (const [id, file] of allowed) {
    const other = '../../../runtimes/tests/support/fresh-daemon-other.ts';
    expect(refusal(edge(id, file, { specifier: other })), `${id} other file`).toBeDefined();
    const service = { specifier: '../../../runtimes/daemon/wiring.ts', toArea: 'daemon' } as const;
    expect(refusal(edge(id, file, service)), `${id} daemon code`).toBeDefined();
  }
});
