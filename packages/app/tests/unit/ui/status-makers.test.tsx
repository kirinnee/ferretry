import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type StatusBurnView,
  spentWords,
  type StatusKindView,
  StatusMakers,
  StatusMakersGlance,
  type StatusRowView,
} from '../../../src/ui/status-view.tsx';

const kind = (over: Partial<StatusKindView> = {}): StatusKindView => ({
  id: 'claude',
  label: 'Claude',
  percent: 35,
  of: 2,
  leftOut: [],
  ...over,
});
const row = (id: string, over: Partial<StatusRowView> = {}): StatusRowView => ({
  id,
  kindId: 'claude',
  screen: { name: id },
  counts: true,
  week: 20,
  usedBy: 0,
  ...over,
});
const draw = (kinds: readonly StatusKindView[], rows: readonly StatusRowView[]) =>
  renderToStaticMarkup(<StatusMakers kinds={kinds} rows={rows} />);

describe('a maker block of Status', () => {
  it('says the week as the large number, its refresh and the sum behind an (i) that comes after the name and before the bar', () => {
    const markup = draw(
      [
        kind({
          next: { whenShort: 'Mon 3:00 PM', points: 50 },
          how: { words: 'Weighed by plan size: Ultra 10, Pro 1.', onPage: false },
        }),
      ],
      [row('ada', { size: 'Ultra' }), row('bo', { size: 'Pro', week: 80 })],
    );
    expect(markup).toContain('35%');
    expect(markup).toContain('left this week');
    expect(markup).toContain('Mon 3:00 PM: 35% becomes 85%');
    expect(markup).toContain('Weighed by plan size: Ultra 10, Pro 1.');
    expect(markup).toContain('Ultra was called Max 20x until 30 October.');
    expect(markup.indexOf('left this week')).toBeLessThan(markup.indexOf('data-status-info'));
    expect(markup.indexOf('data-status-info')).toBeLessThan(markup.indexOf('Mon 3:00 PM'));
    expect(markup).toContain('hidden=""');
  });
  it('says "Counted as equal" on the page itself where a plan is not known, with no (i), and tags that login "Plan not known"', () => {
    const markup = draw(
      [kind({ how: { words: 'Counted as equal: the plan of bo is not known.', onPage: true } })],
      [row('ada', { size: 'Max' }), row('bo')],
    );
    expect(markup).toContain('Counted as equal: the plan of bo is not known.');
    expect(markup).not.toContain('data-status-info');
    expect(markup).not.toContain('hidden=""');
    expect(markup).toContain('Plan not known');
  });
  it('the five hours: three plain ways, and nothing where they were not read (never "No five-hour limit", which we cannot know)', () => {
    const markup = draw(
      [kind()],
      [
        row('a', { size: 'Pro', five: 85, fiveResets: 'fresh again 2:05 PM' }),
        row('b', { size: 'Pro', five: 100 }),
        row('c', { size: 'Max', five: 0, fiveResets: 'fresh again 1:20 PM' }),
        row('d', { size: 'Ultra' }),
        row('e', { size: 'Pro' }),
      ],
    );
    expect(markup).toContain('Five hours: 85% left, full at 2:05 PM');
    expect(markup).toContain('Five hours: 100% left');
    expect(markup).toContain('Five hours empty, back at 1:20 PM');
    expect(markup).not.toContain('No five-hour limit');
    expect(markup.match(/Five hours/gu)).toHaveLength(3);
  });
  it('when the five hours stop the whole maker, an amber box says so on top and the week is still the large number', () => {
    const markup = draw([kind({ fiveStop: { until: '1:20 PM', logins: 2 } })], [row('a'), row('b')]);
    expect(markup).toContain(
      'Claude waits until 1:20 PM. The five hours are used up at every login that still has a week.',
    );
    expect(markup.indexOf('data-status-stop')).toBeLessThan(markup.indexOf('left this week'));
    expect(markup).toContain('35%');
  });
  it('a login that is not counted says why and "not counted", never 0', () => {
    const markup = draw(
      [kind()],
      [row('a'), row('z', { counts: false, words: 'signed out', reason: 'signed-out', needs: 'sign-in' })],
    );
    expect(markup).toContain('Signed out, not counted.');
    expect(markup.match(/Claude, week: 0%/gu)).toBeNull();
  });
  it('there is no total over makers; a maker that cannot tell what is left is one quiet block "No numbers from these", no bar', () => {
    const markup = draw(
      [kind(), kind({ id: 'kiro', label: 'Kiro', percent: undefined, leftOut: [{ reason: 'does-not-tell' }] })],
      [row('a'), row('k', { kindId: 'kiro', counts: false, words: 'does not tell us', reason: 'does-not-tell' })],
    );
    expect(markup).not.toContain('over all logins');
    expect(markup).toContain('No numbers from these');
    expect(markup.match(/data-status-maker=/gu)).toHaveLength(1);
    expect(markup).not.toContain('Do not tell us');
  });
  it('a maker whose only login is signed out or switched off says that, not "Not known yet"', () => {
    const markup = draw(
      [kind({ percent: undefined, leftOut: [{ reason: 'signed-out', words: 'signed out' }] })],
      [row('a', { counts: false, words: 'signed out', reason: 'signed-out' })],
    );
    expect(markup).toContain('data-status-maker="claude"');
    expect(markup.split('fy-status__none')[1]).toContain('Signed out');
    expect(markup.split('fy-status__none')[1]?.slice(0, 60)).not.toContain('Not known yet');
  });
  it('a maker with no number says "Not known yet" and still lists its logins', () => {
    const markup = draw(
      [kind({ percent: undefined, leftOut: [{ reason: 'not-measured' }] })],
      [row('a', { counts: false, words: 'not known yet', reason: 'not-measured' })],
    );
    expect(markup).toContain('Not known yet');
    expect(markup).toContain('Not known yet, not counted.');
  });
});

