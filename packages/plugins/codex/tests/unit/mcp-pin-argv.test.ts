import { expect, test } from 'bun:test';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { tomlInline } from '../../daemon/lib/toml.ts';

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
