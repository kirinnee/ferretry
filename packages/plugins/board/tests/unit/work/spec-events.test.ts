import { describe, it } from 'bun:test';
import should from 'should';
import { type TaskEvent, applyEvent, describeTaskEvent, readWorkSpec, NO_FACTS } from '../../../contract/index.ts';
import { boardTask, taskResponse } from '../cli/fixtures.ts';

const base = { seq: 1, at: '2026-12-19T00:00:00.000Z', actor: { kind: 'owner' } } as const;
const lane = (id: string) => id;
const name = (id: string) => id;

describe('the spec events read in words', () => {
  it('should say a spec written, approved and superseded', () => {
    const written = { ...base, type: 'spec-written', version: 1, bytes: 4, approver: 'none' } as TaskEvent;
    const lead = { ...base, type: 'spec-written', version: 1, bytes: 4, approver: 'lead' } as TaskEvent;
    const approved = { ...base, type: 'spec-approved', version: 1, via: 'none' } as TaskEvent;
    const byOwner = { ...base, type: 'spec-approved', version: 2, via: 'owner' } as TaskEvent;
    const changed = {
      ...base,
      type: 'superseded',
      fromVersion: 1,
      toVersion: 2,
      from: 'work',
      words: 'sqlite',
      stopped: [],
      retriage: [],
      lane: 'todo',
    } as TaskEvent;

    should(describeTaskEvent(written, lane, name)).equal('spec version 1 written (needs no yes)');
    should(describeTaskEvent(lead, lane, name)).equal('spec version 1 written (lead approves)');
    should(describeTaskEvent(approved, lane, name)).equal('spec version 1 approved with no yes needed');
    should(describeTaskEvent(byOwner, lane, name)).equal('spec version 2 approved by the owner');
    should(describeTaskEvent(changed, lane, name)).equal('spec version 1 superseded by version 2: sqlite');
  });

  it('should land the lane of a change of mind in the facts, and leave the facts of a written or approved spec alone', () => {
    const facts = NO_FACTS;
    const changed = {
      ...base,
      type: 'superseded',
      fromVersion: 1,
      toVersion: 2,
      from: 'work',
      words: 'w',
      stopped: [],
      retriage: [],
      lane: 'spec',
    } as TaskEvent;

    should(applyEvent(facts, changed).landed).eql({ laneId: 'spec', seq: 1 });
    should(applyEvent(facts, { ...base, type: 'spec-approved', version: 1, via: 'owner' } as TaskEvent)).eql(facts);
  });
});

describe('readWorkSpec', () => {
  it('should read the task under either spelling', () => {
    const answered = {
      ...taskResponse(boardTask({ id: 'F7' })),
      made: [],
      retriage: [{ id: 'F8' }],
      approval: { state: 'approved', approver: 'none', reasons: [] },
    };
    const { card, ...rest } = answered;

    should(readWorkSpec({ ...rest, task: card }).card.id).equal('F7');
    should(readWorkSpec(answered).card.id).equal('F7');
    should(() => readWorkSpec([])).throw();
  });
});
