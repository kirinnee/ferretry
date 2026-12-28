import { describe, it } from 'bun:test';
import should from 'should';
import { parseScheduleInput, plan, type ScheduleInput, type SchedulerCard } from '../../../daemon/lib/work/index.ts';
import type { Capacity } from '../../../daemon/lib/work/types.ts';
import { at, cap, card, decision, input, NOW, waitsOn } from './support.ts';

/** Money is whole micros past the config: a test spells dollars and converts. */
const usd = (dollars: number): number => Math.round(dollars * 1_000_000);

const assigned = (p: ReturnType<typeof plan>): string[] => p.assign.map(a => a.card);

describe('plan: what may start', () => {
  it('assigns leaves to helpers and parents to the lead', () => {
    const p = plan(input([card('leaf'), card('parent', { leaf: false })]), NOW);
    should(p.assign).containDeep([
      { card: 'leaf', to: 'helper' },
      { card: 'parent', to: 'lead' },
    ]);
    should(p.stalled).eql([]);
    should(p.failed).eql([]);
  });

  it('never assigns a card with an open block, of any kind', () => {
    const cards = [
      card('waits', { blocks: [waitsOn('x')] }),
      card('decide', { blocks: [decision()] }),
      card('custom', { blocks: [{ kind: 'legal-review', on: null, freedBy: 'ok', open: true }] }),
      card('freed', { blocks: [waitsOn('x', 'build-after', false)] }),
      card('x', { state: 'running' }),
    ];
    const p = plan(input(cards, { running: [{ card: 'x', as: 'helper' }] }), NOW);
    should(assigned(p)).eql(['freed']);
    should(p.stalled).eql([]);
  });

  it('only assigns ready and stalled cards that are not already running', () => {
    const cards = ['new', 'spec', 'blocked', 'parked', 'done', 'dropped', 'built', 'failed'].map(state =>
      card(state, { state: state as never }),
    );
    const all = [
      ...cards,
      card('r', { state: 'ready' }),
      card('s', { state: 'stalled' }),
      card('run', { state: 'running' }),
    ];
    const p = plan(input(all, { running: [{ card: 'run', as: 'helper' }] }), NOW);
    should(assigned(p)).eql(['r', 's']);
  });

  it('takes a chain one link at a time because a later link is blocked until the earlier is built', () => {
    const cards = [card('a'), card('b', { blocks: [waitsOn('a')] }), card('c', { blocks: [waitsOn('b')] })];
    should(assigned(plan(input(cards), NOW))).eql(['a']);
  });
});

describe('plan: next card ordering', () => {
  it('an emergency first, then the card that frees the most, then higher priority, then older', () => {
    const cards = [
      card('old-normal', { age: 10 }),
      card('new-normal', { age: 1 }),
      card('unblocker', { age: 1 }),
      card('behind1', { blocks: [waitsOn('unblocker')] }),
      card('behind2', { blocks: [waitsOn('behind1')] }),
      card('high', { priority: 'high', age: 0 }),
      card('urgent', { priority: 'urgent', age: 0 }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1) }), NOW);
    should(assigned(p)).eql(['unblocker']);
    const wide = plan(input(cards), NOW);
    should(assigned(wide)).eql(['unblocker', 'urgent', 'high', 'old-normal', 'new-normal']);
    should(wide.assign[0]).eql({ card: 'unblocker', to: 'helper', frees: 2 });
    should(wide.assign[1]).eql({ card: 'urgent', to: 'helper' });
  });

  it('a long chain behind a low task goes before a high-priority task that frees nothing', () => {
    const cards = [
      card('head', { priority: 'low' }),
      ...[1, 2, 3, 4, 5].map(n => card(`link${n}`, { blocks: [waitsOn(n === 1 ? 'head' : `link${n - 1}`)] })),
      card('loud', { priority: 'urgent' }),
    ];
    const one = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1) }), NOW);
    should(one.assign).eql([{ card: 'head', to: 'helper', frees: 5 }]);
    should(assigned(plan(input(cards), NOW))).eql(['head', 'loud']);
  });

  it('an emergency stands before a card that frees more', () => {
    const cards = [
      card('head'),
      card('a', { blocks: [waitsOn('head')] }),
      card('b', { blocks: [waitsOn('a')] }),
      card('fire', { emergency: true }),
    ];
    should(assigned(plan(input(cards, { projects: { p: cap(1) }, machine: cap(1) }), NOW))).eql(['fire']);
  });

  it('counts each card behind once, however many ways it waits, and survives a circle of waits', () => {
    const cards = [
      card('root'),
      card('left', { blocks: [waitsOn('root')] }),
      card('right', { blocks: [waitsOn('root')] }),
      card('join', { blocks: [waitsOn('left'), waitsOn('right')] }),
      card('loop-a', { blocks: [waitsOn('loop-b')] }),
      card('loop-b', { blocks: [waitsOn('loop-a')] }),
      card('plain'),
    ];
    const p = plan(input(cards), NOW);
    should(p.assign).eql([
      { card: 'root', to: 'helper', frees: 3 },
      { card: 'plain', to: 'helper' },
    ]);
  });

  it('60 ready tasks and no count: every one is planned, in a stable order', () => {
    const cards = Array.from({ length: 60 }, (_, n) => card(`t${String(n).padStart(2, '0')}`, { age: n }));
    const p = plan(input(cards, { projects: { p: cap(100) }, machine: cap(100) }), NOW);
    should(p.assign).have.length(60);
    should(p.stalled).eql([]);
    should(assigned(p)).eql(
      assigned(plan(input([...cards].reverse(), { projects: { p: cap(100) }, machine: cap(100) }), NOW)),
    );
  });

  it('inherits priority from the parent when ordering', () => {
    const cards = [
      card('top', { priority: 'urgent', leaf: false, state: 'running' }),
      card('child', { parent: 'top' }),
      card('other'),
    ];
    const p = plan(
      input(cards, { projects: { p: cap(1) }, machine: cap(1), running: [{ card: 'top', as: 'lead' }] }),
      NOW,
    );
    should(assigned(p)).eql(['child']);
    should(p.stalled.map(s => s.card)).eql(['other']);
  });

  it('is the same on every run and does not depend on input order', () => {
    const cards = [card('b'), card('a'), card('c')];
    should(plan(input(cards), NOW)).eql(plan(input([...cards].reverse()), NOW));
    should(assigned(plan(input(cards), NOW))).eql(['a', 'b', 'c']);
  });
});

