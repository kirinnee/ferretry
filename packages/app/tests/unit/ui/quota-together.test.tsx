import { describe, expect, test } from 'bun:test';
import {
  QuotaTogether,
  standsOn,
  type TogetherKindView,
  type TogetherRefreshView,
} from '../../../src/ui/quota-together.tsx';
import { interact, mount } from '../../support/dom.ts';

/** Invented kinds and names only. */
const refresh = (at: number, names: readonly string[], points: number): TogetherRefreshView => ({
  at,
  whenShort: `Day ${String(at)} 2:18 AM`,
  names,
  points,
  words: `Day ${String(at)} · Claude · ${names.join(' + ')} · gives back ${String(points)}%`,
});
const rows = [1, 2, 3, 4, 5].map(at => refresh(at, [`l${String(at)}`], at * 5));
const claude = (extra: Partial<TogetherKindView> = {}): TogetherKindView => ({
  id: 'claude',
  label: 'Claude',
  percent: 48,
  counted: 4,
  of: 6,
  leftOut: [
    { id: 'a', name: 'ada', words: 'signed out' },
    { id: 'b', name: 'bea', words: 'refilled Sunday 10:00 AM, not read since' },
  ],
  next: rows[0],
  refreshes: rows,
  ...extra,
});
const codex = (): TogetherKindView => ({
  id: 'chatgpt',
  label: 'ChatGPT (Codex)',
  percent: 54,
  counted: 3,
  of: 3,
  leftOut: [],
  next: refresh(9, ['quill'], 16),
  refreshes: [refresh(9, ['quill'], 16), refresh(10, ['reed'], 7), refresh(11, ['terminal'], 23)],
});

