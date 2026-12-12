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

describe('BootAnnouncements: interrupting and stopping mid-drain (CORE-70b N4, review r2 A)', () => {
  test('an interrupt between slices ends the drain at once, keeps the backlog and holds it: nothing more is announced', async () => {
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
    // Two slices went out; the third never started and nothing was released.
    expect(sent).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(announcements.waiting).toBe(800);
    announcements.push(5_000);
    expect(sent.length).toBe(200);
    expect(announcements.waiting).toBe(801);
  });

  test('a damage pause mid-drain, then the resume: every boot event is announced exactly once, in order', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 1_000; i++) announcements.push(i);
    const paused = new AbortController();
    let slices = 0;
    await announcements.drain(
      100,
      async () => {
        slices++;
        if (slices === 3) paused.abort();
        await Promise.resolve();
      },
      paused.signal,
    );
    expect(sent.length).toBe(300);
    announcements.push(1_000); // a live change while the job is paused joins the end
    // The resumed job drains with a fresh signal.
    await announcements.drain(100, async () => {}, new AbortController().signal);
    expect(sent).toEqual(Array.from({ length: 1_001 }, (_, i) => i));
    expect(announcements.waiting).toBe(0);
    announcements.push(2_000);
    expect(sent.at(-1)).toBe(2_000);
  });

  test('a drain that starts interrupted announces nothing and keeps the backlog', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 10; i++) announcements.push(i);
    const stop = new AbortController();
    stop.abort();
    await announcements.drain(5, async () => {}, stop.signal);
    expect(sent).toEqual([]);
    expect(announcements.waiting).toBe(10);
  });

  test('a stop (discard) drops the backlog at once, and a later change is announced at once, not queued behind a hold nobody drains', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 10; i++) announcements.push(i);
    const stop = new AbortController();
    stop.abort();
    await announcements.drain(5, async () => {}, stop.signal);
    announcements.discard();
    expect(sent).toEqual([]);
    expect(announcements.waiting).toBe(0);
    announcements.push(77);
    expect(sent).toEqual([77]);
  });

  test('a stop mid-drain stops at once: the job ends between slices and the discard leaves nothing to send', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 1_000; i++) announcements.push(i);
    const stop = new AbortController();
    let slices = 0;
    await announcements.drain(
      100,
      async () => {
        slices++;
        if (slices === 2) {
          stop.abort();
          announcements.discard();
        }
        await Promise.resolve();
      },
      stop.signal,
    );
    expect(sent).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(announcements.waiting).toBe(0);
  });

  test('a signal that stays quiet changes nothing', async () => {
    const { sent, announcements } = rig();
    for (let i = 0; i < 250; i++) announcements.push(i);
    await announcements.drain(100, async () => {}, new AbortController().signal);
    expect(sent.length).toBe(250);
  });
});