describe('plan: capacity', () => {
  const three = [card('a', { age: 3 }), card('b', { age: 2 }), card('c', { age: 1 })];

  it('capacity 0 stalls everything, and stalled is not failed', () => {
    const p = plan(input(three, { projects: { p: cap(0) } }), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(s => s.card)).eql(['a', 'b', 'c']);
    should(p.stalled[0]!.why).match(/project is at capacity/);
    should(p.failed).eql([]);
  });

  it('capacity 1 assigns the best one and stalls the rest', () => {
    const p = plan(input(three, { projects: { p: cap(1) } }), NOW);
    should(assigned(p)).eql(['a']);
    should(p.stalled.map(s => s.card)).eql(['b', 'c']);
  });

  it('capacity n assigns n', () => {
    const p = plan(input(three, { projects: { p: cap(2) } }), NOW);
    should(assigned(p)).eql(['a', 'b']);
  });

  it('counts running ferrets, helpers and leads alike, against the project', () => {
    const cards = [card('r1', { state: 'running' }), card('r2', { state: 'running', leaf: false }), card('n')];
    const running = [
      { card: 'r1', as: 'helper' as const },
      { card: 'r2', as: 'lead' as const },
    ];
    should(plan(input(cards, { projects: { p: cap(2) }, running }), NOW).stalled.map(s => s.card)).eql(['n']);
    should(assigned(plan(input(cards, { projects: { p: cap(3) }, running }), NOW))).eql(['n']);
  });

  it('applies the machine ceiling across projects', () => {
    const cards = [card('a', { project: 'p', age: 2 }), card('b', { project: 'q', age: 1 })];
    const p = plan(input(cards, { projects: { p: cap(5), q: cap(5) }, machine: cap(1) }), NOW);
    should(assigned(p)).eql(['a']);
    should(p.stalled[0]!.why).match(/machine is at capacity/);
  });

  it('keeps projects separate: a full project does not stall another', () => {
    const cards = [
      card('busy', { state: 'running', project: 'q' }),
      card('x', { project: 'q' }),
      card('y', { project: 'p' }),
    ];
    const p = plan(
      input(cards, { projects: { p: cap(1), q: cap(1) }, running: [{ card: 'busy', as: 'helper' }] }),
      NOW,
    );
    should(assigned(p)).eql(['y']);
    should(p.stalled.map(s => s.card)).eql(['x']);
  });

  it('stalls a card whose project has no capacity entry, failing closed', () => {
    const p = plan(input([card('a', { project: 'unknown' })]), NOW);
    should(p.stalled[0]!.why).match(/no capacity is set/);
  });

  it('stalls a card that would pass the day’s money, but a cheaper one still fits', () => {
    const cards = [card('big', { costMicros: usd(8), age: 2 }), card('small', { costMicros: usd(1), age: 1 })];
    const p = plan(
      input(cards, { projects: { p: cap(5, { usdPerDayMicros: usd(5), spentMicrosToday: usd(3) }) } }),
      NOW,
    );
    should(assigned(p)).eql(['small']);
    should(p.stalled[0]).containEql({ card: 'big' });
    should(p.stalled[0]!.why).eql('spend limit: $11.00 of $5.00 today');
    should(p.stalled[0]!.code).eql('spend');
  });

  it('reserves money for cards assigned earlier in the same plan', () => {
    const cards = [card('a', { costMicros: usd(3), age: 2 }), card('b', { costMicros: usd(3), age: 1 })];
    const p = plan(input(cards, { machine: cap(5, { usdPerDayMicros: usd(5) }) }), NOW);
    should(assigned(p)).eql(['a']);
    should(p.stalled[0]!.why).eql('spend limit: $6.00 of $5.00 today');
  });

  it('starts nothing under a limit nobody can check, and says how many ferrets have no price', () => {
    const under = (machine: Partial<Capacity>, project: Partial<Capacity> = {}) =>
      plan(
        input([card('a', { costMicros: usd(1) })], { machine: cap(5, machine), projects: { p: cap(5, project) } }),
        NOW,
      );
    const limit = { usdPerDayMicros: usd(5) };
    const stalled = (why: string, code: string) => [{ card: 'a', code, why }];
    should(under({ ...limit, noPriceToday: 1 }).stalled).eql(
      stalled('1 ferret has no known price, so the spend limit cannot be checked today', 'no-price'),
    );
    should(under({}, { ...limit, noPriceToday: 2 }).stalled).eql(
      stalled('2 ferrets have no known price, so the spend limit cannot be checked today', 'no-price'),
    );
    // What is known is over the limit already: that is the reason, whatever nobody knows.
    should(under({ ...limit, noPriceToday: 1, spentMicrosToday: usd(5) }).stalled).eql(
      stalled('spend limit: $6.00 of $5.00 today', 'spend'),
    );
    // A scope with no limit has nothing to check.
    should(assigned(under({ noPriceToday: 1 }, limit))).eql(['a']);
  });

  it('says beside a passed limit that a cost known only as "at least" counts as the most it can be', () => {
    const over = (uncertainToday: number) =>
      plan(
        input([card('a')], { machine: cap(5, { usdPerDayMicros: usd(5), spentMicrosToday: usd(6), uncertainToday }) }),
        NOW,
      ).stalled[0]!.why;
    should(over(0)).eql('spend limit: $6.00 of $5.00 today');
    should(over(1)).eql(
      'spend limit: $6.00 of $5.00 today (1 ferret\'s cost is known only as "at least", so it counts as the most it can be)',
    );
    should(over(3)).eql(
      'spend limit: $6.00 of $5.00 today (3 ferrets\' costs are known only as "at least", so each counts as the most it can be)',
    );
  });
});

