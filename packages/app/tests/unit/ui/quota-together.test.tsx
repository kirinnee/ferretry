import { describe, expect, test } from 'bun:test';
import {
  QuotaTogether,
  standsOn,
  TogetherSaid,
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
  words: `Day ${String(at)} · Claude · ${names.join(' + ')} · room back ${String(points)}%`,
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

  test('a refresh is one row in three columns, the first is the next one, and each row says "Room back" itself', async () => {
    const view = await mount(<QuotaTogether kinds={[claude()]} note="n" />);
    const first = view.container.querySelector('.fy-together__row');
    expect(first?.getAttribute('data-next')).toBe('');
    expect([...(first?.children ?? [])].map(c => c.textContent)).toEqual(['Day 1 2:18 AM', 'l1', 'Room back: +5%']);
    expect(view.container.querySelector('.fy-together__colhead')?.textContent).toBe('Next weekly refresh');
    expect(view.container.textContent).not.toContain('room back');
    // A screen reader hears the whole row, in full words.
    expect(first?.getAttribute('aria-label')).toBe('Day 1 · Claude · l1 · room back 5%');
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

  test('no login of a kind counts and none is not known yet: no number, no line of "no login counts", the rows say why', async () => {
    const none = claude({
      percent: undefined,
      counted: 0,
      nothing: 'other',
      leftOut: [
        { id: 'a', name: 'ada', words: 'switched off', reason: 'switched-off' },
        { id: 'b', name: 'bea', words: 'signed out', reason: 'signed-out', needs: 'sign-in' },
      ],
      next: undefined,
      refreshes: [],
    });
    const view = await mount(<QuotaTogether kinds={[none]} note="n" />);
    expect(view.container.querySelector('.fy-together__num')).toBeNull();
    const text = view.container.textContent ?? '';
    expect(text).not.toContain('No login of this kind');
    expect(text).not.toContain('Not known yet');
    expect(view.container.querySelector('section')?.getAttribute('aria-label')).toBe('Claude');
    expect(text).toContain('bea: signed out');
    expect(text).toContain('adaswitched off');
    await view.unmount();
  });

  test('nothing measured yet: the name and one calm line, no count, no list for one login, no note', async () => {
    const unknown = claude({
      percent: undefined,
      counted: 0,
      of: 1,
      nothing: 'not-known',
      // A login a check could read: the line says where it is read, as no button is offered here.
      checkIds: ['a'],
      leftOut: [{ id: 'a', name: 'main', words: 'not known yet', reason: 'not-measured' }],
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
    expect(again.container.textContent).not.toContain('No login of this kind');
    expect(again.container.textContent).not.toContain('0 of');
    // Never neither a line nor a row: the two logins left out are both drawn.
    expect(again.container.textContent).toContain('ada');
    expect(again.container.textContent).toContain('bea');
    await again.unmount();
  });

  describe('a signed-out login', () => {
    const signed = (count: number, needs: 'sign-in' | 'key' = 'sign-in'): TogetherKindView =>
      claude({
        percent: undefined,
        counted: 0,
        of: count + 1,
        nothing: 'not-known',
        checkIds: ['m'],
        leftOut: [
          { id: 'm', name: 'ember', words: 'not known yet', reason: 'not-measured' },
          ...Array.from({ length: count }, (_, at) => ({
            id: `s${String(at)}`,
            name: ['atlas', 'birch', 'cedar', 'dune', 'elm'][at] ?? 'x',
            words: needs === 'key' ? 'needs a key' : 'signed out',
            reason: 'signed-out',
            needs,
          })),
        ],
        next: undefined,
        refreshes: [],
      });

    test('is on its own line, name first, with "Not known yet" and the button beside the one not known', async () => {
      const view = await mount(<QuotaTogether check={{ onCheck: () => undefined }} kinds={[signed(1)]} note="" />);
      const lines = [...view.container.querySelectorAll('.fy-together__signed > li')].map(li => li.textContent);
      expect(lines).toEqual(['atlas: signed out']);
      const text = view.container.textContent ?? '';
      expect(text).toContain('Not known yet.');
      expect(view.container.querySelector('[data-check-kind]')).not.toBeNull();
      // ember is the one the "Not known yet" line is, so it has no row of its own.
      expect(view.container.querySelector('.fy-together__out')).toBeNull();
      // Home draws no link: its own button stands in "Needs you".
      expect(view.container.querySelector('.fy-together__signed a')).toBeNull();
      await view.unmount();
    });

    test('carries "Sign in" to THAT login where the address can name it, "Add key" for a key', async () => {
      const to = (id: string) => `/d/box/settings/logins/logins#machines/box/sign-ins/${id}`;
      const view = await mount(<QuotaTogether kinds={[signed(1)]} note="" signInTo={to} />);
      const link = view.container.querySelector('.fy-together__signed a');
      expect(link?.textContent).toBe('Sign in');
      expect(link?.getAttribute('href')).toBe('/d/box/settings/logins/logins#machines/box/sign-ins/s0');
      await view.unmount();
      const keys = await mount(<QuotaTogether kinds={[signed(1, 'key')]} note="" signInTo={to} />);
      expect(keys.container.querySelector('.fy-together__signed a')?.textContent).toBe('Add key');
      await keys.unmount();
    });

    test('several: the first two as lines, then "and 3 more signed out"', async () => {
      const view = await mount(<QuotaTogether kinds={[signed(5)]} note="" />);
      const lines = [...view.container.querySelectorAll('.fy-together__signed > li')].map(li => li.textContent);
      expect(lines).toEqual(['atlas: signed out', 'birch: signed out', 'and 3 more signed out']);
      await view.unmount();
    });
  });

  test('a week that refilled and was not read since: "Not known yet.", the button and the row with its own reason', async () => {
    const refilled = claude({
      percent: undefined,
      counted: 0,
      of: 1,
      nothing: 'not-known',
      checkIds: ['a'],
      leftOut: [
        { id: 'a', name: 'ada', words: 'refilled Sunday 10:00 AM, not read since', reason: 'refilled-not-read' },
      ],
      next: undefined,
      refreshes: [],
    });
    const pressed: string[] = [];
    const view = await mount(<QuotaTogether check={{ onCheck: id => pressed.push(id) }} kinds={[refilled]} note="" />);
    expect(view.container.textContent).toContain('Not known yet.');
    await interact(() => view.container.querySelector<HTMLButtonElement>('[data-check-kind]')?.click());
    expect(pressed).toEqual(['claude']);
    expect([...view.container.querySelectorAll('.fy-together__out > li')].map(li => li.textContent)).toEqual([
      'adarefilled Sunday 10:00 AM, not read since',
    ]);
    await view.unmount();
    // Nothing a press could bring (switched off): no button, the row says why.
    const off = claude({
      percent: undefined,
      counted: 0,
      of: 1,
      nothing: 'other',
      checkIds: [],
      leftOut: [{ id: 'a', name: 'ada', words: 'switched off', reason: 'switched-off' }],
      next: undefined,
      refreshes: [],
    });
    const none = await mount(<QuotaTogether check={{ onCheck: () => undefined }} kinds={[off]} note="" />);
    expect(none.container.querySelector('[data-check-kind]')).toBeNull();
    expect(none.container.textContent).toContain('switched off');
    await none.unmount();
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

describe('Check now, and the words of the NOON round', () => {
  const none = (extra: Partial<TogetherKindView> = {}): TogetherKindView =>
    claude({
      percent: undefined,
      counted: 0,
      of: 2,
      nothing: 'not-known',
      checkIds: ['ada', 'bea'],
      next: undefined,
      refreshes: [],
      leftOut: [],
      ...extra,
    });
  const pressed = (view: { container: HTMLElement }) =>
    interact(() => view.container.querySelector<HTMLButtonElement>('.fy-together__check')?.click());

  test('says "left this week" beside the number', async () => {
    const view = await mount(<QuotaTogether kinds={[claude()]} note="n" />);
    expect(view.container.querySelector('.fy-together__big')?.textContent).toBe('48%left this week');
    await view.unmount();
  });

  test('a kind with no number says "Not known yet." with a button under it, and a press asks for that kind', async () => {
    const asked: string[] = [];
    const view = await mount(<QuotaTogether check={{ onCheck: kind => asked.push(kind) }} kinds={[none()]} note="" />);
    expect(view.container.querySelector('.fy-together__none')?.textContent).toBe('Not known yet.');
    expect(view.container.querySelector('.fy-together__check')?.textContent).toBe('Check now');
    // The button stands in the SAME row as the words (at its right), so the card stays low.
    const row = view.container.querySelector('.fy-together__nothingrow');
    expect(row?.querySelector('.fy-together__none')).not.toBeNull();
    expect(row?.querySelector('.fy-together__check')).not.toBeNull();
    expect(asked).toEqual([]);
    await pressed(view);
    expect(asked).toEqual(['claude']);
    await view.unmount();
  });

  test('draws no button where nothing can be checked, or where no check is offered, and keeps the old line', async () => {
    const noIds = await mount(<QuotaTogether check={{ onCheck: () => {} }} kinds={[none({ checkIds: [] })]} note="" />);
    expect(noIds.container.querySelector('.fy-together__check')).toBeNull();
    // Nothing in the kind can be checked (a key): the line promises nothing.
    expect(noIds.container.querySelector('.fy-together__none')?.textContent).toBe('Not known yet.');
    await noIds.unmount();
    const noCheck = await mount(<QuotaTogether kinds={[none()]} note="" />);
    expect(noCheck.container.querySelector('.fy-together__check')).toBeNull();
    // A login a check could read, and no button offered here: the old line, which is true.
    expect(noCheck.container.querySelector('.fy-together__none')?.textContent).toBe(
      'Not known yet. Check now in Logins reads it.',
    );
    await noCheck.unmount();
    const hasNumber = await mount(
      <QuotaTogether check={{ onCheck: () => {} }} kinds={[claude({ checkIds: ['ada'] })]} note="" />,
    );
    expect(hasNumber.container.querySelector('.fy-together__check')).toBeNull();
    await hasNumber.unmount();
  });

  test('while it runs the button says "Checking…" and is off, and another kind’s button is off too', async () => {
    const other: TogetherKindView = { ...none(), id: 'chatgpt', label: 'ChatGPT (Codex)' };
    const view = await mount(
      <QuotaTogether check={{ running: 'claude', onCheck: () => {} }} kinds={[none(), other]} note="" />,
    );
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('.fy-together__check')];
    expect(buttons.map(b => b.textContent)).toEqual(['Checking…', 'Check now']);
    expect(buttons.map(b => b.disabled)).toEqual([true, true]);
    await view.unmount();
  });

  test('says what came of the press under the button, not before and not while it runs', async () => {
    const said = { claude: 'No number came back.' };
    const view = await mount(<QuotaTogether check={{ onCheck: () => {}, said }} kinds={[none()]} note="" />);
    expect(view.container.querySelector('[data-check-said="claude"]')?.textContent).toBe('No number came back.');
    await view.unmount();
    const running = await mount(
      <QuotaTogether check={{ onCheck: () => {}, running: 'claude', said }} kinds={[none()]} note="" />,
    );
    expect(running.container.querySelector('[data-check-said]')).toBeNull();
    await running.unmount();
  });

  test('the link to Logins stands inside the sentence that names it, else at its end, else there is none', async () => {
    const inside = await mount(
      <TogetherSaid link="Logins" to="/d/x/settings/logins" words="Sign in again in Logins." />,
    );
    expect(inside.container.textContent).toBe('Sign in again in Logins.');
    expect(inside.container.querySelector('a')?.textContent).toBe('Logins');
    await inside.unmount();
    const end = await mount(<TogetherSaid link="Logins" to="/d/x/settings/logins" words="Signed out." />);
    expect(end.container.textContent).toBe('Signed out. Logins');
    await end.unmount();
    const none = await mount(<TogetherSaid link="Logins" words="Signed out." />);
    expect(none.container.querySelector('a')).toBeNull();
    await none.unmount();
  });

  test('names who is missing from the count, and reads a signed-out reason in the text colour', async () => {
    expect(standsOn(4, 5, '1 signed out')).toBe('4 of 5 logins counted, 1 signed out');
    expect(standsOn(5, 5, '')).toBe('5 logins');
    const view = await mount(
      <QuotaTogether
        kinds={[
          claude({
            missing: '2 signed out',
            leftOut: [{ id: 'a', name: 'ada', words: 'signed out', reason: 'signed-out' }],
          }),
        ]}
        note=""
      />,
    );
    expect(view.container.querySelector('.fy-together__stands')?.textContent).toBe(
      '4 of 6 logins counted, 2 signed out',
    );
    // A signed-out login is on its own line (not in the list of the rest), in the text colour, name first.
    expect(view.container.querySelector('.fy-together__signed > li')?.getAttribute('data-reason')).toBe('signed-out');
    expect(view.container.querySelector('.fy-together__signed > li')?.textContent).toBe('ada: signed out');
    expect([...view.container.querySelectorAll('.fy-together__out > li')].map(li => li.textContent)).not.toContain(
      'adasigned out',
    );
    await view.unmount();
  });

  test('two logins in one row read "ember and loft", and the row says why they stand together', async () => {
    const together = claude({
      next: refresh(1, ['ember', 'loft'], 35),
      refreshes: [refresh(1, ['ember', 'loft'], 35)],
    });
    const view = await mount(<QuotaTogether kinds={[together]} note="" />);
    const who = view.container.querySelector('.fy-together__who');
    expect(who?.textContent).toBe('ember and loft');
    expect(who?.getAttribute('title')).toBe('ember and loft refill at the same minute');
    await view.unmount();
  });
});
