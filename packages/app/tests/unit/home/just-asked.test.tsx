import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  JUST_ASKED_KEEP_MS,
  JUST_ASKED_POLL_MS,
  JUST_ASKED_WITHIN_MS,
  LEAD_HOLD_MS,
  type JustAsked,
  type JustAskedRow,
  readAsking,
  readJustAsked,
  recentIdle,
  useFerretJustAsked,
  useFerretsAsking,
} from '../../../src/home/just-asked.ts';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { interact, mount } from '../../support/dom.ts';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');
const at = (agoMs: number): string => new Date(NOW - agoMs).toISOString();
const row = (id: string, ago: number, state = 'idle'): JustAskedRow => ({ id, state, stateAt: at(ago) });

let clock: ManualClock;
let visibility: PropertyDescriptor | undefined;
beforeEach(() => {
  clock = installManualClock();
  visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
});
afterEach(() => {
  clock.restore();
  // A test that hid the page puts back exactly what the document had: its own property as it was, or none (the prototype answers).
  if (visibility === undefined) Reflect.deleteProperty(document, 'visibilityState');
  else Object.defineProperty(document, 'visibilityState', visibility);
});
/** Moves the page's clock and lets every read it started come back. */
const wait = (ms: number) =>
  interact(async () => {
    clock.advance(ms);
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  });

/** A client whose prompts are in the test's hand; a value that is an Error is thrown. It records which ferrets were read. */
const clientOf = (prompts: Record<string, unknown> = {}) => {
  const asked: string[] = [];
  return {
    asked,
    prompts,
    call: (async (_route: string, init?: { params?: { ferretId?: string } }) => {
      const id = init?.params?.ferretId ?? '';
      asked.push(id);
      const value = prompts[id];
      if (value instanceof Error) throw value;
      return value;
    }) as never,
  };
};
const refusal = (status: number) => Object.assign(new Error('refused'), { status });