describe('plan: deadlines', () => {
  it('fails a stalled card whose deadline passed, and says why', () => {
    const p = plan(input([card('late', { deadline: at(-1) })], { projects: { p: cap(0) } }), NOW);
    should(p.failed).eql([{ card: 'late', why: 'deadline passed' }]);
    should(p.stalled).eql([]);
    should(p.assign).eql([]);
  });

  it('fails a ready card even when a slot is free: it is not started late', () => {
    const p = plan(input([card('late', { deadline: at(-1) })]), NOW);
    should(p.failed.map(f => f.card)).eql(['late']);
    should(p.assign).eql([]);
  });

  it('fails a running card past its deadline and keeps its slot this round', () => {
    const cards = [card('late', { state: 'running', deadline: at(-1) }), card('next')];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: [{ card: 'late', as: 'helper' }] }), NOW);
    should(p.failed.map(f => f.card)).eql(['late']);
    should(p.stalled.map(s => s.card)).eql(['next']);
  });

  it('does not fail a card exactly at its deadline, or one with time left', () => {
    const p = plan(
      input([card('edge', { deadline: NOW }), card('later', { deadline: at(2) })], { projects: { p: cap(0) } }),
      NOW,
    );
    should(p.failed).eql([]);
    should(p.stalled.map(s => s.card)).eql(['edge', 'later']);
  });

  it('leaves the states that are not waiting for a slot, and finished cards, alone even past a deadline', () => {
    const cards = [
      card('state-blocked', { deadline: at(-1), state: 'blocked' }),
      card('parked', { deadline: at(-1), state: 'parked' }),
      card('spec', { deadline: at(-1), state: 'spec' }),
      card('done', { deadline: at(-1), state: 'done' }),
      card('dropped', { deadline: at(-1), state: 'dropped' }),
    ];
    should(plan(input(cards), NOW).failed.map(f => f.card)).eql([]);
  });

  it('a deadline overrides every wait: a card past it fails whatever it waits on, and a card that waits is never assigned', () => {
    const cards = [
      card('on-decision', { deadline: at(-1), blocks: [decision()] }),
      card('on-card', { deadline: at(-1), blocks: [waitsOn('open')] }),
      card('stalled-on-block', { deadline: at(-1), state: 'stalled', blocks: [decision('ask:a/1')] }),
      card('open'),
    ];
    const p = plan(input(cards), NOW);
    should(p.failed.map(f => f.card)).eql(['on-card', 'on-decision', 'stalled-on-block']);
    should(assigned(p)).eql(['open']);
    should(p.stalled).eql([]);
  });

  it('no capacity, spend or roster input changes who fails: the same cards fail under a full machine and a spent budget', () => {
    const cards = [card('late', { deadline: at(-1), costMicros: usd(9) }), card('hold', { state: 'running' })];
    const loose = plan(input(cards, { running: [{ card: 'hold', as: 'helper' }] }), NOW);
    const tight = plan(
      input(cards, {
        projects: { p: cap(1, { usdPerDayMicros: usd(5) }) },
        machine: cap(1),
        running: [{ card: 'hold', as: 'helper', ferret: 'a' }],
      }),
      NOW,
    );
    should(tight.failed).eql(loose.failed);
    should(tight.failed.map(f => f.card)).eql(['late']);
  });
});

describe('plan: emergencies', () => {
  const running = (...ids: string[]): ScheduleInput['running'] => ids.map(card => ({ card, as: 'helper' as const }));

  it('pauses the lowest-priority running card when no slot is free, never kills', () => {
    const cards = [
      card('hi', { state: 'running', priority: 'high' }),
      card('lo', { state: 'running', priority: 'low' }),
      card('fire', { emergency: true }),
    ];
    const p = plan(input(cards, { projects: { p: cap(2) }, running: running('hi', 'lo') }), NOW);
    should(p.preempt).eql([{ pause: 'lo', for: 'fire' }]);
    should(p.assign).eql([{ card: 'fire', to: 'helper' }]);
    should(p.stalled).eql([]);
    should(p.failed).eql([]);
  });

  it('does not pause anything when a slot is free', () => {
    const cards = [card('lo', { state: 'running', priority: 'low' }), card('fire', { emergency: true })];
    const p = plan(input(cards, { running: running('lo') }), NOW);
    should(p.preempt).eql([]);
    should(assigned(p)).eql(['fire']);
  });

  it('pauses only one card per emergency and each card at most once', () => {
    const cards = [
      card('a', { state: 'running', priority: 'low' }),
      card('b', { state: 'running', priority: 'low', age: 5 }),
      card('f1', { emergency: true, age: 2 }),
      card('f2', { emergency: true, age: 1 }),
    ];
    const p = plan(input(cards, { projects: { p: cap(2) }, running: running('a', 'b') }), NOW);
    should(p.preempt).have.length(2);
    should(new Set(p.preempt.map(x => x.pause)).size).equal(2);
    should(assigned(p)).eql(['f1', 'f2']);
  });

  it('never pauses another emergency, and stalls when there is no lower card', () => {
    const cards = [card('f1', { state: 'running', emergency: true }), card('f2', { emergency: true })];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: running('f1') }), NOW);
    should(p.preempt).eql([]);
    should(p.stalled.map(s => s.card)).eql(['f2']);
  });

  it('pauses within the same project when the project is what is full', () => {
    const cards = [
      card('other-lo', { state: 'running', priority: 'low', project: 'q' }),
      card('mine', { state: 'running', priority: 'normal', project: 'p' }),
      card('fire', { emergency: true, project: 'p' }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1), q: cap(1) }, running: running('other-lo', 'mine') }), NOW);
    should(p.preempt).eql([{ pause: 'mine', for: 'fire' }]);
  });

  it('may pause in another project when only the machine ceiling is full', () => {
    const cards = [
      card('other-lo', { state: 'running', priority: 'low', project: 'q' }),
      card('fire', { emergency: true, project: 'p' }),
    ];
    const p = plan(
      input(cards, { projects: { p: cap(3), q: cap(3) }, machine: cap(1), running: running('other-lo') }),
      NOW,
    );
    should(p.preempt).eql([{ pause: 'other-lo', for: 'fire' }]);
    should(assigned(p)).eql(['fire']);
  });

  it('does not pause for a spent budget: a pause would not free money', () => {
    const cards = [
      card('lo', { state: 'running', priority: 'low' }),
      card('fire', { emergency: true, costMicros: usd(9) }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1, { usdPerDayMicros: usd(5) }) }, running: running('lo') }), NOW);
    should(p.preempt).eql([]);
    should(p.stalled).have.length(1);
  });

  it('puts an emergency ahead of urgent work for the one free slot', () => {
    const cards = [card('u', { priority: 'urgent', age: 9 }), card('fire', { emergency: true })];
    const p = plan(input(cards, { projects: { p: cap(1) } }), NOW);
    should(assigned(p)).eql(['fire']);
  });

  it('never takes the slot of a card the input names not preemptible, but still counts it as held (Opus probe A)', () => {
    const cards = [
      card('held', { state: 'running', priority: 'low', project: 'q' }),
      card('fire', { emergency: true, project: 'p' }),
    ];
    const base = { projects: { p: cap(3), q: cap(3) }, machine: cap(1), running: running('held') };
    // without the set the machine's only slot is paused for the emergency
    should(plan(input(cards, base), NOW).preempt).eql([{ pause: 'held', for: 'fire' }]);
    const kept = plan(input(cards, { ...base, notPreemptible: ['held'] }), NOW);
    should(kept.preempt).eql([]);
    should(kept.assign).eql([]);
    should(kept.stalled).eql([{ card: 'fire', code: 'capacity', why: 'machine is at capacity (1 of 1 running)' }]);
  });

  it('a card that may be paused is still chosen when another is not preemptible', () => {
    const cards = [
      card('closed', { state: 'running', priority: 'low', project: 'q', age: 1 }),
      card('open', { state: 'running', priority: 'normal', project: 'r' }),
      card('fire', { emergency: true, project: 'p' }),
    ];
    const p = plan(
      input(cards, {
        projects: { p: cap(3), q: cap(3), r: cap(3) },
        machine: cap(2),
        running: running('closed', 'open'),
        notPreemptible: ['closed'],
      }),
      NOW,
    );
    // 'closed' is the lowest-ranked and would have gone first; the open project's card yields instead
    should(p.preempt).eql([{ pause: 'open', for: 'fire' }]);
    should(assigned(p)).eql(['fire']);
  });

  describe('a lead of a project left alone holds its slot and lends none of it (GPT r9 #5)', () => {
    // F9 is a live lead in q with its helper child F1 in p (a parent reparented across projects); the machine cap is 1
    const tree = (): SchedulerCard[] => [
      card('F9', { leaf: false, state: 'running', project: 'q' }),
      card('F1', { parent: 'F9', project: 'p', emergency: true, state: 'stalled' }),
    ];
    const base = {
      projects: { p: cap(3), q: cap(3) },
      machine: cap(1),
      running: [{ card: 'F9', as: 'lead' as const }],
    };

    it('keeps the emergency child waiting under cap 1 when the lead is not preemptible (Q closed)', () => {
      const closed = plan(input(tree(), { ...base, notPreemptible: ['F9'] }), NOW);
      should(closed.assign).eql([]);
      should(closed.preempt).eql([]);
      should(closed.stalled).eql([{ card: 'F1', code: 'capacity', why: 'machine is at capacity (1 of 1 running)' }]);
    });

    it('still lends the slot when the lead is in an open project (Q open): the child starts', () => {
      const open = plan(input(tree(), base), NOW);
      should(open.assign).eql([{ card: 'F1', to: 'helper' }]);
      should(open.stalled).eql([]);
    });

    it('counts the closed lead as working when one ferret holds a waiting and a working parent', () => {
      const cards = [
        card('F9', { leaf: false, state: 'running', project: 'q' }),
        card('F8', { leaf: false, state: 'running', project: 'q' }),
        card('F1', { parent: 'F9', project: 'q', state: 'ready' }),
      ];
      const running: ScheduleInput['running'] = [
        { card: 'F9', as: 'lead', ferret: 'a' },
        { card: 'F8', as: 'lead', ferret: 'a' },
      ];
      const p = plan(
        input(cards, { projects: { q: cap(3) }, machine: cap(1), running, notPreemptible: ['F9', 'F8'] }),
        NOW,
      );
      should(p.assign).eql([]);
    });
  });

  it('does not preempt for a blocked emergency', () => {
    const cards = [card('lo', { state: 'running' }), card('fire', { emergency: true, blocks: [decision()] })];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: running('lo') }), NOW);
    should(p.preempt).eql([]);
    should(p.assign).eql([]);
  });
});

