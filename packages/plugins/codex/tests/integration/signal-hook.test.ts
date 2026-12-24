import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CODEX_SIGNAL_HOOKS, codexSignalCommand } from '../../daemon/lib/signal-hook.ts';

// A stand-in credential only, used exclusively with the disposable Unix socket below.
const TOKEN = 'fys_test-token-not-a-real-credential';
const run = async (command: string, env: Record<string, string>) => {
  const child = Bun.spawn(['/bin/sh', '-c', command], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
    stdin: Buffer.from('{"message":"private prompt text","tool_input":{"command":"never execute this"}}'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: await child.exited,
    out: await new Response(child.stdout).text(),
    err: await new Response(child.stderr).text(),
  };
};
const quiet = { code: 0, out: '', err: '' };
/** The report with its system folders moved to `folder`, so that what "the system" holds is the test's to say. */
const withSystem = (folder: string, command: string): string => {
  const moved = command.replace('/usr/bin:/bin:/run/current-system/sw/bin', folder);
  if (moved === command) throw new Error('the report names no system folders');
  return moved;
};
const withinDeadline = async (event: Promise<void>): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      event,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('private daemon received no hook report')), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

describe('Codex report command against a private daemon socket', () => {
  test('delivers only each native reading, authenticated as the ferret, without reading event text', async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    await mkdir(join(home, 'run'));
    const received: unknown[] = [];
    let notify: (() => void) | undefined;
    const server = Bun.serve({
      unix: join(home, 'run/fyd.sock'),
      fetch: async request => {
        received.push({
          method: request.method,
          path: new URL(request.url).pathname,
          authorization: request.headers.get('authorization'),
          body: await request.json(),
        });
        notify?.();
        return new Response(null, { status: 202 });
      },
    });
    try {
      for (const [event, kind] of Object.entries({
        Stop: 'turn-done',
        PermissionRequest: 'waiting-permission',
        PreCompact: 'compaction-start',
        PostCompact: 'compaction-done',
      })) {
        const delivered = new Promise<void>(resolve => {
          notify = resolve;
        });
        const command = CODEX_SIGNAL_HOOKS[event as keyof typeof CODEX_SIGNAL_HOOKS][0].hooks[0]?.command ?? '';
        // Act
        expect(await run(command, { FY_HOME: home, FY_SESSION_TOKEN: TOKEN })).toEqual(quiet);
        await withinDeadline(delivered);
        // Assert
        expect(received.pop()).toEqual({
          method: 'POST',
          path: '/v1/ferrets/hook-event',
          authorization: `Bearer ${TOKEN}`,
          body: { kind },
        });
      }
    } finally {
      server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  });

  test('reads no ~/.curlrc of the person: a trace asked for there leaves no file with the credential', async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    await mkdir(join(home, 'run'));
    const trace = join(home, 'trace');
    await writeFile(join(home, '.curlrc'), `trace = "${trace}"\n`);
    let notify: (() => void) | undefined;
    const delivered = new Promise<void>(resolve => {
      notify = resolve;
    });
    const server = Bun.serve({
      unix: join(home, 'run/fyd.sock'),
      fetch: () => {
        notify?.();
        return new Response(null, { status: 202 });
      },
    });
    try {
      // Act
      const env = { HOME: home, CURL_HOME: home, FY_HOME: home, FY_SESSION_TOKEN: TOKEN };
      expect(await run(codexSignalCommand('turn-done'), env)).toEqual(quiet);
      await withinDeadline(delivered);
      // Assert
      expect(await Bun.file(trace).exists()).toBe(false);
    } finally {
      server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  });

  test('exits silently when its home, credential or curl is missing, or curl-config injection is attempted', async () => {
    // Arrange
    const command = codexSignalCommand('waiting-permission');
    // Act / Assert
    const cases: readonly Record<string, string>[] = [
      {},
      { FY_HOME: '/missing' },
      { FY_SESSION_TOKEN: TOKEN },
      { FY_HOME: '/missing', FY_SESSION_TOKEN: TOKEN, PATH: '/missing' },
      { FY_HOME: '/missing', FY_SESSION_TOKEN: 'bad"\nurl = "https://invalid.example' },
      { FY_HOME: '/missing', FY_SESSION_TOKEN: 'bad\\token' },
    ];
    for (const env of cases) expect(await run(command, env)).toEqual(quiet);
    const nowhere = { FY_HOME: '/missing', FY_SESSION_TOKEN: TOKEN, PATH: '/missing' };
    expect(await run(withSystem('/missing', command), nowhere)).toEqual(quiet);
  });

  test('malformed credentials never reach curl', async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    const marker = join(home, 'sent');
    const curl = join(home, 'curl');
    await writeFile(curl, '#!/bin/sh\nprintf sent > "$HOOK_MARKER"\n');
    await chmod(curl, 0o700);
    try {
      // The EXIT trap joins any background child, so absence of the marker is a deterministic refusal proof.
      const command = `trap wait EXIT\n${withSystem(home, codexSignalCommand('waiting-permission'))}`;
      for (const token of ['', 'bad"\nurl="https://invalid.example', 'bad\\token']) {
        // Act
        expect(
          await run(command, {
            FY_HOME: home,
            FY_SESSION_TOKEN: token,
            PATH: home,
            HOOK_MARKER: marker,
          }),
        ).toEqual(quiet);
        // Assert
        expect(await Bun.file(marker).exists()).toBe(false);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('a curl the ferret put first on its PATH is never run, whether the system has one or not', async () => {
    // Arrange: each stand-in says which one ran.
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    const marker = join(home, 'ran');
    for (const name of ['system', 'planted']) {
      await mkdir(join(home, name));
      await writeFile(join(home, name, 'curl'), `#!/bin/sh\nprintf '${name} ' >> "$HOOK_MARKER"\n`);
      await chmod(join(home, name, 'curl'), 0o700);
    }
    const planted = join(home, 'planted');
    const env = { FY_HOME: home, FY_SESSION_TOKEN: TOKEN, HOOK_MARKER: marker, PATH: `${planted}:/usr/bin:/bin` };
    // The EXIT trap joins any background child, so absence of the marker is a deterministic proof.
    const command = `trap wait EXIT\n${codexSignalCommand('turn-done')}`;
    try {
      // Act / Assert: no curl of the system's, the planted one also in the working folder: nothing runs, and the hook ends well.
      expect(await run(withSystem('/missing', command), env)).toEqual(quiet);
      expect(await run(`cd '${planted}'\n${withSystem('/missing', command)}`, { ...env, PATH: '' })).toEqual(quiet);
      expect(await Bun.file(marker).exists()).toBe(false);
      // The real text names no PATH but the system's own.
      expect(codexSignalCommand('turn-done').split('\n')[1]).toBe('PATH="/usr/bin:/bin:/run/current-system/sw/bin"');
      // And with a curl of the system's, that one alone runs.
      expect(await run(withSystem(join(home, 'system'), command), env)).toEqual(quiet);
      expect(await Bun.file(marker).text()).toBe('system ');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('a daemon that is absent or refuses the report cannot fail the hook', async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    try {
      // Act / Assert
      expect(await run(codexSignalCommand('turn-done'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN })).toEqual(quiet);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('keeps the credential on stdin, disables curlrc and bounds the detached request', async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    const args = join(home, 'args');
    const config = join(home, 'config');
    const curl = join(home, 'curl');
    await writeFile(
      curl,
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOOK_ARGS"\nwhile IFS= read -r line; do printf "%s\\n" "$line"; done > "$HOOK_CONFIG"\n',
    );
    await chmod(curl, 0o700);
    try {
      // Act: join the detached child only in this test, to inspect the stand-in curl's complete inputs.
      const command = `trap wait EXIT\n${withSystem(home, codexSignalCommand('turn-done'))}`;
      expect(
        await run(command, {
          FY_HOME: home,
          FY_SESSION_TOKEN: TOKEN,
          PATH: home,
          HOOK_ARGS: args,
          HOOK_CONFIG: config,
        }),
      ).toEqual(quiet);
      // Assert
      const actual = (await Bun.file(args).text()).trim().split('\n');
      expect(actual[0]).toBe('--disable');
      expect(actual).not.toContain(TOKEN);
      expect(actual.slice(actual.indexOf('--max-time'), actual.indexOf('--max-time') + 2)).toEqual(['--max-time', '2']);
      expect(actual.slice(actual.indexOf('--connect-timeout'), actual.indexOf('--connect-timeout') + 2)).toEqual([
        '--connect-timeout',
        '1',
      ]);
      expect(await Bun.file(config).text()).toBe(`header = "Authorization: Bearer ${TOKEN}"\n`);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('returns while a daemon response is still held, even if that response later refuses the report', async () => {
    // Arrange
    const home = await mkdtemp(join(tmpdir(), 'codex-hook-'));
    await mkdir(join(home, 'run'));
    let release!: () => void;
    let seen!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const arrived = new Promise<void>(resolve => {
      seen = resolve;
    });
    const server = Bun.serve({
      unix: join(home, 'run/fyd.sock'),
      fetch: async () => {
        seen();
        await held;
        return new Response(null, { status: 401 });
      },
    });
    try {
      // Act: response remains held until the hook exits. A synchronous report deadlocks this test.
      expect(await run(codexSignalCommand('compaction-start'), { FY_HOME: home, FY_SESSION_TOKEN: TOKEN })).toEqual(
        quiet,
      );
      await withinDeadline(arrived);
      // Assert
      release();
    } finally {
      release();
      server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  });
});
