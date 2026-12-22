/** One invented but possible scene for the System page: tests and screenshots read the SAME data. */
import { SystemViewSchema, type SystemView } from '../../../../contract/index.ts';

const GB = 1024 ** 3;
const AT = '2026-12-22T18:42:10.000Z';

/** The last hour of the invented machine: 120 rows 30 seconds apart, load up and down, memory slowly filling, one unread disk row. */
export const hour = (rows = 120): SystemView['history'] =>
  Array.from({ length: rows }, (_, index) => ({
    at: new Date(Date.parse(AT) - (rows - 1 - index) * 30_000).toISOString(),
    load: 0.45 + 0.2 * Math.sin(index / 7),
    memoryFree: 0.45 - index / 1000,
    diskFree: index === 60 ? null : 0.44,
  }));

export const systemView = (over: Partial<SystemView> = {}): SystemView =>
  SystemViewSchema.parse({
    v: 1,
    at: AT,
    headline: { kind: 'ok', tone: 'ok', text: 'All fine. 21 GB of memory free.' },
    load: { perCpu: 0.58, cpus: 16, problem: false },
    memory: { freeBytes: 21 * GB, totalBytes: 64 * GB, problem: false },
    disk: { freeBytes: 410 * GB, totalBytes: 930 * GB, problem: false },
    daemon: { rssBytes: 620 * 1024 ** 2, p99Ms: 4, stalls: 0, keepingUp: true, problem: false },
    hold: { holdStarts: false, shedOptional: false, reason: 'healthy' },
    ferrets: {
      known: true,
      readAt: '2026-12-22T18:41:52.000Z',
      rows: [
        { id: 'f1', name: 'nora', memoryBytes: 6.2 * GB, capBytes: 12 * GB, slowed: false },
        { id: 'f2', name: 'tess', memoryBytes: 2.9 * GB, capBytes: 12 * GB, slowed: false },
        { id: 'f3', name: 'milo', memoryBytes: 0.4 * GB, capBytes: 12 * GB, slowed: false },
        { id: 'f4', name: 'juno', memoryBytes: null, capBytes: 12 * GB, slowed: false },
      ].map(row => ({ ...row, memoryBytes: row.memoryBytes === null ? null : Math.round(row.memoryBytes) })),
    },
    history: hour(),
    waiting: { restarts: [], stopped: [] },
    ...over,
  });

/** The same machine with memory low: starts are held, one ferret is slowed, one waits to restart, one was stopped. */
export const strainedView = (): SystemView =>
  systemView({
    headline: {
      kind: 'start-hold',
      tone: 'problem',
      text: 'New automatic ferrets wait: memory is low (6% free).',
      also: 'Ferrets you start yourself still start.',
    },
    memory: { freeBytes: Math.round(3.8 * GB), totalBytes: 64 * GB, problem: true },
    hold: { holdStarts: true, shedOptional: true, reason: 'memory' },
    ferrets: {
      known: true,
      readAt: '2026-12-22T18:41:52.000Z',
      rows: [
        { id: 'f1', name: 'nora', memoryBytes: Math.round(11.4 * GB), capBytes: 12 * GB, slowed: true },
        { id: 'f2', name: 'tess', memoryBytes: Math.round(2.9 * GB), capBytes: 12 * GB, slowed: false },
      ],
    },
    waiting: {
      restarts: [{ id: 'f2', name: 'tess', reason: 'mid-turn', since: '2026-12-22T18:36:00.000Z' }],
      stopped: [{ id: 'f9', name: 'iris', at: '2026-12-22T17:58:00.000Z' }],
    },
  });
