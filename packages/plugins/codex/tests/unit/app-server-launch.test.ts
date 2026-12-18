import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APP_SERVER_WAIT_LOOKS,
  appServerSocketPath,
  configOverrides,
  protocolPaneCommand,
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
        '--add-dir',
        '/h/x',
        '--no-alt-screen',
        '-c',
      ]),
    ).toEqual(['-c', 'a=1', '--config', 'b="two words"', '--config=c=3']);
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

describe('protocolPaneCommand (the golden script)', () => {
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

  test('is sh -c with one script that quotes every value and bounds the wait', () => {
    const command = protocolPaneCommand({ argv, home: '/h/f' });
    expect(command.slice(0, 2)).toEqual(['sh', '-c']);
    expect(command).toHaveLength(3);
    expect(command[2]).toBe(
      [
        'set +x',
        "mkdir -p '/h/f/fy' && chmod 700 '/h/f/fy' || exit 1",
        "rm -f '/h/f/fy/app.sock'",
        `'/opt/codex dir/codex' app-server --listen 'unix:///h/f/fy/app.sock' '-c' 'x='\\''q'\\''' </dev/null >>'/h/f/fy/app-server.log' 2>&1 &`,
        'fy_app=$!',
        'fy_looks=0',
        "while [ ! -S '/h/f/fy/app.sock' ]; do",
        '  fy_looks=$((fy_looks + 1))',
        `  if [ "$fy_looks" -gt ${String(APP_SERVER_WAIT_LOOKS)} ] || ! kill -0 "$fy_app" 2>/dev/null; then`,
        "    echo 'codex app-server did not open its socket; this ferret was not started' >&2",
        "    tail -n 5 '/h/f/fy/app-server.log' >&2 2>/dev/null",
        '    kill "$fy_app" 2>/dev/null',
        '    exit 1',
        '  fi',
        '  sleep 0.1',
        'done',
        `exec '/opt/codex dir/codex' 'resume' 'thread-1' '--remote' 'unix:///h/f/fy/app.sock' '-c' 'x='\\''q'\\''' '--no-alt-screen'`,
      ].join('\n'),
    );
  });

  test('the wait is bounded: ten seconds by default, and the caller may shorten it', () => {
    expect(APP_SERVER_WAIT_LOOKS * 0.1).toBe(10);
    expect(protocolPaneCommand({ argv, home: '/h/f', looks: 3 })[2]).toContain('"$fy_looks" -gt 3 ]');
  });
});

describe('protocolPaneCommand (run for real, with a stand-in codex)', () => {
  let root: string;
  let codex: string;
  const run = (home: string, argv: readonly string[], looks?: number) => {
    const command = protocolPaneCommand({ argv, home, ...(looks === undefined ? {} : { looks }) });
    return Bun.spawnSync([...command], {
      env: { PATH: process.env.PATH ?? '', FAKE_ROOT: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'fy-launch-'));
    codex = join(root, 'codex bin', 'co dex');
    mkdirSync(join(root, 'codex bin'));
    // The stand-in: `app-server --listen unix://<path>` makes the socket (a file test -S accepts needs a real socket, so
    // bun listens) unless FAKE_MODE says otherwise; anything else is the TUI and records its argv.
    const server = join(root, 'server.ts');
    writeFileSync(
      server,
      'Bun.listen({ unix: process.argv[2], socket: { data() {} } }); setInterval(() => {}, 1000);\n',
    );
    writeFileSync(
      codex,
      [
        '#!/bin/sh',
        'if [ "$1" = app-server ]; then',
        '  printf "%s\\n" "$@" > "$FAKE_ROOT/app.argv"',
        '  if [ -f "$FAKE_ROOT/mode-never" ]; then exec sleep 30; fi',
        '  if [ -f "$FAKE_ROOT/mode-dies" ]; then exit 3; fi',
        `  exec bun ${server} "\${3#unix://}"`,
        'fi',
        'printf "%s\\n" "$@" > "$FAKE_ROOT/tui.argv"',
      ].join('\n'),
    );
    chmodSync(codex, 0o755);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const tui = (home: string) => [
    codex,
    '--remote',
    remoteAddress(appServerSocketPath(home)),
    '-c',
    'k="a b"',
    '--model',
    'm',
  ];

  test('starts the server with only the overrides, waits for the socket, then execs the TUI argv unchanged', () => {
    const home = join(root, 'home ok');
    mkdirSync(home);
    const done = run(home, tui(home));
    expect(done.exitCode).toBe(0);
    expect(readFileSync(join(root, 'app.argv'), 'utf8').split('\n').slice(0, -1)).toEqual([
      'app-server',
      '--listen',
      remoteAddress(appServerSocketPath(home)),
      '-c',
      'k="a b"',
    ]);
    expect(readFileSync(join(root, 'tui.argv'), 'utf8').split('\n').slice(0, -1)).toEqual(tui(home).slice(1));
  });

  test('a server that never opens its socket ends the launch within the bound, and says why', () => {
    writeFileSync(join(root, 'mode-never'), '');
    const home = join(root, 'home never');
    mkdirSync(home);
    const done = run(home, tui(home), 3);
    rmSync(join(root, 'mode-never'));
    expect(done.exitCode).toBe(1);
    expect(done.stderr.toString()).toContain('did not open its socket');
  });

  test('a server that dies at once ends the launch without waiting out the bound', () => {
    writeFileSync(join(root, 'mode-dies'), '');
    const home = join(root, 'home dies');
    mkdirSync(home);
    const done = run(home, tui(home));
    rmSync(join(root, 'mode-dies'));
    expect(done.exitCode).toBe(1);
  });

  test('a home whose socket folder cannot be made refuses the launch', () => {
    const home = join(root, 'a-file');
    writeFileSync(home, '');
    expect(run(home, tui(home)).exitCode).toBe(1);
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
  test('is the same declared path, said to the server as a writable root; the typed launch says it to the TUI', () => {
    expect(codexCorrelationArguments('/h/f1')).toEqual(['--add-dir', '/h/f1/codex-correlation/unreachable']);
    expect(codexCorrelationServerArguments('/h/f1')).toEqual([
      '-c',
      'sandbox_workspace_write.writable_roots=["/h/f1/codex-correlation/unreachable"]',
    ]);
  });

  test('reaches the server after the TUI argv’s overrides, and never the TUI', () => {
    const argv = ['/bin/codex', '--remote', 'unix:///s', '-c', 'a=1'];
    const script =
      protocolPaneCommand({ argv, home: '/h/f1', serverOverrides: codexCorrelationServerArguments('/h/f1') })[2] ?? '';
    expect(script).toContain(
      `app-server --listen 'unix:///h/f1/fy/app.sock' '-c' 'a=1' '-c' 'sandbox_workspace_write.writable_roots=["/h/f1/codex-correlation/unreachable"]' </dev/null`,
    );
    expect(script.split('writable_roots')).toHaveLength(2);
  });
});
