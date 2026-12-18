/**
 * The facts a card keeps about its own history (`contract/facts.ts`): each is moved forward by the event that sets it,
 * so a decision never needs the event itself.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  applyEvent,
  factsFromHistory,
  factsOf,
  NO_FACTS,
  type TaskActor,
  type TaskEvent,
  UNFILED_PROJECT_ID,
} from '../../../contract/index.ts';
import { boardTask, PROJECT } from './support.ts';

const lead: TaskActor = { kind: 'ferret', name: 'lead', ferret: 'lead' };
const daemon: TaskActor = { kind: 'daemon' };
const owner: TaskActor = { kind: 'owner' };
const T1 = '2026-10-30T10:01:00.000Z';
const T2 = '2026-10-30T10:02:00.000Z';
const T3 = '2026-10-30T10:03:00.000Z';

const created: TaskEvent = { seq: 1, at: T1, actor: lead, type: 'created', laneId: 'todo' };
const moved = (
  seq: number,
  at: string,
  to: string,
  extra: Partial<Extract<TaskEvent, { type: 'moved' }>> = {},
): TaskEvent => ({
  seq,
  at,
  actor: lead,
  type: 'moved',
  from: 'todo',
  to,
  backward: false,
  reason: null,
  ...extra,
});

describe('a card’s facts', () => {
  it('should read none from a card a test built by hand and from an empty history', () => {
    should(factsOf({})).equal(NO_FACTS);
    should(factsFromHistory([])).eql(NO_FACTS);
  });

  it('should land a card by its created, moved, reopened and refiled events', () => {
    should(factsFromHistory([created]).landed).eql({ laneId: 'todo', seq: 1 });
    should(factsFromHistory([created, moved(2, T2, 'implement')]).landed).eql({ laneId: 'implement', seq: 2 });
    should(
      factsFromHistory([
        created,
        {
          seq: 2,
          at: T2,
          actor: owner,
          type: 'reopened',
          from: 'closed',
          to: 'plan',
          reason: 'no',
          ask: { text: 'no', source: 'owner' },
        },
      ]).landed,
    ).eql({ laneId: 'plan', seq: 2 });
    should(
      factsFromHistory([
        created,
        {
          seq: 2,
          at: T2,
          actor: owner,
          type: 'refiled',
          fromProject: PROJECT,
          toProject: PROJECT,
          toLane: 'doing',
          reason: null,
        },
      ]).landed,
    ).eql({ laneId: 'doing', seq: 2 });
  });

  it('should remember the latest send-back, and never count a forward or an automatic move', () => {
    const back = moved(3, T3, 'todo', { backward: true, reason: 'again' });
    const earlier = moved(4, T2, 'todo', { backward: true, reason: 'older clock' });
    const automatic = moved(5, T3, 'todo', {
      backward: true,
      reason: 'ci',
      auto: true,
      trigger: 'ci.green',
      actor: daemon,
    });

    should(factsFromHistory([created, moved(2, T2, 'implement')]).sentBackAt).be.null();
    should(factsFromHistory([created, back]).sentBackAt).equal(T3);
    should(factsFromHistory([created, back, earlier]).sentBackAt).equal(T3);
    should(factsFromHistory([created, automatic]).sentBackAt).be.null();
    should(
      factsFromHistory([
        created,
        {
          seq: 2,
          at: T2,
          actor: owner,
          type: 'reopened',
          from: 'closed',
          to: 'plan',
          reason: 'no',
          ask: { text: 'no', source: 'owner' },
        },
      ]).sentBackAt,
    ).equal(T2);
  });

  it('should remember whether the last refile to Unfiled was a person’s, and ignore a refile elsewhere', () => {
    const refile = (seq: number, actor: TaskActor, toProject: string): TaskEvent => ({
      seq,
      at: T2,
      actor,
      type: 'refiled',
      fromProject: PROJECT,
      toProject: toProject as never,
      toLane: 'todo',
      reason: null,
    });

    should(factsFromHistory([created, refile(2, owner, UNFILED_PROJECT_ID)]).unfiledOnPurpose).equal(true);
    should(factsFromHistory([created, refile(2, daemon, UNFILED_PROJECT_ID)]).unfiledOnPurpose).equal(false);
    should(
      factsFromHistory([created, refile(2, owner, UNFILED_PROJECT_ID), refile(3, daemon, PROJECT)]).unfiledOnPurpose,
    ).equal(true);
    should(
      factsFromHistory([created, refile(2, owner, UNFILED_PROJECT_ID), refile(3, daemon, UNFILED_PROJECT_ID)])
        .unfiledOnPurpose,
    ).equal(false);
  });

  it('should hold each file claim with its time until the file is released', () => {
    const claimed = (seq: number, at: string, path: string): TaskEvent => ({
      seq,
      at,
      actor: lead,
      type: 'file-claimed',
      path,
    });
    const released: TaskEvent = { seq: 4, at: T3, actor: lead, type: 'file-released', path: 'a.ts', reason: null };

    should(factsFromHistory([created, claimed(2, T1, 'a.ts'), claimed(3, T2, 'b.ts')]).claims).eql({
      'a.ts': T1,
      'b.ts': T2,
    });
    should(factsFromHistory([created, claimed(2, T1, 'a.ts'), claimed(3, T2, 'a.ts')]).claims).eql({ 'a.ts': T2 });
    should(factsFromHistory([created, claimed(2, T1, 'a.ts'), claimed(3, T2, 'b.ts'), released]).claims).eql({
      'b.ts': T2,
    });
  });

  it('should tell a daemon claim-time wait from one a person wrote, and a released wait from both', () => {
    const depended = (
      seq: number,
      actor: TaskActor,
      extra: Partial<Extract<TaskEvent, { type: 'depended' }>> = {},
    ): TaskEvent => ({
      seq,
      at: T2,
      actor,
      type: 'depended',
      task: { id: 'F2' },
      until: 'shipped',
      ...extra,
    });
    const undepended: TaskEvent = {
      seq: 5,
      at: T3,
      actor: lead,
      type: 'undepended',
      task: { id: 'F2' },
      reason: 'later',
    };

    should(factsFromHistory([created, depended(2, daemon)]).claimWaits).eql([{ id: 'F2' }]);
    should(factsFromHistory([created, depended(2, daemon), depended(3, daemon)]).claimWaits).eql([{ id: 'F2' }]);
    should(factsFromHistory([created, depended(2, lead)]).claimWaits).eql([]);
    // The wait a spec stands for (`stack-after`, kept by the daemon) is a block, never a claim-time wait.
    should(factsFromHistory([created, depended(2, daemon, { until: 'stack-after' })]).claimWaits).eql([]);
    should(
      factsFromHistory([created, depended(2, daemon), depended(3, daemon, { until: 'stack-after' })]).claimWaits,
    ).eql([]);
    should(factsFromHistory([created, depended(2, daemon), depended(3, lead)]).claimWaits).eql([]);
    should(
      factsFromHistory([created, depended(2, daemon, { override: { by: 'owner', reason: 'ok', at: T2 } })]).claimWaits,
    ).eql([]);
    const waived = factsFromHistory([created, depended(2, daemon), undepended]);
    should(waived.claimWaits).eql([]);
    should(waived.released).eql([{ id: 'F2' }]);
    should(factsFromHistory([created, undepended, { ...undepended, seq: 6 }]).released).eql([{ id: 'F2' }]);
    // The daemon taking out its own claim wait (the claims stopped asking for it) is a retirement, never a waiver
    const retired = factsFromHistory([created, depended(2, daemon), { ...undepended, actor: daemon }]);
    should(retired.claimWaits).eql([]);
    should(retired.released).eql([]);
  });

  it('should treat a typed unblock that waives a clash as a wait taken out on purpose, and any other as nothing', () => {
    const depended: TaskEvent = {
      seq: 2,
      at: T2,
      actor: daemon,
      type: 'depended',
      task: { id: 'F2' },
      until: 'shipped',
    };
    const unblocked = (extra: Partial<Extract<TaskEvent, { type: 'unblocked' }>>): TaskEvent => ({
      seq: 5,
      at: T3,
      actor: lead,
      type: 'unblocked',
      kind: 'release-after',
      reason: null,
      ...extra,
    });

    const waiver = { on: { id: 'F2' }, waives: true } as const;
    const freed = factsFromHistory([created, depended, unblocked(waiver)]);
    should(freed.released).eql([{ id: 'F2' }]);
    should(freed.claimWaits).eql([]);
    should(factsFromHistory([created, unblocked(waiver), unblocked(waiver)]).released).eql([{ id: 'F2' }]);
    const world = factsFromHistory([created, depended, unblocked({})]);
    should(world.released).eql([]);
    should(world.claimWaits).eql([{ id: 'F2' }]);
    // a waiver with no task to name changes nothing either
    should(factsFromHistory([created, unblocked({ waives: true })]).released).eql([]);
  });

  it('should leave the clash order alone for a typed unblock that does not waive (another kind, or no clash yet)', () => {
    const depended: TaskEvent = {
      seq: 2,
      at: T2,
      actor: daemon,
      type: 'depended',
      task: { id: 'F2' },
      until: 'shipped',
    };
    const legal: TaskEvent = {
      seq: 5,
      at: T3,
      actor: lead,
      type: 'unblocked',
      kind: 'legal-review',
      reason: null,
      on: { id: 'F2' },
    };
    const facts = factsFromHistory([created, depended, legal]);

    should(facts.released).eql([]);
    should(facts.claimWaits).eql([{ id: 'F2' }]);
  });

  it('should leave the facts alone for an event that sets none', () => {
    const note: TaskEvent = { seq: 2, at: T2, actor: lead, type: 'note', text: 'hi' };
    const facts = factsFromHistory([created]);

    should(applyEvent(facts, note)).equal(facts);
  });

  it('should be what a built card holds for its history', () => {
    const card = boardTask({ history: [created, moved(2, T2, 'implement')] });

    should(card.facts).eql(factsFromHistory(card.history));
  });
});
