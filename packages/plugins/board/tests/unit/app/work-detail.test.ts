import { describe, expect, it } from 'bun:test';
import { specView, triageView } from '../../../app/lib/work-detail.ts';
import { CREATED, SPEC_TEXT, specState, specTask, TRIAGE } from './work-detail-support.ts';

const NOW = Date.parse('2026-08-01T10:00:00.000Z');

it('shows approval reasons only from the read of the current spec version', () => {
  const reasons = specState().reasons;
  expect(specView(specTask(), specState() as never, NOW)?.reasons).toEqual(reasons);
  expect(specView(specTask(), specState({ version: 1 }) as never, NOW)?.reasons).toEqual([]);
  expect(specView(specTask(), null, NOW)?.reasons).toEqual([]);
});

describe('triageView', () => {
  it('says of a part that it was triaged with the task above it, with no questions to show', () => {
    const work = specTask().work;
    const view = triageView({
      ...work,
      triage: { ...TRIAGE, quick: true },
      origin: { kind: 'part', of: 'F2' },
    } as never);

    expect(view?.facts).toEqual([
      { label: 'Triaged', value: 'with the task it is a part of: no plan, and a merged pull request builds it' },
    ]);
    expect(view?.questions).toEqual([]);
    expect(view?.assumptions).toEqual([]);
  });

  it('shows the triage of a tiny task, dropped or not, and never says that it began without one', () => {
    const work = specTask().work;
    for (const stage of ['work', 'dropped'] as const) {
      const tiny = { ...TRIAGE, size: 'tiny', discovery: null, risk: { level: 'low', tags: [] }, quick: true };
      const view = triageView({ ...work, stage, triage: tiny } as never);
      expect(view?.facts.slice(0, 4)).toEqual([
        { label: 'Clarity', value: 'partly clear' },
        { label: 'Size', value: 'tiny' },
        { label: 'Risk', value: 'low' },
        { label: 'Goes to', value: 'straight to work, with no plan' },
      ]);
      expect(view?.questions).toHaveLength(6);
    }
  });

  it('words the record with the model’s own rules: bucket, depth and route are called, not copied', () => {
    const view = triageView(specTask().work);
    expect(view?.facts).toEqual([
      { label: 'Clarity', value: 'partly clear' },
      { label: 'Size', value: 'small' },
      { label: 'Risk', value: 'medium (data)' },
      { label: 'Spec depth', value: 'full' },
      { label: 'Goes to', value: 'discovery first' },
      { label: 'Discovery', value: 'survey' },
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

  it('says emergency, plain risk and "nothing" to discover; and nothing for a task triage has not seen', () => {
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
    expect(quick?.facts.find(fact => fact.label === 'Discovery')?.value).toBe('nothing');
    expect(quick?.facts.find(fact => fact.label === 'Emergency')?.value).toContain('stop the harm');
    expect(quick?.facts.find(fact => fact.label === 'Performance')?.value).toBe('measured: cost');
    expect(triageView(undefined)).toBeNull();
    expect(triageView({ kind: 'make', stage: 'triage' })).toBeNull();
  });
});

const state = (over: Record<string, unknown> = {}) => specState(over) as never;

describe('specView: where the yes stands is the daemon’s answer, the history is only the record', () => {
  it('lists the current version first then older ones, with the change of mind that replaced version 1', () => {
    const view = specView(specTask(), state(), NOW);
    expect(view?.version).toBe(2);
    expect(view?.markdown).toBe(SPEC_TEXT);
    expect(view?.state).toBe('waiting-owner');
    expect(view?.stateText).toBe('waiting for your yes');
    expect(view?.canApprove).toBe(true);
    expect(view?.versions.map(line => [line.version, line.current])).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(view?.versions[1]?.approval).toBe('approved by you, 1h ago');
    expect(view?.versions[1]?.notes).toEqual(['written 1h ago', 'replaced by version 2: cheaper please']);
    expect(view?.versions[0]?.approval).toBeNull();
  });

  it('after write v1, approve v1 and supersede to v2, offers the yes for version 2 though the history ends in a supersede', () => {
    const replaced = specTask({}, {}, [
      {
        seq: 6,
        at: '2026-08-01T09:50:00.000Z',
        actor: { kind: 'ferret', name: 'x', ferret: 'x' },
        type: 'note',
        text: 'stop at the end of the round',
      },
    ]);
    const view = specView(replaced, state(), NOW);
    expect(view?.canApprove).toBe(true);
    expect(view?.state).toBe('waiting-owner');
  });

  it('offers no yes for a spec parked at version 1 and says why, whatever the history says', () => {
    const parked = specTask({}, { stage: 'parked', spec: { version: 1, bytes: 3, markdown: SPEC_TEXT.slice(0, 3) } });
    const view = specView(
      parked,
      state({ stage: 'parked', version: 1, state: 'none', approver: null, canApprove: false, reasons: [] }),
      NOW,
    );
    expect(view?.canApprove).toBe(false);
    expect(view?.state).toBe('none');
    expect(view?.stateText).toBe('no yes is awaited (the task is at parked)');
  });

  it('still offers the yes when the point read clipped the spec event out of its history window', () => {
    const clipped = specTask({ history: [CREATED] });
    const view = specView(clipped, state(), NOW);
    expect(view?.state).toBe('waiting-owner');
    expect(view?.canApprove).toBe(true);
    expect(view?.versions).toHaveLength(1);
    expect(view?.versions[0]?.notes).toEqual([]);
  });

  it('knows approved, needs no yes, and a yes that is the lead’s or this caller may not say', () => {
    const approvedWork = {
      spec: { version: 2, bytes: 1, approved: { via: 'owner', at: '2026-08-01T09:30:00.000Z', by: 'owner' } },
    };
    const approved = specView(
      specTask({}, approvedWork),
      state({ state: 'approved', approver: 'owner', canApprove: false, reasons: [] }),
      NOW,
    );
    expect(approved?.state).toBe('approved');
    expect(approved?.stateText).toBe('approved by you');
    expect(approved?.canApprove).toBe(false);
    expect(approved?.markdown).toBeNull();
    expect(approved?.versions[0]?.approval).toBe('approved by you, 30m ago');
    const none = specView(
      specTask(
        {},
        {
          spec: { version: 2, bytes: 1, boundCrossed: true, approved: { via: 'none', at: '2026-08-01T09:30:00.000Z' } },
        },
      ),
      state({ state: 'approved', approver: 'none', canApprove: false, reasons: [] }),
      NOW,
    );
    expect(none?.state).toBe('needs-no-yes');
    expect(none?.stateText).toBe('needs no yes');
    expect(none?.boundCrossed).toBe(true);
    const lead = specView(specTask(), state({ state: 'waiting-lead', approver: 'lead', canApprove: false }), NOW);
    expect(lead?.stateText).toBe('waiting for a yes: its ferret decides, and you can say it too');
    expect(lead?.canApprove).toBe(false);
    const byLead = specView(
      specTask(
        {},
        { spec: { version: 2, bytes: 1, approved: { via: 'lead', by: 'lead-1', at: '2026-08-01T09:30:00.000Z' } } },
      ),
      state({ state: 'approved', approver: 'lead', canApprove: false, reasons: [] }),
      NOW,
    );
    expect(byLead?.stateText).toBe('approved by the lead');
    const helper = specView(specTask(), state({ canApprove: false }), NOW);
    expect(helper?.state).toBe('waiting-owner');
    expect(helper?.canApprove).toBe(false);
  });

  it('says it has not read the state, and never offers a yes on an answer about another version', () => {
    const unread = specView(specTask(), null, NOW);
    expect(unread?.state).toBe('unread');
    expect(unread?.stateText).toBe('where the yes stands has not been read yet');
    expect(unread?.canApprove).toBe(false);
    const stale = specView(specTask(), state({ version: 1 }), NOW);
    expect(stale?.state).toBe('unread');
    expect(stale?.stateText).toBe('where the yes stands changed: reading it again');
    expect(stale?.canApprove).toBe(false);
  });

  it('is null for a task with no spec yet, and words an approved spec the history never saw', () => {
    expect(specView({ work: { kind: 'make', stage: 'triage' }, history: [CREATED] as never }, null, NOW)).toBeNull();
    const lonely = specView(
      specTask(
        {},
        { spec: { version: 2, bytes: 1, approved: { via: 'lead', at: '2026-08-01T09:30:00.000Z', by: 'x' } } },
      ),
      state({ state: 'none', canApprove: false, approver: null, reasons: [] }),
      NOW,
    );
    expect(lonely?.stateText).toBe('approved');
  });
});
