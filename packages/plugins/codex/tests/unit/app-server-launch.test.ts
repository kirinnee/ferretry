import { describe, expect, test } from 'bun:test';
import {
  APP_SERVER_WAIT_LOOKS,
  appServerSocketPath,
  configOverrides,
  protocolPaneScript,
  protocolWorkspaceArguments,
  remoteAddress,
  shellQuote,
} from '../../daemon/lib/app-server/launch.ts';
import { buildCodexLaunchArgv } from '../../daemon/lib/launch.ts';
import { codexCorrelationArguments, codexCorrelationServerArguments } from '../../daemon/lib/transcript/rollout.ts';

describe('shellQuote', () => {
  test('is one inert literal, whatever the value holds', () => {
    expect(shellQuote('plain')).toBe("'plain'");
    expect(shellQuote('a b')).toBe("'a b'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote('$(rm -rf /) `x` "y" \\ ;&|\n#')).toBe(`'$(rm -rf /) \`x\` "y" \\ ;&|\n#'`);
    expect(shellQuote('')).toBe("''");
  });
});

describe('configOverrides', () => {
  test('keeps the -c / --config pairs, in order, and nothing the TUI alone takes', () => {
    expect(
      configOverrides([
        '/bin/codex',
        'resume',
        'thread-1',
        '--model',
        'gpt-x',
        '-c',
        'a=1',
        '--ask-for-approval=never',
        '--config',
        'b="two words"',
        '--config=c=3',
        '-cmodel_catalog_json="/work/catalog.json"',
        '--add-dir',
        '/h/x',
        '--no-alt-screen',
        '-c',
      ]),
    ).toEqual(['-c', 'a=1', '--config', 'b="two words"', '--config=c=3', '-cmodel_catalog_json="/work/catalog.json"']);
  });

  test('never reads the executable as a flag', () => {
    expect(configOverrides(['-c', 'x=1'])).toEqual([]);
    expect(configOverrides([])).toEqual([]);
  });
});

test('the socket lives in the ferret’s own home, and the TUI is told it as a unix address', () => {
  expect(appServerSocketPath('/h/ferret')).toBe('/h/ferret/fy/app.sock');
  expect(remoteAddress('/h/ferret/fy/app.sock')).toBe('unix:///h/ferret/fy/app.sock');
});

describe('protocolPaneScript (the golden script)', () => {
  const argv = [
    '/opt/codex dir/codex',
    'resume',
    'thread-1',
    '--remote',
    'unix:///h/f/fy/app.sock',
    '-c',
    "x='q'",
    '--no-alt-screen',
  ];

  test('is one brace group that quotes every value and bounds the wait', () => {
    const script = protocolPaneScript({ argv, home: '/h/f' });
    // `sh` reads a FILE piece by piece: only a group is read to its end before its first command.
    expect(script.startsWith('{\nset +x\n')).toBe(true);
    expect(script.endsWith('\nexit "$fy_status"\n}\n')).toBe(true);
    expect(script).toContain('trap fy_cleanup EXIT');
    expect(script).toContain('kill -TERM');
    expect(script).toContain('kill -KILL');
    expect(script).toContain('app-server proxy --sock');
    expect(script).toContain('socket is still live');
    expect(script).toContain('wait "$fy_tui"');
    // The shell never becomes another program: its one exec only keeps the pane's terminal.
    expect(script.split('\n').filter(line => line.includes('exec '))).toEqual(['exec 3<&0']);
    expect(script).toContain('thread-1');
    expect(script).toContain('--remote');
  });

  test('the wait is bounded: ten seconds by default, and the caller may shorten it', () => {
    expect(APP_SERVER_WAIT_LOOKS * 0.1).toBe(10);
    expect(protocolPaneScript({ argv, home: '/h/f', looks: 3 })).toContain('"$fy_looks" -gt 3 ]');
  });
});

describe('buildCodexLaunchArgv with a server to join', () => {
  test('puts --remote after the resume pair, before every flag; with none the argv is the typed one', () => {
    const parts = { executable: '/bin/codex', model: 'm', harnessFlags: ['--no-alt-screen'] };
    const typed = buildCodexLaunchArgv(parts);
    expect(typed).toEqual(['/bin/codex', '--model', 'm', '--no-alt-screen']);
    expect(buildCodexLaunchArgv({ ...parts, remote: 'unix:///s' })).toEqual([
      '/bin/codex',
      '--remote',
      'unix:///s',
      '--model',
      'm',
      '--no-alt-screen',
    ]);
    expect(buildCodexLaunchArgv({ ...parts, resume: 't1', remote: 'unix:///s' }).slice(0, 5)).toEqual([
      '/bin/codex',
      'resume',
      't1',
      '--remote',
      'unix:///s',
    ]);
  });
});

test('a value with a quote or a backslash in an override is escaped as a TOML basic string', () => {
  expect(buildCodexLaunchArgv({ executable: 'codex', effort: 'a"b\\c' })).toEqual([
    'codex',
    '-c',
    'model_reasoning_effort="a\\"b\\\\c"',
  ]);
});

describe('the correlation root on a protocol launch', () => {
  test('a remote resume leaves permission overrides on the server, which owns the resumed thread', () => {
    const argv = [
      'codex',
      'resume',
      't1',
      '--ask-for-approval=never',
      '--sandbox=danger-full-access',
      '-c',
      'approval_policy="never"',
      '-csandbox_mode="danger-full-access"',
      '--model',
      'm',
    ];
    expect(protocolWorkspaceArguments(argv).argv).toEqual(['codex', 'resume', 't1', '--model', 'm']);
    expect(configOverrides(argv)).toEqual(['-c', 'approval_policy="never"', '-csandbox_mode="danger-full-access"']);
  });
  test('moves workspace settings off the remote TUI and preserves configured roots on the server', () => {
    const argv = [
      'codex',
      '--add-dir',
      '/work/shared',
      '--add-dir=/work/two',
      '-c',
      'sandbox_workspace_write.writable_roots=["/work/override"]',
      '-cmodel_catalog_json="/work/catalog"',
    ];
    expect(protocolWorkspaceArguments(argv, ['/work/config'])).toEqual({
      argv: ['codex', '-cmodel_catalog_json="/work/catalog"'],
      roots: ['/work/override', '/work/shared', '/work/two'],
    });
    expect(protocolWorkspaceArguments(['codex', "-csandbox_workspace_write.writable_roots=['/literal']"])).toEqual({
      argv: ['codex'],
      roots: ['/literal'],
    });
    expect(
      protocolWorkspaceArguments(
        ['codex', '--config=sandbox_workspace_write={writable_roots=["/table"],network_access=true}'],
        ['/old'],
      ),
    ).toEqual({ argv: ['codex'], roots: ['/table'] });
    expect(protocolWorkspaceArguments(['codex'], ['/work/config'])).toEqual({
      argv: ['codex'],
      roots: ['/work/config'],
    });
    expect(() => protocolWorkspaceArguments(['codex', '-csandbox_workspace_write.writable_roots=7'])).toThrow();
    expect(codexCorrelationServerArguments('/h/f', ['/work/config', '/work/shared'])).toEqual([
      '-c',
      'sandbox_workspace_write.writable_roots=["/work/config","/work/shared","/h/f/codex-correlation/unreachable"]',
    ]);
  });
  test('is the same declared path, said to the server as a writable root; the typed launch says it to the TUI', () => {
    expect(codexCorrelationArguments('/h/f1')).toEqual(['--add-dir', '/h/f1/codex-correlation/unreachable']);
    expect(codexCorrelationServerArguments('/h/f1')).toEqual([
      '-c',
      'sandbox_workspace_write.writable_roots=["/h/f1/codex-correlation/unreachable"]',
    ]);
  });

  test('reaches the server after the TUI argv’s overrides, and never the TUI', () => {
    const argv = ['/bin/codex', '--remote', 'unix:///s', '-c', 'a=1'];
    const script = protocolPaneScript({
      argv,
      home: '/h/f1',
      serverOverrides: codexCorrelationServerArguments('/h/f1'),
    });
    expect(script).toContain(
      `app-server --listen 'unix:///h/f1/fy/app.sock' '-c' 'a=1' '-c' 'sandbox_workspace_write.writable_roots=["/h/f1/codex-correlation/unreachable"]' </dev/null`,
    );
    expect(script.split('writable_roots')).toHaveLength(2);
  });
});
