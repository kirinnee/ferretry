import { describe, expect, test } from 'bun:test';
import { VoiceRoomReader } from '../../../../daemon/adapters/cgroups/index.ts';
import {
  availableMemory,
  type CgroupHostFacts,
  droppable,
  held,
  voiceRoom,
} from '../../../../daemon/lib/cgroups/index.ts';
import { GIBIBYTE, voiceLimits } from '../../../../daemon/lib/protocol/limits.ts';

const OWN = '/user.slice/user-1000.slice/user@1000.service/app.slice/ferretry.service';
const FLEET = '/cg/user.slice/user-1000.slice/user@1000.service/ferretry_fleet.slice';
const VOICE = `${FLEET}/ferretry_fleet-voice.slice`;
const host = (more: Partial<CgroupHostFacts> = {}): CgroupHostFacts => ({
  platform: 'linux',
  unifiedHierarchy: true,
  cpus: 4,
  physicalBytes: 8 * GIBIBYTE,
  memoryCeilingBytes: 8 * GIBIBYTE,
  ceilingSource: 'the machine’s memory',
  swapBytes: 0,
  ownCgroup: OWN,
  ...more,
});
const LIMITS = voiceLimits(host());
const use = (gib: number, kept = 0) => ({ currentBytes: gib * GIBIBYTE, droppableBytes: kept * GIBIBYTE });

function reader(
  files: Record<string, string>,
  more: {
    readonly facts?: Partial<CgroupHostFacts>;
    readonly kind?: 'cgroups' | 'direct';
    readonly limited?: boolean;
    readonly rows?: readonly { readonly pid: number; readonly rssBytes?: number }[];
  } = {},
) {
  const read: string[] = [];
  const subject = new VoiceRoomReader({
    host: host(more.facts),
    enforcement: { current: async () => ({ kind: more.kind ?? 'cgroups', ionice: true, reason: 'x' }) as never },
    limited: async () => more.limited ?? true,
    tree: { tree: async () => ({ kind: 'read', rows: more.rows ?? [] }) as never },
    daemonPid: 1,
    cgroupRoot: '/cg',
    meminfo: '/meminfo',
    text: async path => {
      read.push(path);
      return files[path];
    },
  });
  return { subject, read };
}

describe('the room voice has', () => {
  test("is the smaller of its own edge and the ferrets' soft edge, and what the kernel can drop counts as free", () => {
    const fleet = { ...use(3, 1), softBytes: 4 * GIBIBYTE };
    expect(voiceRoom(LIMITS, { fleet, voice: use(0.5) }, true)).toEqual({
      bytes: Math.floor(1.9 * GIBIBYTE),
      cores: 3,
      hard: true,
    });
    expect(voiceRoom(LIMITS, { fleet: { ...use(3.5), softBytes: 4 * GIBIBYTE } }, true).bytes).toBe(GIBIBYTE / 2);
  });

  test('says that voice must end when all of them stand at the soft edge, not before, and never without such an edge', () => {
    const at = (gib: number, softBytes: number | null = 4 * GIBIBYTE) =>
      voiceRoom(LIMITS, { fleet: { ...use(gib), softBytes } }, true).over;
    expect(at(3.8)).toBeUndefined();
    expect(at(3.9)).toBe('ferrets');
    expect(at(30, null)).toBeUndefined();
  });

  test('without a fence is held by its own cap and by what the computer has, and says so', () => {
    expect(voiceRoom(LIMITS, { hostBytes: GIBIBYTE, availableBytes: 9 * GIBIBYTE }, false)).toEqual({
      bytes: LIMITS.memoryMaxBytes - GIBIBYTE,
      cores: 3,
      hard: false,
    });
    expect(voiceRoom(LIMITS, { availableBytes: 5 }, false).bytes).toBe(5);
    expect(voiceRoom(LIMITS, { hostBytes: 3 * GIBIBYTE }, false)).toMatchObject({ bytes: 0, over: 'voice' });
  });

  test('a group full of old files and file names, as after a day of builds, holds only what its programs hold', () => {
    const G = 1e9;
    const stat = [
      ['anon', 27],
      ['file_mapped', 1.06],
      ['inactive_file', 80.3],
      ['active_file', 2.5],
      ['slab_reclaimable', 44.2],
    ].map(([name, gb]) => `${name} ${Math.round((gb as number) * G)}`);
    const holds = held({ currentBytes: 160.9 * G, droppableBytes: droppable(stat.join('\n')) });
    expect(holds / G).toBeCloseTo(34.96, 2);
    const small = {
      currentBytes: 3.9 * GIBIBYTE,
      droppableBytes: droppable(`inactive_file ${3 * GIBIBYTE}`),
      softBytes: 4 * GIBIBYTE,
    };
    expect(voiceRoom(LIMITS, { fleet: small }, true)).toEqual({ bytes: LIMITS.memoryMaxBytes, cores: 3, hard: true });
  });

  test('files that running programs have mapped stay held, also when more is mapped than there are files, and nothing is below zero', () => {
    expect(droppable('inactive_file 100\nactive_file 50\nfile_mapped 120\n')).toBe(30);
    expect(droppable('inactive_file 100\nfile_mapped 900\nslab_reclaimable 5\n')).toBe(5);
    expect(held({ currentBytes: 10, droppableBytes: 30 })).toBe(0);
  });

  test('the two texts of the kernel are read, and anything else is no number', () => {
    expect(droppable('anon 5\ninactive_file 4096\nactive_file 7\nslab_reclaimable 100\nslab 900\n')).toBe(4203);
    expect(droppable(undefined)).toBe(0);
    expect(availableMemory('MemTotal:  8 kB\nMemAvailable:    2 kB\n')).toBe(2048);
    expect(availableMemory('')).toBeUndefined();
  });
});

