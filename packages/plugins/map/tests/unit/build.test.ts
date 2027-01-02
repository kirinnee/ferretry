import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import { NO_MAP_FILE } from '../../contract/index.ts';
import { BUILD_HELD_MS, HeldBuilds, MapBuilder, type MapBuilderPorts, SOURCE_MS } from '../../daemon/lib/build.ts';
import type { MapSource } from '../../daemon/lib/source.ts';

const ME = 'f-me' as FerretId;
const jobs: MapSource = { kind: 'JOB', read: async () => ({ kind: 'JOB', lines: [{ id: 'lists', name: '' }] }) };

const builder = (more: Partial<MapBuilderPorts> = {}) => {
  const late: (() => void)[] = [];
  const failed: string[] = [];
  let calledOff = 0;
  const made = new MapBuilder({
    nameOf: async () => 'wende',
    rulesOf: async () => ({ inForce: [], waiting: [] }),
    own: async () => NO_MAP_FILE,
    sources: [jobs],
    nowMs: () => 1_000,
    after: (ms, run) => {
      expect(ms).toBe(SOURCE_MS);
      late.push(run);
      return () => {
        calledOff += 1;
      };
    },
    failed: kind => failed.push(kind),
    ...more,
  });
  return { made, late, failed, calledOff: () => calledOff };
};

describe('one build', () => {
  test('holds every kind that answered, the notes and the rules in force and waiting', async () => {
    const { made, late, calledOff } = builder({
      rulesOf: async () => ({ inForce: [{ id: 'R1', words: 'a' }], waiting: [{ id: 'R2', words: 'b' }] }) as never,
      own: async () => ({ ...NO_MAP_FILE, notes: [{ id: 'N3', text: 'numbers by 5 PM', at: '2027-01-01T21:10:00Z' }] }),
    });
    const map = await made.build(ME);
    expect(map.rules).toEqual([
      { id: 'R1', words: 'a', inForce: true },
      { id: 'R2', words: 'b', inForce: false },
    ]);
    expect(map.sections.map(({ kind, lines }) => [kind, lines.length])).toEqual([
      ['JOB', 1],
      ['NOTE', 1],
    ]);
    expect([map.ferret, map.missing]).toEqual(['wende', []]);
    // No timer is left behind.
    expect(calledOff()).toBe(late.length);
  });

  test('a part of Ferretry that is off is no line and not missing; one that throws is missing', async () => {
    const { made, failed } = builder({
      rulesOf: undefined,
      sources: [
        { kind: 'TASK', read: async () => undefined },
        {
          kind: 'OWED',
          read: () => {
            throw new Error('a path nobody should read');
          },
        },
        jobs,
      ],
    });
    const map = await made.build(ME);
    expect(map.rules).toBeUndefined();
    expect(map.sections.map(({ kind }) => kind)).toEqual(['JOB', 'NOTE']);
    expect(map.missing).toEqual([{ kind: 'OWED', why: 'it could not be read' }]);
    expect(failed).toEqual(['OWED']);
  });

  test('one that is late is missing, and the map does not wait for it', async () => {
    const { made, late } = builder({ sources: [jobs, { kind: 'TASK', read: () => new Promise(() => undefined) }] });
    const built = made.build(ME);
    await Bun.sleep(0);
    for (const run of late) run();
    const map = await built;
    expect(map.missing).toEqual([{ kind: 'TASK', why: 'it did not answer in time' }]);
    expect(map.sections.map(({ kind }) => kind)).toEqual(['JOB', 'NOTE']);
  });

  test('rules that cannot be read, a damaged file of them and own notes that cannot be read are each missing, never "none"', async () => {
    const broken = async (): Promise<never> => {
      throw new Error('x');
    };
    const unread = await builder({ rulesOf: broken, own: broken, nameOf: broken }).made.build(ME);
    expect([unread.ferret, unread.rules, unread.missing.map(({ kind }) => kind)]).toEqual([
      ME,
      undefined,
      ['RULE', 'NOTE'],
    ]);
    expect(unread.sections.map(({ kind }) => kind)).toEqual(['JOB']);
    const damaged = await builder({
      rulesOf: async () => ({ inForce: [], waiting: [], damaged: 'the file is damaged' }),
    }).made.build(ME);
    expect([damaged.rules, damaged.missing]).toEqual([undefined, [{ kind: 'RULE', why: 'their file is damaged' }]]);
  });
});

describe('the commands of one compaction', () => {
  test('share one build; a later compaction, another ferret and a build that failed have their own', async () => {
    let now = 0;
    let builds = 0;
    let fails = false;
    const held = new HeldBuilds(
      async ferret => {
        builds += 1;
        await Bun.sleep(1);
        if (fails) throw new Error('no');
        return `${ferret} ${builds}`;
      },
      () => now,
    );
    expect(new Set(await Promise.all([1, 2, 3, 4, 5].map(async () => await held.of(ME))))).toEqual(
      new Set([`${ME} 1`]),
    );
    expect(await held.of('f-you' as FerretId)).toBe('f-you 2');
    now = BUILD_HELD_MS + 1;
    expect(await held.of(ME)).toBe(`${ME} 3`);
    now *= 3;
    fails = true;
    expect(await held.of(ME).catch((error: Error) => error.message)).toBe('no');
    fails = false;
    expect(await held.of(ME)).toBe(`${ME} 5`);
  });
});
