import { describe, it } from 'bun:test';
import type { MachineHealth, MachineHold, MachinePressure, MachineStrain } from '@ferretry/kernel/contract';
import type { FerretMemoryView } from '@ferretry/plugin-terminals/contract';
import should from 'should';
import { MachineLoadGuard } from '../../../../../core/kernel/host/lib/machine-load-guard.ts';
import { SystemViewSchema } from '../../../contract/index.ts';
import { buildSystem, type SystemSources } from '../../../daemon/lib/system/build.ts';

const GB = 1024 ** 3;
const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);
const AT = new Date(NOW).toISOString();
const healthyHold: MachineHold = { shedOptional: false, holdStarts: false, reason: 'healthy' };
const pressure: MachinePressure = { loadPerCpu: 0.4, freeMemoryRatio: 0.3, daemonRssBytes: 2 * GB };
const health: MachineHealth = {
  p99Ms: 4,
  cpus: 16,
  totalMemoryBytes: 70 * GB,
  disk: { freeBytes: 400 * GB, totalBytes: 800 * GB },
};
const list = [
  { id: 'a', name: 'alpha', running: true },
  { id: 'b', name: 'beta', running: true },
  { id: 'c', name: 'gamma', running: true },
];
const read = (rows: { ferret: string; bytes: number | null; slowed?: boolean }[], over = {}): FerretMemoryView => ({
  known: true,
  at: AT,
  fleetSlowed: false,
  rows: rows.map(row => ({ capBytes: 12 * GB, slowed: false, ...row })),
  stopped: [],
  ...over,
});

const sources = (over: Partial<SystemSources> = {}): SystemSources => ({
  nowMs: NOW,
  pressure,
  hold: healthyHold,
  strain: {},
  health,
  memory: read(list.map(ferret => ({ ferret: ferret.id, bytes: GB }))),
  restarts: [],
  ferrets: list,
  history: [],
  ...over,
});
const build = (over: Partial<SystemSources> = {}) => SystemViewSchema.parse(buildSystem(sources(over)));
const held = (reason: MachineHold['reason']): MachineHold => ({ shedOptional: true, holdStarts: true, reason });
const slowed = (...ids: string[]) =>
  read(list.map(ferret => ({ ferret: ferret.id, bytes: GB, slowed: ids.includes(ferret.id) })));

describe('the headline, worst thing first', () => {
  it('should say all is fine with the memory free, only when everything was read and is fine', () => {
    should(build().headline).deepEqual({ kind: 'ok', tone: 'ok', text: 'All fine. 21 GB of memory free.' });
  });

  it('should say not known, never all fine, when the kernel cannot tell', () => {
    for (const hold of [undefined, { ...healthyHold, reason: 'unknown' as const, shedOptional: true }])
      should(build({ hold }).headline).containEql({ kind: 'unknown', tone: 'unknown' });
    should(build({ hold: undefined }).hold).be.null();
  });

  it('should say what is free and what it waits for when the disk holds the starts', () => {
    const hold = { ...held('disk'), disk: { freeBytes: 18 * GB, wantBytes: 24 * GB } };
    should(build({ hold, strain: { disk: 0.01 } }).headline.text).equal(
      'New automatic ferrets wait: the disk is nearly full: 18 GB free, they wait for 24 GB.',
    );
  });

  it('should name the one consequence and the one number of each hold, with the self-start line', () => {
    const cases: [MachineHold['reason'], Partial<SystemSources>, MachineStrain, string][] = [
      ['memory', { pressure: { ...pressure, freeMemoryRatio: 0.06 } }, { memory: 0.06 }, 'memory is low (6% free).'],
      [
        'disk',
        { health: { ...health, disk: { freeBytes: 4, totalBytes: 100 } } },
        { disk: 0.04 },
        'the disk is nearly full: 4% free.',
      ],
      [
        'load',
        { pressure: { ...pressure, loadPerCpu: 1.8 } },
        { load: 1.8 },
        'the machine is busy (180% load per core).',
      ],
      ['delay', { health: { ...health, p99Ms: 240 } }, { delayed: true }, 'Ferretry is slow to answer (240 ms delay).'],
      ['daemon-memory', {}, { daemonMemoryBytes: 2 * GB }, 'Ferretry itself holds 2.0 GB memory.'],
    ];
    for (const [reason, over, strain, text] of cases)
      should(build({ hold: held(reason), strain, ...over }).headline).deepEqual({
        kind: 'start-hold',
        tone: 'problem',
        text: `New automatic ferrets wait: ${text}`,
        also: 'Ferrets you start yourself still start.',
      });
  });

  it('should name the ferrets that are slowed: one, two, then a count', () => {
    should(build({ memory: slowed('a') }).headline).containEql({
      kind: 'ferrets-slowed',
      text: 'alpha is slowed: it reached its memory limit.',
    });
    should(build({ memory: slowed('a', 'b') }).headline.text).equal(
      'alpha and beta are slowed: they reached their memory limit.',
    );
    should(build({ memory: slowed('a', 'b', 'c') }).headline.text).equal(
      '3 ferrets are slowed: they reached their memory limit.',
    );
  });

  it('should say all ferrets are slowed when together they passed the fleet’s limit, though none is slowed alone', () => {
    const view = build({
      memory: read(
        list.map(f => ({ ferret: f.id, bytes: GB })),
        { fleetSlowed: true },
      ),
    });
    should(view.headline).containEql({
      kind: 'ferrets-slowed',
      text: 'All ferrets are slowed: together they reached the memory limit.',
    });
    should(view.ferrets).containEql({ known: true, fleetSlowed: true });
  });

  it('should put a start hold before slowed ferrets, and a pause of optional work before them too', () => {
    const memory = slowed('a');
    should(build({ hold: held('memory'), strain: { memory: 0.01 }, memory }).headline.kind).equal('start-hold');
    should(build({ hold: { ...held('load'), holdStarts: false }, strain: { load: 3 }, memory }).headline.kind).equal(
      'optional-paused',
    );
  });

  it('should name the second problem in "also", and the ferrets slowed after it', () => {
    const view = build({
      hold: held('load'),
      strain: { load: 3, disk: 0.01, delayed: true },
      pressure: { ...pressure, loadPerCpu: 3 },
      health: { ...health, p99Ms: 4800, disk: { freeBytes: 1, totalBytes: 100 } },
      memory: slowed('a'),
    });
    should(view.headline.also).equal('Also: the disk is nearly full, Ferretry is slow to answer, ferrets are slowed.');
  });
});

