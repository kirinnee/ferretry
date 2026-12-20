import { describe, expect, test } from 'bun:test';
import { scrolled } from './scroll-walk.ts';
import { settle } from './support.ts';

const expected = (count: number, from = 1): string[] => Array.from({ length: count }, (_, i) => `r${from + i}`);

describe('scrolling back through a log of 2,000 rows', () => {
  test('pages back to the first row: 0 double and 0 lost, with rows arriving between the pages', async () => {
    const { walk, arrived } = await scrolled(2_000, { arriving: 30 });
    const found = await walk();
    expect(found.ended).toBe('start');
    // Rows that arrive land above the cursor of the pages already read: the walk reads r1 to the newest row it saw on its first page,
    // each once and in order, and the ones that came later are the next walk's.
    expect(found.ids.length).toBeGreaterThanOrEqual(2_000);
    expect(found.ids).toEqual(expected(found.ids.length));
    expect(arrived()).toBe(30);
  });

  test('an ended ferret (its host tail detached, never attached here) is read the same way', async () => {
    const { walk } = await scrolled(300);
    expect((await walk()).ids).toEqual(expected(300));
  });

  test('a page the host never answers is a sentence after the deadline, and a link that is down is one at once', async () => {
    const { rig, mirror, conn } = await scrolled(10);
    const real = rig.host.handlers['tails.page'];
    rig.host.handlers['tails.page'] = () => new Promise(() => undefined);
    const waiting = mirror.page('oak', undefined, 5);
    for (let turn = 0; turn < 4; turn += 1) await settle();
    await rig.time.advance(5_001);
    expect(await waiting).toMatchObject({ ok: false, why: 'host-busy', sentence: expect.stringContaining('busy') });
    if (real !== undefined) rig.host.handlers['tails.page'] = real;
    mirror.unlink();
    expect(await mirror.page('oak', undefined, 5)).toMatchObject({ ok: false, why: 'host-down' });
    expect(conn.peer).toBeDefined();
  });
});
