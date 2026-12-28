import { expect, test } from 'bun:test';
import type { Log } from '../../../contract/ports.ts';
import { createMachineLoopMeter } from '../../../host/machine-loop.ts';
import { shareFree } from '../../support/disk-space.ts';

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
  expect(first.machineStrain?.()).toEqual({ diskUnread: true, load: 3 });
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
    {
      pressure: () => ({ loadPerCpu: 0, freeMemoryRatio: 0.02, daemonRssBytes: 1 }),
      disk: async () => shareFree(0.03),
    },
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

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};
const space = { freeBytes: 40, totalBytes: 100 };
const observe = { observe: () => () => undefined };

function healthRig(read: () => Promise<{ freeBytes: number; totalBytes: number } | undefined>) {
  const clock = { now: 0 };
  const loop = createMachineLoopMeter({ nowMs: () => clock.now });
  const port = loop.port(
    {
      pressure: () => ({ loadPerCpu: 0, daemonRssBytes: 1 }),
      diskSpace: read,
      machine: { cpus: 8, totalMemoryBytes: 1000 },
    },
    observe,
    log,
  );
  return { clock, loop, port };
}

test('machine health hands out the loop and the last disk reading, and never waits for the disk', async () => {
  const rig = healthRig(async () => space);
  // The first read has not come back yet: the disk is not known, and the answer did not wait for it.
  expect(rig.port.machineHealth?.()).toEqual({ p99Ms: 0, cpus: 8, totalMemoryBytes: 1000 });
  await flush();
  expect(rig.port.machineHealth?.()).toEqual({ p99Ms: 0, cpus: 8, totalMemoryBytes: 1000, disk: space });
  rig.loop.stopMachine();
});

test('a doubtful disk reading is absent, never zero, and a host with no machine facts gives only the loop', async () => {
  for (const doubtful of [undefined, { freeBytes: 101, totalBytes: 100 }, { freeBytes: 1, totalBytes: 0 }]) {
    const rig = healthRig(async () => doubtful);
    await flush();
    expect(rig.port.machineHealth?.()?.disk).toBeUndefined();
    rig.loop.stopMachine();
  }
  const bare = createMachineLoopMeter({ nowMs: () => 0 }).port(
    { pressure: () => ({ loadPerCpu: 0, daemonRssBytes: 1 }) },
    observe,
    log,
  );
  expect(bare.machineHealth?.()).toEqual({ p99Ms: 0 });
});

test('a hung disk read is one read, and a reading older than two minutes is not known', async () => {
  let reads = 0;
  let hang = false;
  const rig = healthRig(() => {
    reads += 1;
    return hang ? new Promise(() => undefined) : Promise.resolve(space);
  });
  await flush();
  expect(rig.port.machineHealth?.()?.disk).toEqual(space);
  hang = true;
  rig.clock.now += 60_000;
  rig.port.machineHealth?.();
  await flush();
  rig.clock.now += 59_000;
  expect(rig.port.machineHealth?.()?.disk).toEqual(space);
  rig.clock.now += 2_000;
  for (let ask = 0; ask < 3; ask += 1) expect(rig.port.machineHealth?.()?.disk).toBeUndefined();
  await flush();
  // The first read, one that began and never came back, and no read piled behind it.
  expect(reads).toBe(2);
  rig.loop.stopMachine();
});
