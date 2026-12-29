import { describe, expect, test } from 'bun:test';
import { availableMemory, droppable, held, voiceRoom } from '../../../../daemon/lib/cgroups/index.ts';
import { GIBIBYTE, voiceLimits } from '../../../../daemon/lib/protocol/limits.ts';

const LIMITS = voiceLimits({ cpus: 4, memoryCeilingBytes: 8 * GIBIBYTE });
const use = (gib: number, kept = 0) => ({ currentBytes: gib * GIBIBYTE, droppableBytes: kept * GIBIBYTE });

describe('the room voice has', () => {
  test("is the smaller of its own edge and the ferrets' soft edge, and what the kernel can drop counts as free", () => {
    const fleet = { ...use(3, 2), softBytes: 4 * GIBIBYTE };
    expect(voiceRoom(LIMITS, { fleet, voice: use(0.5) }, true)).toEqual({
      bytes: Math.floor(2.7 * GIBIBYTE),
      held: 0.5 * GIBIBYTE,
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
      held: GIBIBYTE,
      cores: 3,
      hard: false,
    });
    expect(voiceRoom(LIMITS, { availableBytes: 5 }, false).bytes).toBe(5);
    expect(voiceRoom(LIMITS, { hostBytes: 3.3 * GIBIBYTE }, false)).toMatchObject({ bytes: 0, over: 'voice' });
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
      droppableBytes: droppable(`inactive_file ${3.25 * GIBIBYTE}`),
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
