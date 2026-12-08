import { afterEach, beforeEach, describe, it } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import should from 'should';
import { spawnSetupToken } from '../../../daemon/adapters/token-login/pty-child.ts';
import { TokenOutputReader } from '../../../daemon/lib/token-login/capture.ts';
import { TokenLoginService } from '../../../daemon/lib/token-login/service.ts';

/**
 * The adapter run FOR REAL against util-linux `script` and a fake `claude` that behaves like the real one measured
 * on this box: it prints nothing unless it has a TTY, draws the sign-in URL as a wrapped OSC-8 hyperlink, reads one
 * line, then prints the token the way Ink does. Skipped where `script` is not util-linux.
 */
const TOKEN = `sk-ant-oat01-${'Zq9_x-7Fake'.repeat(9)}`;
const isLinuxScript = Bun.which('script') !== null && process.platform === 'linux';

const spawnPort = (path: string): SpawnPort => ({
  run: async () => {
    throw new Error('not used');
  },
  runBytes: async () => {
    throw new Error('not used');
  },
  start: (program, args, options) => {
    const child = Bun.spawn([program, ...args], {
      env: {
        PATH: `${path}:${process.env.PATH ?? ''}`,
        HOME: path,
        ...(options?.env as Record<string, string> | undefined),
      },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return {
      pid: child.pid,
      stdout: child.stdout,
      stderr: child.stderr,
      write: (chunk: string | Uint8Array) => {
        child.stdin.write(chunk);
        child.stdin.flush();
      },
      kill: (signal?: string) => child.kill(signal as never),
      exited: child.exited,
      pipes: [],
      closePipes: () => undefined,
    } as unknown as ChildHandle;
  },
});

describe.skipIf(!isLinuxScript)('claude setup-token on a private pty', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'fy-pty-'));
    await writeFile(
      join(dir, 'claude'),
      [
        '#!/bin/sh',
        // No TTY, no output: as measured with the real one.
        '[ -t 0 ] || { sleep 30; exit 1; }',
        'printf "\\033]8;id=1;https://claude.com/cai/oauth/authorize?code=true&state=zz\\007\\033[38;5;246mhttps://claude.com/cai/oau\\033[39m\\033]8;;\\007\\r\\r\\n"',
        'printf "\\033[2GPaste\\033[8Gcode\\033[13Ghere\\r\\r\\n"',
        'read code',
        '[ -n "$code" ] || exit 2',
        `printf "\\033[2GYour\\033[7GOAuth\\033[13Gtoken:\\r\\r\\n\\r\\r\\n${TOKEN}\\r\\r\\n\\r\\r\\n\\033[2GStore\\033[8Gthis.\\r\\r\\n"`,
        'sleep 5',
        '',
      ].join('\n'),
    );
    await chmod(join(dir, 'claude'), 0o755);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('should reach the URL, take a code and read the token, end to end', async () => {
    const events: string[] = [];
    const reader = new TokenOutputReader({
      url: url => events.push(`url:${url.startsWith('https://claude.com/cai/oauth/authorize?')}`),
      token: token => events.push(`token:${token === TOKEN}`),
    });
    const child = spawnSetupToken(spawnPort(dir))({
      output: chunk => reader.feed(chunk),
      stderr: bytes => reader.countStderr(bytes),
    });
    try {
      for (let waited = 0; waited < 50 && !events.includes('url:true'); waited += 1) await Bun.sleep(100);
      should(events).eql(['url:true']);
      should(child.write('the-code\r')).be.true();
      for (let waited = 0; waited < 50 && events.length < 2; waited += 1) await Bun.sleep(100);
      should(events).eql(['url:true', 'token:true']);
    } finally {
      child.kill();
      await child.exited;
    }
  });

  it('should be the same flow through the service, with the token going to the Vault call and nowhere else', async () => {
    const puts: string[] = [];
    const writes: unknown[] = [];
    let now = 0;
    const service = new TokenLoginService({
      spawn: spawnSetupToken(spawnPort(dir)),
      putSecret: async (_name, value) => {
        puts.push(value);
      },
      existing: () => undefined,
      writeLogin: async (_id, patch) => {
        writes.push(patch);
        return 'written';
      },
      now: () => now,
      after: (ms, run) => {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
      },
      note: () => undefined,
    });
    const started = await service.start('work');
    should(started.url.startsWith('https://claude.com/')).be.true();
    should(await service.submitCode('work', 'the-code')).eql({ ok: true });
    should(puts).eql([TOKEN]);
    should(JSON.stringify(writes).includes(TOKEN)).be.false();
    now += 1;
    service.shutdown();
  });
});
