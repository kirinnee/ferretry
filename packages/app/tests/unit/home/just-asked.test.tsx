import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  JUST_ASKED_POLL_MS,
  JUST_ASKED_WITHIN_MS,
  type JustAsked,
  type JustAskedRow,
  readJustAsked,
  useFerretJustAsked,
} from '../../../src/home/just-asked.ts';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { interact, mount } from '../../support/dom.ts';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');
const at = (agoMs: number): string => new Date(NOW - agoMs).toISOString();
const row = (id: string, ago: number, state = 'idle'): JustAskedRow => ({ id, state, stateAt: at(ago) });
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  clock.restore();
  // A test that hid the page puts nothing back by itself: the property goes, and the document's own answer stands again.
  Reflect.deleteProperty(document, 'visibilityState');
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
  test('is yes when a ferret idle for under 100 s is stopped on a question', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' } });
    expect(await readJustAsked(c, [row('a', 5_000)], NOW)).toBe('yes');
  });

  test('is no when the recent ferrets wait for nothing, and no prompt is read for the rest', async () => {
    const c = clientOf({ a: { turnState: 'your-turn' }, old: { turnState: 'needs-input' } });
    const rows = [row('a', 5_000), row('old', JUST_ASKED_WITHIN_MS), row('busy', 1_000, 'working')];
    expect(await readJustAsked(c, rows, NOW)).toBe('no');
    expect(c.asked).toEqual(['a']);
  });

  test('is no with nothing listed, and is never read past the first eight recent ferrets', async () => {
    expect(await readJustAsked(clientOf(), [], NOW)).toBe('no');
    const rows = Array.from({ length: 12 }, (_, i) => row(`f${i}`, 1_000));
    const c = clientOf(Object.fromEntries(rows.map(r => [r.id, { turnState: 'your-turn' }])));
    await readJustAsked(c, rows, NOW);
    expect(c.asked).toHaveLength(8);
  });

  test('costs no prompt read when every ferret has long been idle, however many', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`f${i}`, 3_600_000 + i));
    const c = clientOf();
    expect(await readJustAsked(c, rows, NOW)).toBe('no');
    expect(c.asked).toEqual([]);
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
const page = async (client: ReturnType<typeof clientOf> | undefined, rows: readonly JustAskedRow[] | undefined) => {
  const said: JustAsked[] = [];
  function Probe({ list }: { readonly list: readonly JustAskedRow[] | undefined }) {
    said.push(useFerretJustAsked(client, list, { now: () => NOW, pollMs: 20 }));
    return null;
  }
  const view = await mount(<Probe list={rows} />);
  return { said, view, Probe };
};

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

  test('a new list is not answered by the old one: not known until it is read', async () => {
    const c = clientOf({ a: { turnState: 'needs-input' }, b: { turnState: 'your-turn' } });
    const first = [row('a', 1_000)];
    const p = await page(c, first);
    await wait(5);
    expect(p.said.at(-1)).toBe('yes');
    const seen = p.said.length;
    await p.view.render(<p.Probe list={[row('b', 1_000)]} />);
    expect(p.said[seen]).toBe('unknown');
    await wait(5);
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
    function Probe() {
      useFerretJustAsked(c, [{ id: 'a', state: 'idle', stateAt: new Date().toISOString() }]);
      return null;
    }
    const view = await mount(<Probe />);
    await wait(5);
    expect(c.asked).toEqual(['a']);
    expect(JUST_ASKED_POLL_MS).toBe(5_000);
    await view.unmount();
  });
});