describe('plan: capacity counts ferrets, not cards', () => {
  const lead = (...ids: string[]): ScheduleInput['running'] => ids.map(card => ({ card, as: 'lead' as const }));

  it('under cap 1 a running lead that waits on its leaf does not hold the only slot', () => {
    const cards = [card('A', { leaf: false, state: 'running' }), card('A1', { parent: 'A' })];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1), running: lead('A') }), NOW);
    should(p.assign).eql([{ card: 'A1', to: 'helper' }]);
    should(p.stalled).eql([]);
  });

  it('under cap 1 a parent and its leaf in one plan both start: the plan does not build the deadlock', () => {
    const cards = [card('A', { leaf: false, age: 5 }), card('A1', { parent: 'A', age: 1 })];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1) }), NOW);
    should(p.assign).eql([
      { card: 'A', to: 'lead' },
      { card: 'A1', to: 'helper' },
    ]);
    should(p.stalled).eql([]);
  });

  it('under cap 2 A -> B -> B1 (A and B held by one lead) still runs the leaf', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('B', { leaf: false, state: 'running', parent: 'A' }),
      card('B1', { parent: 'B' }),
    ];
    const p = plan(input(cards, { projects: { p: cap(2) }, machine: cap(2), running: lead('A', 'B') }), NOW);
    should(p.assign).eql([{ card: 'B1', to: 'helper' }]);
    should(p.stalled).eql([]);
  });

  it('a lead that can work (all its children done) holds one slot, so a helper stalls under cap 1', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('A1', { parent: 'A', state: 'done' }),
      card('X', { project: 'p' }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: lead('A') }), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(s => s.card)).eql(['X']);
  });

  it('a second parent of the same lead takes no new slot; another topic’s lead does', () => {
    const cards = [
      card('A', { leaf: false, state: 'running', topic: 't1' }),
      card('A2', { leaf: false, topic: 't1', age: 2 }),
      card('Z', { leaf: false, topic: 't2', age: 1 }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: lead('A') }), NOW);
    should(p.assign).eql([{ card: 'A2', to: 'lead' }]);
    should(p.stalled.map(s => s.card)).eql(['Z']);
  });

  it('cap 0 still stalls a waiting parent: nothing may run', () => {
    const cards = [card('A', { leaf: false }), card('A1', { parent: 'A' })];
    const p = plan(input(cards, { projects: { p: cap(0) } }), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(s => s.card)).eql(['A', 'A1']);
  });

  it('an emergency never pauses the lead that holds its own parent', () => {
    const cards = [
      card('P', { leaf: false, state: 'running', priority: 'low' }),
      card('E', { parent: 'P', emergency: true }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1), running: lead('P') }), NOW);
    should(p.preempt).eql([]);
    should(p.assign).eql([{ card: 'E', to: 'helper' }]);
  });

  it('cap 1: an emergency pauses a running helper in its own tree, the slot the lead lends', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('h', { parent: 'A', state: 'running' }),
      card('E', { parent: 'A', emergency: true }),
    ];
    const running = [
      { card: 'A', as: 'lead' as const },
      { card: 'h', as: 'helper' as const },
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1), running }), NOW);
    should(p.preempt).eql([{ pause: 'h', for: 'E' }]);
    should(p.assign).eql([{ card: 'E', to: 'helper' }]);
    should(p.stalled).eql([]);
  });

  it('cap 2: an emergency pauses one of two helpers in its own tree', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('h1', { parent: 'A', state: 'running', age: 2 }),
      card('h2', { parent: 'A', state: 'running', age: 1 }),
      card('E', { parent: 'A', emergency: true }),
    ];
    const running = [
      { card: 'A', as: 'lead' as const },
      { card: 'h1', as: 'helper' as const },
      { card: 'h2', as: 'helper' as const },
    ];
    const p = plan(input(cards, { projects: { p: cap(2) }, machine: cap(2), running }), NOW);
    should(p.preempt).have.length(1);
    should(p.assign).eql([{ card: 'E', to: 'helper' }]);
  });

  it('is total: a running id that is no card is skipped, not a crash', () => {
    const p = plan(input([card('a')], { running: [{ card: 'zz', as: 'helper' }] }), NOW);
    should(p.assign.map(a => a.card)).eql(['a']);
  });

  it('a project named like an Object.prototype key has no capacity unless it is listed', () => {
    const p = plan(input([card('a', { project: 'constructor' }), card('b', { project: 'toString' })]), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(s => s.card)).eql(['a', 'b']);
  });
});

