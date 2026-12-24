import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appServerSocketPath, protocolPaneScript, remoteAddress } from '../../daemon/lib/app-server/launch.ts';

describe('protocolPaneScript (run for real as a file, with a stand-in codex)', () => {
  let root: string;
  let codex: string;
  /** The script in a file of its own, as a launch starts it. Beside the home: some homes here are no folder. */
  const asFile = (home: string, argv: readonly string[], looks?: number): string[] => {
    const file = `${home}.pane.sh`;
    writeFileSync(file, protocolPaneScript({ argv, home, ...(looks === undefined ? {} : { looks }) }), { mode: 0o600 });
    return ['sh', file];
  };
  const run = (home: string, argv: readonly string[], looks?: number) => {
    return Bun.spawnSync(asFile(home, argv, looks), {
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
        '  if (: <&3) 2>/dev/null; then echo open; else echo closed; fi > "$FAKE_ROOT/app.fd3"',
        '  if [ -f "$FAKE_ROOT/mode-never" ]; then exec sleep 30; fi',
        '  if [ -f "$FAKE_ROOT/mode-dies" ]; then exit 3; fi',
        '  while [ -f "$FAKE_ROOT/mode-waits" ]; do sleep 0.05; done',
        `  exec bun ${server} "\${3#unix://}"`,
        'fi',
        'printf "%s\\n" "$@" > "$FAKE_ROOT/tui.argv"',
        'if (: <&3) 2>/dev/null; then echo open; else echo closed; fi > "$FAKE_ROOT/tui.fd3"',
        'if [ -f "$FAKE_ROOT/mode-reads" ]; then cat > "$FAKE_ROOT/tui.stdin"; fi',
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

  // `sh` is whichever shell the daemon's PATH finds: dash on Debian and Ubuntu, bash elsewhere. dash gives a background command
  // /dev/null BEFORE its own redirections, so a TUI handed "stdin again" got no terminal and Codex ended at once.
  for (const shell of ['/bin/dash', '/bin/bash'].filter(existsSync))
    test(`the TUI reads the pane's own stdin, and the server never holds it, under ${shell}`, () => {
      const home = join(root, `home stdin ${shell.slice(5)}`);
      const bin = join(home, 'bin');
      mkdirSync(bin, { recursive: true });
      symlinkSync(shell, join(bin, 'sh'));
      writeFileSync(join(root, 'mode-reads'), '');
      try {
        const done = Bun.spawnSync(asFile(home, tui(home)), {
          env: { PATH: `${bin}:${process.env.PATH ?? ''}`, FAKE_ROOT: root },
          stdin: Buffer.from('typed into the pane'),
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect(done.exitCode).toBe(0);
        expect(readFileSync(join(root, 'tui.stdin'), 'utf8')).toBe('typed into the pane');
        expect(readFileSync(join(root, 'app.fd3'), 'utf8')).toBe('closed\n');
        expect(readFileSync(join(root, 'tui.fd3'), 'utf8')).toBe('closed\n');
      } finally {
        rmSync(join(root, 'mode-reads'));
      }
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
    const child = Bun.spawn(asFile(home, tui(home)), {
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

  // Longer than what a shell reads ahead (8 KiB in dash): without the brace group both shells ran the changed text.
  for (const shell of ['/bin/dash', '/bin/bash'].filter(existsSync))
    test(`a file changed while the ferret starts changes nothing in it, under ${shell}`, async () => {
      const home = join(root, `home changed ${shell.slice(5)}`);
      mkdirSync(home);
      const argv = [...tui(home), '-c', `long="${'a'.repeat(40_000)}"`];
      const [, file = ''] = asFile(home, argv);
      writeFileSync(join(root, 'mode-waits'), '');
      for (const name of ['app.argv', 'tui.argv']) rmSync(join(root, name), { force: true });
      const child = Bun.spawn([shell, file], {
        env: { PATH: process.env.PATH ?? '', FAKE_ROOT: root },
        stdout: 'ignore',
        stderr: 'ignore',
      });
      try {
        for (let n = 0; n < 500 && !existsSync(join(root, 'app.argv')); n++) await Bun.sleep(10);
        // In place, so the shell's open file is the changed one.
        writeFileSync(file, 'touch "$FAKE_ROOT/hijacked"\n'.repeat(4_000));
        rmSync(join(root, 'mode-waits'));
        expect(await child.exited).toBe(0);
        expect(existsSync(join(root, 'tui.argv'))).toBe(true);
        expect(existsSync(join(root, 'hijacked'))).toBe(false);
      } finally {
        rmSync(join(root, 'mode-waits'), { force: true });
        child.kill();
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
