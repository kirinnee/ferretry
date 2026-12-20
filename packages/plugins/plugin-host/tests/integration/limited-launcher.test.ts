import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LimitedPluginLauncher, type LimitsHost } from '../../daemon/adapters/limited-launcher.ts';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { RuntimePrograms } from '../../daemon/adapters/programs.ts';
import { Supervisor, type LaunchSpec } from '../../daemon/lib/supervisor.ts';
import { FakeChannel, quietLog, TestClock } from '../unit/support.ts';

const spec: LaunchSpec = {
  id: 'standup',
  hash: 'a'.repeat(64),
  version: '1.0.0',
  cwd: '/approved/standup/source' as never,
  entry: '/approved/standup/a.daemon.js',
  load: async () => new Uint8Array([1, 2]),
  limits: { memoryMiB: 128, folders: [] },
};
const disposals: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
});
const settle = async () => {
  for (let turn = 0; turn < 80; turn += 1) await Promise.resolve();
};
function fixture() {
  let out!: ReadableStreamDefaultController<Uint8Array>,
    err!: ReadableStreamDefaultController<Uint8Array>,
    ended!: (code: number) => void;
  let finished = false,
    ordinaryStarts = 0,
    startError: Error | undefined;
  const kills: string[] = [];
  const finish = (code: number) => {
    if (finished) return;
    finished = true;
    out.close();
    err.close();
    ended(code);
  };
  const written: (string | Uint8Array)[] = [];
  const child: ChildHandle = {
    pid: 123,
    stdout: new ReadableStream({
      start: c => {
        out = c;
      },
    }),
    stderr: new ReadableStream({
      start: c => {
        err = c;
      },
    }),
    exited: new Promise(resolve => {
      ended = resolve;
    }),
    pipes: [],
    closePipes: () => {},
    write: bytes => {
      written.push(bytes);
    },
    kill: signal => {
      kills.push(signal ?? 'SIGTERM');
      finish(0);
    },
  };
  disposals.push(() => finish(0));
  const started: { program: string; args: readonly string[]; options: SpawnOptions | undefined }[] = [];
  const spawn = {
    start: (program: string, args: readonly string[], options?: SpawnOptions) => {
      started.push({ program, args, options });
      if (startError) throw startError;
      return child;
    },
  } as SpawnPort;
  const ordinary = new FakeChannel();
  const clock = new TestClock();
  const verified: Parameters<LimitsHost['verifyScope']>[0][] = [];
  const host: LimitsHost = {
    platform: () => 'linux',
    executable: async () => '/nix/store/bun/bin/bun',
    path: () => '/usr/bin:/nix/store/bun/bin',
    exists: async path => path === '/usr' || path === '/nix/store',
    directory: async path => path,
    verifyScope: async target => {
      verified.push(target);
    },
  };
  const build = (facts: LimitsHost = host) =>
    new LimitedPluginLauncher(
      {
        start: async () => {
          ordinaryStarts += 1;
          return ordinary;
        },
      },
      spawn,
      {
        paths: async () => ({ child: '/* embedded host */', cwd: '/runtime/empty' as never }),
        release: async () => {},
      },
      facts,
      clock,
    );
  const emit = (value: unknown) => out.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
  return {
    host,
    build,
    clock,
    started,
    ordinary,
    child,
    written,
    kills,
    verified,
    spawn,
    finish,
    emit,
    ordinaryStarts: () => ordinaryStarts,
    failStart: (error: Error) => {
      startError = error;
    },
    prepared: () => {
      const unit = started[0]!.args.find(arg => arg.startsWith('--unit='))!.slice(7);
      emit({ t: 'prepared', cgroup: `0::/user.slice/${unit}\n` });
    },
  };
}

