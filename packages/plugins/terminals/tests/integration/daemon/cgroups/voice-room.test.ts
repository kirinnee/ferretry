import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceRoomReader } from '../../../../daemon/adapters/cgroups/index.ts';
import type { CgroupHostFacts } from '../../../../daemon/lib/cgroups/index.ts';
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

describe('where it is read', () => {
  test("with a fence: the ferrets' slice, its soft edge, and voice's below it", async () => {
    const { subject, read } = reader({
      [`${FLEET}/memory.current`]: `${2.5 * GIBIBYTE}\n`,
      [`${FLEET}/memory.stat`]: `inactive_file ${GIBIBYTE}\n`,
      [`${FLEET}/memory.high`]: `${4 * GIBIBYTE}\n`,
      [`${VOICE}/memory.current`]: `${GIBIBYTE}\n`,
    });
    expect(await subject.read(7)).toEqual({
      bytes: LIMITS.memoryMaxBytes - GIBIBYTE,
      held: GIBIBYTE,
      cores: 3,
      hard: true,
    });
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
    expect(await subject.read(7)).toEqual({ bytes: GIBIBYTE, held: 5, cores: 3, hard: false });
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

  test('on this computer: real files, and one that is not there says nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'voice-room-'));
    try {
      await writeFile(join(root, 'meminfo'), 'MemAvailable: 1048576 kB\n');
      const subject = new VoiceRoomReader({
        host: host({ ownCgroup: '/' }),
        enforcement: { current: async () => ({ kind: 'direct', ionice: false, reason: 'no manager' }) },
        limited: async () => true,
        tree: { tree: async () => ({ kind: 'read', rows: [] }) as never },
        daemonPid: 1,
        cgroupRoot: join(root, 'not-there'),
        meminfo: join(root, 'meminfo'),
      });
      expect(await subject.read()).toEqual({ bytes: GIBIBYTE, cores: 3, hard: false });
    } finally {
      await rm(root, { recursive: true });
    }
  });
});
