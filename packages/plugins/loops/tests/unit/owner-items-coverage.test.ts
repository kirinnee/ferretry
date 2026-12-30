import { describe, expect, test } from 'bun:test';
import { watchAskKey } from '../../contract/index.ts';
import { itemsRig, watchFacts } from '../support/items-rig.ts';
// The raiser these tests belong to: ../../daemon/lib/items/owner-items.ts

const DIGEST = 'a'.repeat(64);
const OTHER = 'c'.repeat(64);

type Apply = (a: unknown) => Promise<{ refused: string }>;

describe('the owner items: a pass asked for while one is running', () => {
  test('the caller asking during a pass joins it, and what changed after the pass looked is picked up by one more pass before either returns', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts());
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const real = r.port.raise.bind(r.port);
    let blocked = false;
    (r.port as unknown as { raise: unknown }).raise = async (input: never, meta: never) => {
      if (!blocked) {
        blocked = true;
        await gate;
      }
      return await real(input, meta);
    };
    const first = r.items.reconcile();
    // the first pass has read its facts and is raising F12: a second watch starts to wait after that
    while (!blocked) await Bun.sleep(1);
    r.world.watches.set('F13', watchFacts({ task: 'F13', digest: OTHER }));
    const second = r.items.reconcile();
    expect(second).toBe(first);
    release();
    await Promise.all([first, second]);
    expect(r.raised.map(each => each.key).sort()).toEqual(
      [watchAskKey('F12', DIGEST), watchAskKey('F13', OTHER)].sort(),
    );
    expect(r.warnings).toEqual([]);
  });
});

describe('the owner items: words typed on an item whose watch is gone', () => {
  test('tell nobody, and the refusal quotes them back', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts());
    await r.items.reconcile();
    r.world.watches.clear();
    const apply = r.state.source?.apply as unknown as Apply;
    const refused = await apply({
      answerId: 'an_00000000000000000000000a',
      raiseKey: watchAskKey('F12', DIGEST),
      answer: { effect: 'approve', text: 'hello?' },
    });
    expect(r.told).toHaveLength(0);
    expect(refused.refused).toContain('hello?');
  });
});

describe('the owner items: more open items than one page', () => {
  test('every page is read, so an old item on the second page is closed too', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts());
    r.world.watches.set('F13', watchFacts({ task: 'F13', digest: OTHER }));
    await r.items.reconcile();
    expect(r.itemsList().map(each => each.state)).toEqual(['open', 'open']);
    r.world.watches.clear();
    const all = r.port.find.bind(r.port);
    const pages: (string | undefined)[] = [];
    (r.port as unknown as { find: unknown }).find = async (query: { cursor?: string }) => {
      pages.push(query.cursor);
      const everything = await all(query as never);
      const mine = everything.rows;
      return query.cursor === undefined
        ? { ...everything, rows: mine.slice(0, 1), next: 'page-2' }
        : { ...everything, rows: mine.slice(1), next: null };
    };
    await r.items.reconcile();
    expect(pages).toContain('page-2');
    expect(r.itemsList().map(each => each.state)).toEqual(['answered', 'answered']);
    expect(watchAskKey('F12', DIGEST)).toContain('F12');
  });
});
