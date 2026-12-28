import { expect, test } from 'bun:test';
import type { DiskSpace, KernelPorts, MachinePressure } from '../../../contract/ports.ts';
import { armMachineLoadGuard } from '../../../host/machine-load-guard.ts';
import { withStalls } from '../../../host/machine-loop.ts';
import { GB } from '../../support/disk-space.ts';

function rig(read?: () => MachinePressure, disk?: () => Promise<DiskSpace | undefined>) {
  let at = 0;
  let observer: ((lag: number) => void) | undefined;
  const logs: unknown[] = [];
  const loop: KernelPorts['loop'] = {
    blockedMs: () => 0,
    observeWork: () => () => undefined,
    observe: fn => {
      observer = lag => fn(lag, at, () => []);
      return () => {
        observer = undefined;
      };
    },
    ...(read === undefined ? {} : { pressure: read }),
  };
  const log: KernelPorts['log'] = {
    child: () => log,
    debug: () => undefined,
    info: (name, detail) => {
      logs.push({ name, detail });
    },
    warn: () => undefined,
    error: () => undefined,
  };
  return {
    arm: () => armMachineLoadGuard(loop, read, () => at, log, disk),
    tick: (now: number, lag: number) => {
      at = now;
      observer?.(lag);
    },
    logs,
  };
}

test('sampling reads once per second, keeps the worst lag, and releases its observer on stop', () => {
  let reads = 0;
  const host = rig(() => {
    reads += 1;
    return { loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 };
  });
  const guard = host.arm();
  expect(guard.view().shedOptional).toBe(false);
  host.tick(10, 3_000);
  expect(reads).toBe(1);
  host.tick(1_000, 0);
  expect(reads).toBe(2);
  expect(guard.view().shedOptional).toBe(true);
  host.tick(2_000, 0);
  expect(guard.view().shedOptional).toBe(false);
  host.tick(3_000, 0);
  expect(host.logs).toHaveLength(2);
  guard.stop();
  host.tick(4_000, 10_000);
  expect(reads).toBe(4);
});

test('a full disk is logged with what is free and what it waits for, as flat fields', async () => {
  const host = rig(
    () => ({ loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 }),
    async () => ({ freeBytes: 19 * GB, totalBytes: 1900 * GB }),
  );
  const guard = host.arm();
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  host.tick(1_000, 0);
  expect(host.logs.at(-1)).toEqual({
    name: 'kernel.machine_pressure',
    detail: {
      ...{ shedOptional: true, holdStarts: true, reason: 'disk' },
      ...{ diskFreeBytes: 19 * GB, diskWantBytes: 24 * GB },
    },
  });
  guard.stop();
});

test('a failed metrics read holds work and a later successful sample clears it', () => {
  let fail = true;
  const host = rig(() => {
    if (fail) throw new Error('host metrics unavailable');
    return { loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 };
  });
  const guard = host.arm();
  expect(guard.view().shedOptional).toBe(true);
  fail = false;
  host.tick(1_000, 0);
  expect(guard.view().shedOptional).toBe(false);
});

test('older test hosts without metrics can arm and stop without an observer', () => {
  const guard = rig().arm();
  expect(guard.view().shedOptional).toBe(false);
  guard.stop();
});

test('the stall readings of the cached sources are put into the sample the guard stands on, and a missing source leaves its key out', () => {
  const stall = (avg10: number, full?: number) => ({
    current: () => ({
      some: { avg10, avg60: 0, avg300: 0 },
      ...(full === undefined ? {} : { full: { avg10: full, avg60: 0, avg300: 0 } }),
    }),
    start: () => () => undefined,
  });
  const base = () => ({ loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 });
  expect(withStalls({ stalls: { cpu: stall(60), memory: stall(1) }, ioPressure: stall(5, 30) }, base)().stalls).toEqual(
    {
      cpu: 60,
      memory: 1,
      io: 30,
    },
  );
  // PSI absent (macOS, a container): no sources, no key, never zero
  expect(withStalls({}, base)().stalls).toBeUndefined();
  // an io source with only `some` (a kernel that reports no `full`) is no io opinion
  expect(withStalls({ ioPressure: stall(90) }, base)().stalls).toBeUndefined();
  const host = rig(withStalls({ stalls: { cpu: stall(70) } }, base));
  const guard = host.arm();
  host.tick(1_000, 0);
  expect(guard.view()).toMatchObject({ holdStarts: true, reason: 'load' });
});