describe('a ferret that just asked something', () => {
  test('is yes when a ferret idle for under 215 s is stopped on a question', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' } });
    expect(await readJustAsked(c, [row('a', 5_000)], NOW)).toBe('yes');
  });

  test('is no when the recent ferrets wait for nothing, and no prompt is read for the rest', async () => {
    const c = clientOf({ a: { turnState: 'your-turn' }, old: { turnState: 'needs-input' } });
    const rows = [row('a', 5_000), row('old', JUST_ASKED_WITHIN_MS), row('busy', 1_000, 'working')];
    expect(await readJustAsked(c, rows, NOW)).toBe('no');
    expect(c.asked).toEqual(['a']);
  });

  test('is no with nothing listed', async () => {
    expect(await readJustAsked(clientOf(), [], NOW)).toBe('no');
  });

  test('reads the newest idle ferrets first, at most 24, and is not known when some were left out and none said yes', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(`f${i}`, 1_000 + i * 100));
    const c = clientOf(Object.fromEntries(rows.map(r => [r.id, { turnState: 'your-turn' }])));
    expect(await readJustAsked(c, [...rows].reverse(), NOW)).toBe('unknown');
    expect(c.asked).toEqual(rows.slice(0, 24).map(r => r.id));
  });

  test('is no when up to 24 recent ferrets were all read and none waits', async () => {
    const rows = Array.from({ length: 24 }, (_, i) => row(`f${i}`, 1_000 + i));
    const c = clientOf(Object.fromEntries(rows.map(r => [r.id, { turnState: 'your-turn' }])));
    expect(await readJustAsked(c, rows, NOW)).toBe('no');
    expect(c.asked).toHaveLength(24);
  });

  test('reads eight at a time and stops after the batch that found a question, even if more were left out', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(`f${i}`, 1_000 + i * 100));
    const c = clientOf({ f2: { turnState: 'needs-input' } });
    expect(await readJustAsked(c, rows, NOW)).toBe('yes');
    expect(c.asked).toHaveLength(8);
    const later = clientOf({ f9: { turnState: 'needs-input' } });
    expect(await readJustAsked(later, rows, NOW)).toBe('yes');
    expect(later.asked).toHaveLength(16);
  });

  test('a failed read in one batch is not known, but a question in a later batch still says yes', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(`f${i}`, 1_000 + i * 100));
    const c = clientOf({ f1: new Error('down'), f10: { turnState: 'needs-input' } });
    expect(await readJustAsked(c, rows, NOW)).toBe('yes');
    expect(await readJustAsked(clientOf({ f1: new Error('down') }), rows, NOW)).toBe('unknown');
  });

  test('is no when exactly eight were all read and none waits', async () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(`f${i}`, 1_000 + i));
    const c = clientOf(Object.fromEntries(rows.map(r => [r.id, { turnState: 'your-turn' }])));
    expect(await readJustAsked(c, rows, NOW)).toBe('no');
  });

  test('leaves out a helper whose lead is in the list and not stopped: that question goes to the lead, not the owner', async () => {
    const c = clientOf({ h: { turnState: 'needs-input' }, lead: { turnState: 'your-turn' } });
    const helper = { ...row('h', 1_000), parent: 'lead' };
    expect(await readJustAsked(c, [helper, row('lead', 500, 'working')], NOW)).toBe('no');
    expect(c.asked).toEqual([]);
    // The lead is idle too (parked on the owner): its own row says yes, the helper's is still the lead's business.
    const parked = clientOf({ h: { turnState: 'needs-input' }, lead: { turnState: 'needs-input' } });
    expect(await readJustAsked(parked, [helper, row('lead', 500)], NOW)).toBe('yes');
    expect(parked.asked).toEqual(['lead']);
  });

  test('counts a helper like any ferret when its lead is stopped or is not in the list', async () => {
    const helper = { ...row('h', 1_000), parent: 'lead' };
    const c = clientOf({ h: { turnState: 'needs-input' } });
    expect(await readJustAsked(c, [helper, row('lead', 500, 'stopped')], NOW)).toBe('yes');
    expect(await readJustAsked(clientOf({ h: { turnState: 'needs-input' } }), [helper], NOW)).toBe('yes');
  });

  test('costs no prompt read when every ferret has long been idle, however many', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`f${i}`, 3_600_000 + i));
    const c = clientOf();
    expect(await readJustAsked(c, rows, NOW)).toBe('no');
    expect(c.asked).toEqual([]);
    expect(recentIdle(rows, NOW)).toEqual([]);
  });

  test('counts a ferret whose idle time lies in the phone future as just idle, and skips a time that is no time', async () => {
    const c = clientOf({ ahead: { turnState: 'needs-input' }, bad: { turnState: 'needs-input' } });
    const rows = [row('ahead', -600_000), { id: 'bad', state: 'idle', stateAt: 'not a time' }];
    expect(await readJustAsked(c, rows, NOW)).toBe('yes');
    expect(c.asked).toEqual(['ahead']);
  });

  test('is not known when a prompt read fails or is unreadable, but a question found elsewhere still says yes', async () => {
    const down = clientOf({ a: new Error('down') });
    expect(await readJustAsked(down, [row('a', 1_000)], NOW)).toBe('unknown');
    const odd = clientOf({ a: 'text' });
    expect(await readJustAsked(odd, [row('a', 1_000)], NOW)).toBe('unknown');
    const mixed = clientOf({ a: new Error('down'), b: { turnState: 'needs-input' } });
    expect(await readJustAsked(mixed, [row('a', 1_000), row('b', 1_000)], NOW)).toBe('yes');
  });

  test('is no where the device may not read: nothing there is known to wait', async () => {
    for (const status of [401, 403, 404]) {
      expect(await readJustAsked(clientOf({ a: refusal(status) }), [row('a', 1_000)], NOW)).toBe('no');
    }
  });
});

/** The hook on a page, with the list, the client and the clock in the test's hand; `said` is everything it answered. */
const page = async (
  client: { readonly call: never } | undefined,
  rows: readonly JustAskedRow[] | undefined,
  now: () => number = () => NOW,
) => {
  const said: JustAsked[] = [];
  function Probe({ list }: { readonly list: readonly JustAskedRow[] | undefined }) {
    said.push(useFerretJustAsked(client, list, { now, pollMs: 20 }));
    return null;
  }
  const view = await mount(<Probe list={rows} />);
  return { said, view, Probe };
};

