import { describe, expect, test } from 'bun:test';
import { QuotaTogether, standsOn, type TogetherKindView } from '../../../src/ui/quota-together.tsx';
import { interact, mount } from '../../support/dom.ts';

/** Invented kinds and names only. */
const claude = (extra: Partial<TogetherKindView> = {}): TogetherKindView => ({
  id: 'claude',
  label: 'Claude',
  percent: 48,
  counted: 4,
  of: 6,
  leftOut: [
    { id: 'a', name: 'Claude · ada', words: 'signed out' },
    { id: 'b', name: 'Claude · bea', words: 'refilled Sunday 10:00 AM, not read since' },
  ],
  next: { at: 1, words: 'Sunday 10:00 AM · Claude · work · gives back 17%' },
  refreshes: [1, 2, 3, 4, 5, 6, 7].map(at => ({
    at,
    words: `Day ${String(at)} · Claude · l${String(at)} · +${String(at)}`,
  })),
  ...extra,
});

describe('what is left, all logins together', () => {
  test('the number first, what it stands on, then the next refresh', async () => {
    const view = await mount(
      <QuotaTogether kinds={[claude()]} note="Every login counts the same. Plan sizes are not known." />,
    );
    const text = view.container.textContent ?? '';
    expect(view.container.querySelector('.fy-together__num')?.textContent).toBe('48%');
    expect(text.indexOf('48%')).toBeLessThan(text.indexOf('Next'));
    expect(text).toContain('4 of 6 logins');
    expect(view.container.querySelector('.fy-together__next')?.textContent).toBe(
      'Next Sunday 10:00 AM · Claude · work · gives back 17%',
    );
    expect(text).toContain('Every login counts the same. Plan sizes are not known.');
    await view.unmount();
  });

  test('the first page shows the next three, then "Show all 7"; Insights shows all', async () => {
    const card = await mount(<QuotaTogether comingLimit={3} kinds={[claude()]} note="n" />);
    expect(card.container.querySelectorAll('.fy-together__coming > li')).toHaveLength(3);
    const more = [...card.container.querySelectorAll('button')].find(b => b.textContent === 'Show all 7');
    expect(more).toBeDefined();
    await interact(() => more?.click());
    expect(card.container.querySelectorAll('.fy-together__coming > li')).toHaveLength(7);
    expect(card.container.querySelector('button')).toBeNull();
    await card.unmount();
    const insights = await mount(<QuotaTogether kinds={[claude()]} note="n" />);
    expect(insights.container.querySelectorAll('.fy-together__coming > li')).toHaveLength(7);
    expect(insights.container.querySelector('button')).toBeNull();
    await insights.unmount();
  });

  test('what does not count is named with its reason, never drawn as 0', async () => {
    const view = await mount(<QuotaTogether kinds={[claude()]} note="n" />);
    const out = [...view.container.querySelectorAll('.fy-together__out > li')].map(li => li.textContent);
    expect(out).toEqual(['Claude · adasigned out', 'Claude · bearefilled Sunday 10:00 AM, not read since']);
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

  test('one login says "1 login"; nothing left out says only how many', () => {
    expect([standsOn(1, 1), standsOn(6, 6), standsOn(4, 6)]).toEqual(['1 login', '6 logins', '4 of 6 logins']);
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

  test('a refresh that gives nothing alone is not repeated as a list', async () => {
    const only = claude({ next: undefined, refreshes: [{ at: 1, words: 'Sunday 10:00 AM · Claude · work · +0' }] });
    const view = await mount(<QuotaTogether kinds={[only]} note="n" />);
    expect(view.container.querySelector('.fy-together__next')).toBeNull();
    expect(view.container.querySelectorAll('.fy-together__coming > li')).toHaveLength(1);
    await view.unmount();
    const same = { at: 1, words: 'x' };
    const lone = claude({ next: same, refreshes: [same] });
    const second = await mount(<QuotaTogether kinds={[lone]} note="n" />);
    expect(second.container.querySelector('.fy-together__coming')).toBeNull();
    await second.unmount();
  });
});