describe('what the headline leaves out', () => {
  it('should write a small memory in megabytes, and leave out a ferret that is not in the list', () => {
    const small = build({
      hold: held('daemon-memory'),
      strain: { daemonMemoryBytes: 1 },
      pressure: { ...pressure, daemonRssBytes: 500 * 1024 ** 2 },
    });
    should(small.headline.text).containEql('Ferretry itself holds 500 MB memory.');
    const view = build({ memory: read([{ ferret: 'gone', bytes: 1 }]), ferrets: [] });
    should(view.ferrets).containEql({ known: true, rows: [] });
  });
});

describe('what is not known is null', () => {
  it('should not invent a free-memory or disk number on a machine that gives none (macOS), and not say all fine', () => {
    const view = build({
      pressure: { loadPerCpu: 0.2, daemonRssBytes: GB },
      health: { p99Ms: 1 },
      memory: { known: false, why: 'macos' },
    });
    should(view.memory).deepEqual({ freeBytes: null, totalBytes: null, problem: false });
    should(view.disk).deepEqual({ freeBytes: null, totalBytes: null, problem: false });
    should(view.load.cpus).be.null();
    should(view.ferrets).deepEqual({ known: false, why: 'macos' });
    should(view.waiting.stopped).be.null();
    should(view.headline).containEql({ kind: 'partly-unknown', tone: 'unknown' });
    should(view.headline.text).equal(
      'Nothing is wrong in what could be read. Not known: free memory, free disk space and each ferret’s memory.',
    );
  });

  it('should keep a ferret whose memory was not read as null, last, and say a missing source is unavailable', () => {
    const memory = read([{ ferret: 'b', bytes: 5 * GB }], { stopped: [{ ferret: 'b', at: AT }] });
    const view = build({ memory, restarts: undefined });
    should(view.ferrets.known && view.ferrets.rows.map(row => [row.name, row.memoryBytes])).deepEqual([
      ['beta', 5 * GB],
      ['alpha', null],
      ['gamma', null],
    ]);
    should(view.waiting.stopped).deepEqual([{ id: 'b', name: 'beta', at: AT }]);
    should(view.waiting.restarts).be.null();
    should(build({ memory: undefined }).ferrets).deepEqual({ known: false, why: 'unavailable' });
  });

  it('should say the ferret list is unavailable when it could not be read, not "no ferret is running"', () => {
    const view = build({ ferrets: undefined });
    should(view.ferrets).deepEqual({ known: false, why: 'unavailable' });
    should(view.headline.kind).equal('partly-unknown');
  });

  it('should say a list still loading, and the last look when it is too old, each in its own reason', () => {
    should(build({ ferrets: undefined, rosterLoading: true }).ferrets).deepEqual({ known: false, why: 'loading' });
    should(build({ ferrets: undefined }).ferrets).deepEqual({ known: false, why: 'unavailable' });
    should(build({ memory: { known: false, why: 'no-look', lastLookAt: AT } }).ferrets).deepEqual({
      known: false,
      why: 'no-look',
      lastLookAt: AT,
    });
  });

  it('should never list an ended ferret as running now, and say nothing is running when so', () => {
    const ended = list.map(ferret => ({ ...ferret, running: ferret.id === 'a' }));
    const view = build({ ferrets: ended });
    should(view.ferrets.known && view.ferrets.rows.map(row => row.name)).deepEqual(['alpha']);
    const none = build({
      ferrets: list.map(ferret => ({ ...ferret, running: false })),
      memory: { known: false, why: 'not-yet' },
    });
    should(none.ferrets).deepEqual({ known: true, fleetSlowed: false, rows: [] });
  });

  it('should leave a cap out when it was not read, and say no limit only for a null', () => {
    const memory: FerretMemoryView = {
      known: true,
      at: AT,
      fleetSlowed: false,
      rows: [
        { ferret: 'a', bytes: 3, slowed: false },
        { ferret: 'b', bytes: 2, capBytes: null, slowed: false },
      ],
      stopped: [],
    };
    const rows = build({ memory }).ferrets;
    should(rows.known && rows.rows.map(row => ('capBytes' in row ? row.capBytes : 'absent'))).deepEqual([
      'absent',
      null,
      'absent',
    ]);
  });
});