describe('plan: one lead per tree when no topic is named', () => {
  it('a child parent of a working lead shares its slot, even through a corrupt parent loop', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('B', { leaf: false, parent: 'A' }),
      card('x', { leaf: false, parent: 'y', age: 2 }),
      card('y', { leaf: false, parent: 'x', age: 1 }),
    ];
    const running = [{ card: 'A', as: 'lead' as const }];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1), running }), NOW);
    // B shares A's lead and takes no new slot. x and y wait on each other (a loop ends the walk): each is a new
    // lead of its own tree, so each needs a free slot and the one slot is A's.
    should(assigned(p)).eql(['B']);
    should(p.stalled.map(entry => entry.card)).eql(['x', 'y']);
  });
});

describe('plan: capacity per tree (lead ruling: usage = max(L, H + W))', () => {
  const lead = (...ids: string[]): ScheduleInput['running'] => ids.map(card => ({ card, as: 'lead' as const }));
  const one = { projects: { p: cap(1) }, machine: cap(1) };
  /** Three trees, each a ready parent plus a ready leaf, oldest first: x, x1, y, y1, z, z1. */
  const threeTrees = (): SchedulerCard[] => [
    card('x', { leaf: false, age: 9 }),
    card('x1', { parent: 'x', age: 8 }),
    card('y', { leaf: false, age: 7 }),
    card('y1', { parent: 'y', age: 6 }),
    card('z', { leaf: false, age: 5 }),
    card('z1', { parent: 'z', age: 4 }),
  ];

  it('three trees under cap 1: one lead and its leaf run, every other tree is stalled', () => {
    const p = plan(input(threeTrees(), one), NOW);
    should(p.assign).eql([
      { card: 'x', to: 'lead' },
      { card: 'x1', to: 'helper' },
    ]);
    should(p.stalled.map(entry => entry.card)).eql(['y', 'y1', 'z', 'z1']);
  });

  it('the same three trees are bounded by the machine ceiling alone, too', () => {
    const p = plan(input(threeTrees(), { projects: { p: cap(10) }, machine: cap(1) }), NOW);
    should(assigned(p)).eql(['x', 'x1']);
    should(p.stalled.map(entry => entry.card)).eql(['y', 'y1', 'z', 'z1']);
  });

  it('a running helper fills the only slot: three new leads whose children are in spec all stall', () => {
    const cards = [
      card('r', { state: 'running' }),
      ...['x', 'y', 'z'].flatMap((id, n) => [
        card(id, { leaf: false, age: 9 - n }),
        card(id + '1', { parent: id, state: 'spec' }),
      ]),
    ];
    const p = plan(input(cards, { ...one, running: [{ card: 'r', as: 'helper' }] }), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(entry => entry.card)).eql(['x', 'y', 'z']);
  });

  it('parents whose only children are blocked on a decision are working leads: one runs under cap 1', () => {
    const cards = ['A', 'B'].flatMap((id, n) => [
      card(id, { leaf: false, age: 9 - n }),
      card(id + '1', { parent: id, blocks: [decision()] }),
    ]);
    const p = plan(input(cards, one), NOW);
    should(p.assign).eql([{ card: 'A', to: 'lead' }]);
    should(p.stalled.map(entry => entry.card)).eql(['B']);
  });

  for (const state of ['failed', 'parked', 'new', 'spec', 'blocked', 'built', 'proving'] as const) {
    it(`a working lead keeps its slot when its other child is ${state}`, () => {
      const cards = [
        card('A', { leaf: false, state: 'running' }),
        card('A1', { parent: 'A', state: 'done' }),
        card('A2', { parent: 'A', state }),
        card('X'),
      ];
      const p = plan(input(cards, { ...one, running: lead('A') }), NOW);
      should(p.assign).eql([]);
      should(p.stalled.map(entry => entry.card)).eql(['X']);
    });
  }

  it('a child whose deadline passed is failed, not in flight: the lead that held for it is working', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('A1', { parent: 'A', deadline: at(-1) }),
      card('X'),
    ];
    const p = plan(input(cards, { ...one, running: lead('A') }), NOW);
    should(p.failed.map(entry => entry.card)).eql(['A1']);
    should(p.assign).eql([]);
    should(p.stalled.map(entry => entry.card)).eql(['X']);
  });

  it('a waiting lead lends its slot to the FIRST helper of its own tree only', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('A1', { parent: 'A', age: 2 }),
      card('A2', { parent: 'A', age: 1 }),
    ];
    const p = plan(input(cards, { ...one, running: lead('A') }), NOW);
    should(p.assign).eql([{ card: 'A1', to: 'helper' }]);
    should(p.stalled.map(entry => entry.card)).eql(['A2']);
  });

  it('a waiting lead never lends its slot across trees', () => {
    const cards = [
      card('A', { leaf: false, state: 'running' }),
      card('A1', { parent: 'A', age: 1 }),
      card('X', { age: 2 }),
    ];
    const p = plan(input(cards, { ...one, running: lead('A') }), NOW);
    should(p.assign).eql([{ card: 'A1', to: 'helper' }]);
    should(p.stalled.map(entry => entry.card)).eql(['X']);
  });

  it('a lead holding one waiting parent and one working parent is working', () => {
    const cards = [
      card('A', { leaf: false, state: 'running', topic: 't' }),
      card('A1', { parent: 'A', topic: 't' }),
      card('C', { leaf: false, state: 'running', topic: 't' }),
    ];
    const p = plan(input(cards, { ...one, running: lead('A', 'C') }), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(entry => entry.card)).eql(['A1']);
  });

  it('a new lead needs a free slot even when a helper of its own tree already runs', () => {
    const cards = [card('A', { leaf: false }), card('A1', { parent: 'A', state: 'running' })];
    const p = plan(input(cards, { ...one, running: [{ card: 'A1', as: 'helper' }] }), NOW);
    should(p.assign).eql([]);
    should(p.stalled.map(entry => entry.card)).eql(['A']);
  });

  it('trees are counted per topic: parents of one topic share a lead even across separate card trees', () => {
    const cards = [card('A', { leaf: false, state: 'running', topic: 't' }), card('B', { leaf: false, topic: 't' })];
    const p = plan(input(cards, { ...one, running: lead('A') }), NOW);
    should(p.assign).eql([{ card: 'B', to: 'lead' }]);
  });
});