describe('where it is read', () => {
  test("with a fence: the ferrets' slice, its soft edge, and voice's below it", async () => {
    const { subject, read } = reader({
      [`${FLEET}/memory.current`]: `${3 * GIBIBYTE}\n`,
      [`${FLEET}/memory.stat`]: `inactive_file ${GIBIBYTE}\n`,
      [`${FLEET}/memory.high`]: `${4 * GIBIBYTE}\n`,
      [`${VOICE}/memory.current`]: `${GIBIBYTE}\n`,
    });
    expect(await subject.read(7)).toEqual({ bytes: LIMITS.memoryMaxBytes - GIBIBYTE, cores: 3, hard: true });
    expect(read).not.toContain('/meminfo');
  });

  test('with a fence nothing ran in yet: all of its own edge', async () => {
    expect((await reader({}).subject.read()).bytes).toBe(LIMITS.memoryMaxBytes);
  });

  test.each([
    ['limits switched off', { limited: false }],
    ['no user manager', { facts: { ownCgroup: '/' } }],
    ['a manager that does not answer', { kind: 'direct' as const }],
  ])("without a fence (%s): the voice host's own memory and what the computer has", async (_why, more) => {
    const { subject } = reader(
      { '/meminfo': 'MemAvailable: 1048576 kB\n' },
      { ...more, rows: [{ pid: 7, rssBytes: 5 }] },
    );
    expect(await subject.read(7)).toEqual({ bytes: GIBIBYTE, cores: 3, hard: false });
  });

  test("a container's own limit counts, also when the computer around it has plenty", async () => {
    const files = { '/meminfo': 'MemAvailable: 99999999 kB\n', '/cg/memory.current': `${3 * GIBIBYTE}\n` };
    const facts = { ownCgroup: '/', physicalBytes: 64 * GIBIBYTE, memoryCeilingBytes: 4 * GIBIBYTE };
    expect((await reader(files, { facts }).subject.read()).bytes).toBe(GIBIBYTE);
    // A limit on the user's slice is read there.
    const slice = {
      '/meminfo': 'MemAvailable: 99999999 kB\n',
      '/cg/user.slice/user-1000.slice/memory.current': `${3.5 * GIBIBYTE}\n`,
    };
    const capped = { ...facts, ownCgroup: OWN, ceilingCap: { unit: 'user-1000.slice', file: 'memory.high' as const } };
    expect((await reader(slice, { facts: capped, kind: 'direct' }).subject.read()).bytes).toBe(GIBIBYTE / 2);
  });

  test('a Mac: its own cap alone', async () => {
    const facts = { platform: 'darwin', ownCgroup: undefined };
    const { subject, read } = reader({}, { facts, kind: 'direct', rows: [{ pid: 7, rssBytes: GIBIBYTE }] });
    expect(await subject.read(7)).toMatchObject({ bytes: LIMITS.memoryMaxBytes - GIBIBYTE, hard: false });
    expect(read).toEqual([]);
  });
});
