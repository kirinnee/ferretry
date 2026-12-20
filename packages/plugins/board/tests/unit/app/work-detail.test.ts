import { describe, expect, it } from 'bun:test';
import { roundsView, specView, triageView, watchView } from '../../../app/lib/work-detail.ts';
import { CREATED, ROUNDS, RUN, SPEC_TEXT, specTask, TRIAGE, WATCH } from './work-detail-support.ts';

const NOW = Date.parse('2026-08-01T10:00:00.000Z');

describe('triageView', () => {
  it('words the record with the model’s own rules: bucket, depth and route are called, not copied', () => {
    const view = triageView(specTask().work);
    expect(view?.facts).toEqual([
      { label: 'Clarity', value: 'partly clear' },
      { label: 'Size', value: 'small' },
      { label: 'Risk', value: 'medium (data)' },
      { label: 'Spec depth', value: 'full' },
      { label: 'Goes to', value: 'discovery first' },
      { label: 'Find out', value: 'survey' },
      { label: 'Performance', value: 'felt: latency > memory' },
    ]);
    expect(view?.questions).toHaveLength(6);
    expect(view?.questions.filter(question => !question.yes).map(question => question.text)).toEqual([
      'Is the place to change known?',
    ]);
  });

  it('reads the full tracked list when discovery kept one, else triage’s own as open', () => {
    const plain = triageView(specTask().work);
    expect(plain?.assumptions).toEqual([{ text: 'the store keeps names', blocking: false, status: 'open' }]);
    const tracked = triageView(
      specTask({}, { discovery: { outcome: null, assumptions: [{ text: 'x', blocking: true, status: 'settled' }] } })
        .work,
    );
    expect(tracked?.assumptions).toEqual([{ text: 'x', blocking: true, status: 'settled' }]);
  });

  it('says emergency, plain risk and "nothing" to find out; and nothing for a task triage has not seen', () => {
    const work = specTask().work;
    const quick = triageView({
      ...work,
      triage: {
        ...TRIAGE,
        emergency: true,
        discovery: null,
        risk: { level: 'low', tags: [] },
        clarity: { ...TRIAGE.clarity, answers: { ...TRIAGE.clarity.answers, placeKnown: true } },
        performance: { params: ['cost'], mode: 'absolute' },
      },
    } as never);
    expect(quick?.facts.find(fact => fact.label === 'Risk')?.value).toBe('low');
    expect(quick?.facts.find(fact => fact.label === 'Find out')?.value).toBe('nothing');
    expect(quick?.facts.find(fact => fact.label === 'Emergency')?.value).toContain('stop the harm');
    expect(quick?.facts.find(fact => fact.label === 'Performance')?.value).toBe('measured: cost');
    expect(triageView(undefined)).toBeNull();
    expect(triageView({ kind: 'make', stage: 'triage' })).toBeNull();
  });
});

describe('specView', () => {
  it('lists the current version first then older ones, with the change of mind that replaced version 1', () => {
    const view = specView(specTask(), NOW);
    expect(view?.version).toBe(2);
    expect(view?.markdown).toBe(SPEC_TEXT);
    expect(view?.state).toBe('waiting-owner');
    expect(view?.canApprove).toBe(true);
    expect(view?.versions.map(line => [line.version, line.current])).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(view?.versions[1]?.approval).toBe('approved by the owner, 1h ago');
    expect(view?.versions[1]?.notes).toEqual(['written 1h ago', 'replaced by version 2: cheaper please']);
    expect(view?.versions[0]?.approval).toBeNull();
  });

  it('knows each state: approved, needs no yes, waiting for the lead, and unknown with no history', () => {
    const approved = specView(
      specTask(
        {},
        { spec: { version: 2, bytes: 1, approved: { via: 'owner', at: '2026-08-01T09:30:00.000Z', by: 'owner' } } },
      ),
      NOW,
    );
    expect(approved?.state).toBe('approved');
    expect(approved?.stateText).toBe('approved by the owner');
    expect(approved?.canApprove).toBe(false);
    expect(approved?.markdown).toBeNull();
    expect(approved?.versions[0]?.approval).toBe('approved by the owner, 30m ago');
    const none = specView(
      specTask(
        {},
        {
          spec: { version: 2, bytes: 1, boundCrossed: true, approved: { via: 'none', at: '2026-08-01T09:30:00.000Z' } },
        },
      ),
      NOW,
    );
    expect(none?.state).toBe('needs-no-yes');
    expect(none?.boundCrossed).toBe(true);
    const lead = specView(
      specTask({
        history: [
          CREATED,
          {
            seq: 2,
            at: '2026-08-01T09:00:00.000Z',
            actor: { kind: 'ferret', name: 'x', ferret: 'x' },
            type: 'spec-written',
            version: 2,
            bytes: 1,
            approver: 'lead',
          },
        ],
      }),
      NOW,
    );
    expect(lead?.state).toBe('waiting-lead');
    expect(lead?.canApprove).toBe(false);
    const free = specView(
      specTask({
        history: [
          CREATED,
          {
            seq: 2,
            at: '2026-08-01T09:00:00.000Z',
            actor: { kind: 'ferret', name: 'x', ferret: 'x' },
            type: 'spec-written',
            version: 2,
            bytes: 1,
            approver: 'none',
          },
        ],
      }),
      NOW,
    );
    expect(free?.state).toBe('needs-no-yes');
    const bare = specView(specTask({ history: [CREATED] }), NOW);
    expect(bare?.state).toBe('unknown');
    expect(bare?.versions).toHaveLength(1);
    expect(bare?.versions[0]?.notes).toEqual([]);
    expect(specView({ work: undefined, history: [CREATED] as never }, NOW)).toBeNull();
    expect(specView({ work: { kind: 'make', stage: 'triage' }, history: [CREATED] as never }, NOW)).toBeNull();
  });

  it('says a lead’s yes in words and an earlier version with no approval', () => {
    const view = specView(
      specTask({}, {}, [
        {
          seq: 6,
          at: '2026-08-01T09:40:00.000Z',
          actor: { kind: 'ferret', name: 'x', ferret: 'x' },
          type: 'spec-approved',
          version: 3,
          via: 'lead',
          by: 'x',
        },
        {
          seq: 7,
          at: '2026-08-01T09:41:00.000Z',
          actor: { kind: 'ferret', name: 'x', ferret: 'x' },
          type: 'spec-approved',
          version: 4,
          via: 'none',
        },
      ]),
      NOW,
    );
    expect(view?.versions.map(line => line.approval)).toEqual([
      null,
      'needed no yes, 19m ago',
      'approved by the lead, 20m ago',
      'approved by the owner, 1h ago',
    ]);
  });
});