describe('plan: ferret weights', () => {
  /** A running helper (weight `ferrets`, none when absent) and two waiting cards. */
  const heavy = (ferrets?: number) => ({
    cards: [card('r', { state: 'running' }), card('n1', { age: 2 }), card('n2', { age: 1 })],
    running: [{ card: 'r', as: 'helper' as const, ...(ferrets === undefined ? {} : { ferrets }) }],
  });

  it('a running helper with no weight counts one ferret', () => {
    const { cards, running } = heavy();
    const p = plan(input(cards, { projects: { p: cap(2) }, running }), NOW);
    should(assigned(p)).eql(['n1']);
    should(p.stalled.map(entry => entry.card)).eql(['n2']);
  });

  it('a running helper of weight 3 holds three slots: a project of 3 has none left, a project of 4 has one', () => {
    const { cards, running } = heavy(3);
    const full = plan(input(cards, { projects: { p: cap(3) }, running }), NOW);
    should(assigned(full)).eql([]);
    should(full.stalled.map(entry => entry.card)).eql(['n1', 'n2']);
    should(full.stalled[0]!.why).eql('project is at capacity (3 of 3 running)');
    should(full.stalled[0]!.code).eql('capacity');
    const room = plan(input(cards, { projects: { p: cap(4) }, running }), NOW);
    should(assigned(room)).eql(['n1']);
  });

  it('the weight counts against the machine ceiling too', () => {
    const { cards, running } = heavy(3);
    const p = plan(input(cards, { projects: { p: cap(9) }, machine: cap(3), running }), NOW);
    should(p.stalled[0]!.why).eql('machine is at capacity (3 of 3 running)');
  });

  it('a weight on a lead is ignored: a lead is one ferret', () => {
    const cards = [card('A', { leaf: false, state: 'running', topic: 't' }), card('n')];
    const p = plan(input(cards, { projects: { p: cap(2) }, running: [{ card: 'A', as: 'lead', ferrets: 5 }] }), NOW);
    should(assigned(p)).eql(['n']);
  });

  it('an emergency pauses a weighted victim and takes its slots', () => {
    const cards = [card('r', { state: 'running', priority: 'low' }), card('e', { emergency: true })];
    const p = plan(input(cards, { projects: { p: cap(3) }, running: [{ card: 'r', as: 'helper', ferrets: 3 }] }), NOW);
    should(p.preempt).eql([{ pause: 'r', for: 'e' }]);
    should(assigned(p)).eql(['e']);
  });

  it('refuses a weight below one or a fraction when the input is parsed', () => {
    for (const ferrets of [0, -1, 1.5]) {
      const parsed = parseScheduleInput({
        cards: [card('r', { state: 'running' })],
        projects: { p: cap(3) },
        machine: cap(3),
        running: [{ card: 'r', as: 'helper', ferrets }],
      });
      should(parsed.ok).be.false();
    }
  });
});

describe('plan: spend limits', () => {
  it('sets no limit by default: with no usdPerDay anywhere nothing ever stalls for money', () => {
    const p = plan(
      input([card('a', { costMicros: usd(1_000_000) })], { projects: { p: cap(5, { spentMicrosToday: usd(999) }) } }),
      NOW,
    );
    should(assigned(p)).eql(['a']);
    should(p.stalled).eql([]);
  });

  it('a project limit stalls only that project', () => {
    const cards = [
      card('a', { project: 'p', costMicros: usd(1), age: 2 }),
      card('b', { project: 'q', costMicros: usd(1), age: 1 }),
    ];
    const p = plan(
      input(cards, { projects: { p: cap(5, { usdPerDayMicros: usd(5), spentMicrosToday: usd(4.5) }), q: cap(5) } }),
      NOW,
    );
    should(assigned(p)).eql(['b']);
    should(p.stalled).eql([{ card: 'a', code: 'spend', why: 'spend limit: $5.50 of $5.00 today' }]);
  });

  it('a machine limit stalls every project', () => {
    const cards = [
      card('a', { project: 'p', costMicros: usd(1), age: 2 }),
      card('b', { project: 'q', costMicros: usd(1), age: 1 }),
    ];
    const p = plan(
      input(cards, {
        projects: { p: cap(5), q: cap(5) },
        machine: cap(9, { usdPerDayMicros: usd(3), spentMicrosToday: usd(3) }),
      }),
      NOW,
    );
    should(assigned(p)).eql([]);
    should(p.stalled.map(entry => entry.why)).eql([
      'spend limit: $4.00 of $3.00 today',
      'spend limit: $4.00 of $3.00 today',
    ]);
  });

  it('when both are over, the tighter limit is the one named', () => {
    const cards = [card('a', { costMicros: usd(1) })];
    const projectTighter = plan(
      input(cards, {
        projects: { p: cap(5, { usdPerDayMicros: usd(2), spentMicrosToday: usd(2) }) },
        machine: cap(9, { usdPerDayMicros: usd(8), spentMicrosToday: usd(8) }),
      }),
      NOW,
    );
    should(projectTighter.stalled[0]!.why).eql('spend limit: $3.00 of $2.00 today');
    const machineTighter = plan(
      input(cards, {
        projects: { p: cap(5, { usdPerDayMicros: usd(8), spentMicrosToday: usd(8) }) },
        machine: cap(9, { usdPerDayMicros: usd(2), spentMicrosToday: usd(2) }),
      }),
      NOW,
    );
    should(machineTighter.stalled[0]!.why).eql('spend limit: $3.00 of $2.00 today');
  });

  it('a limit that is not passed lets the card run, and a task with no cost is free for the check', () => {
    const p = plan(
      input([card('a', { costMicros: usd(1) }), card('b')], {
        machine: cap(9, { usdPerDayMicros: usd(5), spentMicrosToday: usd(4) }),
      }),
      NOW,
    );
    should(assigned(p)).eql(['a', 'b']);
  });

  it('tags a project with no capacity entry', () => {
    const p = plan(input([card('a', { project: 'unknown' })]), NOW);
    should(p.stalled[0]!.code).eql('no-capacity');
  });
});

describe('plan: money is exact', () => {
  it('lets three $0.10 cards land exactly on a $0.30 limit: equal to the limit is not over it', () => {
    const cards = [card('a', { age: 3 }), card('b', { age: 2 }), card('c', { age: 1 })].map(c => ({
      ...c,
      costMicros: usd(0.1),
    }));
    const p = plan(input(cards, { machine: cap(9, { usdPerDayMicros: usd(0.3), spentMicrosToday: 0 }) }), NOW);
    should(assigned(p)).eql(['a', 'b', 'c']);
    should(p.stalled).eql([]);
  });

  it('stalls the card that would pass the limit by one micro', () => {
    const cards = [card('a', { age: 2, costMicros: 150_000 }), card('b', { age: 1, costMicros: 150_001 })];
    const p = plan(input(cards, { machine: cap(9, { usdPerDayMicros: usd(0.3) }) }), NOW);
    should(assigned(p)).eql(['a']);
    should(p.stalled[0]!.code).eql('spend');
  });

  it('refuses a money figure that is not a whole number of micros', () => {
    should(parseScheduleInput(input([card('a', { costMicros: 0.5 })])).ok).be.false();
  });
});

