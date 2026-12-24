import { describe, expect, test } from 'bun:test';
import type { ScreenRef } from '../../../src/layout/engine.ts';
import {
  type AddressBrowser,
  AddressTaker,
  type DeclaredFragment,
  HELD_FOR_MS,
  type HoldClock,
} from '../../../src/router/address.ts';

/**
 * `AddressTaker.arrive` — a fragment that comes from OUTSIDE the document (a link tapped with the installed app open,
 * handed over in `launchQueue`) is decided exactly as an ordinary opening decides it, and is NEVER written to the address.
 */

const AGENDA = '#agenda/A3?session=s-1';
const MACHINES = '#machines/desk/runtimes/claude';
const CODE = '#v1;code=fy_example_not_a_key';

const screen = (plugin: string, id: string, path: string): ScreenRef => ({ plugin, id, path, label: id });
const pair = screen('access', 'pair', '/pair');
const declared: DeclaredFragment[] = [
  { plugin: 'agenda', decl: { form: 'keyed', key: 'agenda' } },
  { plugin: 'runtimes', decl: { form: 'keyed', key: 'machines', strip: false } },
  { plugin: 'access', decl: { form: 'path', screen: 'pair' }, screen: pair },
];

/** A browser whose every write is recorded: `arrive` must make none. */
function recordingBrowser(): AddressBrowser & { writes: unknown[] } {
  const writes: unknown[] = [];
  return {
    location: { pathname: '/app/', search: '', hash: '' },
    history: {
      state: null,
      replaceState: (...args: unknown[]) => void writes.push(args),
      pushState: (...args: unknown[]) => void writes.push(args),
    } as unknown as AddressBrowser['history'],
    writes,
  };
}

function clock(): HoldClock & { advance: (ms: number) => void } {
  let now = 1_000;
  const timers: { at: number; run: () => void }[] = [];
  return {
    now: () => now,
    after: (delayMs, run) => void timers.push({ at: now + delayMs, run }),
    advance: ms => {
      now += ms;
      for (const timer of timers.filter(t => t.at <= now)) timer.run();
    },
  };
}

describe('arrive: a link handed over by the browser', () => {
  test('a pairing link on the pair screen is held for it, counted, and nothing is written to the address', () => {
    const browser = recordingBrowser();
    const taker = new AddressTaker(declared, browser);
    const slot = taker.slotFor({ plugin: 'access', place: 'daemonless', screen: 'pair' }, 'pair') as string;
    expect(taker.arrive('/pair', CODE)).toBe('');
    expect(taker.arrival(slot)).toBe(1);
    expect(taker.take(slot)).toBe(CODE);
    expect(taker.take(slot)).toBeUndefined();
    expect(browser.writes).toEqual([]);
  });

  test('two links in a row: the last one wins and the screen is told twice', () => {
    const taker = new AddressTaker(declared, recordingBrowser());
    const slot = taker.slotFor({ plugin: 'access', place: 'daemonless', screen: 'pair' }, 'pair') as string;
    let heard = 0;
    taker.subscribe(() => {
      heard += 1;
    });
    taker.arrive('/pair', '#v1;code=first');
    taker.arrive('/pair', '#v1;code=second');
    expect(heard).toBe(2);
    expect(taker.arrival(slot)).toBe(2);
    expect(taker.take(slot)).toBe('#v1;code=second');
  });

  test('a code that names a path no one declared (or one beneath a screen) is dropped, never held or kept', () => {
    const taker = new AddressTaker(declared, recordingBrowser());
    expect(taker.arrive('/app/', CODE)).toBe('');
    expect(taker.arrive('/pair/extra', CODE)).toBe('');
    expect(taker.arrival('path:access.pair')).toBe(0);
  });

  test('a keyed part is held for its plugin (and leaves nothing behind); a strip:false key and a stranger stay', () => {
    const taker = new AddressTaker(declared, recordingBrowser());
    expect(taker.arrive('/d/d1/chat', AGENDA)).toBe('');
    expect(taker.take(taker.slotFor({ plugin: 'agenda', place: 'device' }, 'agenda') as string)).toBe(AGENDA);
    expect(taker.arrive('/d/d1/settings', MACHINES)).toBe(MACHINES);
    expect(taker.arrive('/d/d1/chat', '#elsewhere/1')).toBe('#elsewhere/1');
  });

  test('no fragment: nothing is held and nothing stays', () => {
    const taker = new AddressTaker(declared, recordingBrowser());
    expect(taker.arrive('/pair', '')).toBe('');
    expect(taker.arrive('/pair', '#')).toBe('');
    expect(taker.arrival('path:access.pair')).toBe(0);
  });

  test('the same link again is told from a new one (recentlyTaken), for two minutes, in memory only', () => {
    const time = clock();
    const taker = new AddressTaker(declared, recordingBrowser(), time);
    expect(taker.recentlyTaken('/pair', CODE)).toBe(false);
    taker.arrive('/pair', CODE);
    expect(taker.recentlyTaken('/pair', CODE)).toBe(true);
    expect(taker.recentlyTaken('/pair', '#v1;code=another')).toBe(false);
    // Taking it does not make it new again: the code was just spent.
    taker.take('path:access.pair');
    expect(taker.recentlyTaken('/pair', CODE)).toBe(true);
    time.advance(HELD_FOR_MS);
    expect(taker.recentlyTaken('/pair', CODE)).toBe(false);
  });

  test('a held link nobody takes is dropped after two minutes', () => {
    const time = clock();
    const taker = new AddressTaker(declared, recordingBrowser(), time);
    taker.arrive('/pair', CODE);
    time.advance(HELD_FOR_MS);
    expect(taker.take('path:access.pair')).toBeUndefined();
  });
});
