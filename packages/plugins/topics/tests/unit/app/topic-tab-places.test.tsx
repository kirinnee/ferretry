import { describe, expect, it } from 'bun:test';
import { TOPIC_TAB_PLACES, type TopicTabPlaceProps } from '../../../app/features/topic-tab-places.tsx';
import { TOPIC_TABS } from '../../../app/lib/topic-model.ts';

/** The words each tab has always had. */
const TOPIC_TAB_LABEL = { now: 'Now', tasks: 'Tasks', decisions: 'Decisions', watches: 'Watches', log: 'Log' } as const;
import { summary } from '../../support/app/topic-world.ts';

/** The tabs of a topic page are one table of places: each tab has its words, an optional badge and a body. */
const props = (open: TopicTabPlaceProps['open']): TopicTabPlaceProps =>
  ({ runtime: {}, daemon: 'd1', id: 'A1', read: {}, open, stamp: 's', reload: () => undefined }) as never;

describe('the tabs of a topic page as places', () => {
  it('has one place for every tab, with the words the tab always had, and a body for each', () => {
    for (const tab of TOPIC_TABS) {
      expect(TOPIC_TAB_PLACES[tab].label).toBe(TOPIC_TAB_LABEL[tab]);
      expect(typeof TOPIC_TAB_PLACES[tab].Body).toBe('function');
    }
  });

  it('badges only the Decisions tab, with how many wait, and a plus while more may be open', () => {
    const waiting = [summary(1), summary(2)];
    const badge = TOPIC_TAB_PLACES.decisions.badge;
    expect(badge).toBeDefined();
    expect(badge?.(props({ agendas: [], more: 'none' }))).toBeNull();
    const exact = badge?.(props({ agendas: waiting, more: 'none' })) as { props: { children: unknown[] } };
    expect(exact.props.children).toEqual([2, '']);
    const more = badge?.(props({ agendas: waiting, more: 'cut' })) as { props: { children: unknown[] } };
    expect(more.props.children).toEqual([2, '+']);
    for (const tab of ['now', 'tasks', 'watches', 'log'] as const) expect(TOPIC_TAB_PLACES[tab].badge).toBeUndefined();
  });
});