describe('plan: a ferret on a stage no plan starts', () => {
  it("holds its slot, but its deadline is not this plan's to judge", () => {
    const cards = [card('lead', { state: 'spec', deadline: at(-1), age: 5 }), card('next', { age: 1 })];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: [{ card: 'lead', as: 'helper' }] }), NOW);
    should(p.failed).eql([]);
    should(assigned(p)).eql([]);
    should(p.stalled.map(s => s.card)).eql(['next']);
  });
});

describe('plan: a failed card whose ferret still runs', () => {
  it('holds its slot, so the next card waits, and cannot be chosen to pause', () => {
    const cards = [
      card('late', { state: 'failed', deadline: at(-1), age: 5 }),
      card('next', { age: 1 }),
      card('fire', { emergency: true, age: 0 }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, running: [{ card: 'late', as: 'helper' }] }), NOW);
    should(assigned(p)).eql([]);
    should(p.preempt).eql([]);
    should(p.stalled.map(s => s.card).sort()).eql(['fire', 'next']);
    should(p.stalled[0]!.code).eql('capacity');
  });
});

describe('plan: capacity counts FERRETS, from the live roster (D6)', () => {
  const held = (ferret: string, id: string, as: 'helper' | 'lead' = 'helper', ferrets?: number) => ({
    card: id,
    as,
    ferret,
    ...(ferrets === undefined ? {} : { ferrets }),
  });

  it('one ferret on two cards holds ONE slot: a done card and a working card under cap 2 leave a slot', () => {
    const cards = [card('d', { state: 'done' }), card('w', { state: 'running' }), card('next')];
    const p = plan(
      input(cards, { projects: { p: cap(2) }, machine: cap(2), running: [held('a', 'd'), held('a', 'w')] }),
      NOW,
    );
    should(assigned(p)).eql(['next']);
  });

  it('one ferret on two DONE cards holds one slot too, and two different ferrets hold two', () => {
    const cards = [card('d1', { state: 'done' }), card('d2', { state: 'done' }), card('next')];
    const one = plan(
      input(cards, { projects: { p: cap(2) }, machine: cap(2), running: [held('a', 'd1'), held('a', 'd2')] }),
      NOW,
    );
    const two = plan(
      input(cards, { projects: { p: cap(2) }, machine: cap(2), running: [held('a', 'd1'), held('b', 'd2')] }),
      NOW,
    );
    should(assigned(one)).eql(['next']);
    should(assigned(two)).eql([]);
    should(two.stalled.map(s => s.card)).eql(['next']);
  });

  it('a ferret on a failed, a superseded and a dropped card is still one slot until it stops', () => {
    const cards = [
      card('f', { state: 'failed' }),
      card('s', { state: 'superseded' }),
      card('x', { state: 'dropped' }),
      card('next'),
    ];
    const running = [held('a', 'f'), held('a', 's'), held('a', 'x')];
    should(assigned(plan(input(cards, { projects: { p: cap(2) }, running }), NOW))).eql(['next']);
    should(assigned(plan(input(cards, { projects: { p: cap(1) }, running }), NOW))).eql([]);
  });

  it('the weight of a ferret is its heaviest helper card, counted once', () => {
    const cards = [card('r1', { state: 'running' }), card('r2', { state: 'running' }), card('next')];
    const running = [held('a', 'r1', 'helper', 2), held('a', 'r2', 'helper', 3)];
    should(assigned(plan(input(cards, { projects: { p: cap(4) }, running }), NOW))).eql(['next']);
    should(assigned(plan(input(cards, { projects: { p: cap(3) }, running }), NOW))).eql([]);
  });

  it('a ferret holding a lead card and a leaf is one slot, the helper one', () => {
    const cards = [card('P', { leaf: false, state: 'running' }), card('L', { state: 'running' }), card('next')];
    const running = [held('a', 'P', 'lead'), held('a', 'L')];
    should(assigned(plan(input(cards, { projects: { p: cap(2) }, running }), NOW))).eql(['next']);
  });

  it('a ferret in two projects is one slot on the machine and one in each project', () => {
    const cards = [
      card('x', { state: 'running', project: 'p' }),
      card('y', { state: 'running', project: 'q' }),
      card('next', { project: 'p' }),
    ];
    const running = [held('a', 'x'), held('a', 'y')];
    const p = plan(input(cards, { projects: { p: cap(5), q: cap(5) }, machine: cap(2), running }), NOW);
    should(assigned(p)).eql(['next']);
    const full = plan(input(cards, { projects: { p: cap(5), q: cap(5) }, machine: cap(1), running }), NOW);
    should(assigned(full)).eql([]);
  });

  it('two parents of one topic held by two DIFFERENT ferrets are two working leads: an unrelated card stalls under cap 2', () => {
    const cards = [
      card('F1', { leaf: false, state: 'spec', topic: 't' }),
      card('F2', { leaf: false, state: 'spec', topic: 't' }),
      card('F3', { parent: 'F1', topic: 't', state: 'parked' }),
      card('F4', { parent: 'F2', topic: 't', state: 'parked' }),
      card('F5', { age: -1 }),
    ];
    const running = [held('a', 'F1', 'lead'), held('b', 'F2', 'lead')];
    const p = plan(input(cards, { projects: { p: cap(2) }, machine: cap(2), running }), NOW);
    should(assigned(p)).eql([]);
    should(p.stalled.map(s => s.card)).eql(['F5']);
  });

  it('the same two parents held by ONE ferret are one lead, so the unrelated card fits', () => {
    const cards = [
      card('F1', { leaf: false, state: 'spec', topic: 't' }),
      card('F2', { leaf: false, state: 'spec', topic: 't' }),
      card('F3', { parent: 'F1', topic: 't', state: 'parked' }),
      card('F4', { parent: 'F2', topic: 't', state: 'parked' }),
      card('F5', { age: -1 }),
    ];
    const running = [held('a', 'F1', 'lead'), held('a', 'F2', 'lead')];
    const p = plan(input(cards, { projects: { p: cap(2) }, machine: cap(2), running }), NOW);
    should(assigned(p)).eql(['F5']);
  });

  it('two waiting leads of different ferrets each lend a slot to a helper of their own topic', () => {
    const cards = [
      card('F1', { leaf: false, state: 'spec', topic: 't' }),
      card('F2', { leaf: false, state: 'spec', topic: 't' }),
      card('F3', { parent: 'F1', topic: 't' }),
      card('F4', { parent: 'F2', topic: 't' }),
      card('F5', { age: -1 }),
    ];
    const running = [held('a', 'F1', 'lead'), held('b', 'F2', 'lead')];
    const p = plan(input(cards, { projects: { p: cap(2) }, machine: cap(2), running }), NOW);
    should(assigned(p)).eql(['F3', 'F4']);
    should(p.stalled.map(s => s.card)).eql(['F5']);
  });

  it('a ferret holding a working parent and a waiting one is working, whichever card is read first', () => {
    const cards = [
      card('A', { leaf: false, state: 'running', topic: 't' }),
      card('A1', { parent: 'A', topic: 't' }),
      card('C', { leaf: false, state: 'running', topic: 't' }),
    ];
    for (const order of [
      ['A', 'C'],
      ['C', 'A'],
    ]) {
      const running = order.map(id => held('a', id, 'lead'));
      const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1), running }), NOW);
      should(p.stalled.map(s => s.card)).eql(['A1']);
    }
  });

  it('a lead card this plan assigns joins a running named lead of its tree, and turns a waiting one into a working one', () => {
    const cards = [
      card('A', { leaf: false, state: 'running', topic: 't' }),
      card('A1', { parent: 'A', topic: 't', state: 'running' }),
      card('B', { leaf: false, topic: 't' }),
      card('other'),
    ];
    const running = [held('a', 'A', 'lead'), held('h', 'A1')];
    const joined = plan(input(cards, { projects: { p: cap(2) }, machine: cap(2), running }), NOW);
    // A waits on A1 (one slot between lead and helper); B joins that tree's lead and has no child in flight, so it works: 2 used
    should(joined.assign).eql([{ card: 'B', to: 'lead' }]);
    should(joined.stalled.map(s => s.card)).eql(['other']);
  });
});

