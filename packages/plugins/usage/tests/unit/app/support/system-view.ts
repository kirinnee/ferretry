/** One invented but possible scene for the System page: tests and screenshots read the SAME data. A 64 GB, 16-core machine. */
import { type SystemView, SystemViewSchema } from '../../../../contract/index.ts';

const GB = 1024 ** 3;
const AT = '2026-12-22T18:42:10.000Z';
const READ_AT = '2026-12-22T18:41:52.000Z';

type Last = { load: number | null; memoryFree: number | null; diskFree: number | null };

/** The last hour: 120 rows 30 seconds apart that wander toward `last`, and the newest row IS `last` (the tiles' own numbers). */
export const hour = (
  rows = 120,
  last: Last = { load: 0.58, memoryFree: 21 / 64, diskFree: 410 / 930 },
): SystemView['history'] =>
  Array.from({ length: rows }, (_, index) => {
    const from = rows - 1 - index;
    const wander = (value: number | null, swing: number): number | null =>
      value === null ? null : Math.max(0, value + swing * Math.sin(from / 7));
    return {
      at: new Date(Date.parse(AT) - from * 30_000).toISOString(),
      ...(from === 0
        ? last
        : { load: wander(last.load, 0.12), memoryFree: wander(last.memoryFree, 0.03), diskFree: last.diskFree }),
    };
  });

const ferret = (id: string, name: string, gb: number | null, slowed = false) => ({
  id,
  name,
  memoryBytes: gb === null ? null : Math.round(gb * GB),
  capBytes: 12 * GB,
  slowed,
});

/** Six ferrets using about 38 GB of the 43 GB the machine has in use; 21 GB is free. Every reading was read: it is truly all fine. */
export const systemView = (over: Partial<SystemView> = {}): SystemView => {
  const view = {
    v: 1,
    at: AT,
    headline: { kind: 'ok', tone: 'ok', text: 'All fine. 21 GB of memory free.' },
    load: { perCpu: 0.58, cpus: 16, problem: false },
    memory: { freeBytes: 21 * GB, totalBytes: 64 * GB, problem: false },
    disk: { freeBytes: 410 * GB, totalBytes: 930 * GB, problem: false },
    daemon: { rssBytes: 620 * 1024 ** 2, p99Ms: 4, keepingUp: true, problem: false },
    hold: { holdStarts: false, shedOptional: false, reason: 'healthy' },
    ferrets: {
      known: true,
      readAt: READ_AT,
      fleetSlowed: false,
      rows: [
        ferret('f1', 'nora', 9.6),
        ferret('f2', 'tess', 8.4),
        ferret('f3', 'milo', 7.1),
        ferret('f4', 'iris', 5.9),
        ferret('f5', 'wells', 4.0),
        ferret('f6', 'juno', 3.1),
      ],
    },
    waiting: { restarts: [], stopped: [] },
    ...over,
  };
  // The newest point of each chart is the number on its tile, unless the scene says otherwise.
  const { load, memory, disk } = view;
  const history =
    over.history ??
    hour(120, {
      load: load.perCpu,
      memoryFree: memory.freeBytes === null || memory.totalBytes === null ? null : memory.freeBytes / memory.totalBytes,
      diskFree: disk.freeBytes === null || disk.totalBytes === null ? null : disk.freeBytes / disk.totalBytes,
    });
  return SystemViewSchema.parse({ ...view, history });
};

/** The same machine with memory low (3.8 GB free of 64): starts are held, one ferret is slowed, one waits to restart, one was stopped. */
export const strainedView = (): SystemView =>
  systemView({
    headline: {
      kind: 'start-hold',
      tone: 'problem',
      text: 'New automatic ferrets wait: memory is low (6% free).',
      also: 'Ferrets you start yourself still start.',
    },
    load: { perCpu: 0.93, cpus: 16, problem: false },
    memory: { freeBytes: Math.round(3.8 * GB), totalBytes: 64 * GB, problem: true },
    hold: { holdStarts: true, shedOptional: true, reason: 'memory' },
    ferrets: {
      known: true,
      readAt: READ_AT,
      fleetSlowed: false,
      rows: [
        ferret('f1', 'nora', 11.4, true),
        ferret('f2', 'tess', 10.1),
        ferret('f3', 'milo', 9.3),
        ferret('f4', 'iris', 7.9),
        ferret('f5', 'wells', 6.2),
      ],
    },
    waiting: {
      restarts: [{ id: 'f2', name: 'tess', reason: 'mid-turn', since: '2026-12-22T18:36:00.000Z' }],
      stopped: [{ id: 'f9', name: 'juno', at: '2026-12-22T17:58:00.000Z' }],
    },
  });
