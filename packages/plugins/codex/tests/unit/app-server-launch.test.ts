import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APP_SERVER_WAIT_LOOKS,
  appServerSocketPath,
  configOverrides,
  protocolPaneCommand,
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
    const script = command[2] ?? '';
    expect(script).toContain('trap fy_cleanup EXIT');
    expect(script).toContain('kill -TERM');
    expect(script).toContain('kill -KILL');
    expect(script).toContain('app-server proxy --sock');
    expect(script).toContain('socket is still live');
    expect(script).toContain('wait "$fy_tui"');
    expect(script).not.toContain('exec ');
    expect(script).toContain('thread-1');
    expect(script).toContain('--remote');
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
      'Bun.write(process.env.FAKE_ROOT + "/server.pid", String(process.pid)); process.on("SIGTERM", () => {}); process.on("SIGHUP", () => {}); Bun.listen({ unix: process.argv[2], socket: { data() {} } }); setInterval(() => {}, 1000);\n',
    );
    writeFileSync(
      codex,
      [
        '#!/bin/sh',
        'if [ "$2" = proxy ]; then',
        `  exec bun -e 'const s = require("node:net").connect(process.argv[1]); s.on("connect", () => process.exit(0)); s.on("error", () => process.exit(1));' "$4"`,
        'fi',
        'if [ "$1" = app-server ]; then',
        '  printf "%s\\n" "$@" > "$FAKE_ROOT/app.argv"',
        '  if [ -f "$FAKE_ROOT/mode-never" ]; then exec sleep 30; fi',
        '  if [ -f "$FAKE_ROOT/mode-dies" ]; then exit 3; fi',
        `  exec bun ${server} "\${3#unix://}"`,
        'fi',
        'printf "%s\\n" "$@" > "$FAKE_ROOT/tui.argv"',
        'if [ -f "$FAKE_ROOT/mode-slow" ]; then exec sleep 30; fi',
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
    expect(() => process.kill(Number(readFileSync(join(root, 'server.pid'), 'utf8')), 0)).toThrow();
  });

  test('refuses to unlink a live server socket', () => {
    const home = join(root, 'home live');
    mkdirSync(join(home, 'fy'), { recursive: true });
    const socket = appServerSocketPath(home);
    const listener = Bun.listen({ unix: socket, socket: { data() {} } });
    try {
      const done = run(home, tui(home));
      expect(done.exitCode).toBe(1);
      expect(done.stderr.toString()).toContain('socket is still live');
      expect(readFileSync(join(root, 'app.argv'), 'utf8')).not.toContain(home);
    } finally {
      listener.stop(true);
    }
  });

  test('removes a dead socket only after its connection probe fails', async () => {
    const home = join(root, 'home stale');
    mkdirSync(join(home, 'fy'), { recursive: true });
    const socket = appServerSocketPath(home);
    const old = Bun.spawn(
      [
        process.execPath,
        '-e',
        'Bun.listen({unix:process.argv[1],socket:{data(){}}}); setInterval(()=>{},1000);',
        socket,
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    try {
      for (let n = 0; n < 200 && !existsSync(socket); n++) await Bun.sleep(10);
      expect(existsSync(socket)).toBe(true);
      old.kill('SIGKILL');
      await old.exited;
      const done = run(home, tui(home));
      expect(done.exitCode).toBe(0);
      expect(readFileSync(join(root, 'app.argv'), 'utf8')).toContain(remoteAddress(socket));
    } finally {
      old.kill();
    }
  });

  test('HUP during a running TUI reaps a server that ignores TERM and HUP', async () => {
    const home = join(root, 'home hup');
    mkdirSync(home);
    writeFileSync(join(root, 'mode-slow'), '');
    rmSync(join(root, 'tui.argv'), { force: true });
    const child = Bun.spawn([...protocolPaneCommand({ argv: tui(home), home })], {
      env: { PATH: process.env.PATH ?? '', FAKE_ROOT: root },
      stdout: 'ignore',
      stderr: 'ignore',
    });
    let serverPid: number | undefined;
    try {
      for (let n = 0; n < 200 && !(await Bun.file(join(root, 'tui.argv')).exists()); n++) await Bun.sleep(10);
      expect(await Bun.file(join(root, 'tui.argv')).exists()).toBe(true);
      const pid = Number(readFileSync(join(root, 'server.pid'), 'utf8'));
      serverPid = pid;
      child.kill('SIGHUP');
      expect(await child.exited).toBe(129);
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      child.kill();
      if (serverPid !== undefined) {
        try {
          process.kill(serverPid, 'SIGKILL');
        } catch {
          /* Already reaped. */
        }
      }
      rmSync(join(root, 'mode-slow'));
    }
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
    const script =
      protocolPaneCommand({ argv, home: '/h/f1', serverOverrides: codexCorrelationServerArguments('/h/f1') })[2] ?? '';
    expect(script).toContain(
      `app-server --listen 'unix:///h/f1/fy/app.sock' '-c' 'a=1' '-c' 'sandbox_workspace_write.writable_roots=["/h/f1/codex-correlation/unreachable"]' </dev/null`,
    );
    expect(script.split('writable_roots')).toHaveLength(2);
  });
});