describe('plan: one capacity rule keyed by the active runs (fix 7)', () => {
  const live = (ferret: string, id: string, as: 'helper' | 'lead' = 'helper') => ({ card: id, as, ferret });

  it('the places an active run has not launched yet are taken in the project AND on the machine until it ends', () => {
    const cards = [card('run', { state: 'running' }), card('a'), card('b')];
    const running = [live('h', 'run')];
    const rounds = [{ card: 'run', pending: 2 }];
    for (const [project, machine] of [
      [3, 12],
      [12, 3],
    ] as const) {
      const p = plan(input(cards, { projects: { p: cap(project) }, machine: cap(machine), running, rounds }), NOW);
      should(assigned(p)).eql([]);
      should(p.stalled.map(s => s.card)).eql(['a', 'b']);
    }
    const free = plan(input(cards, { projects: { p: cap(3) }, machine: cap(12), running, rounds: [] }), NOW);
    should(assigned(free)).eql(['a', 'b']);
  });

  it('is keyed by the RUN: three ready children under an active run held by a lead never start past the cap (project and machine 3)', () => {
    const cards = [
      card('F12', { leaf: false, state: 'running', topic: 't' }),
      card('c1', { parent: 'F12', topic: 't' }),
      card('c2', { parent: 'F12', topic: 't' }),
      card('c3', { parent: 'F12', topic: 't' }),
    ];
    const running = [live('fy-lead', 'F12', 'lead')];
    // the lead runs the rounds, so it lends no slot; builder and reviewer are still to launch (weight 3, one live)
    const rounds = [{ card: 'F12', pending: 2 }];
    const p = plan(input(cards, { projects: { p: cap(3) }, machine: cap(3), running, rounds }), NOW);
    should(assigned(p)).eql([]);
    should(p.stalled.map(s => s.card)).eql(['c1', 'c2', 'c3']);
    // once the run ends the lead is waiting again and lends its slot to its first child
    const ended = plan(input(cards, { projects: { p: cap(3) }, machine: cap(3), running }), NOW);
    should(assigned(ended)).eql(['c1', 'c2', 'c3']);
  });

  it('two active runs that share one holder each keep their own places (caps 4: one holder + 2 + 2 pending is 5)', () => {
    const cards = [card('r1', { state: 'running' }), card('r2', { state: 'running' }), card('x')];
    const running = [live('h', 'r1'), live('h', 'r2')];
    const rounds = [
      { card: 'r1', pending: 2 },
      { card: 'r2', pending: 2 },
    ];
    const p = plan(input(cards, { projects: { p: cap(4) }, machine: cap(4), running, rounds }), NOW);
    should(assigned(p)).eql([]);
    should(plan(input(cards, { projects: { p: cap(6) }, machine: cap(6), running, rounds }), NOW).assign).eql([
      { card: 'x', to: 'helper' },
    ]);
  });

  it('a run of another project takes no place in this one, only on the machine', () => {
    const cards = [card('run', { state: 'running', project: 'q' }), card('a')];
    const input1 = input(cards, {
      projects: { p: cap(2), q: cap(5) },
      machine: cap(3),
      running: [live('h', 'run')],
      rounds: [{ card: 'run', pending: 2 }],
    });
    should(assigned(plan(input1, NOW))).eql([]);
    should(assigned(plan({ ...input1, machine: cap(4) }, NOW))).eql(['a']);
    // a run whose card is not in the input is ignored, never trusted
    should(assigned(plan(input([card('a')], { rounds: [{ card: 'ghost', pending: 9 }] }), NOW))).eql(['a']);
  });

  it('a card with `waits` is stalled with that reason, takes NO place, and the cards behind it start', () => {
    const cards = [
      card('F12', { priority: 'urgent', waits: 'its rounds are the lead’s own' }),
      card('F14', { priority: null }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1) }), NOW);
    should(assigned(p)).eql(['F14']);
    should(p.stalled).eql([{ card: 'F12', code: 'lead', why: 'its rounds are the lead’s own' }]);
  });

  it('a waiting child is not in flight: its lead keeps no slot lent for it', () => {
    const cards = [
      card('A', { leaf: false, state: 'running', topic: 't' }),
      card('A1', { parent: 'A', topic: 't', waits: 'the lead’s own' }),
    ];
    const p = plan(input(cards, { projects: { p: cap(1) }, machine: cap(1), running: [live('a', 'A', 'lead')] }), NOW);
    // the lead is WORKING (nothing below it is in flight), so there is no slot to lend
    should(assigned(p)).eql([]);
  });

  it('preemption off: an emergency that fits only by a pause waits, and no later card spends the place a pause would free', () => {
    const cards = [card('victim', { state: 'running', priority: 'low' }), card('e', { emergency: true }), card('a')];
    const running = [{ card: 'victim', as: 'helper' as const, ferret: 'h', ferrets: 3 }];
    const base = { projects: { p: cap(3) }, machine: cap(3), running };
    const on = plan(input(cards, base), NOW);
    should(on.preempt).eql([{ pause: 'victim', for: 'e' }]);
    const off = plan(input(cards, { ...base, preemption: false }), NOW);
    should(off.preempt).eql([]);
    should(assigned(off)).eql([]);
    should(off.stalled.map(s => s.card)).eql(['e', 'a']);
  });
});
