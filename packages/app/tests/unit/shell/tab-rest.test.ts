import { expect, test } from 'bun:test';
import { createTabRest, TAB_REST_MS } from '../../../src/shell/tab-rest.ts';
import { ManualTimers } from '../sync/support.ts';

const rig = (hidden = false) => {
  const timers = new ManualTimers();
  const listeners = new Set<() => void>();
  const page = { hidden };
  const tab = createTabRest({
    hidden: () => page.hidden,
    onVisibility: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    after: (ms, run) => timers.after(ms, run),
  });
  const heard: boolean[] = [];
  const leave = tab.subscribe(() => heard.push(tab.resting()));
  const see = (next: boolean): void => {
    page.hidden = next;
    for (const listener of listeners) listener();
  };
  return { tab, timers, page, heard, leave, hide: () => see(true), show: () => see(false) };
};

test('hidden for the whole time it rests, and shown it stops at once; each is said once', () => {
  const { tab, timers, heard, hide, show } = rig();
  hide();
  timers.advance(TAB_REST_MS - 1);
  expect(tab.resting()).toBe(false);
  timers.advance(1);
  expect(tab.resting()).toBe(true);
  hide();
  timers.advance(TAB_REST_MS * 10);
  show();
  expect(tab.resting()).toBe(false);
  expect(heard).toEqual([true, false]);
  expect(timers.pending).toBe(0);
});

test('hidden and shown quickly, again and again: nothing happens, and the short times do not add up', () => {
  const { timers, heard, hide, show } = rig();
  for (let turn = 0; turn < 5; turn += 1) {
    hide();
    timers.advance(TAB_REST_MS - 1);
    show();
    timers.advance(1_000);
  }
  expect(heard).toEqual([]);
  expect(timers.pending).toBe(0);
});

test('one listener that throws keeps no other from hearing it', () => {
  const { tab, timers, hide, show } = rig();
  tab.subscribe(() => {
    throw new Error('this client is paused');
  });
  const after: boolean[] = [];
  tab.subscribe(() => after.push(tab.resting()));
  hide();
  timers.advance(TAB_REST_MS);
  show();
  expect(after).toEqual([true, false]);
});

test('a tab opened behind another one rests too', () => {
  const { tab, timers } = rig(true);
  timers.advance(TAB_REST_MS);
  expect(tab.resting()).toBe(true);
});

test('what is under way keeps it awake; the last one to end starts the time anew, and one that begins wakes it', () => {
  const { tab, timers, heard, hide } = rig();
  const call = tab.keep();
  const words = tab.keep();
  hide();
  timers.advance(TAB_REST_MS * 10);
  call();
  call();
  timers.advance(TAB_REST_MS * 10);
  expect(heard).toEqual([]);
  words();
  timers.advance(TAB_REST_MS - 1);
  expect(tab.resting()).toBe(false);
  timers.advance(1);
  expect(tab.resting()).toBe(true);
  const again = tab.keep();
  expect(tab.resting()).toBe(false);
  again();
  timers.advance(TAB_REST_MS);
  expect(heard).toEqual([true, false, true]);
});

test('a time that runs out late, on a page that is back on the screen, puts nothing to rest', () => {
  const { tab, timers, page, heard, hide } = rig();
  hide();
  // Frozen, and thawed on its way back: the timer runs before the page says that it is visible.
  page.hidden = false;
  timers.advance(TAB_REST_MS);
  expect(tab.resting()).toBe(false);
  expect(heard).toEqual([]);
  hide();
  timers.advance(TAB_REST_MS);
  expect(tab.resting()).toBe(true);
});

test('a listener that left hears nothing', () => {
  const { timers, heard, leave, hide } = rig();
  leave();
  hide();
  timers.advance(TAB_REST_MS);
  expect(heard).toEqual([]);
});