describe('roundsView', () => {
  it('sorts the latest round’s findings with the loops’ own classifier, and keeps the latest visit’s verdicts', () => {
    const view = roundsView(ROUNDS, RUN);
    expect(view.run).toEqual({
      state: 'tripped',
      text: 'stopped by the breaker: the lead has to choose',
      reason: 'the same need came back three rounds',
    });
    expect(view.round).toEqual({ n: 2, state: 'reviewing', head: 'aaaaaaa', missed: false, total: 2 });
    expect(view.needs.map(line => [line.id, line.where])).toEqual([['fnd-1', 'a.ts:3']]);
    expect(view.verify.map(line => [line.id, line.where])).toEqual([['fnd-2', 'b.ts']]);
    expect(view.notes.map(line => [line.id, line.where, line.why])).toEqual([['fnd-3', null, 'no evidence']]);
    expect(view.verdicts).toEqual([{ reviewer: 'codex-1', verdict: 'ready' }]);
    expect(view.empty).toBe(false);
  });

  it('is empty with nothing, and says a missed round, no head and a run with no reason', () => {
    expect(roundsView(null, null)).toMatchObject({ empty: true, run: null, round: null, needs: [], rulings: 0 });
    const odd = roundsView(
      { ...ROUNDS, round: { ...ROUNDS.round!, headSha: null, missed: true, verdicts: [] }, rulings: [{} as never] },
      { ...RUN, state: 'passed', reason: null },
    );
    expect(odd.round).toMatchObject({ head: null, missed: true });
    expect(odd.run).toEqual({ state: 'passed', text: 'passed: the judge said it is ready', reason: null });
    expect(odd.verdicts).toEqual([]);
    expect(odd.rulings).toBe(1);
    const blank = roundsView(null, { ...RUN, state: 'active', reason: '' });
    expect(blank.run?.reason).toBeNull();
    expect(roundsView({ ...ROUNDS, round: null }, null)).toMatchObject({ round: null, verdicts: [] });
  });
});

describe('watchView', () => {
  it('words the stats and the newest checks', () => {
    const view = watchView(WATCH, NOW);
    expect(view?.pending).toBe(false);
    expect(view?.facts).toEqual([
      { label: 'Watch', value: 'active' },
      { label: 'Window', value: 'the window is running' },
      { label: 'Proves', value: 'not yet' },
      { label: 'Checks', value: '12 (1 woke the lead)' },
      { label: 'Quiet run', value: '4 in a row' },
      { label: 'Last check', value: '1h ago' },
    ]);
    expect(view?.recent[1]).toEqual({ when: '1h', outcome: 'wake', reason: 'exit 1' });
  });

  it('says an unapproved probe never ran, and none yet; and nothing for no watch', () => {
    const view = watchView(
      {
        ...WATCH,
        approval: 'pending',
        window: { state: 'passed-quiet', canProve: true },
        stats: { ...WATCH.stats, lastRunAt: undefined },
      },
      NOW,
    );
    expect(view?.pending).toBe(true);
    expect(view?.facts[0]?.value).toContain('no probe has run');
    expect(view?.facts[2]?.value).toBe('yes: enough checks ran');
    expect(view?.facts[5]?.value).toBe('none yet');
    expect(watchView(null, NOW)).toBeNull();
  });
});
