/** What a request that asks to change `limits.yaml` says holds today, and the plain name of every setting in it. */
import { describe, expect, test } from 'bun:test';
import {
  LimitsConfigFile,
  LimitsFileSchema,
  limitsInForce,
  limitsLoosen,
} from '../../../contract/state/limits.state.ts';

const GIB = 1024 ** 3;
type Caps = Record<string, unknown>;
const holds = (file: Parameters<typeof limitsInForce>[0], memory: number | undefined = 64 * GIB) =>
  limitsInForce(file, memory) as {
    fleet: Caps;
    perFerret: Caps;
    enabled: boolean;
    ionice: boolean;
    agentControl: Caps;
  };

describe('what a change allows more of, on a computer whose memory is known', () => {
  test('a size written where nothing was allows less when it is under what holds, and more when it is over', () => {
    const written = { fleet: { memoryMax: '40G' } };
    expect(limitsLoosen(undefined, written).join()).toContain('was raised');
    expect(limitsLoosen(undefined, written, { memoryBytes: 64 * GIB })).toEqual([]);
    expect(limitsLoosen(undefined, written, { memoryBytes: 32 * GIB }).join()).toContain('was raised');
  });
});

describe('what holds with limits.yaml as it is', () => {
  test('nothing written: the sizes Ferretry counts from the memory of this computer', () => {
    const now = holds(undefined);
    expect(now).toMatchObject({ enabled: true, ionice: true });
    expect(now.fleet).toEqual({
      cpuWeight: 50,
      memoryHigh: '60 GB',
      memoryMax: '62 GB',
      swapMax: '6.4 GB',
      tasksMax: 16_384,
      cpuPercent: 'no limit',
    });
    expect(now.perFerret).toMatchObject({ memoryMax: '19.2 GB', memoryHigh: '16 GB', cpuWeight: 100, tasksMax: 4_096 });
    expect(now.agentControl).toMatchObject({ files: true, pageScripts: false });
  });

  test('a share is said as a size, no limit as that, a small size in MB', () => {
    const now = holds({
      fleet: { memoryMax: '25%', swapMax: 'infinity', cpuPercent: 50 },
      perFerret: { memoryMax: '512M' },
    });
    expect(now.fleet).toMatchObject({
      memoryMax: '16 GB',
      memoryHigh: '16 GB',
      swapMax: 'no limit',
      cpuPercent: '50%',
    });
    expect(now.perFerret).toMatchObject({ memoryMax: '512 MB' });
    expect(holds({ fleet: { tasksMax: 'infinity' } }).fleet).toMatchObject({ tasksMax: 'no limit' });
  });

  test('with the limits off nothing is limited, whatever stands there', () => {
    const off = 'no limit while the limits are off';
    const now = holds({ enabled: false, fleet: { memoryMax: '8G' } });
    expect(now.fleet).toMatchObject({ memoryMax: off, memoryHigh: off, tasksMax: off, cpuPercent: off });
  });

  test('nobody measured the memory: no size is guessed', () => {
    const now = LimitsConfigFile.inForce?.({}, {}) as { fleet: Caps; perFerret: Caps };
    expect(now.fleet).toMatchObject({ memoryMax: undefined, swapMax: undefined, tasksMax: 16_384 });
    expect(now.perFerret).toMatchObject({ memoryMax: undefined, cpuPercent: 'no limit' });
  });

  test('every limit has a plain name, and no name is of a setting that is not there', () => {
    const groups = LimitsFileSchema.shape;
    const there = (['fleet', 'perFerret'] as const).flatMap(group =>
      Object.keys(groups[group].unwrap().shape).map(key => `${group}.${key}`),
    );
    expect(Object.keys(LimitsConfigFile.names ?? {}).sort()).toEqual(['enabled', 'ionice', ...there].sort());
  });
});
