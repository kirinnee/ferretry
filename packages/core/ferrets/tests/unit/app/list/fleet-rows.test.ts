/**
 * `fleet:rows` as the list reads it: proved before drawn, a bad row skipped and never the list, and the one question the
 * window cannot answer by itself (does it hold every running ferret?).
 */
import { describe, expect, test } from 'bun:test';
import { holdsEveryLive, readFleet } from '../../../../app/features/list/fleet-rows.ts';

const row = (over: Readonly<Record<string, unknown>> = {}) => ({
  name: 'amber-fox',
  state: 'working',
  stateAt: '2026-12-20T10:00:00.000Z',
  folder: '/work/alpha',
  ...over,
});

describe('readFleet', () => {
  test('reads each row under its key, in the document order, and adds the id the key carries', () => {
    const read = readFleet({ b: row({ title: 'Second' }), a: row() });
    expect(read?.skipped).toBe(0);
    expect(read?.ferrets.map(ferret => String(ferret.id))).toEqual(['b', 'a']);
    expect(read?.ferrets[0]).toMatchObject({ id: 'b', title: 'Second', folder: '/work/alpha', state: 'working' });
  });

  test('a field left out as the usual one stays out: no mode and no birth are not invented', () => {
    const [ferret] = readFleet({ a: row() })?.ferrets ?? [];
    expect(ferret).not.toHaveProperty('mode');
    expect(ferret).not.toHaveProperty('birth');
    expect(ferret).not.toHaveProperty('waiting');
  });

  test('carries who it waits for and the pin, the login and the finish when the row names them', () => {
    const [ferret] =
      readFleet({
        a: row({
          state: 'idle',
          waiting: { peerName: 'river', condition: 'review' },
          pinnedAt: '2026-12-19T09:00:00.000Z',
          login: 'claude-main',
          runtime: 'claude-main',
          birth: 'person',
          mode: 'interactive',
          titleSource: 'owner',
          parent: 'p1',
        }),
      })?.ferrets ?? [];
    expect(ferret).toMatchObject({
      waiting: { peerName: 'river', condition: 'review' },
      pinnedAt: '2026-12-19T09:00:00.000Z',
      login: 'claude-main',
      birth: 'person',
      mode: 'interactive',
      parent: 'p1',
    });
  });

  test('a row that does not parse is skipped and counted, and the others are still drawn', () => {
    const read = readFleet({
      good: row(),
      noFolder: { ...row(), folder: undefined },
      badState: row({ state: 'sleeping' }),
      notARow: 'x',
      'bad id!': row(),
    });
    expect(read?.ferrets.map(ferret => String(ferret.id))).toEqual(['good']);
    expect(read?.skipped).toBe(4);
  });

  test('a wait with a condition longer than a label can use is refused, not cut', () => {
    expect(readFleet({ a: row({ waiting: { condition: 'x'.repeat(81) } }), b: row() })?.skipped).toBe(1);
  });

  test('a document that is not an object of rows is nothing, never an empty list', () => {
    for (const document of [undefined, null, [], 'rows', 3]) expect(readFleet(document)).toBeUndefined();
    expect(readFleet({})).toEqual({ ferrets: [], skipped: 0 });
  });
});

describe('holdsEveryLive', () => {
  const ferrets = (...states: string[]) =>
    states
      .map((state, at) => readFleet({ [`f${at}`]: row({ state }) })?.ferrets[0])
      .filter(ferret => ferret !== undefined);

  test('a whole document holds every running ferret', () => {
    expect(holdsEveryLive(ferrets('working', 'idle'), false)).toBe(true);
  });

  test('a cut document that still holds a stopped ferret had room for every running one (they are ranked first)', () => {
    expect(holdsEveryLive(ferrets('working', 'stopped'), true)).toBe(true);
  });

  test('a cut document of running ferrets only may have left one out', () => {
    expect(holdsEveryLive(ferrets('working', 'starting', 'idle'), true)).toBe(false);
    expect(holdsEveryLive([], true)).toBe(false);
  });
});

describe('a document whose rows are all unreadable', () => {
  test('is not an empty fleet: it is a document this page cannot read; one good row among bad ones still draws', () => {
    expect(readFleet({})).toEqual({ ferrets: [], skipped: 0 });
    expect(readFleet({ nope: { name: 'x' }, also: 3 })).toBeUndefined();
    const good = readFleet({ a: row(), b: 3 });
    expect(good?.ferrets).toHaveLength(1);
    expect(good?.skipped).toBe(1);
  });
});
