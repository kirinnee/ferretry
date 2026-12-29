import { describe, expect, test } from 'bun:test';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type { FerretId } from '../../../../contract/index.ts';
import { type Kept, KeptFerrets } from '../../../../daemon/lib/registry/kept-ferrets.ts';

const ids = (...names: string[]): readonly FerretId[] => names as unknown as readonly FerretId[];
const NOW: Instant = instantFromEpochMs(Date.parse('2026-12-28T12:00:00.000Z'));

const world = (first: Kept = {}) => {
  const gone = new Set<string>();
  const file = { kept: first, writes: 0, broken: false, asked: false, slow: undefined as Promise<void> | undefined };
  const boot = () =>
    new KeptFerrets({
      read: async () => {
        if (file.broken) throw new Error('unreadable');
        return file.kept;
      },
      write: async kept => {
        file.asked = true;
        await file.slow;
        if (file.broken) throw new Error('disk full');
        file.kept = kept;
        file.writes += 1;
      },
      now: () => NOW,
      keepable: id => !gone.has(id),
    });
  return { file, boot, gone };
};

describe('the ferrets the owner keeps', () => {
  test('kept over a restart, let go again, and a press that changes nothing writes nothing', async () => {
    const { file, boot } = world();
    const kept = boot();
    await kept.set(ids('a', 'b'), true);
    expect(await boot().all()).toEqual({ a: NOW, b: NOW });
    await kept.set(ids('a'), true);
    await kept.set(ids('c'), false);
    expect(file.writes).toBe(1);
    await kept.set(ids('a'), false);
    expect([await kept.has('a'), await kept.has('b')]).toEqual([false, true]);
    expect(await boot().has('a')).toBe(false);
  });

  test('one let go and one that was never kept, in one press, is written', async () => {
    const { boot } = world({ a: NOW });
    const kept = boot();
    await kept.set(ids('x', 'a'), false);
    expect(await boot().all()).toEqual({});
  });

  test('two presses at once both count', async () => {
    const { boot } = world();
    const kept = boot();
    await Promise.all([kept.set(ids('a'), true), kept.set(ids('b'), true)]);
    expect(Object.keys(await boot().all()).sort()).toEqual(['a', 'b']);
  });

  test('a press that cannot be written fails, says nothing is kept, and the next one works', async () => {
    const { file, boot } = world();
    const kept = boot();
    await kept.all();
    file.broken = true;
    await expect(kept.set(ids('a'), true)).rejects.toThrow('disk full');
    expect(await kept.has('a')).toBe(false);
    file.broken = false;
    await kept.set(ids('a'), true);
    expect(await boot().has('a')).toBe(true);
  });

  test('a file that cannot be read is never read as nothing is kept', async () => {
    const { file, boot } = world({ a: NOW });
    file.broken = true;
    await expect(boot().has('a')).rejects.toThrow('unreadable');
  });

  test('a ferret whose deletion has begun is never said to be kept, the others of the same press are', async () => {
    const { boot, gone } = world();
    gone.add('a');
    const kept = boot();
    await kept.set(ids('a', 'b'), true);
    expect(Object.keys(await kept.all())).toEqual(['b']);
  });

  test('asked with no wait: not read yet counts as kept, and a press counts before it is on disk', async () => {
    const { boot, file } = world();
    const kept = boot();
    expect(kept.holds('a')).toBe(true);
    await kept.all();
    expect(kept.holds('a')).toBe(false);
    const disk = Promise.withResolvers<void>();
    file.slow = disk.promise;
    const press = kept.set(ids('a'), true);
    while (!file.asked) await Promise.resolve();
    expect([kept.holds('a'), file.writes]).toEqual([true, 0]);
    disk.resolve();
    await press;
    expect([kept.holds('a'), file.writes]).toEqual([true, 1]);
  });

  test('a name every object has is no kept ferret', async () => {
    expect(await world().boot().has('constructor')).toBe(false);
  });
});