describe('the list: who each parked ferret waits for', () => {
  const lead = (id: string, ago: number, state = 'working'): JustAskedRow => row(id, ago, state);
  const helper = (id: string, ago: number): JustAskedRow => ({ ...row(id, ago), parent: 'lead' });

  test('says you for an ordinary ferret, lead for a helper whose lead can answer in its first five minutes, and you after', async () => {
    const c = clientOf({
      solo: { turnState: 'needs-input', turnStateAt: at(5_000) },
      fresh: { turnState: 'needs-input', turnStateAt: at(60_000) },
      held: { turnState: 'needs-input', turnStateAt: at(LEAD_HOLD_MS + 1_000) },
      quiet: { turnState: 'your-turn' },
    });
    const rows = [
      row('solo', 5_000),
      helper('fresh', 60_000),
      helper('held', LEAD_HOLD_MS + 1_000),
      row('quiet', 9_000),
      lead('lead', 500),
    ];
    expect([...(await readAsking(c, rows, NOW))].sort()).toEqual([
      ['fresh', 'lead'],
      ['held', 'you'],
      ['solo', 'you'],
    ]);
  });

  test('takes the idle stamp when the prompt carries no instant, and leaves out a ferret whose read failed or was refused', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' }, b: new Error('down'), c: refusal(403) });
    expect([
      ...(await readAsking(c, [helper('a', 1_000), row('b', 2_000), row('c', 3_000), lead('lead', 1)], NOW)),
    ]).toEqual([['a', 'lead']]);
  });

  test('keeps a helper for the lead hold beyond the page window, and reads nothing for the long idle', async () => {
    const c = clientOf({ h: { turnState: 'needs-input', turnStateAt: at(250_000) } });
    const rows = [helper('h', 250_000), row('old', JUST_ASKED_WITHIN_MS + LEAD_HOLD_MS), lead('lead', 1)];
    expect(recentIdle(rows, NOW, true).map(r => r.id)).toEqual(['h']);
    expect(recentIdle(rows, NOW).map(r => r.id)).toEqual([]);
    expect([...(await readAsking(c, rows, NOW))]).toEqual([['h', 'lead']]);
    expect(c.asked).toEqual(['h']);
  });

  test('the hook is empty without a client or a list or a recent ferret, and fills from one read', async () => {
    const seen: ReadonlyMap<string, string>[] = [];
    const c = clientOf({ a: { turnState: 'needs-input', turnStateAt: at(1_000) } });
    function Probe({ list, client }: { list: readonly JustAskedRow[] | undefined; client: typeof c | undefined }) {
      seen.push(useFerretsAsking(client, list, { now: () => NOW, pollMs: 20 }));
      return null;
    }
    const view = await mount(<Probe client={undefined} list={[row('a', 1_000)]} />);
    expect(seen.at(-1)?.size).toBe(0);
    await view.render(<Probe client={c} list={undefined} />);
    expect(seen.at(-1)?.size).toBe(0);
    await view.render(<Probe client={c} list={[row('old', JUST_ASKED_WITHIN_MS + 1_000)]} />);
    expect(seen.at(-1)?.size).toBe(0);
    expect(c.asked).toEqual([]);
    await view.render(<Probe client={c} list={[row('a', 1_000)]} />);
    await wait(5);
    expect([...(seen.at(-1) ?? [])]).toEqual([['a', 'you']]);
    await view.unmount();
  });
});

