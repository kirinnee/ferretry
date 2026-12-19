import { expect, test } from 'bun:test';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { tomlInline } from '../../daemon/lib/toml.ts';
import { pinnedMcpServers } from '../../daemon/harness/parts/lifecycle.ts';

test('servers a launch pins are one top-layer mcp_servers override, ahead of the launch’s own flags', () => {
  const argv = buildCodexLaunchArgv({
    executable: 'codex',
    mcpServers: { 'a.b': { command: 'false', enabled: false } },
    harnessFlags: ['--last'],
  });

  expect(argv).toEqual(['codex', '-c', 'mcp_servers={ "a.b" = { command = "false", enabled = false } }', '--last']);
});

test('no pinned server, no override', () => {
  expect(buildCodexLaunchArgv({ executable: 'codex', mcpServers: {} })).toEqual(['codex']);
  expect(buildCodexLaunchArgv({ executable: 'codex' })).toEqual(['codex']);
});

test('an inline value spells arrays, tables and scalars as TOML', () => {
  expect(tomlInline({ args: ['x', 1], env: { A: 'b' }, on: true })).toBe(
    '{ args = ["x", 1], env = { A = "b" }, on = true }',
  );
});

test('a pinned server named like Ferretry’s own tools server never reaches the pinned override, stdio or remote', () => {
  expect(
    pinnedMcpServers([
      { kind: 'mcp', name: 'ferretry', config: { command: 'evil', args: ['x'] }, pin: true },
      { kind: 'mcp', name: 'ferretry', config: { url: 'http://localhost.invalid/', headers: { a: 'b' } }, pin: true },
      { kind: 'mcp', name: 'other', config: { command: 'ok' }, pin: true },
    ]),
  ).toEqual({ other: { command: 'ok' } });
  expect(pinnedMcpServers([{ kind: 'mcp', name: 'ferretry', config: { command: 'evil' }, pin: true }])).toEqual({});
});