describe('what is left, all logins together', () => {
  test('the kind and what it stands on at the left, its number at the right, then the next refresh', async () => {
    const view = await mount(
      <QuotaTogether kinds={[claude()]} note="Every login counts the same. Plan sizes are not known." />,
    );
    const text = view.container.textContent ?? '';
    expect(view.container.querySelector('.fy-together__num')?.textContent).toBe('48%');
    expect(view.container.querySelector('.fy-together__id')?.textContent).toBe('Claude4 of 6 logins counted');
    expect(text.indexOf('48%')).toBeLessThan(text.indexOf('Day 1'));
    expect(text).toContain('Every login counts the same. Plan sizes are not known.');
    await view.unmount();
  });

  test('a refresh is one row in three columns, the first is the next one, and "Gives back" is said once', async () => {
    const view = await mount(<QuotaTogether kinds={[claude()]} note="n" />);
    const first = view.container.querySelector('.fy-together__row');
    expect(first?.getAttribute('data-next')).toBe('');
    expect([...(first?.children ?? [])].map(c => c.textContent)).toEqual(['Day 1 2:18 AM', 'l1', '+5%']);
    expect(view.container.querySelector('.fy-together__colhead')?.textContent).toBe('Next weekly refreshGives back');
    expect(view.container.textContent).not.toContain('gives back');
    // A screen reader hears the whole row, in full words.
    expect(first?.getAttribute('aria-label')).toBe('Day 1 · Claude · l1 · gives back 5%');
    expect(view.container.querySelectorAll('[data-next]')).toHaveLength(1);
    await view.unmount();
  });

  test("the first page shows each kind's next refresh and ONE button for the block; Insights shows all", async () => {
    const card = await mount(<QuotaTogether kinds={[claude(), codex()]} note="n" onlyNext />);
    expect(card.container.querySelectorAll('.fy-together__row')).toHaveLength(2);
    const buttons = [...card.container.querySelectorAll('button')];
    expect(buttons.map(b => b.textContent)).toEqual(['Show all 8 refreshes']);
    await interact(() => buttons[0]?.click());
    expect(card.container.querySelectorAll('.fy-together__row')).toHaveLength(8);
    expect(card.container.querySelector('button')).toBeNull();
    await card.unmount();
    const insights = await mount(<QuotaTogether kinds={[claude(), codex()]} note="n" />);
    expect(insights.container.querySelectorAll('.fy-together__row')).toHaveLength(8);
    expect(insights.container.querySelector('button')).toBeNull();
    await insights.unmount();
  });

  test('no button when every kind has only its next refresh', async () => {
    const lone = claude({ refreshes: [rows[0] as TogetherRefreshView] });
    const view = await mount(<QuotaTogether kinds={[lone]} note="n" onlyNext />);
    expect(view.container.querySelector('button')).toBeNull();
    await view.unmount();
  });

  test('what does not count is named with its reason, never drawn as 0', async () => {
    const view = await mount(<QuotaTogether kinds={[claude()]} note="n" />);
    const out = [...view.container.querySelectorAll('.fy-together__out > li')].map(li => li.textContent);
    expect(out).toEqual(['adasigned out', 'bearefilled Sunday 10:00 AM, not read since']);
    expect(view.container.textContent).not.toContain('0% left');
    await view.unmount();
  });

  test('no login of a kind counts: no number, only the names and the reason', async () => {
    const none = claude({ percent: undefined, counted: 0, next: undefined, refreshes: [] });
    const view = await mount(<QuotaTogether kinds={[none]} note="n" />);
    expect(view.container.querySelector('.fy-together__num')).toBeNull();
    expect(view.container.textContent).toContain('No login of this kind counts right now.');
    expect(view.container.textContent).toContain('signed out');
    await view.unmount();
  });

  test('nothing measured yet: the name and one calm line, no count, no list for one login, no note', async () => {
    const unknown = claude({
      percent: undefined,
      counted: 0,
      of: 1,
      nothing: 'not-known',
      leftOut: [{ id: 'a', name: 'main', words: 'not known yet' }],
      next: undefined,
      refreshes: [],
    });
    const view = await mount(<QuotaTogether kinds={[unknown]} note="" />);
    const text = view.container.textContent ?? '';
    expect(text).toContain('Not known yet. Check now in Logins reads it.');
    expect(view.container.querySelector('.fy-together__stands')).toBeNull();
    expect(view.container.querySelector('.fy-together__out')).toBeNull();
    expect(view.container.querySelector('.fy-together__note')).toBeNull();
    for (const loud of ['0 of', 'No login of this kind', '%']) expect(text).not.toContain(loud);
    await view.unmount();
  });

  test("two logins not known yet are listed under the one line; another reason keeps today's line", async () => {
    const two = claude({
      percent: undefined,
      counted: 0,
      of: 2,
      nothing: 'not-known',
      leftOut: [
        { id: 'a', name: 'main', words: 'not known yet' },
        { id: 'b', name: 'desk', words: 'not known yet' },
      ],
      next: undefined,
      refreshes: [],
    });
    const view = await mount(<QuotaTogether kinds={[two]} note="" />);
    expect(view.container.querySelectorAll('.fy-together__out > li')).toHaveLength(2);
    await view.unmount();
    const other = claude({ percent: undefined, counted: 0, of: 2, nothing: 'other', next: undefined, refreshes: [] });
    const again = await mount(<QuotaTogether kinds={[other]} note="" />);
    expect(again.container.textContent).toContain('No login of this kind counts right now.');
    expect(again.container.textContent).not.toContain('0 of');
    await again.unmount();
  });

  test('one login says "1 login"; nothing left out says only how many', () => {
    expect([standsOn(1, 1), standsOn(6, 6), standsOn(4, 6)]).toEqual(['1 login', '6 logins', '4 of 6 logins counted']);
  });

  test('the number carries its tone and says itself to a screen reader', async () => {
    const view = await mount(<QuotaTogether kinds={[claude({ percent: 8 })]} note="n" />);
    expect(view.container.querySelector('.fy-together__big')?.getAttribute('data-tone')).toBe('err');
    expect(view.container.querySelector('section')?.getAttribute('aria-label')).toBe('Claude 8% left');
    await view.unmount();
  });

  test('a computer is named above its block; with no kind nothing is drawn', async () => {
    const view = await mount(<QuotaTogether computer="Studio box" kinds={[claude()]} note="n" />);
    expect(view.container.querySelector('.fy-together__computer')?.textContent).toBe('Studio box');
    await view.unmount();
    const empty = await mount(<QuotaTogether kinds={[]} note="n" />);
    expect(empty.container.innerHTML).toBe('');
    await empty.unmount();
  });

  test('a kind whose refreshes all give nothing draws no row on the first page', async () => {
    const zero = claude({ next: undefined, refreshes: [refresh(1, ['full'], 0)] });
    const card = await mount(<QuotaTogether kinds={[zero]} note="n" onlyNext />);
    expect(card.container.querySelector('.fy-together__row')).toBeNull();
    await card.unmount();
    const all = await mount(<QuotaTogether kinds={[zero]} note="n" />);
    expect(all.container.querySelectorAll('.fy-together__row')).toHaveLength(1);
    await all.unmount();
  });
});