describe('the page hook', () => {
  test('says "not known" while the list is not read, and until the first read of a list comes back', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' } });
    const waiting = await page(c, undefined);
    expect(waiting.said).toEqual(['unknown']);
    await wait(30);
    expect(c.asked).toEqual([]);
    await waiting.view.unmount();
    const p = await page(c, [row('a', 1_000)]);
    expect(p.said[0]).toBe('unknown');
    await wait(5);
    expect(p.said.at(-1)).toBe('yes');
    await p.view.unmount();
  });

  test('a lead that stops makes its helper count at once: the answer is read again, not kept', async () => {
    const c = clientOf({ h: { turnState: 'needs-input' } });
    const helper = { ...row('h', 1_000), parent: 'lead' };
    const p = await page(c, [helper, row('lead', 500, 'working')]);
    await wait(5);
    expect(p.said.at(-1)).toBe('no');
    expect(c.asked).toEqual([]);
    await p.view.render(<p.Probe list={[helper, row('lead', 500, 'stopped')]} />);
    await wait(5);
    expect(p.said.at(-1)).toBe('yes');
    expect(c.asked).toEqual(['h']);
    await p.view.unmount();
  });

  test('says "no" at once, with no wait and no read, when no ferret has been idle for under 215 s', async () => {
    const c = clientOf();
    const p = await page(c, [row('a', 3_600_000), row('w', 1_000, 'working')]);
    expect(p.said[0]).toBe('no');
    expect(new Set(p.said)).toEqual(new Set(['no']));
    await wait(5);
    expect(c.asked).toEqual([]);
    await p.view.unmount();
  });

  test('asks again while open, so a line does not stay after the question was answered', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' } });
    const p = await page(c, [row('a', 1_000)]);
    await wait(5);
    expect(p.said.at(-1)).toBe('yes');
    c.prompts.a = { turnState: 'your-turn' };
    await wait(60);
    expect(p.said.at(-1)).toBe('no');
    await p.view.unmount();
  });

  test('a list built anew at every draw with the same ferrets is one read, then a settled answer', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' } });
    const p = await page(c, [row('a', 1_000)]);
    await wait(5);
    const reads = c.asked.length;
    for (let draw = 0; draw < 4; draw += 1)
      await p.view.render(<p.Probe list={[row('a', 1_000), row('w', 9, 'working')]} />);
    expect(c.asked).toHaveLength(reads);
    expect(p.said.slice(p.said.indexOf('yes'))).not.toContain('unknown');
    expect(p.said.at(-1)).toBe('yes');
    await p.view.unmount();
  });

  test('three refreshes of the list in a row never change the text while the next read is out', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' } });
    const p = await page(c, [row('a', 1_000)]);
    await wait(5);
    expect(p.said.at(-1)).toBe('yes');
    const seen = p.said.length;
    // Each refresh is another instant for the ferret: a new list by content, a new read, and the answer of the last one stands meanwhile.
    for (const ago of [900, 800, 700]) await p.view.render(<p.Probe list={[row('a', ago)]} />);
    expect(p.said.slice(seen)).not.toContain('unknown');
    expect(p.said.slice(seen)).not.toContain('no');
    await wait(5);
    expect(p.said.at(-1)).toBe('yes');
    await p.view.unmount();
  });

  test('keeps the last answer for 15 s only: a read that stays out lets it go to "not known"', async () => {
    let nowMs = NOW;
    const hanging = { call: (async () => await new Promise(() => undefined)) as never };
    const c = clientOf({ a: { turnState: 'needs-input' } });
    const first = await page(c, [row('a', 1_000)], () => nowMs);
    await wait(5);
    expect(first.said.at(-1)).toBe('yes');
    await first.view.render(<first.Probe list={[row('a', 900)]} />);
    nowMs += JUST_ASKED_KEEP_MS + 1;
    await first.view.render(<first.Probe list={[row('a', 900)]} />);
    expect(first.said.at(-1)).toBe('unknown');
    await first.view.unmount();
    const never = await page(hanging, [row('a', 1_000)], () => nowMs);
    await wait(30);
    expect(never.said.at(-1)).toBe('unknown');
    await never.view.unmount();
  });

  test('a failed read is "not known" at once, not a kept "no"', async () => {
    const c = clientOf({ a: { turnState: 'your-turn' } });
    const p = await page(c, [row('a', 1_000)]);
    await wait(5);
    expect(p.said.at(-1)).toBe('no');
    c.prompts.a = new Error('down');
    await wait(25);
    expect(p.said.at(-1)).toBe('unknown');
    await p.view.unmount();
  });

  test('an older read that comes back late does not replace the answer of a later one', async () => {
    const replies: ((value: unknown) => void)[] = [];
    const racing = {
      call: (async () => await new Promise(resolve => replies.push(resolve))) as never,
    };
    const p = await page(racing, [row('a', 1_000)]);
    await wait(25);
    expect(replies).toHaveLength(2);
    const [older, newer] = replies;
    await interact(async () => {
      newer?.({ turnState: 'your-turn' });
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    });
    expect(p.said.at(-1)).toBe('no');
    await interact(async () => {
      older?.({ turnState: 'needs-input' });
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    });
    expect(p.said.at(-1)).toBe('no');
    await p.view.unmount();
  });

  test('asks nothing while the page is hidden, and asks at once when it is shown again', async () => {
    const c = clientOf({ a: { turnState: 'your-turn' } });
    const visible = (value: 'hidden' | 'visible') =>
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    const p = await page(c, [row('a', 1_000)]);
    await wait(5);
    visible('hidden');
    const before = c.asked.length;
    await wait(70);
    expect(c.asked).toHaveLength(before);
    await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(c.asked).toHaveLength(before);
    visible('visible');
    await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(c.asked).toHaveLength(before + 1);
    await p.view.unmount();
  });

  test('stops asking once the page is gone, and says no without a client', async () => {
    const without = await page(undefined, [row('a', 1_000)]);
    expect(without.said.at(-1)).toBe('no');
    await without.view.unmount();
    const c = clientOf({ a: { turnState: 'your-turn' } });
    const p = await page(c, [row('a', 1_000)]);
    await wait(5);
    await p.view.unmount();
    const seen = c.asked.length;
    await wait(60);
    expect(c.asked).toHaveLength(seen);
  });

  test('uses the real clock and a five-second rhythm when none is given', async () => {
    const c = clientOf({ a: { turnState: 'your-turn' } });
    const stateAt = new Date().toISOString();
    function Probe() {
      // A new array at every draw (Device Sync does the same), with the same ferret: one read, however often it draws.
      useFerretJustAsked(c, [{ id: 'a', state: 'idle', stateAt }]);
      return null;
    }
    const view = await mount(<Probe />);
    await wait(5);
    expect(c.asked).toEqual(['a']);
    expect(JUST_ASKED_POLL_MS).toBe(5_000);
    await view.unmount();
  });
});