describe('the small card on Home', () => {
  it('has a line for each maker with a number, no sum, and the amber wait where the five hours stop it', () => {
    const markup = renderToStaticMarkup(
      <StatusMakersGlance
        kinds={[
          kind({ next: { whenShort: 'Tue 9:00 AM', points: 30 } }),
          kind({ id: 'chatgpt', label: 'Codex', percent: 56, fiveStop: { until: '1:20 PM', logins: 1 } }),
          kind({ id: 'kiro', label: 'Kiro', percent: undefined }),
        ]}
        to="/d/x/status"
      />,
    );
    expect(markup).toContain('Left this week');
    expect(markup).toContain('Claude');
    expect(markup).toContain('Tue 9:00 AM: 35% becomes 65%');
    expect(markup).toContain('Waits until 1:20 PM');
    expect(markup).not.toContain('Kiro');
    expect(markup).toContain('Open Status');
  });
});

describe('the spending bars of a maker', () => {
  const hours = Array.from({ length: 24 }, (_, index) => (index === 20 ? 6 : 0));
  const days = Array.from({ length: 14 }, (_, index) => (index === 13 ? 40 : index === 12 ? 20 : 0));
  const burn = (over: Partial<StatusBurnView> = {}): StatusBurnView => ({
    hours,
    days,
    unit: 'one Ultra week',
    unknown: [],
    hourLabels: Array.from({ length: 24 }, (_, index) => `Hour ${String(index)}`),
    dayLabels: Array.from({ length: 14 }, (_, index) => `Day ${String(index)}`),
    hourFrom: 0,
    dayFrom: 0,
    ...over,
  });
  const drawBurn = (view: StatusBurnView | undefined, id = 'claude') =>
    renderToStaticMarkup(
      <StatusMakers
        burn={view === undefined ? undefined : new Map([[id, view]])}
        kinds={[kind()]}
        rows={[row('ada')]}
      />,
    );
  it('draws 24 hour bars and 14 day bars, each row with its total said in words', () => {
    const markup = drawBurn(burn({ line: 'At this speed the week needs 0.6 Ultras; you have 3.' }));
    expect(markup).toContain('data-status-spend');
    expect((markup.match(/class="fy-status__bar"/gu) ?? []).length).toBe(38);
    expect(markup).toContain('Last 24 hours: 6% of one Ultra week');
    expect(markup).toContain('Last 14 days: 60% of one Ultra week');
    expect(markup).toContain('At this speed the week needs 0.6 Ultras; you have 3.');
    expect(markup).not.toContain('data-unread');
    expect(markup).not.toContain('Double quota');
  });
  it('a maker with no spending view draws no bars', () => {
    expect(drawBurn(undefined)).not.toContain('data-status-spend');
    expect(drawBurn(burn(), 'codex')).not.toContain('data-status-spend');
  });
  it('says "Nothing" for an empty row, never a bar that looks full, and names the logins of unknown plan', () => {
    const markup = drawBurn(burn({ hours: new Array(24).fill(0), unknown: ['one', 'two'] }));
    expect(markup).toContain('Last 24 hours: nothing used');
    expect(markup).toContain('Plan not known for one, two: not counted.');
    expect(markup).toContain('height:0%');
  });
  it('bars before the first reading are drawn as not read, never as nothing used, and the total counts only what was read', () => {
    const markup = drawBurn(burn({ dayFrom: 12, hourFrom: 20 }));
    expect((markup.match(/data-unread=""/gu) ?? []).length).toBe(20 + 12);
    // Day bar 12 (20) and 13 (40) are read; the 12 before are not.
    expect(markup).toContain('Last 14 days: 60% of one Ultra week');
    // The hour bar of 6 is bar 20, the first one read.
    expect(markup).toContain('Last 24 hours: 6% of one Ultra week');
  });
  it('nothing read at all: every bar is drawn as not read and the row says nothing used', () => {
    const markup = drawBurn(burn({ dayFrom: 14, hourFrom: 24 }));
    expect((markup.match(/data-unread=""/gu) ?? []).length).toBe(38);
    expect(markup).toContain('Last 24 hours: nothing used');
  });
  it('spentWords: a decimal below 10, whole above, and "<0.1%" for something that moved', () => {
    expect([spentWords(0.04), spentWords(3.26), spentWords(9.99), spentWords(10.4), spentWords(106)]).toEqual([
      '<0.1%',
      '3.3%',
      '10%',
      '10%',
      '106%',
    ]);
  });
});
