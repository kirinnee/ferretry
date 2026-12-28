import { describe, expect, test } from 'bun:test';
import type { FencedPath, SpawnPort, SpawnRunOptions } from '@ferretry/kernel/contract';
import type { LaunchSpec, Runner, RunSpec } from '@ferretry/core-ferrets/contract';
import { type Duration, ok } from '@ferretry/std';
import { HostPrograms } from '../../daemon/adapters/host-programs.ts';
import { HostCodexProbe } from '../../daemon/adapters/probe.ts';
import { lifecyclePart } from '../../daemon/harness/parts/lifecycle.ts';
import type { ReportHooksCheck } from '../../daemon/lib/update/index.ts';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { realClock } from './ports.ts';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const held = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
};
const stamp = (size = 100) => `1:2:${size}:2026-12-20 01:00:00.000000001 +0000:2026-12-20 01:00:00.000000002 +0000`;
const answer = (stdout = '', exitCode = 0) => ({ stdout, stderr: '', exitCode, signal: null });

function world(manualDeadlines = false) {
  const controller = new AbortController();
  const children: { program: string; signal?: AbortSignal }[] = [];
  let now = 0;
  let metadata = stamp();
  let path = '/real/codex';
  let executable = '/bin/codex';
  let platform = 'Linux';
  let reads = 0;
  let identityReads = 0;
  let stalled: 'realpath' | 'stat' | 'printenv' | undefined;
  const identity = held<ReturnType<typeof answer>>();
  let version = () => Promise.resolve(answer('codex-cli 0.170.0'));
  let checks = 0;
  let trusted: ReportHooksCheck['trusted'] = async () => true;
  const spawn = {
    run: async (program: string, _args: readonly string[], options?: SpawnRunOptions) => {
      children.push({ program, signal: options?.signal });
      if (program === 'realpath') identityReads++;
      if (program === stalled) return await identity.promise;
      if (program === 'realpath') return answer(path);
      if (program === 'uname') return answer(platform);
      if (program === 'stat') return answer(metadata);
      if (program === '/bin/codex' || program === '/alias/codex') {
        reads++;
        return await version();
      }
      return answer();
    },
  } as unknown as SpawnPort;
  const probe = new HostCodexProbe(
    spawn,
    new HostPrograms(spawn),
    '/probe' as FencedPath,
    undefined,
    controller.signal,
    {
      trusted: async (...asked) => {
        checks++;
        return await trusted(...asked);
      },
    },
  );
  const timers = new Map<number, () => void>();
  const deadlines: number[] = [];
  const actualClock = realClock();
  const clock = {
    ...actualClock,
    nowMs: () => now,
    after: (delay: Duration, fn: () => void) => {
      if (!manualDeadlines) return actualClock.after(delay, fn);
      const id = deadlines.push(delay);
      timers.set(id, fn);
      return () => {
        timers.delete(id);
      };
    },
  };
  const commands: (readonly string[])[] = [];
  const runner = {
    start: async (spec: RunSpec) => {
      commands.push(spec.command);
      return ok({});
    },
    resume: async (spec: RunSpec) => {
      commands.push(spec.command);
      return ok({});
    },
  } as unknown as Runner;
  const lifecycle = lifecyclePart({
    kernel: { clock, state: { write: async () => {} }, log: { warn: () => undefined } },
    say: () => undefined,
    probe,
    locate: async () => ({ outcome: 'located', path: executable }),
    permissionModeNow: () => 'auto',
    settingsNow: async () => new Map(),
    hooksNow: async () => [],
    // A home with nothing in it: every launch now looks for old shell snapshots in it.
    ensureHome: async () => ({ resolve: () => ({ ok: false }) }),
    poolHistory: async () => undefined,
    rollouts: { launched: async () => true, committedLength: async () => undefined },
    uncommitted: new Set<string>(),
    // The version read matters only to a launch that adds the report hooks: here the owner has said yes to them.
    options: { signalHooksTrusted: () => true },
  } as unknown as HarnessContext);
  const spec = { ferret: 'f1', folder: '/work', home: '/home/f1', parts: [] } as unknown as LaunchSpec;
  const launch = async (resume = false) =>
    resume
      ? await lifecycle.resume(spec, runner, {} as RunSpec['env'], 'conv-1')
      : await lifecycle.start(spec, runner, {} as RunSpec['env']);
  return {
    probe,
    children,
    stop: () => controller.abort(),
    clock,
    launch,
    commands,
    deadlines,
    expire: () => {
      for (const fn of timers.values()) fn();
      timers.clear();
    },
    reads: () => reads,
    checks: () => checks,
    setTrusted: (value: typeof trusted) => {
      trusted = value;
    },
    identityReads: () => identityReads,
    setNow: (value: number) => {
      now = value;
    },
    setMetadata: (value: string) => {
      metadata = value;
    },
    setPath: (value: string) => {
      path = value;
    },
    setExecutable: (value: string) => {
      executable = value;
    },
    setPlatform: (value: string) => {
      platform = value;
    },
    stall: (value: typeof stalled) => {
      stalled = value;
    },
    identity,
    setVersion: (value: typeof version) => {
      version = value;
    },
  };
}

