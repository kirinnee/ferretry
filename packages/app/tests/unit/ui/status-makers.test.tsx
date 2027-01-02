import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  type StatusBurnView,
  type StatusCreditsView,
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
  it('an old number says its age on its own row, and what brings a new one where no check can', () => {
    const markup = draw(
      [kind()],
      [
        row('a', { age: 'read 3 h ago' }),
        row('b', { age: 'read 1 day ago', resting: true }),
        row('c', { resting: true }),
        row('d', { counts: false, words: 'not known yet', reason: 'not-measured', resting: true }),
        row('e', { counts: false, words: 'switched off', reason: 'switched-off', resting: true }),
      ],
    );
    expect(markup).toContain('>Read 3 h ago<');
    expect(markup).toContain('>Read 1 day ago, read again when a ferret uses it<');
    expect(markup.match(/data-status-age/gu)).toHaveLength(2);
    expect(markup).toContain('Not known yet, not counted. Read again when a ferret uses it.');
    expect(markup).toContain('>Switched off, not counted.<');
  });
  it('a login that is used up says so with its refill, not its refill alone', () => {
    const resets = 'fresh again Thu 3:00 PM';
    const markup = draw([kind()], [row('a', { week: 0, resets }), row('b', { week: 20, resets })]);
    expect(markup).toContain('>Used up, refills Thu 3:00 PM<');
    expect(markup).toContain('>Refills Thu 3:00 PM<');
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

describe('the Status card of Home, in credits', () => {
  const credits = (over: Partial<StatusCreditsView> = {}): StatusCreditsView => ({
    line: '10 of 15 credits left',
    percent: 67,
    becomes: 'Mon 10:00 AM: 67% becomes 93%',
    back: [],
    unit: '1 credit = a week of Claude Pro ($20)',
    counted: 3,
    ...over,
  });
  const glance = (over: Partial<StatusCreditsView> = {}, of = 3) =>
    renderToStaticMarkup(
      <StatusMakersGlance credits={new Map([['claude', credits(over)]])} kinds={[kind({ percent: 70, of })]} />,
    );
  it('says the credits number and the refresh by credits, never the equal count (70%), so Home and Status say one number', () => {
    const markup = glance();
    expect(markup).toContain('67%');
    expect(markup).not.toContain('70%');
    expect(markup).toContain('Mon 10:00 AM: 67% becomes 93%');
  });
  it('says "N of M logins" whenever fewer logins are counted than the maker has, whatever the reason, and nothing when all are', () => {
    expect(glance({ counted: 1 })).toContain('1 of 3 logins');
    expect(glance({ counted: 3 })).not.toContain('of 3 logins');
  });
  it('keeps the equal count where no size is known at all', () => {
    const { percent: _percent, becomes: _becomes, line: _line, ...bare } = credits();
    const markup = renderToStaticMarkup(
      <StatusMakersGlance credits={new Map([['claude', { ...bare, counted: 0 }]])} kinds={[kind({ percent: 70 })]} />,
    );
    expect(markup).toContain('70%');
  });
});

describe('the spending bars of a maker', () => {
  const quarters = Array.from({ length: 96 }, (_, index) => (index === 95 ? 0.5 : 0));
  const hours = Array.from({ length: 24 }, (_, index) => (index === 20 ? 0.6 : 0));
  const days = Array.from({ length: 14 }, (_, index) => (index === 13 ? 4 : index === 12 ? 2 : 0));
  const burn = (over: Partial<StatusBurnView> = {}): StatusBurnView => ({
    quarters,
    hours,
    days,
    unit: '1 credit = a week of Claude Pro ($20)',
    words: credits => `${String(credits)} credits, 6%`,
    sized: true,
    quarterLabels: Array.from({ length: 96 }, (_, index) => `Quarter ${String(index)}`),
    hourLabels: Array.from({ length: 24 }, (_, index) => `Hour ${String(index)}`),
    dayLabels: Array.from({ length: 14 }, (_, index) => `Day ${String(index)}`),
    quarterFrom: 0,
    hourFrom: 0,
    dayFrom: 0,
    ...over,
  });
  const drawBurn = (view: StatusBurnView | undefined, id = 'claude', credits?: StatusCreditsView) =>
    renderToStaticMarkup(
      <StatusMakers
        burn={view === undefined ? undefined : new Map([[id, view]])}
        credits={credits === undefined ? undefined : new Map([[id, credits]])}
        kinds={[kind()]}
        rows={[row('ada')]}
      />,
    );
  it('draws the 24 hour bars first with the step switch (15 min, Hour, Day), the total of the row said in words', () => {
    const markup = drawBurn(burn({ line: 'In the last 7 full days you used 6 credits; you have 30 a week.' }));
    expect(markup).toContain('data-status-spend');
    expect(markup).toContain('data-status-steps');
    for (const word of ['15 min', 'Hour', 'Day']) expect(markup).toContain(word);
    expect((markup.match(/class="fy-status__bar"/gu) ?? []).length).toBe(24);
    expect(markup).toContain('Last 24 hours: 0.6 credits, 6%');
    expect(markup).toContain('In the last 7 full days you used 6 credits; you have 30 a week.');
    expect(markup).not.toContain('data-unread');
  });
  it('a maker with no spending view draws no bars', () => {
    expect(drawBurn(undefined)).not.toContain('data-status-spend');
    expect(drawBurn(burn(), 'codex')).not.toContain('data-status-spend');
  });
  it('says "Nothing" for an empty row, and never a bar that looks full', () => {
    const markup = drawBurn(burn({ hours: new Array(24).fill(0) }));
    expect(markup).toContain('Last 24 hours: nothing used');
    expect(markup).toContain('height:0%');
  });
  it('draws the logins of unknown size by themselves in percent of one week, under the credits, so what they used is never missing', () => {
    const apart = {
      quarters: new Array(96).fill(0),
      hours: Array.from({ length: 24 }, (_, index) => (index === 23 ? 40 : 0)),
      days: new Array(14).fill(0),
      words: (percent: number) => `${String(percent)}% of one week`,
    };
    const markup = drawBurn(burn({ apart }));
    expect(markup).toContain('Last 24 hours: 0.6 credits, 6%');
    expect(markup).toContain('Last 24 hours, size not known');
    expect(markup).toContain('40% of one week');
    expect(markup.indexOf('Last 24 hours: ')).toBeLessThan(markup.indexOf('size not known'));
  });
  it('only logins of unknown size: no credits row, only the one in percent of one week, and "Nothing" only where nothing was used', () => {
    const apart = (hour: number) => ({
      quarters: new Array(96).fill(0),
      hours: Array.from({ length: 24 }, (_, index) => (index === 23 ? hour : 0)),
      days: new Array(14).fill(0),
      words: (percent: number) => `${String(percent)}% of one week`,
    });
    const used = drawBurn(burn({ sized: false, apart: apart(40) }));
    expect(used).not.toContain('Last 24 hours: 0.6 credits');
    // Nothing is counted in credits, so there is nothing to be apart from: the title is plain.
    expect(used).toContain('Last 24 hours');
    expect(used).not.toContain('apart');
    expect(used).not.toContain('size not known');
    expect(used).toContain('40% of one week');
    expect(used).not.toContain('<b>Nothing</b>');
    expect(drawBurn(burn({ sized: false, apart: apart(0) }))).toContain('<b>Nothing</b>');
  });
  it('a maker whose whole day is under one credit is drawn against its own tallest bar, not against one credit (the small login is not nearly invisible)', () => {
    const hours = Array.from({ length: 24 }, (_, index) => (index === 23 ? 0.15 : index % 2 === 0 ? 0.03 : 0));
    const markup = drawBurn(burn({ hours }));
    // The tallest bar fills its box; 0.03 of 0.15 is a fifth. Against one credit these would all sit at the 4 % minimum.
    expect(markup).toContain('height:100%');
    expect(markup).toContain('height:20%');
    expect(markup).not.toContain('height:4%');
  });
  it('bars before the first reading are drawn as not read, never as nothing used, and the total counts only what was read', () => {
    const markup = drawBurn(burn({ hourFrom: 20 }));
    expect((markup.match(/data-unread=""/gu) ?? []).length).toBe(20);
    expect(markup).toContain('Last 24 hours: 0.6 credits, 6%');
  });
  it('nothing read at all: every bar is drawn as not read and the row says nothing used', () => {
    const markup = drawBurn(burn({ hourFrom: 24 }));
    expect((markup.match(/data-unread=""/gu) ?? []).length).toBe(24);
    expect(markup).toContain('Last 24 hours: nothing used');
  });
  it('says the credits of a maker: left of the total with its percent, when it comes back, what a credit is, who is counted apart', () => {
    const markup = drawBurn(undefined, 'claude', {
      line: '62.5 of 80 credits left',
      percent: 78,
      becomes: 'Tue 9:00 AM: 78% becomes 87%',
      back: ['Tue 9:00 AM +7 (9%)', 'Wed 2:00 PM +10 (13%)', 'Thu 3:00 PM +5 (6%)'],
      unit: '1 credit = a week of Claude Pro ($20)',
      notKnown: 'Size not known for cal: counted apart',
      counted: 1,
    });
    expect(markup).toContain('62.5 of 80 credits left');
    // ONE percent: the credits are the big number and its bar; the count of logins (35%) gives way, and so does its "how".
    expect(markup).toContain('78%');
    expect(markup).not.toContain('35%');
    expect(markup).toContain('left this week, 1 of 2 logins');
    expect(markup).toContain('Tue 9:00 AM: 78% becomes 87%');
    // The next two refreshes, then "and more".
    expect(markup).toContain('Comes back: Tue 9:00 AM +7 (9%) · Wed 2:00 PM +10 (13%) · and more');
    expect(markup).not.toContain('Thu 3:00 PM +5');
    expect(markup).toContain('1 credit = a week of Claude Pro ($20)');
    // The logins apart stand in ONE line.
    expect(markup.match(/Size not known/gu)).toHaveLength(1);
  });
  it('says the quiet "Codex by price" line right under the unit, once, and no such line where the maker has none', () => {
    const unit = '1 credit = a week of Claude Pro ($20)';
    const note = 'Codex by price: OpenAI does not say how big each plan is.';
    const codex = renderToStaticMarkup(
      <StatusMakers
        credits={
          new Map([['chatgpt', { line: '5 of 10 credits left', percent: 50, back: [], unit, note, counted: 1 }]])
        }
        kinds={[kind({ id: 'chatgpt', label: 'Codex' })]}
        rows={[row('ada', { kindId: 'chatgpt' })]}
      />,
    );
    expect(codex.match(/Codex by price/gu)).toHaveLength(1);
    expect(codex.indexOf(unit)).toBeLessThan(codex.indexOf(note));
    expect(codex).toContain('data-status-credits-note');
    const claude = drawBurn(undefined, 'claude', {
      line: '5 of 10 credits left',
      percent: 50,
      back: [],
      unit,
      counted: 1,
    });
    expect(claude).not.toContain('Codex by price');
    expect(claude).not.toContain('data-status-credits-note');
  });
  it('a maker whose logins all have no known size says no credits at all: no unit, no "counted apart"', () => {
    const markup = drawBurn(undefined, 'claude', {
      back: [],
      unit: '1 credit = a week of Claude Pro ($20)',
      notKnown: 'Size not known for ada: counted apart',
      counted: 0,
    });
    // Where no size is known at all, the count of logins stays the big number, as before.
    expect(markup).toContain('35%');
    expect(markup).not.toContain('credits left');
    expect(markup).not.toContain('Comes back');
    expect(markup).not.toContain('1 credit');
    expect(markup).not.toContain('counted apart');
    expect(markup).not.toContain('data-status-credits');
  });
});
