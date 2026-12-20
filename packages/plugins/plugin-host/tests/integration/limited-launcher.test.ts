import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnPort, SpawnOptions } from '@ferretry/kernel/contract';
import { LimitedPluginLauncher, type LimitsHost } from '../../daemon/adapters/limited-launcher.ts';
import { FakeChannel, quietLog, TestClock } from '../unit/support.ts';
import { Supervisor, type LaunchSpec } from '../../daemon/lib/supervisor.ts';
import { BunLauncher } from '../../daemon/adapters/bun-launcher.ts';
import { RuntimePrograms } from '../../daemon/adapters/programs.ts';
import { diskRoot } from '@ferretry/kernel/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const spec: LaunchSpec = {
  id: 'standup',
  hash: 'a'.repeat(64),
  version: '1.0.0',
  cwd: '/approved/standup/source' as never,
  entry: `/approved/standup/${'a'.repeat(64)}.daemon.js`,
  load: async () => new Uint8Array(),
  limits: { memoryMiB: 128, folders: [] },
};

function fixture() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let err!: ReadableStreamDefaultController<Uint8Array>;
  let ended!: (code: number) => void;
  let killed = false;
  let startError: Error | undefined;
  let ordinaryStarts = 0;
  const finish = (code: number) => {
    if (killed) return;
    killed = true;
    out.close();
    err.close();
    ended(code);
  };
  const written: unknown[] = [];
  const child: ChildHandle = {
    pid: 123,
    stdout: new ReadableStream({
      start: controller => {
        out = controller;
      },
    }),
    stderr: new ReadableStream({
      start: controller => {
        err = controller;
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
    kill: () => finish(0),
  };
  const started: { program: string; args: readonly string[]; options: SpawnOptions | undefined }[] = [];
  const spawn = {
    start(program: string, args: readonly string[], options?: SpawnOptions) {
      started.push({ program, args, options });
      if (startError !== undefined) throw startError;
      return child;
    },
  } as SpawnPort;
  const ordinary = new FakeChannel();
  const host: LimitsHost = {
    platform: () => 'linux',
    executable: async () => '/nix/store/bun/bin/bun',
    path: () => '/usr/bin:/nix/store/bun/bin',
    exists: async path => path === '/usr' || path === '/nix/store',
    memoryController: async () => true,
    directory: async path => path,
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
      { paths: async () => ({ child: '/runtime/child.mjs' }) },
      facts,
      new TestClock(),
    );
  return {
    host,
    build,
    started,
    ordinary,
    child,
    written,
    spawn,
    ordinaryStarts: () => ordinaryStarts,
    failStart: (error: Error) => {
      startError = error;
    },
    finish,
    emit: (value: unknown) => out.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`)),
  };
}

describe('optional OS-limited process adapter', () => {
  test('off preserves the existing Bun argv and sealed process options exactly', async () => {
    const f = fixture();
    const parent = await mkdtemp(join(tmpdir(), 'plugin-limits-off-'));
    try {
      const { root } = await diskRoot(parent);
      const programs = new RuntimePrograms(root);
      const ordinary = new BunLauncher(f.spawn, programs, new TestClock());
      const launcher = new LimitedPluginLauncher(
        ordinary,
        f.spawn,
        programs,
        {
          ...f.host,
          platform: () => {
            throw new Error('off reads no host facts');
          },
        },
        new TestClock(),
      );
      const channel = await launcher.start({ ...spec, limits: undefined }, spec.load);
      const { child } = await programs.paths();
      expect(f.started).toEqual([
        {
          program: 'bun',
          args: ['--no-install', 'run', '--no-env-file', '--no-macros', child, spec.entry],
          options: { cwd: spec.cwd, sealed: true, ownGroup: true },
        },
      ]);
      channel.close();
      await f.child.exited;
    } finally {
      f.child.kill();
      await rm(parent, { recursive: true, force: true });
    }
  });

  test('off delegates to the ordinary launcher without reading a host fact', async () => {
    const f = fixture();
    const host = {
      ...f.host,
      platform: () => {
        throw new Error('off reads no host facts');
      },
    };
    expect(await f.build(host).start({ ...spec, limits: undefined }, spec.load)).toBe(f.ordinary);
    expect(f.started).toEqual([]);
    f.child.kill();
  });

  test('requested unsupported platform or a missing Bun refuses before anything starts', async () => {
    const f = fixture();
    await expect(f.build({ ...f.host, platform: () => 'darwin' }).start(spec, spec.load)).rejects.toThrow(
      'require Linux',
    );
    await expect(f.build({ ...f.host, executable: async () => undefined }).start(spec, spec.load)).rejects.toThrow(
      'need Bun installed',
    );
    await expect(f.build({ ...f.host, memoryController: async () => false }).start(spec, spec.load)).rejects.toThrow(
      'memory controller',
    );
    await expect(
      f
        .build({ ...f.host, directory: async () => undefined })
        .start({ ...spec, limits: { memoryMiB: 128, folders: [{ path: '/work', write: true }] } }, spec.load),
    ).rejects.toThrow('folder is unavailable');
    await expect(
      f
        .build({ ...f.host, directory: async () => '/proc' })
        .start({ ...spec, limits: { memoryMiB: 128, folders: [{ path: '/work', write: true }] } }, spec.load),
    ).rejects.toThrow();
    expect(f.started).toEqual([]);
    f.child.kill();
  });

  test('launches the real StdioChannel around systemd and namespace argv, preserving ready, requests and group kill', async () => {
    const f = fixture();
    const subject = await f.build().start(spec, spec.load);
    const heard: unknown[] = [];
    subject.listen({
      message: message => {
        heard.push(message);
      },
      closed: () => {},
    });
    f.emit({ t: 'ready' });
    await Promise.resolve();
    await Promise.resolve();
    subject.send({ t: 'stop' });
    expect(f.started[0]).toMatchObject({ program: 'systemd-run', options: { cwd: spec.cwd, ownGroup: true } });
    const args = f.started[0]!.args;
    expect(args[0]).toBe('--user');
    expect(args).not.toContain('--system');
    expect(args).toContain('--scope');
    expect(args).toContain('--property=MemoryMax=128M');
    expect(args).toContain('--die-with-parent');
    expect(args).toContain('--ro-bind');
    expect(args).not.toContain('/lib64');
    expect(args).toContain('/runtime/child.mjs');
    expect(args.slice(-7)).toEqual([
      '/nix/store/bun/bin/bun',
      '--no-install',
      'run',
      '--no-env-file',
      '--no-macros',
      '/runtime/child.mjs',
      spec.entry,
    ]);
    expect(heard).toEqual([{ t: 'ready' }]);
    expect(f.written).toEqual(['{"t":"stop"}\n']);
    subject.close();
    await f.child.exited;
  });

  test('missing systemd-run refuses the start without falling back to Bun', async () => {
    const f = fixture();
    f.failStart(new Error('systemd-run is unavailable'));
    await expect(f.build().start(spec, spec.load)).rejects.toThrow('systemd-run is unavailable');
    expect(f.ordinaryStarts()).toBe(0);
    expect(f.started.map(call => call.program)).toEqual(['systemd-run']);
    f.child.kill();
  });

  test('a namespace or manager failure before readiness refuses the candidate without an unlimited fallback', async () => {
    const f = fixture();
    const supervisor = new Supervisor({
      launcher: f.build(),
      clock: new TestClock(),
      log: quietLog,
      changed: () => {},
      parked: () => {},
    });
    const activating = supervisor.activate(spec);
    for (let turn = 0; turn < 30 && f.started.length === 0; turn += 1) await Promise.resolve();
    expect(f.started).toHaveLength(1);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    f.finish(1);
    await activating;
    expect(supervisor.status(spec.id).running).toBeUndefined();
    expect(supervisor.status(spec.id).error).toContain('ended before it was ready');
    expect(f.ordinaryStarts()).toBe(0);
    expect(f.started.map(call => call.program)).toEqual(['systemd-run']);
    await supervisor.stopAll();
  });
});