export function launchProbeCases(): void {
  describe('optional Codex launch version capability', () => {
    test('stopping before a launch spawns no probe subprocess', async () => {
      const w = world();
      w.stop();
      expect(await w.probe.launchVersion('/bin/codex', w.clock)).toBeUndefined();
      expect((await w.probe.version('/bin/codex')).state).toBe('unreadable');
      expect(w.children).toEqual([]);
    });

    for (const program of ['realpath', 'stat', 'printenv'] as const) {
      test(`stopping during ${program} cannot spawn a later probe stage`, async () => {
        const w = world();
        w.stall(program);
        const launch = w.probe.launchVersion('/bin/codex', w.clock);
        await tick();
        const count = w.children.length;
        w.stop();
        w.identity.resolve(answer(program === 'realpath' ? '/real/codex' : stamp()));
        await launch;
        await tick();
        expect(w.children).toHaveLength(count);
        expect(w.reads()).toBe(0);
        expect(w.children.every(child => child.signal?.aborted)).toBe(true);
      });
    }

    test('stopping during the version child ends it and never rechecks identity', async () => {
      const w = world();
      let ended = false;
      w.setVersion(
        () =>
          new Promise(resolve => {
            w.children.at(-1)?.signal?.addEventListener(
              'abort',
              () => {
                ended = true;
                resolve(answer('', 143));
              },
              { once: true },
            );
          }),
      );
      await w.probe.launchVersion('/bin/codex', w.clock);
      await tick();
      expect(w.reads()).toBe(1);
      const count = w.children.length;
      w.stop();
      await tick();
      expect(ended).toBe(true);
      expect(w.children).toHaveLength(count);
      expect(w.children.every(child => child.signal?.aborted)).toBe(true);
    });

    test('a version that answers after stop cannot begin another identity lookup', async () => {
      const w = world();
      const pending = held<ReturnType<typeof answer>>();
      w.setVersion(() => pending.promise);
      await w.launch();
      await tick();
      const count = w.children.length;
      w.stop();
      pending.resolve(answer('codex-cli 0.170.0'));
      await tick();
      expect(w.children).toHaveLength(count);
    });

    test('a version read that never answers cannot delay start or resume and runs only once', async () => {
      const w = world();
      w.setVersion(() => new Promise(() => {}));
      expect((await w.launch()).ok).toBe(true);
      expect((await w.launch(true)).ok).toBe(true);
      expect(w.commands).toHaveLength(2);
      expect(w.commands.every(command => !command.some(word => word.startsWith('hooks=')))).toBe(true);
      expect(w.reads()).toBe(1);
    }, 1000);

    test('the next launch uses the answer, and every replacement gets its own read', async () => {
      const w = world();
      await w.launch();
      await tick();
      expect(w.commands[0]?.some(word => word.startsWith('hooks='))).toBe(false);
      await w.launch(true);
      expect(w.commands[1]?.some(word => word.startsWith('hooks='))).toBe(true);
      expect(w.reads()).toBe(1);
      w.setMetadata(stamp(101));
      await w.launch();
      expect(w.commands[2]?.some(word => word.startsWith('hooks='))).toBe(false);
      await tick();
      await w.launch();
      expect(w.commands[3]?.some(word => word.startsWith('hooks='))).toBe(true);
      expect(w.reads()).toBe(2);
      w.setPath('/new/codex');
      await w.launch();
      await tick();
      expect(w.reads()).toBe(3);
      w.setMetadata(stamp().replace('.000000001', '.000000003'));
      await w.launch();
      await tick();
      expect(w.reads()).toBe(4);
    });

    test('two aliases of the same executable identity share one pending read and answer', async () => {
      const w = world();
      const pending = held<ReturnType<typeof answer>>();
      w.setVersion(() => pending.promise);
      await w.launch();
      w.setExecutable('/alias/codex');
      await w.launch(true);
      expect(w.reads()).toBe(1);
      pending.resolve(answer('codex-cli 0.170.0'));
      await tick();
      await w.launch();
      expect(w.reads()).toBe(1);
      expect(w.commands.at(-1)?.some(word => word.startsWith('hooks='))).toBe(true);
    });

    test('an answer for an old identity cannot enable hooks on a replacement', async () => {
      const w = world();
      const old = held<ReturnType<typeof answer>>();
      w.setVersion(() => old.promise);
      await w.launch();
      w.setMetadata(stamp(102));
      w.setVersion(async () => answer('codex-cli 0.145.0'));
      await w.launch(true);
      await tick();
      old.resolve(answer('codex-cli 0.170.0'));
      await tick();
      await w.launch();
      expect(w.commands.every(command => !command.some(word => word.startsWith('hooks=')))).toBe(true);
    });

    for (const failure of ['unreadable', 'throws'] as const) {
      test(`a ${failure} probe is retried later, never on every launch`, async () => {
        const w = world();
        let failures = 0;
        if (failure === 'unreadable') w.setVersion(async () => answer('node 99.0.0'));
        else
          w.probe.version = async () => {
            failures++;
            throw new Error('probe failed');
          };
        await w.launch();
        await tick();
        await w.launch(true);
        await w.launch();
        expect(w.reads()).toBe(failure === 'unreadable' ? 1 : 0);
        expect(failures).toBe(failure === 'throws' ? 1 : 0);
        w.setNow(60_000);
        w.probe.version = async () => ({ state: 'ok', version: '0.170.0' });
        await w.launch();
        await tick();
        await w.launch(true);
        expect(w.commands.at(-1)?.some(word => word.startsWith('hooks='))).toBe(true);
      });
    }

    for (const program of ['realpath', 'stat'] as const) {
      test(`a stalled ${program} is bounded on start and resume, with one background read`, async () => {
        const w = world(true);
        w.stall(program);
        for (const resume of [false, true]) {
          const pending = w.launch(resume);
          await tick();
          w.expire();
          expect((await pending).ok).toBe(true);
        }
        expect(w.deadlines).toEqual([300, 300]);
        expect(w.identityReads()).toBe(1);
        expect(w.reads()).toBe(0);
        expect(w.commands.every(command => !command.some(word => word.startsWith('hooks=')))).toBe(true);
        w.identity.resolve(answer(program === 'realpath' ? '/real/codex' : stamp()));
        await tick();
        await w.launch();
        expect(w.commands.at(-1)?.some(word => word.startsWith('hooks='))).toBe(true);
      });

      test(`a cached answer is omitted when today's ${program} does not answer`, async () => {
        const w = world(true);
        await w.launch();
        await tick();
        w.stall(program);
        const pending = w.launch(true);
        await tick();
        w.expire();
        await pending;
        expect(w.commands.at(-1)?.some(word => word.startsWith('hooks='))).toBe(false);
      });
    }

    test('a changed identity while the version is read cannot cache that answer', async () => {
      const w = world();
      const pending = held<ReturnType<typeof answer>>();
      w.setVersion(() => pending.promise);
      await w.launch();
      w.setMetadata(stamp(110));
      pending.resolve(answer('codex-cli 0.170.0'));
      await tick();
      w.setMetadata(stamp());
      await w.launch(true);
      expect(w.commands.at(-1)?.some(word => word.startsWith('hooks='))).toBe(false);
    });

    const hooked = (command: readonly string[] | undefined) =>
      command?.some(word => word.startsWith('hooks=')) ?? false;

    test('no launch waits for the check of our hooks or carries them before its yes', async () => {
      const w = world();
      const pending = held<boolean | undefined>();
      w.setTrusted(async () => await pending.promise);
      await w.launch();
      await tick();
      await w.launch(true);
      expect(w.commands.map(hooked)).toEqual([false, false]);
      expect(w.checks()).toBe(1);
      pending.resolve(true);
      await tick();
      await w.launch();
      expect(hooked(w.commands.at(-1))).toBe(true);
      expect(w.checks()).toBe(1);
    });

    test('a Codex that does not trust exactly our four is launched without them and never asked again', async () => {
      const w = world();
      w.setTrusted(async () => false);
      for (const now of [0, 60_000, 3_600_000]) {
        w.setNow(now);
        await w.launch();
        await tick();
      }
      expect(w.commands.map(hooked)).toEqual([false, false, false]);
      expect(w.checks()).toBe(1);
      // Another executable is another question.
      w.setMetadata(stamp(120));
      w.setTrusted(async () => true);
      await w.launch();
      await tick();
      await w.launch(true);
      expect(hooked(w.commands.at(-1))).toBe(true);
    });

    test('a check that could not be made is made again a minute later', async () => {
      const w = world();
      w.setTrusted(async () => undefined);
      await w.launch();
      await tick();
      await w.launch(true);
      expect(w.checks()).toBe(1);
      w.setNow(60_000);
      w.setTrusted(async () => true);
      await w.launch();
      await tick();
      await w.launch(true);
      expect(w.checks()).toBe(2);
      expect(w.commands.map(hooked)).toEqual([false, false, false, true]);
    });

    test('a yes for an executable replaced during its check is not kept', async () => {
      const w = world();
      const pending = held<boolean | undefined>();
      w.setTrusted(async () => await pending.promise);
      await w.launch();
      await tick();
      w.setMetadata(stamp(130));
      pending.resolve(true);
      await tick();
      w.setMetadata(stamp());
      await w.launch(true);
      expect(hooked(w.commands.at(-1))).toBe(false);
    });

    test('missing or unrecognized identity metadata cannot enable hooks', async () => {
      const w = world();
      for (const value of ['', 'unknown', '1:2:3']) {
        w.setMetadata(value);
        await w.launch();
      }
      w.setPath('relative');
      await w.launch();
      w.setPath('/real/codex');
      w.setPlatform('unknown');
      await w.launch();
      expect(w.reads()).toBe(0);
      expect(w.commands.every(command => !command.some(word => word.startsWith('hooks=')))).toBe(true);
    });
  });
}
