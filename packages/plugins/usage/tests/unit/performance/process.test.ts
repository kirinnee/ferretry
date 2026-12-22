import { expect, test } from 'bun:test';
import {
  jscSamples,
  procIoSyscalls,
  procStatChildrenCpuMs,
  readProcess,
  startStackSampler,
} from '../../../daemon/adapters/performance/process.ts';

test('reads syscr and syscw, and cutime + cstime counted from the LAST bracket of a command name that holds some', () => {
  expect(procIoSyscalls('rchar: 1\nsyscr: 12\nsyscw: 7\n')).toEqual({ reads: 12, writes: 7 });
  expect(procIoSyscalls('syscr: 12\n')).toBeUndefined();
  expect(procStatChildrenCpuMs('1 (a) b) S 1 1 1 0 -1 0 0 0 0 0 1 1 25 75 20 0 1 0 1 1 1 1')).toBe(1_000);
  expect(procStatChildrenCpuMs('garbage')).toBeUndefined();
});

test('the process reading carries the Linux counters only where the platform has them, and never invents them', async () => {
  const linux = await readProcess({
    platform: 'linux',
    io: async () => 'syscr: 1\nsyscw: 2\n',
    stat: async () => 'broken',
  });
  expect(linux).toMatchObject({ syscalls: { reads: 1, writes: 2 } });
  expect(linux.childrenCpuMs).toBeUndefined();
  const mac = await readProcess({ platform: 'darwin', io: async () => 'syscr: 1\nsyscw: 2\n', stat: async () => '' });
  expect(mac.syscalls).toBeUndefined();
  expect(mac.rssBytes).toBeGreaterThan(0);
});

test('the runtime’s traces become samples, and anything it does not recognise is none', () => {
  expect(
    jscSamples({ traces: [{ frames: [{ name: 'f', sourceURL: 'u', line: 3 }, { line: 4_294_967_295 }] }, {}] }),
  ).toEqual([{ frames: [{ name: 'f', url: 'u', line: 3 }, { name: '' }] }, { frames: [] }]);
  expect(jscSamples('no')).toEqual([]);
});

test('a stack sampler starts the runtime’s profiler once, hands over its samples, and is none where the profiler is missing or refuses', async () => {
  let started = 0;
  const report = { traces: [{ frames: [{ name: 'hot' }] }] };
  const sampler = await startStackSampler(async () => ({
    startSamplingProfiler: () => {
      started += 1;
    },
    samplingProfilerStackTraces: () => report,
  }));
  expect([started, sampler?.drain(), sampler?.discard()]).toEqual([1, [{ frames: [{ name: 'hot' }] }], undefined]);
  expect(await startStackSampler(async () => ({}))).toBeUndefined();
  expect(await startStackSampler(async () => Promise.reject(new Error('no bun:jsc')))).toBeUndefined();
});
