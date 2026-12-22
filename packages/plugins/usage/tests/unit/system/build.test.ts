import { describe, it } from 'bun:test';
import type { MachineHealth, MachineHold, MachinePressure } from '@ferretry/kernel/contract';
import should from 'should';
import { SystemViewSchema } from '../../../contract/index.ts';
import { buildSystem, type SystemSources } from '../../../daemon/lib/system/build.ts';

const GB = 1024 ** 3;
const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);
const healthyHold: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const pressure: MachinePressure = { loadPerCpu: 0.4, freeMemoryRatio: 0.3, daemonRssBytes: 2 * GB };
const health: MachineHealth = {
  p99Ms: 4,
  stalls: 0,
  cpus: 16,
  totalMemoryBytes: 70 * GB,
  disk: { freeBytes: 400 * GB, totalBytes: 800 * GB },
};

const sources = (over: Partial<SystemSources> = {}): SystemSources => ({
  nowMs: NOW,
  pressure,
  hold: healthyHold,
  health,
  memory: undefined,
  restarts: [],
  names: new Map(),
  history: [],
  ...over,
});
const build = (over: Partial<SystemSources> = {}) => SystemViewSchema.parse(buildSystem(sources(over)));
const held = (reason: MachineHold['reason']): MachineHold => ({ shedOptional: true, holdStarts: true, reason });

describe('the headline, worst thing first', () => {
  it('should say all is fine with the memory free', () => {
    should(build().headline).deepEqual({ kind: 'ok', tone: 'ok', text: 'All fine. 21 GB of memory free.' });
  });

  it('should say not known, never all fine, when the kernel cannot tell', () => {
    for (const hold of [undefined, { ...healthyHold, reason: 'unknown' as const, shedOptional: true }])
      should(build({ hold }).headline).containEql({ kind: 'unknown', tone: 'unknown' });
    should(build({ hold: undefined }).hold).be.null();
  });

  it('should name the one consequence and the one number of each hold, with the self-start line', () => {
    const cases: [MachineHold['reason'], Partial<SystemSources>, string][] = [
      ['memory', { pressure: { ...pressure, freeMemoryRatio: 0.06 } }, 'memory is low (6% free).'],
      ['disk', { health: { ...health, disk: { freeBytes: 4, totalBytes: 100 } } }, 'the disk is nearly full: 4% free.'],
      ['load', { pressure: { ...pressure, loadPerCpu: 1.8 } }, 'the machine is busy (180% load per core).'],
      ['delay', { health: { ...health, p99Ms: 240 } }, 'Ferretry is slow to answer (240 ms delay).'],
      ['daemon-memory', {}, 'Ferretry itself holds 2.0 GB memory.'],
    ];
    for (const [reason, over, text] of cases) {
      const headline = build({ hold: held(reason), ...over }).headline;
      should(headline).deepEqual({
        kind: 'start-hold',
        tone: 'problem',
        text: `New automatic ferrets wait: ${text}`,
        also: 'Ferrets you start yourself still start.',
      });
    }
  });

  it('should put a start hold before slowed ferrets, and a pause of optional work before them too', () => {
    const memory = {
      known: true as const,
      at: new Date(NOW).toISOString(),
      rows: [{ ferret: 'a', bytes: 1, capBytes: 2, slowed: true }],
      stopped: [],
    };
    const names = new Map([['a', 'alpha']]);
    should(build({ hold: held('memory'), memory, names }).headline.kind).equal('start-hold');
    should(build({ hold: { ...held('load'), holdStarts: false }, memory, names }).headline.kind).equal(
      'optional-paused',
    );
    should(build({ memory, names }).headline).containEql({
      kind: 'ferrets-slowed',
      text: 'alpha is slowed: it reached its memory limit.',
    });
    const slowed = (...ferrets: string[]) => ({
      ...memory,
      rows: ferrets.map(ferret => ({ ferret, bytes: 1, capBytes: 2, slowed: true })),
    });
    const many = new Map([
      ['a', 'alpha'],
      ['b', 'beta'],
      ['c', 'gamma'],
    ]);
    should(build({ memory: slowed('a', 'b'), names: many }).headline.text).equal(
      'alpha and beta are slowed: they reached their memory limit.',
    );
    should(build({ memory: slowed('a', 'b', 'c'), names: many }).headline.text).equal(
      '3 ferrets are slowed: they reached their memory limit.',
    );
  });
});

describe('what the headline leaves out', () => {
  it('should write a small memory in megabytes, and leave out a ferret the daemon no longer holds', () => {
    const small = build({ hold: held('daemon-memory'), pressure: { ...pressure, daemonRssBytes: 500 * 1024 ** 2 } });
    should(small.headline.text).containEql('Ferretry itself holds 500 MB memory.');
    const memory = {
      known: true as const,
      at: new Date(NOW).toISOString(),
      rows: [{ ferret: 'gone', bytes: 1, capBytes: null, slowed: false }],
      stopped: [],
    };
    should(build({ memory }).ferrets).containEql({ known: true, rows: [] });
  });
});

describe('what is not known is null', () => {
  it('should not invent a free-memory or disk number on a machine that gives none (macOS)', () => {
    const view = build({
      pressure: { loadPerCpu: 0.2, daemonRssBytes: GB },
      health: { p99Ms: 1, stalls: 0 },
      memory: { known: false, why: 'macos' },
    });
    should(view.memory).deepEqual({ freeBytes: null, totalBytes: null, problem: false });
    should(view.disk).deepEqual({ freeBytes: null, totalBytes: null, problem: false });
    should(view.load.cpus).be.null();
    should(view.ferrets).deepEqual({ known: false, why: 'macos' });
    should(view.waiting.stopped).be.null();
    should(view.headline.text).equal('All fine.');
  });

  it('should keep a ferret whose memory was not read as null, last, and say a missing source is unavailable', () => {
    const memory = {
      known: true as const,
      at: new Date(NOW).toISOString(),
      rows: [
        { ferret: 'a', bytes: null, capBytes: null, slowed: false },
        { ferret: 'b', bytes: 5 * GB, capBytes: 12 * GB, slowed: false },
      ],
      stopped: [{ ferret: 'b', at: new Date(NOW).toISOString() }],
    };
    const view = build({
      memory,
      names: new Map([
        ['a', 'alpha'],
        ['b', 'beta'],
      ]),
      restarts: undefined,
    });
    should(view.ferrets.known && view.ferrets.rows.map(row => [row.name, row.memoryBytes])).deepEqual([
      ['beta', 5 * GB],
      ['alpha', null],
    ]);
    should(view.waiting.stopped).deepEqual([{ id: 'b', name: 'beta', at: new Date(NOW).toISOString() }]);
    should(view.waiting.restarts).be.null();
    should(build().ferrets).deepEqual({ known: false, why: 'unavailable' });
  });
});

describe('which tile is a problem', () => {
  it('should colour only the tile the kernel’s own decision names', () => {
    const view = build({ hold: held('memory') });
    should([view.load.problem, view.memory.problem, view.disk.problem, view.daemon.problem]).deepEqual([
      false,
      true,
      false,
      false,
    ]);
    should(build({ hold: held('delay') }).daemon).containEql({ keepingUp: false, problem: true });
  });
});
