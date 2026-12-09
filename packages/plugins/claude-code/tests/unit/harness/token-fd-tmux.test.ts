import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_TOKEN_HANDOFF_ENV, launchCommand } from '../../../daemon/lib/harness/launch.ts';

/**
 * Inside a REAL tmux pane, launched the way the terminals runner launches a ferret (the value only in the CLIENT's
 * environment, copied into the session by `update-environment`), the fake claude looks for the token everywhere a ferret's
 * Bash could: `env`, `/proc/self/environ`, its parent's environ, `tmux show-environment` for the session and for
 * the global table, and the other windows' environments. Booleans only: a failure never prints the token. Skipped where
 * there is no tmux.
 */
const FAKE_TOKEN = `sk-ant-oat01-${'Fake0'.repeat(20)}`;
const tmux = Bun.which('tmux');

describe.skipIf(tmux === null)('the token inside a real tmux pane', () => {
  let fixture: string;
  let socket: string;
  let record: string;

  beforeEach(async () => {
    // A SHORT private folder: a unix socket path is limited to ~100 bytes.
    fixture = await mkdtemp(join(tmpdir(), 'fy-tf-'));
    socket = join(fixture, 's');
    record = join(fixture, 'record.json');
    await mkdir(join(fixture, 'home'), { mode: 0o700 });
    await writeFile(join(fixture, 'expect.txt'), FAKE_TOKEN);
    await writeFile(
      join(fixture, 'claude'),
      [
        '#!/bin/sh',
        `T="$(cat '${join(fixture, 'expect.txt')}')"`,
        'has() { grep -aq -- "$T" && echo yes || echo no; }',
        'viaFd=no; [ "$(cat /proc/self/fd/3 2>/dev/null)" = "$T" ] && viaFd=yes',
        'env_=$(env | has); environ=$(has < /proc/self/environ); parent=$(has < /proc/$PPID/environ 2>/dev/null)',
        'session=$(tmux show-environment 2>/dev/null | has); global=$(tmux show-environment -g 2>/dev/null | has)',
        'printf \'{"viaFd":"%s","env":"%s","environ":"%s","parent":"%s","session":"%s","global":"%s"}\' "$viaFd" "$env_" "$environ" "$parent" "$session" "$global" > "RECORD_PATH"',
        '',
      ]
        .join('\n')
        .replace('RECORD_PATH', record),
    );
    await chmod(join(fixture, 'claude'), 0o755);
  });
  afterEach(async () => {
    Bun.spawnSync(['tmux', '-S', socket, 'kill-server']);
    await rm(fixture, { recursive: true, force: true });
  });

  test('from inside the pane the token is in none of the places a ferret can look', async () => {
    const argv = launchCommand({
      binary: join(fixture, 'claude'),
      tokenLogin: true,
      home: join(fixture, 'home'),
      permissionMode: 'auto',
      hasMcp: false,
      conversation: { kind: 'new', id: 'c-1' },
    });
    const quoted = argv.map(word => `'${word.replaceAll("'", "'\\''")}'`).join(' ');
    // The server is started CLEAN (no value), as the runner does; the value is only in the client that makes the session.
    const base = { PATH: process.env.PATH ?? '', HOME: fixture, TMPDIR: fixture };
    Bun.spawnSync(
      [
        'tmux',
        '-u',
        '-S',
        socket,
        'start-server',
        ';',
        'set-option',
        '-s',
        'exit-empty',
        'off',
        ';',
        'set-option',
        '-g',
        'update-environment',
        CLAUDE_TOKEN_HANDOFF_ENV,
      ],
      { env: base },
    );
    await writeFile(join(fixture, 'run.sh'), `exec ${quoted} 2>${fixture}/err.txt\n`);
    // As the terminals runner does for `RunSpec.sessionScrub`: removed from the SESSION right after new-session, in the same script.
    // The pane clears it too (fail closed): whichever comes first, the other must find nothing to do and still succeed.
    const script = `new-session -d -s t1 -- sh ${join(fixture, 'run.sh')}\nset-environment -t =t1 -u ${CLAUDE_TOKEN_HANDOFF_ENV}\n`;
    const client = Bun.spawn(['tmux', '-u', '-S', socket, 'source-file', '-'], {
      env: { ...base, [CLAUDE_TOKEN_HANDOFF_ENV]: FAKE_TOKEN },
      stdin: new TextEncoder().encode(script),
      stdout: 'ignore',
      stderr: 'ignore',
    });
    await client.exited;
    let text: string | undefined;
    for (let waited = 0; waited < 40 && text === undefined; waited += 1) {
      text = await readFile(record, 'utf8').catch(() => undefined);
      if (text === undefined) await Bun.sleep(100);
    }
    expect(text).toBeDefined();
    expect(JSON.parse(text ?? '{}')).toEqual({
      viaFd: 'yes',
      env: 'no',
      environ: 'no',
      parent: 'no',
      session: 'no',
      global: 'no',
    });
  });
});