describe('optional OS-limited process adapter', () => {
  test('off preserves ordinary Bun argv, sealed options and the approved snapshot without reading a limits fact', async () => {
    const f = fixture();
    const parent = await mkdtemp(join(tmpdir(), 'plugin-limits-off-'));
    try {
      const { root } = await diskRoot(parent);
      const programs = new RuntimePrograms(root);
      const ordinary = new BunLauncher(f.spawn, programs, f.clock);
      const launcher = new LimitedPluginLauncher(
        ordinary,
        f.spawn,
        programs,
        {
          ...f.host,
          platform: () => {
            throw new Error('off reads no facts');
          },
        },
        f.clock,
      );
      const channel = await launcher.start({ ...spec, limits: undefined }, spec.load);
      const { child } = await programs.paths();
      const cwd = f.started[0]!.options!.cwd;
      expect(f.started).toEqual([
        {
          program: 'bun',
          args: [
            '--no-install',
            '--config=/dev/null',
            '--tsconfig-override=/dev/null',
            '--no-env-file',
            '--no-macros',
            '--eval',
            child,
          ],
          options: { cwd, sealed: true, ownGroup: true },
        },
      ]);
      expect(f.written).toEqual([`${JSON.stringify({ source: Buffer.from(await spec.load()).toString('base64') })}\n`]);
      channel.close();
      await f.child.exited;
    } finally {
      f.finish(0);
      await rm(parent, { recursive: true, force: true });
    }
  });
  test('off delegates without inspecting host facts', async () => {
    const f = fixture();
    expect(
      await f
        .build({
          ...f.host,
          platform: () => {
            throw new Error('unexpected');
          },
        })
        .start({ ...spec, limits: undefined }, spec.load),
    ).toBe(f.ordinary);
    expect(f.started).toEqual([]);
    expect(f.ordinaryStarts()).toBe(1);
  });
  test('unsupported platform, missing Bun and unavailable or invalid folder refuse before spawn', async () => {
    const f = fixture();
    await expect(f.build({ ...f.host, platform: () => 'darwin' }).start(spec, spec.load)).rejects.toThrow(
      'require Linux',
    );
    await expect(f.build({ ...f.host, executable: async () => undefined }).start(spec, spec.load)).rejects.toThrow(
      'need Bun installed',
    );
    const folder = { ...spec, limits: { memoryMiB: 128, folders: [{ path: '/work', write: true }] } };
    await expect(f.build({ ...f.host, directory: async () => undefined }).start(folder, spec.load)).rejects.toThrow(
      'folder is unavailable',
    );
    await expect(f.build({ ...f.host, directory: async () => '/proc' }).start(folder, spec.load)).rejects.toThrow();
    expect(f.started).toEqual([]);
  });
  test('waits for trusted preparation, reads back caps, then authorizes and releases the snapshot', async () => {
    const f = fixture();
    let authorizations = 0;
    const pending = f.build().start(spec, async () => {
      authorizations += 1;
      expect(f.verified).toHaveLength(1);
      return await spec.load();
    });
    await settle();
    expect(f.started).toHaveLength(1);
    expect(authorizations).toBe(0);
    expect(f.written).toEqual([]);
    f.emit({ t: 'ready' });
    f.emit({ t: 'log', line: 'trusted wrapper output' });
    await settle();
    expect(authorizations).toBe(0);
    f.prepared();
    const channel = await pending;
    expect(authorizations).toBe(1);
    expect(f.verified).toHaveLength(2);
    expect(f.verified[0]).toMatchObject({
      memoryMiB: 128,
      executable: '/nix/store/bun/bin/bun',
      child: '/* embedded host */',
    });
    expect(f.verified[0]!.unit).toMatch(/^fy-plugin-[a-f0-9-]+\.scope$/u);
    const args = f.started[0]!.args;
    expect(f.started[0]).toMatchObject({ program: 'systemd-run', options: { cwd: '/runtime/empty', ownGroup: true } });
    expect(args).toContain('--property=MemoryMax=128M');
    expect(args).toContain('--property=MemorySwapMax=0');
    expect(args).toContain('--die-with-parent');
    expect(args).not.toContain('/lib64');
    expect(args).not.toContain(spec.entry);
    expect(args.slice(-10)).toEqual([
      '/nix/store/bun/bin/bun',
      '--no-install',
      '--config=/dev/null',
      '--tsconfig-override=/dev/null',
      '--no-env-file',
      '--no-macros',
      '--eval',
      '/* embedded host */',
      '--',
      '--limits-scope',
    ]);
    expect(f.written).toEqual([`${JSON.stringify({ source: Buffer.from(await spec.load()).toString('base64') })}\n`]);
    const heard: unknown[] = [];
    channel.listen({
      message: m => {
        heard.push(m);
      },
      closed: () => {},
    });
    f.emit({ t: 'ready' });
    await settle();
    expect(heard).toEqual([{ t: 'ready' }]);
    channel.send({ t: 'stop' });
    expect(f.written.at(-1)).toBe('{"t":"stop"}\n');
    channel.close();
    await f.child.exited;
  });
  test('ineffective caps kill the candidate before approval is read or executable bytes are sent', async () => {
    const f = fixture();
    let authorizations = 0;
    const pending = f
      .build({
        ...f.host,
        verifyScope: async () => {
          throw new Error('memory cap not effective');
        },
      })
      .start(spec, async () => {
        authorizations += 1;
        return await spec.load();
      });
    await settle();
    f.prepared();
    await expect(pending).rejects.toThrow('not effective');
    expect(authorizations).toBe(0);
    expect(f.written).toEqual([]);
    expect(f.kills).toEqual(['SIGKILL']);
  });
  test.each(['memory', 'swap'] as const)(
    'a %s cap changed during approval refuses the snapshot at the final readback',
    async cap => {
      const f = fixture();
      let changed = false;
      let reads = 0;
      const pending = f
        .build({
          ...f.host,
          verifyScope: async () => {
            reads += 1;
            if (changed) throw new Error(`${cap} cap changed`);
          },
        })
        .start(spec, async () => {
          expect(reads).toBe(1);
          changed = true;
          return await spec.load();
        });
      await settle();
      f.prepared();
      await expect(pending).rejects.toThrow(`${cap} cap changed`);
      expect(reads).toBe(2);
      expect(f.written).toEqual([]);
      expect(f.kills).toEqual(['SIGKILL']);
    },
  );
  test.each(['approval', 'stop', 'activation'] as const)(
    'a changed %s during the final cap read ends the candidate without sending bytes',
    async change => {
      const f = fixture();
      let reads = 0;
      let approved = true;
      let reached!: () => void;
      const reading = new Promise<void>(resolve => {
        reached = resolve;
      });
      let release!: () => void;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      const limited = f.build({
        ...f.host,
        verifyScope: async () => {
          reads += 1;
          if (reads === 2) {
            reached();
            await held;
          }
        },
      });
      const supervisor = new Supervisor({
        launcher: {
          start: async (candidate, authorize, current) => {
            if (candidate.hash === spec.hash) return await limited.start(candidate, authorize, current);
            await authorize();
            return new FakeChannel();
          },
        },
        clock: f.clock,
        log: quietLog,
        changed: () => {},
        parked: () => {},
      });
      const activating = supervisor.activate({ ...spec, approved: async () => approved });
      await settle();
      f.prepared();
      await reading;
      let changing: Promise<void> | undefined;
      if (change === 'approval') approved = false;
      if (change === 'stop') changing = supervisor.stop(spec.id);
      if (change === 'activation') changing = supervisor.activate({ ...spec, hash: 'newer' });
      release();
      await activating;
      await changing;
      expect(reads).toBe(2);
      expect(f.written).toEqual([]);
      expect(f.kills).toEqual(['SIGKILL']);
      expect(supervisor.status(spec.id).running?.hash).toBe(change === 'activation' ? 'newer' : undefined);
      await supervisor.stopAll();
    },
  );

  test('an approval withdrawn during scope preparation never reaches import', async () => {
    const f = fixture();
    const pending = f.build().start(spec, async () => {
      throw new Error('approval withdrawn');
    });
    await settle();
    f.prepared();
    await expect(pending).rejects.toThrow('approval withdrawn');
    expect(f.written).toEqual([]);
    expect(f.kills).toEqual(['SIGKILL']);
  });
  test('a preparation timeout is bounded and kills the group without ordinary fallback', async () => {
    const f = fixture();
    const pending = f.build().start(spec, spec.load);
    await settle();
    f.clock.tick(10_000);
    await expect(pending).rejects.toThrow('did not report its scope');
    expect(f.kills).toEqual(['SIGKILL']);
    expect(f.ordinaryStarts()).toBe(0);
  });
  test('namespace failure is observed before readiness and preserves the diagnostic', async () => {
    const f = fixture();
    const pending = f.build().start(spec, spec.load);
    await settle();
    f.emit({ t: 'log', line: 'bwrap: namespace unavailable' });
    f.finish(1);
    await expect(pending).rejects.toThrow('bwrap: namespace unavailable');
    expect(f.written).toEqual([]);
    expect(f.ordinaryStarts()).toBe(0);
  });
  test('missing systemd-run refuses without fallback', async () => {
    const f = fixture();
    f.failStart(new Error('systemd-run unavailable'));
    await expect(f.build().start(spec, spec.load)).rejects.toThrow('systemd-run unavailable');
    expect(f.ordinaryStarts()).toBe(0);
  });
  test('the real supervisor records a refused limited candidate and sends no plugin code', async () => {
    const f = fixture();
    const supervisor = new Supervisor({
      launcher: f.build(),
      clock: f.clock,
      log: quietLog,
      changed: () => {},
      parked: () => {},
    });
    const activating = supervisor.activate(spec);
    await settle();
    f.finish(1);
    await activating;
    expect(supervisor.status('standup').running).toBeUndefined();
    expect(supervisor.status('standup').error).toContain('code 1');
    expect(f.written).toEqual([]);
    await supervisor.stopAll();
  });
});
