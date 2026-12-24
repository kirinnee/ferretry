import { describe, expect, test } from 'bun:test';
import { planTidy, type TidyAskFact, type TidyTaskFact, type TidyFacts } from '../../daemon/lib/plan.ts';

const ME = 'lead-1';
const OTHER = 'helper-2';

const task = (id: string, extra: Partial<TidyTaskFact> = {}): TidyTaskFact => ({
  id,
  title: `Card ${id}`,
  project: 'proj',
  owner: ME,
  assignee: null,
  askedBy: 'agent',
  ...extra,
});

const ask = (id: string, extra: Partial<TidyAskFact> = {}): TidyAskFact => ({
  id,
  subject: `Ask ${id}`,
  kind: 'task',
  raisedBy: 'agent',
  from: ME,
  state: 'open',
  ...extra,
});

const facts = (extra: Partial<TidyFacts> = {}): TidyFacts => ({
  ferret: ME,
  helper: false,
  cards: [],
  boardsOn: new Set(),
  liveFerrets: new Set(),
  gateCards: new Set(),
  asks: [],
  ...extra,
});

describe('whose asks are closed', () => {
  test('an ask from another ferret that is about this one is kept, not closed', () => {
    const plan = planTidy(facts({ asks: [ask('A1', { from: OTHER }), ask('A2')] }));
    expect(closed(plan)).toEqual(['A2']);
    expect(plan.keep.map(each => `${each.id}:${each.code}`)).toEqual(['A1:not-yours']);
  });
});

const dropped = (plan: ReturnType<typeof planTidy>) => plan.drop.map(each => String(each.id));
const closed = (plan: ReturnType<typeof planTidy>) => plan.close.map(each => String(each.id));
const kept = (plan: ReturnType<typeof planTidy>) => plan.keep.map(each => `${each.id}:${each.code}`);

describe('planTidy: cards', () => {
  test('drops the ferret’s own open agent-asked card on a board that is off', () => {
    const plan = planTidy(facts({ cards: [task('F1')] }));
    expect(dropped(plan)).toEqual(['F1']);
    expect(plan.keep).toEqual([]);
    expect(String(plan.ferret)).toBe(ME);
  });
  test('drops a card the ferret is assigned though another ferret owns it', () => {
    expect(dropped(planTidy(facts({ cards: [task('F1', { owner: OTHER, assignee: ME })] })))).toEqual(['F1']);
  });
  test('leaves a card some other ferret owns and does', () => {
    const plan = planTidy(facts({ cards: [task('F1', { owner: OTHER, assignee: OTHER })] }));
    expect([plan.drop, plan.keep]).toEqual([[], []]);
  });
  test('keeps a card the owner asked for', () => {
    expect(kept(planTidy(facts({ cards: [task('F1', { askedBy: 'person' })] })))).toEqual(['F1:owner-asked']);
  });
  test('keeps a card on a board that is on', () => {
    expect(kept(planTidy(facts({ cards: [task('F1')], boardsOn: new Set(['proj']) })))).toEqual(['F1:board-on']);
  });
  test('keeps a card another live ferret is assigned to, and drops it once that ferret is gone', () => {
    const handed = task('F1', { assignee: OTHER });
    expect(kept(planTidy(facts({ cards: [handed], liveFerrets: new Set([OTHER]) })))).toEqual([
      'F1:assigned-to-live-ferret',
    ]);
    expect(dropped(planTidy(facts({ cards: [handed] })))).toEqual(['F1']);
  });
  test('does not count the ferret itself as another live ferret', () => {
    expect(dropped(planTidy(facts({ cards: [task('F1')], liveFerrets: new Set([ME]) })))).toEqual(['F1']);
  });
  test('keeps a card waiting at a gate on the owner', () => {
    expect(kept(planTidy(facts({ cards: [task('F1')], gateCards: new Set(['F1']) })))).toEqual(['F1:waiting-at-gate']);
  });
  test('puts no card in a helper’s plan, because the board refuses its drops', () => {
    const plan = planTidy(facts({ helper: true, cards: [task('F1')] }));
    expect([plan.helper, plan.drop, plan.keep]).toEqual([true, [], []]);
  });
});

describe('planTidy: asks', () => {
  test('closes a notice', () => {
    const plan = planTidy(facts({ asks: [ask('A1', { kind: 'notice' })] }));
    expect(plan.close.map(each => [String(each.id), each.subject, each.code, each.why])).toEqual([
      ['A1', 'Ask A1', 'notice', 'it only informs; nothing to decide'],
    ]);
  });
  test('closes a "do this" ask that asks no question, as status only', () => {
    expect(planTidy(facts({ asks: [ask('A1')] })).close[0]?.code).toBe('status-only');
  });
  test('keeps every ask that wants the owner to decide', () => {
    for (const kind of ['yesno', 'permission', 'choice', 'review', 'reply', 'form', 'input'] as const) {
      const plan = planTidy(facts({ asks: [ask('A1', { kind })] }));
      expect([kind, kept(plan)]).toEqual([kind, ['A1:needs-owner']]);
    }
  });
  test('keeps a daemon-raised ask (a task gate)', () => {
    const plan = planTidy(
      facts({
        asks: [ask('A1', { raisedBy: 'daemon' })],
      }),
    );
    expect(kept(plan)).toEqual(['A1:gate']);
  });
  test('keeps an ask the owner raised', () => {
    const plan = planTidy(
      facts({
        asks: [ask('A1', { raisedBy: 'human' })],
      }),
    );
    expect(kept(plan)).toEqual(['A1:not-yours']);
  });
  test('keeps an ask the owner has answered and the ferret has not been told of', () => {
    expect(kept(planTidy(facts({ asks: [ask('A1', { kind: 'notice', state: 'answered' })] })))).toEqual([
      'A1:owner-replying',
    ]);
  });
  test('keeps a finished item: it waits for the owner’s Got it', () => {
    const plan = planTidy(facts({ asks: [ask('A2', { kind: 'notice', finished: true })] }));
    expect(kept(plan)).toEqual(['A2:finished']);
    expect(JSON.stringify(plan)).toContain('it is finished and waits for the owner’s Got it');
  });
  test('still closes a helper’s own tracking asks', () => {
    expect(closed(planTidy(facts({ helper: true, asks: [ask('A1')] })))).toEqual(['A1']);
  });
  test('plans nothing for a ferret with nothing', () => {
    expect(planTidy(facts())).toEqual({ ferret: ME as never, helper: false, drop: [], close: [], keep: [] });
  });
});
