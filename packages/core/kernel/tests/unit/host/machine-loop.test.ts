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
  expect(first.pressure?.().loadPerCpu).toBe(3);
  now = 1_000;
  loop.tick();
  expect(reads).toBe(3);
  loop.stopMachine();
  now = 2_000;
  loop.tick();
  expect(reads).toBe(3);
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
