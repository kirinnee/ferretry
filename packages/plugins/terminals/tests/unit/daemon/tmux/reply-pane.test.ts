import { describe, expect, it } from 'bun:test';
import { DEAD_REPLY_PANE, FreshReads, parsePaneSize, replyPaneOf } from '../../../../daemon/lib/tmux/reply-pane.ts';

describe('parsePaneSize', () => {
  it('reads tmux’s width|height and nothing else', () => {
    expect(parsePaneSize('110|45\n')).toEqual({ columns: 110, rows: 45 });
    expect(parsePaneSize('')).toBeUndefined();
    expect(parsePaneSize('110')).toBeUndefined();
    expect(parsePaneSize('0|45')).toBeUndefined();
    expect(parsePaneSize('110|x')).toBeUndefined();
    expect(parsePaneSize('1.5|4')).toBeUndefined();
  });
});

describe('replyPaneOf', () => {
  const size = { columns: 100, rows: 3 };
  it('keeps the whole masked text and reads the work only on the visible rows', () => {
    const scrollback = 'old\nPlease wait… esc to interrupt\nolder';
    const idle = `${scrollback}\n● done\n\n❯`;
    expect(replyPaneOf(idle, size)).toEqual({
      alive: true,
      dead: false,
      activeWork: false,
      columns: 100,
      screen: idle,
    });
    const working = `${scrollback}\n● part\n────────────────\n⏸ manual mode on · esc to interrupt`;
    expect(replyPaneOf(working, size).activeWork).toBe(true);
    expect(replyPaneOf(working, size).screen).toBe(working);
  });

  it('a dead pane carries no screen', () => {
    expect(DEAD_REPLY_PANE).toEqual({ alive: true, dead: true, activeWork: false, columns: 0, screen: '' });
  });
});

describe('FreshReads', () => {
  it('shares one read inside its window, reads again after it and when the clock goes back', async () => {
    const reads = new FreshReads<number>(150);
    let calls = 0;
    const read = async () => ++calls;
    expect(await Promise.all([reads.get('a', 1_000, read), reads.get('a', 1_100, read)])).toEqual([1, 1]);
    expect(await reads.get('a', 1_149, read)).toBe(1);
    expect(await reads.get('a', 1_150, read)).toBe(2);
    expect(await reads.get('a', 1_000, read)).toBe(3);
    expect(await reads.get('b', 1_000, read)).toBe(4);
  });

  it('holds a bounded number of panes, forgetting the oldest', async () => {
    const reads = new FreshReads<number>(1_000_000);
    let calls = 0;
    const read = async () => ++calls;
    for (let index = 0; index < 70; index += 1) await reads.get(`pane-${index}`, 0, read);
    expect(calls).toBe(70);
    await reads.get('pane-69', 1, read);
    expect(calls).toBe(70);
    await reads.get('pane-0', 1, read);
    expect(calls).toBe(71);
  });

  it('uses its default window', async () => {
    const reads = new FreshReads<number>();
    let calls = 0;
    const read = async () => ++calls;
    await reads.get('a', 0, read);
    await reads.get('a', 149, read);
    await reads.get('a', 150, read);
    expect(calls).toBe(2);
  });
});
