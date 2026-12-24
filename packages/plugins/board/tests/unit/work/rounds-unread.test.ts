import { describe, expect, test } from 'bun:test';
import { RoundsUnread, type UnreadKept } from '../../../daemon/lib/work/rounds-unread.ts';

const HOUR = 3_600_000;
const START = Date.parse('2026-10-30T10:00:00.000Z');
const at = (hours: number): string => new Date(START + hours * HOUR).toISOString();

const played = () => {
  const set = { hour: 0, kept: undefined as UnreadKept | undefined, off: false };
  const seen = { asked: [] as unknown[], closed: [] as string[] };
  const unread = new RoundsUnread({
    now: () => at(set.hour) as never,
    kept: async () => set.kept,
    keep: async kept => {
      set.kept = kept;
    },
    ask: async (tasks, reasons, since) => {
      if (set.off) throw new Error('Asks is off');
      seen.asked.push({ tasks, reasons, since });
    },
    close: async since => void seen.closed.push(since),
  });
  const wait = (task: string, why = 'w', blind = true) =>
    ({ task, why, ...(blind ? { unread: true as const } : {}) }) as never;
  return { set, seen, unread, wait };
};

describe('a start that nobody can judge', () => {
  test('is told once after a day, for all the tasks and with each reason once', async () => {
    const { set, seen, unread, wait } = played();
    const waits = [wait('F2', 'a'), wait('F3', 'a'), wait('F4', 'b'), wait('F5', 'its deadline', false)];
    for (const hour of [0, 1, 23.9]) {
      set.hour = hour;
      await unread.look(waits);
    }
    expect(seen.asked).toEqual([]);
    for (const hour of [24, 25, 60]) {
      set.hour = hour;
      await unread.look(waits);
    }
    expect(seen.asked).toEqual([{ tasks: ['F2', 'F3', 'F4'], reasons: ['a', 'b'], since: at(0) }]);
  });

  test('over before the day is: forgotten, and the next one has a day of its own', async () => {
    const { set, seen, unread, wait } = played();
    await unread.look([wait('F2')]);
    set.hour = 20;
    await unread.look([wait('F2', 'w', false)]);
    expect(set.kept).toBeUndefined();
    expect(seen.closed).toEqual([]);
    set.hour = 30;
    await unread.look([wait('F2')]);
    expect(seen.asked).toEqual([]);
    expect(set.kept).toEqual({ since: at(30) } as never);
  });

  test('over after it was told: the item is closed', async () => {
    const { set, seen, unread, wait } = played();
    await unread.look([wait('F2')]);
    set.hour = 24;
    await unread.look([wait('F2')]);
    await unread.look([]);
    expect(seen.closed).toEqual([at(0)]);
    expect(set.kept).toBeUndefined();
  });

  test('the owner cannot be told now: tried again at the next look', async () => {
    const { set, seen, unread, wait } = played();
    await unread.look([wait('F2')]);
    set.hour = 24;
    set.off = true;
    expect(unread.look([wait('F2')])).rejects.toThrow('off');
    set.off = false;
    await unread.look([wait('F2')]);
    expect(seen.asked).toHaveLength(1);
  });
});
