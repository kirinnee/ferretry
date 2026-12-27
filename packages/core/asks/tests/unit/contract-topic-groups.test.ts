/** TABS WITH PAGES BELOW THEM: a tab titled "Plan / Costs" lies under "Plan"; no field, the title says it. */
import { describe, expect, test } from 'bun:test';
import {
  changedTabName,
  groupOf,
  groupSpoken,
  groupTabLabel,
  groupTabs,
  pageToOpen,
  topicChanges,
  type TopicBody,
} from '../../contract/v2/index.ts';

const t = (id: string, title: string) => ({ id, title });
const shape = (tabs: readonly { id: string; title: string }[]) =>
  groupTabs(tabs).map(each =>
    each.kind === 'flat'
      ? each.tab.id
      : `${each.name}[${each.own?.id ?? '-'}|${each.pages.map(page => `${page.tab.id}=${page.name}`).join(',')}]`,
  );
const group = (tabs: readonly { id: string; title: string }[]) => {
  const found = groupTabs(tabs).find(each => each.kind === 'group');
  if (found === undefined || found.kind !== 'group') throw new Error('no group');
  return found;
};

describe('which tabs form a group', () => {
  test('a group by a parent tab: its own page and the pages below it', () => {
    expect(shape([t('a', 'Plan'), t('b', 'Plan / Costs'), t('c', 'Plan / Dates')])).toEqual([
      'Plan[a|b=Costs,c=Dates]',
    ]);
  });
  test('a group without a parent tab when two tabs share the name', () => {
    expect(shape([t('b', 'Plan / Costs'), t('c', 'Plan / Dates')])).toEqual(['Plan[-|b=Costs,c=Dates]']);
  });
  test('a parent with ONE page below it is a group too', () => {
    expect(shape([t('a', 'Plan'), t('b', 'Plan / Costs')])).toEqual(['Plan[a|b=Costs]']);
  });
  test('a lone "A / B" with no tab "A" stays flat under its whole title, "Before / After" included', () => {
    expect(shape([t('x', 'Before / After'), t('y', 'Other')])).toEqual(['x', 'y']);
  });
  test('"a/b" with no spaces is a plain title', () => {
    expect(shape([t('a', 'Plan'), t('b', 'Plan/Costs'), t('c', 'Plan/Dates')])).toEqual(['a', 'b', 'c']);
  });
  test('two levels "A / B / C" lie under A, called "B / C"', () => {
    expect(shape([t('a', 'A'), t('c', 'A / B / C')])).toEqual(['A[a|c=B / C]']);
  });
  test('case is aside, and the group shows the FIRST spelling written', () => {
    expect(shape([t('b', 'plan / Costs'), t('a', 'PLAN'), t('c', 'Plan / Dates')])).toEqual([
      'plan[a|b=Costs,c=Dates]',
    ]);
  });
  test('a page written away from its group is drawn inside it, at the place of the first', () => {
    expect(shape([t('x', 'Now'), t('b', 'Plan / Costs'), t('y', 'Notes'), t('c', 'Plan / Dates')])).toEqual([
      'x',
      'Plan[-|b=Costs,c=Dates]',
      'y',
    ]);
  });
  test('an empty half is no cut: "Plan / " and " / Costs" stay flat', () => {
    expect(shape([t('a', 'Plan'), t('b', 'Plan / '), t('c', ' / Costs')])).toEqual(['a', 'b', 'c']);
  });
  test('a page called "Log / x" with no page "Log" of the topic is flat (the built-in Log never takes it)', () => {
    expect(shape([t('a', 'Log / x')])).toEqual(['a']);
  });
  test('every tab is exactly once, ids untouched', () => {
    const tabs = [t('a', 'Plan'), t('b', 'Plan / Costs'), t('c', 'Solo'), t('d', 'Plan / Dates'), t('e', 'Plan')];
    const ids = groupTabs(tabs).flatMap(each =>
      each.kind === 'flat' ? [each.tab.id] : [each.own?.id, ...each.pages.map(page => page.tab.id)].filter(Boolean),
    );
    expect([...ids].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  test('an old topic with no " / " draws letter for letter as before', () => {
    const tabs = [t('a', 'Status'), t('b', 'Plan'), t('c', 'Costs')];
    expect(groupTabs(tabs).map(each => (each.kind === 'flat' ? each.tab : null))).toEqual(tabs);
  });
});

describe('the group in use', () => {
  const tabs = [t('a', 'Plan'), t('b', 'Plan / Costs'), t('c', 'Plan / Dates'), t('z', 'Other')];
  test('a press opens the page last read there, else its own page, else the first below', () => {
    expect(pageToOpen(group(tabs), 'c').id).toBe('c');
    expect(pageToOpen(group(tabs), undefined).id).toBe('a');
    expect(pageToOpen(group(tabs), 'gone').id).toBe('a');
    expect(pageToOpen(group(tabs.slice(1)), undefined).id).toBe('b');
  });
  test('the tab says "Plan", or "Plan: Costs" while that page is open', () => {
    expect(groupTabLabel(group(tabs), undefined)).toBe('Plan');
    expect(groupTabLabel(group(tabs), 'a')).toBe('Plan');
    expect(groupTabLabel(group(tabs), 'b')).toBe('Plan: Costs');
  });
  test('it is spoken "Plan, 3 pages, open: Costs"', () => {
    expect(groupSpoken(group(tabs), 'b')).toBe('Plan, 3 pages, open: Costs');
    expect(groupSpoken(group(tabs), undefined)).toBe('Plan, 3 pages');
  });
  test('a group with no page of its own, and nothing open, never says "open: Plan"', () => {
    const below = [t('b', 'Plan / Costs'), t('c', 'Plan / Dates')];
    expect(groupSpoken(group(below), undefined)).toBe('Plan, 2 pages');
    expect(groupSpoken(group(below), 'c')).toBe('Plan, 2 pages, open: Dates');
  });
  test('a link to a page below finds its group (tab and list are marked)', () => {
    expect(groupOf(tabs, 'c')?.name).toBe('Plan');
    expect(groupOf(tabs, 'z')).toBeUndefined();
  });
  test('a page removed while open leaves the group without it (the address then reads Now)', () => {
    expect(
      groupOf(
        tabs.filter(each => each.id !== 'b'),
        'b',
      ),
    ).toBeUndefined();
  });
  test('a renamed parent takes its pages along only when the names still agree', () => {
    expect(shape([t('a', 'Plans'), t('b', 'Plan / Costs')])).toEqual(['a', 'b']);
  });
});

describe('what changed names a grouped tab', () => {
  const tab = (id: string, title: string, body = 'x') => ({ id, title, type: 'status', body });
  const topic = (tabs: TopicBody['tabs']): TopicBody => ({ title: 'T', premise: 'P', context: '', tabs, pinned: [] });
  const names = (before: TopicBody['tabs'], after: TopicBody['tabs']) =>
    topicChanges(topic(before), topic(after)).map(change => change.label);
  test('"Tab: Plan, Costs" for a page below a group, "Tab: Plan" for its own page', () => {
    expect(changedTabName([t('a', 'Plan'), t('b', 'Plan / Costs')], t('b', 'Plan / Costs'))).toBe('Plan, Costs');
    expect(
      names(
        [tab('a', 'Plan', 'one'), tab('b', 'Plan / Costs', 'one')],
        [tab('a', 'Plan', 'two'), tab('b', 'Plan / Costs', 'two')],
      ),
    ).toEqual(['Tab: Plan', 'Tab: Plan, Costs']);
  });
  test('a page that only moves into a group reads "moved", never removed and new', () => {
    const out = names([tab('a', 'Plan'), tab('b', 'Costs')], [tab('a', 'Plan'), tab('b', 'Plan / Costs')]);
    expect(out).toEqual(['Tab: Costs → Plan, Costs (moved into Plan)']);
  });
  test('a page that leaves its group reads "moved out of"', () => {
    const out = names([tab('a', 'Plan'), tab('b', 'Plan / Costs')], [tab('a', 'Plan'), tab('b', 'Costs')]);
    expect(out).toEqual(['Tab: Plan, Costs → Costs (moved out of Plan)']);
  });
  test('a new page and a removed page read by their grouped names', () => {
    expect(names([tab('a', 'Plan')], [tab('a', 'Plan'), tab('b', 'Plan / Costs')])).toEqual(['Tab: Plan, Costs']);
    expect(names([tab('a', 'Plan'), tab('b', 'Plan / Costs')], [tab('a', 'Plan')])).toEqual(['Tab: Plan, Costs']);
  });
});