describe('which tile is a problem', () => {
  it('should mark every pressure the kernel names, whichever one wins the headline', () => {
    const view = build({
      hold: held('memory'),
      strain: { memory: 0.01, load: 3, disk: 0.01, delayed: true, daemonMemoryBytes: 5 * GB },
    });
    should([view.load.problem, view.memory.problem, view.disk.problem, view.daemon.problem]).deepEqual([
      true,
      true,
      true,
      true,
    ]);
    should(view.daemon.keepingUp).equal(false);
    should(build({ hold: held('delay'), strain: { delayed: true } }).daemon).containEql({
      keepingUp: false,
      problem: true,
    });
  });

  it('should say keeping up only when the kernel said so, and not known when it cannot tell', () => {
    should(build().daemon.keepingUp).equal(true);
    should(build({ strain: undefined }).daemon.keepingUp).be.null();
  });

  it('should leave the disk unknown when the kernel could not read it, even if an old snapshot exists', () => {
    should(build({ strain: { diskUnread: true } }).disk).containEql({ freeBytes: null, totalBytes: null });
  });
});

describe('"All fine" only when every reading was read and is fine (each hold made by the kernel’s real guard)', () => {
  type Pressure = 'fine' | 'load' | 'memory' | 'rss' | 'all' | 'unread';
  type Disk = 'fine' | 'bad' | 'unread';
  type Ferrets = 'fine' | 'slowed' | 'unread-row' | 'fleet' | 'roster' | 'old-look';
  const PRESSURES: Pressure[] = ['fine', 'load', 'memory', 'rss', 'all', 'unread'];
  const DISKS: Disk[] = ['fine', 'bad', 'unread'];
  const FERRETS: Ferrets[] = ['fine', 'slowed', 'unread-row', 'fleet', 'roster', 'old-look'];

  const pressureOf = (kind: Pressure): MachinePressure | undefined => {
    if (kind === 'unread') return undefined;
    return {
      loadPerCpu: kind === 'load' || kind === 'all' ? 3 : 0.4,
      freeMemoryRatio: kind === 'memory' || kind === 'all' ? 0.01 : 0.3,
      daemonRssBytes: kind === 'rss' || kind === 'all' ? 5 * GB : GB,
    };
  };
  const diskOf = (kind: Disk) =>
    kind === 'unread' ? undefined : { freeBytes: (kind === 'fine' ? 40 : 2) * GB, totalBytes: 100 * GB };
  const ferretsOf = (kind: Ferrets): Partial<SystemSources> => {
    switch (kind) {
      case 'slowed':
        return { memory: slowed('a') };
      case 'unread-row':
        return {
          memory: read([
            { ferret: 'a', bytes: null },
            { ferret: 'b', bytes: GB },
            { ferret: 'c', bytes: GB },
          ]),
        };
      case 'fleet':
        return {
          memory: read(
            list.map(f => ({ ferret: f.id, bytes: GB })),
            { fleetSlowed: true },
          ),
        };
      case 'roster':
        return { ferrets: undefined };
      case 'old-look':
        return { memory: { known: false, why: 'no-look' } };
      default:
        return {};
    }
  };

  /** One scene: the guard is driven exactly as the kernel drives it, and the page is built from what it says. */
  const scene = (pressure: Pressure, disk: Disk, lagMs: number, ferrets: Ferrets, restartsRead: boolean) => {
    const guard = new MachineLoadGuard();
    guard.sample(0, lagMs, pressureOf(pressure), diskOf(disk));
    const input = sources({
      ...ferretsOf(ferrets),
      pressure: guard.pressure(),
      hold: guard.view(),
      strain: guard.strain(),
      health: { ...health, disk: { freeBytes: disk === 'bad' ? 2 : 40, totalBytes: 100 } },
      restarts: restartsRead ? [] : undefined,
    });
    return { view: build(input), hold: guard.view() };
  };

  it('should say "All fine" for exactly the one combination where nothing is bad or unread, and mark every bad tile', () => {
    let fine = 0;
    for (const pressure of PRESSURES)
      for (const disk of DISKS)
        for (const lag of [0, 3_000])
          for (const ferrets of FERRETS)
            for (const restartsRead of [true, false]) {
              const label = [pressure, disk, lag, ferrets, restartsRead ? 'restarts' : 'no-restarts'].join(',');
              const { view } = scene(pressure, disk, lag, ferrets, restartsRead);
              const allFine = pressure === 'fine' && disk === 'fine' && lag === 0 && ferrets === 'fine' && restartsRead;
              if (view.headline.text.startsWith('All fine')) fine += 1;
              should([label, view.headline.text.startsWith('All fine')]).deepEqual([label, allFine]);
              // An unread pressure reading leaves the kernel no opinion on load, memory, the daemon or delay: only the disk speaks.
              const seen = pressure !== 'unread';
              should([label, view.load.problem]).deepEqual([
                label,
                seen && (pressure === 'load' || pressure === 'all'),
              ]);
              should([label, view.memory.problem]).deepEqual([
                label,
                seen && (pressure === 'memory' || pressure === 'all'),
              ]);
              should([label, view.disk.problem]).deepEqual([label, disk === 'bad']);
              should([label, view.daemon.problem]).deepEqual([
                label,
                seen && (pressure === 'rss' || pressure === 'all' || lag > 2_000),
              ]);
              // Whether Ferretry keeps up is said only when the kernel judged it with every reading.
              should([label, view.daemon.keepingUp]).deepEqual([
                label,
                !seen
                  ? null
                  : !(pressure === 'rss' || pressure === 'all') && lag <= 2_000
                    ? true
                    : lag > 2_000
                      ? false
                      : true,
              ]);
              // A page that is not all fine and has nothing bad names what it could not read, or says the problem.
              if (!allFine) should(view.headline.kind).not.equal('ok');
            }
    should(fine).equal(1);
  });

  it('should say a fleet slowdown in "also" when the load could not be read, and a ferret with no memory by name', () => {
    const { view } = scene('unread', 'fine', 0, 'fleet', true);
    should(view.headline).containEql({ kind: 'unknown', also: 'Also: ferrets are slowed.' });
    const unreadRow = scene('fine', 'fine', 0, 'unread-row', true).view.headline;
    should(unreadRow).containEql({ kind: 'partly-unknown' });
    should(unreadRow.text).equal('Nothing is wrong in what could be read. Not known: alpha’s memory.');
    should(scene('fine', 'fine', 0, 'old-look', true).view.ferrets).deepEqual({ known: false, why: 'no-look' });
  });
});

describe('what waits to restart', () => {
  it('should name each ferret waiting, from the queue’s own name, else the list’s, else its id', () => {
    const entry = (id: string, name?: string) => ({
      id,
      since: AT,
      reason: 'mid-turn' as const,
      onlyIfOutdated: false,
      ...(name === undefined ? {} : { name }),
    });
    const view = build({ restarts: [entry('a', 'queued-name'), entry('b'), entry('zz')] as never });
    should(view.waiting.restarts?.map(row => row.name)).deepEqual(['queued-name', 'beta', 'zz']);
  });
});
