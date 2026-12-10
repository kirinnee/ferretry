/**
 * CORE-70b: the boot's `ferrets.changed` announcements are held until the daemon listens, then paced. Nothing is dropped,
 * the order is the order of the changes, and no slice is bigger than the one asked for.
 */
import { describe, expect, test } from 'bun:test';
import { BootAnnouncements } from '../../../../daemon/lib/registry/boot-announcements.ts';

const rig = () => {
  const sent: number[] = [];
  const marks: string[] = [];
  const announcements = new BootAnnouncements<number>(event => {
    sent.push(event);
    marks.push('event');
  }, 0);
  const yielded = async (): Promise<void> => {
    marks.push('yield');
    await Promise.resolve();
  };
  return { sent, marks, announcements, yielded };
};

describe('BootAnnouncements', () => {
  test('nothing goes out while the boot holds them', () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 1_000; i++) announcements.push(i);
    expect(sent).toEqual([]);
    expect(announcements.waiting).toBe(1_000);
  });

  test('every held announcement goes out, once, in the order the changes were made', async () => {
    const { sent, announcements, yielded } = rig();
    for (let i = 0; i < 250; i++) announcements.push(i);
    await announcements.drain(100, yielded);
    expect(sent).toEqual(Array.from({ length: 250 }, (_, i) => i));
    expect(announcements.waiting).toBe(0);
  });

  test('no slice is longer than asked: the loop gets a turn at least every `slice` announcements', async () => {
    const { marks, announcements, yielded } = rig();
    for (let i = 0; i < 1_050; i++) announcements.push(i);
    await announcements.drain(100, yielded);
    let run = 0;
    let longest = 0;
    for (const mark of marks) {
      run = mark === 'event' ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    expect(longest).toBe(100);
    expect(marks.filter(mark => mark === 'yield').length).toBe(11);
  });

  test('a change made while the backlog goes out joins its end; after the backlog it is announced at once', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 5; i++) announcements.push(i);
    let joined = false;
    const during = async (): Promise<void> => {
      if (!joined) announcements.push(100);
      joined = true;
      await Promise.resolve();
    };
    await announcements.drain(2, during);
    expect(sent).toEqual([0, 1, 2, 3, 4, 100]);
    announcements.push(200);
    expect(sent.at(-1)).toBe(200);
  });

  test('the first `immediate` announcements are not held: a small boot announces as it always did', async () => {
    const sent: number[] = [];
    const announcements = new BootAnnouncements<number>(event => sent.push(event), 3);
    for (let i = 0; i < 5; i++) announcements.push(i);
    expect(sent).toEqual([0, 1, 2]);
    await announcements.drain(10, async () => {});
    expect(sent).toEqual([0, 1, 2, 3, 4]);
  });

  test('an announcement that throws still releases the hold, and the rest go out', async () => {
    const sent: number[] = [];
    const announcements = new BootAnnouncements<number>(event => {
      if (event === 1) throw new TypeError('bad payload');
      sent.push(event);
    }, 0);
    for (let i = 0; i < 4; i++) announcements.push(i);
    await expect(announcements.drain(10, async () => {})).rejects.toBeInstanceOf(TypeError);
    expect(sent).toEqual([0, 2, 3]);
    announcements.push(9);
    expect(sent.at(-1)).toBe(9);
  });
});

describe('BootAnnouncements: stopping the daemon mid-drain (CORE-70b N4)', () => {
  test('a stop between slices ends the drain at once: nothing more is announced and the backlog is dropped', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 1_000; i++) announcements.push(i);
    const stop = new AbortController();
    let slices = 0;
    await announcements.drain(
      100,
      async () => {
        slices++;
        if (slices === 2) stop.abort();
        await Promise.resolve();
      },
      stop.signal,
    );
    // Two slices went out; the third never started and the release did not flush the rest (subscribers are shutting down).
    expect(sent).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(announcements.waiting).toBe(0);
  });

  test('a drain that starts already stopped announces nothing', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 10; i++) announcements.push(i);
    const stop = new AbortController();
    stop.abort();
    await announcements.drain(5, async () => {}, stop.signal);
    expect(sent).toEqual([]);
    expect(announcements.waiting).toBe(0);
  });

  test('after a stop a later change is announced at once, not queued behind a hold nobody will drain', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 10; i++) announcements.push(i);
    const stop = new AbortController();
    stop.abort();
    await announcements.drain(5, async () => {}, stop.signal);
    announcements.push(77);
    expect(sent).toEqual([77]);
  });

  test('a stop does not change a drain that was never stopped (a signal that stays quiet)', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 250; i++) announcements.push(i);
    await announcements.drain(100, async () => {}, new AbortController().signal);
    expect(sent.length).toBe(250);
  });
});
