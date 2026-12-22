import { expect, test } from 'bun:test';
import type { Log } from '../../../contract/ports.ts';
import { createMachineLoopMeter } from '../../../host/machine-loop.ts';

const log: Log = {
  child: () => log,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

test('a failed or invalid sample is missing through pressure and unknown through the shared hold', () => {
  let now = 0;
  let mode: 'healthy' | 'throw' | 'invalid' = 'healthy';
  const loop = createMachineLoopMeter({ nowMs: () => now });
  const port = loop.port(
    {
      pressure: () => {
        if (mode === 'throw') throw new Error('metrics unavailable');
        return { loadPerCpu: mode === 'invalid' ? Number.NaN : 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 };
      },
    },
    { observe: () => () => undefined },
    log,
  );
  expect(port.pressure?.()).toEqual({ loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 });
  for (const failure of ['throw', 'invalid'] as const) {
    mode = failure;
    now += 1_000;
    loop.tick();
    expect(() => port.pressure?.()).not.toThrow();
    expect(port.pressure?.()).toBeUndefined();
    expect(port.machineHold?.()).toEqual({ shedOptional: true, holdStarts: false, reason: 'unknown' });
  }
  mode = 'healthy';
  now += 1_000;
  loop.tick();
  expect(port.pressure?.()).toEqual({ loadPerCpu: 0, freeMemoryRatio: 0.5, daemonRssBytes: 1 });
  expect(port.machineHold?.()).toEqual({ shedOptional: false, holdStarts: false, reason: 'healthy' });
  loop.stopMachine();
});

test('all plugin ports share one sampler and the same hold decision', () => {
  let now = 0;
  let reads = 0;
  const pressure = () => {
    reads += 1;
    return { loadPerCpu: 3, freeMemoryRatio: 0.5, daemonRssBytes: 1 };
  };
  const loop = createMachineLoopMeter({ nowMs: () => now, monoMs: () => now });
  const work = { observe: () => () => undefined };
  const first = loop.port({ pressure }, work, log);
  const second = loop.port({ pressure }, work, log);
  expect(reads).toBe(1);
  expect(first.machineHold?.()).toBe(second.machineHold?.());
  expect(first.machineHold?.().holdStarts).toBe(true);
  expect(first.pressure?.()?.loadPerCpu).toBe(3);
  expect(first.machineStrain?.()).toEqual({ diskUnread: true });
  expect(second.machineStrain).toBe(first.machineStrain);
  now = 1_000;
  loop.tick();
  expect(reads).toBe(2);
  loop.stopMachine();
  now = 2_000;
  loop.tick();
  expect(reads).toBe(2);
});

test('a test host without loop health has no host-dependent readings or observations', () => {
  let now = 0;
  let heard = 0;
  let workHeard = 0;
  const loop = createMachineLoopMeter({ nowMs: () => now });
  loop.stopMachine();
  const port = loop.port(
    undefined,
    {
      observe: () => {
        workHeard += 1;
        return () => undefined;
      },
    },
    log,
  );
  const off = port.observe(() => {
    heard += 1;
  });
  port.observeWork({
    route: () => undefined,
    file: () => undefined,
    childStarted: () => undefined,
    childExited: () => undefined,
  })();
  now = 3_000;
  loop.tick();
  expect(port.blockedMs()).toBe(0);
  expect(port.machineHold?.().holdStarts).toBe(false);
  expect(heard).toBe(0);
  expect(workHeard).toBe(1);
  off();
  loop.stopMachine();
});

test('an opted-in observer sees real meter ticks and releases its subscription', () => {
  let now = 0;
  let heard = 0;
  const loop = createMachineLoopMeter({ nowMs: () => now });
  const port = loop.port({}, { observe: () => () => undefined }, log);
  const off = port.observe(() => {
    heard += 1;
  });
  now = 1_000;
  loop.tick();
  expect(heard).toBe(1);
  expect(port.blockedMs()).toBeGreaterThan(0);
  off();
  now = 2_000;
  loop.tick();
  expect(heard).toBe(1);
  loop.stopMachine();
});

test('the port names a nearly full disk and low memory with how much is free', async () => {
  let now = 0;
  const loop = createMachineLoopMeter({ nowMs: () => now, monoMs: () => now });
  const port = loop.port(
    { pressure: () => ({ loadPerCpu: 0, freeMemoryRatio: 0.02, daemonRssBytes: 1 }), disk: async () => 0.03 },
    { observe: () => () => undefined },
    log,
  );
  await new Promise(resolve => setTimeout(resolve, 5));
  now = 1_000;
  loop.tick();
  expect(port.machineHold?.().holdStarts).toBe(true);
  expect(port.machineStrain?.()).toEqual({ disk: 0.03, memory: 0.02 });
  loop.stopMachine();
});

test('machine health hands out the loop and the state disk as numbers, and a doubtful disk is absent, never zero', async () => {
  const loop = createMachineLoopMeter({ nowMs: () => 0 });
  let space: { freeBytes: number; totalBytes: number } | undefined = { freeBytes: 40, totalBytes: 100 };
  const port = loop.port(
    {
      pressure: () => ({ loadPerCpu: 0, daemonRssBytes: 1 }),
      diskSpace: async () => space,
      machine: { cpus: 8, totalMemoryBytes: 1000 },
    },
    { observe: () => () => undefined },
    log,
  );
  expect(await port.machineHealth?.()).toEqual({
    p99Ms: 0,
    stalls: 0,
    cpus: 8,
    totalMemoryBytes: 1000,
    disk: { freeBytes: 40, totalBytes: 100 },
  });
  const bare = loop.port(
    { pressure: () => ({ loadPerCpu: 0, daemonRssBytes: 1 }) },
    { observe: () => () => undefined },
    log,
  );
  expect(await bare.machineHealth?.()).toEqual({ p99Ms: 0, stalls: 0 });
  for (const doubtful of [undefined, { freeBytes: 101, totalBytes: 100 }, { freeBytes: 1, totalBytes: 0 }]) {
    space = doubtful;
    expect((await port.machineHealth?.())?.disk).toBeUndefined();
  }
  loop.stopMachine();
});
