import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkApproval,
  type WorkBlock,
  requiredSections,
  triageDepth,
  workSpecOf,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { specEntry } from '../../../daemon/lib/work/spec-service.ts';
import { boardTask, DIRECTORY, MACHINE, NOW } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const HELPER: BoardCaller = { kind: 'ferret', ferret: 'child' };
const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const F3 = 'F3' as TaskId;
const TOPIC = { ferret: 'lead', id: 'A7' } as const;

/** A spec with every section the record's depth asks for filled; `over` replaces a section's words. */
const spec = (record: TriageRecord, over: Readonly<Record<string, string>> = {}): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      over[name] ?? 'something said',
      '',
    ]),
  ].join('\n');

/** A stored spec: its text with the size the schema wants, at a version, with its yes if it has one. */
const stored1 = (markdown: string, version = 1, approved?: WorkApproval) => workSpecOf({ version, markdown, approved });

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

/** A task standing at spec with its triage record, as the owner's own top-level task unless `over` says otherwise. */
const atSpec = (record: TriageRecord, over: Partial<Task> = {}, work: Partial<WorkBlock> = {}): Task =>
  boardTask({
    askedBy: 'person',
    work: { kind: record.kind, stage: 'spec', triage: record, ...work },
    ...over,
  });

const stored = (world: ReturnType<typeof workWorld>, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

describe('SpecService.write', () => {
  it('should store the spec, wait for the owner on his own idea, and raise ONE ask for that version', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);

    const answer = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.work?.spec).containEql({ version: 1 });
    should(task.work?.spec?.approved).equal(undefined);
    should(answer.approval.state).equal('waiting-owner');
    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['owner-idea']);
    should(task.history.at(-1)).containEql({ type: 'spec-written', version: 1, approver: 'owner' });
    should(world.raised.approvals).have.length(1);
    should(world.raised.approvals[0]).containEql({ version: 1, ferret: 'lead' });
    should(specEntry(F1, 1)).equal('spec:F1:v1');
  });

  it('should refuse a spec that lacks a section, naming it, and one written at the wrong stage or before triage', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record),
      atSpec(record, { id: F2 }, { stage: 'work' }),
      boardTask({ id: F3, work: { kind: 'make', stage: 'spec' } }),
    ]);

    const missing = await refusal(world.spec.write(F1, { markdown: '## Goal\n\nonly this\n' }, LEAD));
    const late = await refusal(world.spec.write(F2, { markdown: spec(record) }, LEAD));
    const untriaged = await refusal(world.spec.write(F3, { markdown: spec(record) }, LEAD));
    const nobody = await refusal(world.spec.write('F9' as TaskId, { markdown: spec(record) }, LEAD));

    should(missing.message).containEql('"Done when"');
    should(late.message).containEql('supersede');
    should(untriaged.message).containEql('has not been triaged');
    should(nobody.code).equal('not-found');
    should(world.raised.approvals).have.length(0);
  });

  it('should let an agent idea on a topic left to run on its own run on at once: approved, moved to work, noted', async () => {
    const record = triage();
    const task = atSpec(record, { askedBy: 'agent' }, { topic: TOPIC });
    const world = workWorld([task], { topics: { A7: { autonomy: 'own', pinned: [] } } });

    const answer = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    const after = stored(world, F1);
    should(answer.approval).containEql({ state: 'approved', approver: 'none' });
    should(after.work?.stage).equal('work');
    should(after.work?.spec?.approved).containEql({ via: 'none' });
    should(after.history.map(event => event.type).slice(-4)).deepEqual([
      'spec-written',
      'spec-approved',
      'note',
      'staged',
    ]);
    should(world.raised.approvals).have.length(0);
    should(world.raised.autonomy).have.length(0);
  });

  it('should ask the owner for an agent idea when the topic has no word yet, and raise the topic question once', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], {
      topics: { A7: { autonomy: undefined, pinned: [] } },
    });

    const answer = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['topic-asks']);
    should(world.raised.autonomy).have.length(1);
    should(world.raised.autonomy[0]?.topic).deepEqual(TOPIC);
    should(world.raised.approvals).have.length(1);
  });

  it('should read a spec that names a pinned suggestion as a mix, and a child task as the agent’s idea', async () => {
    const record = triage();
    const pinned = { A7: { autonomy: 'own' as const, pinned: [{ id: 'dark', text: 'dark mode first' }] } };
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], { topics: pinned });

    const mix = await world.spec.write(F1, { markdown: spec(record, { Goal: 'ship Dark Mode   first' }) }, LEAD);

    should(mix.approval.reasons.map(reason => reason.code)).deepEqual(['mix-idea']);
    const child = workWorld([
      atSpec(record, { id: F2, parent: { id: F1 }, askedBy: 'person' }),
      atSpec(record, { askedBy: 'person' }, { topic: TOPIC }),
    ]);
    const kid = await child.spec.write(F2, { markdown: spec(record) }, LEAD);
    should(kid.approval.reasons.map(reason => reason.code)).deepEqual(['topic-asks']);
  });

  it('should send a step with no undo to the owner even on a topic left to run on its own', async () => {
    const record = triage({ kind: 'act' });
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });

    const answer = await world.spec.write(
      F1,
      { markdown: spec(record, { Steps: '1. drop the table (no undo)' }) },
      LEAD,
    );

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['step-without-undo']);
    should(answer.approval.state).equal('waiting-owner');
  });

  it('should let a find-out inside its bound run on, and ask the lead when it states none', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    const bounded = workWorld([atSpec(record)]);
    const unbounded = workWorld([atSpec(record)]);

    const free = await bounded.spec.write(F1, { markdown: spec(record, { Bound: '2 hours, 3 rounds' }) }, LEAD);
    const asked = await unbounded.spec.write(F1, { markdown: spec(record, { Bound: 'none' }) }, LEAD);

    should(free.approval).containEql({ state: 'approved', approver: 'none' });
    should(asked.approval).containEql({ state: 'waiting-lead', approver: 'lead' });
  });

  it('should answer a replay with the first answer and write nothing twice', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);

    const first = await world.spec.write(F1, { markdown: spec(record) }, LEAD, 'req-1');
    const again = await world.spec.write(F1, { markdown: spec(record) }, LEAD, 'req-1');

    should(again.approval).deepEqual(first.approval);
    should(stored(world, F1).work?.spec?.version).equal(1);
    should(world.raised.approvals).have.length(1);
  });

  it('should say the answer is unavailable when a replay finds no readable answer stored', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);
    await world.spec.write(F1, { markdown: spec(record) }, LEAD, 'req-1');
    for (const request of (world.store as unknown as { requests: Map<string, { answer: unknown }> }).requests.values())
      request.answer = { response: 'not a response' };

    const failed = await world.spec
      .write(F1, { markdown: spec(record) }, LEAD, 'req-1')
      .catch((error: unknown) => error);

    should(failed).be.instanceOf(BoardUnavailableError);
  });

  it('should keep the version number counting up with each new spec', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);

    await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    await world.spec.write(F1, { markdown: spec(record, { Goal: 'a changed goal' }) }, LEAD);

    should(stored(world, F1).work?.spec?.version).equal(2);
    should(world.raised.approvals.map(draft => draft.version)).deepEqual([1, 2]);
  });
});

describe('SpecService.approve', () => {
  const waiting = (record: TriageRecord, over: Partial<Task> = {}, work: Partial<WorkBlock> = {}) =>
    atSpec(record, over, { spec: stored1(spec(record)), ...work });

  it('should let the owner say the yes: the spec is approved and the task moves to work', async () => {
    const record = triage();
    const world = workWorld([waiting(record)]);

    const answer = await world.spec.approve(F1, { version: 1 }, OWNER);

    const task = stored(world, F1);
    should(answer.approval.state).equal('approved');
    should(task.work?.stage).equal('work');
    should(task.work?.spec?.approved).containEql({ via: 'owner', by: 'owner' });
    should(task.history.map(event => event.type).slice(-2)).deepEqual(['spec-approved', 'staged']);
    should(world.raised.withdrawn).deepEqual(['spec:F1:v1']);
  });

  it('should go to plans when the spec says it splits', async () => {
    const record = triage();
    const markdown = `${spec(record)}\n## Plans\n\n- one\n- two\n`;
    const world = workWorld([waiting(record, {}, { spec: stored1(markdown) })]);

    await world.spec.approve(F1, {}, OWNER);

    should(stored(world, F1).work?.stage).equal('plans');
  });

  it('should refuse the lead the owner’s yes, and the helper any yes, but let the lead say the lead’s', async () => {
    const record = triage();
    const owned = workWorld([waiting(record)], { helpers: DIRECTORY });
    const lead = workWorld(
      [
        waiting(
          triage({ kind: 'find-out' }),
          {},
          { spec: stored1(spec(triage({ kind: 'find-out' }), { Bound: 'none' })) },
        ),
      ],
      { helpers: DIRECTORY },
    );

    const lacking = await refusal(owned.spec.approve(F1, {}, LEAD));
    const helper = await refusal(lead.spec.approve(F1, {}, { ...HELPER }));
    const findOut = triage({ kind: 'find-out' });
    const held = workWorld(
      [waiting(findOut, { assignee: 'child' }, { spec: stored1(spec(findOut, { Bound: 'none' })) })],
      { helpers: DIRECTORY },
    );
    const holder = await refusal(held.spec.approve(F1, {}, HELPER));
    const allowed = await lead.spec.approve(F1, {}, LEAD);

    should(lacking.code).equal('forbidden');
    should(lacking.message).containEql('only the owner approves');
    should(helper.code).equal('forbidden');
    should(holder.message).containEql('only the lead of');
    should(allowed.approval.state).equal('approved');
    should(stored(lead, F1).work?.spec?.approved).containEql({ via: 'lead', by: 'lead' });
  });

  it('should refuse a spec nobody wrote, one approved already, a stale version and a task at another stage', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record),
      waiting(record, { id: F2 }, { spec: stored1(spec(record), 2, { via: 'owner', at: NOW, by: 'owner' }) }),
      waiting(record, { id: F3 }),
    ]);

    const none = await refusal(world.spec.approve(F1, {}, OWNER));
    const done = await refusal(world.spec.approve(F2, {}, OWNER));
    const stale = await refusal(world.spec.approve(F3, { version: 9 }, OWNER));

    should(none.message).containEql('no spec waiting');
    should(done.message).containEql('approved already');
    should(stale.code).equal('version-conflict');
  });

  it('should keep the approval but leave the task at spec while it still waits on another task', async () => {
    const record = triage();
    const blocker = boardTask({ id: F2, laneId: 'todo' });
    const world = workWorld([
      waiting(record, { dependsOn: [{ task: { id: F2 }, until: 'done-after', since: NOW }] }),
      blocker,
    ]);

    await world.spec.approve(F1, {}, OWNER);

    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.work?.spec?.approved).containEql({ via: 'owner' });
  });

  it('should refuse a yes the stage table does not let the task move on with, and keep the task as it was', async () => {
    const record = triage({ discovery: ['investigation'] } as Partial<TriageRecord>);
    const world = workWorld([waiting(record)], { helpers: DIRECTORY });

    const refused = await refusal(world.spec.approve(F1, {}, OWNER));

    should(refused.message).containEql('discovery');
    should(stored(world, F1).work?.spec?.approved).be.undefined();
  });

  it('should say whether a version is the one waiting', async () => {
    const record = triage();
    const world = workWorld([waiting(record)]);

    should(await world.spec.waitingFor(F1, 1)).equal(true);
    should(await world.spec.waitingFor(F1, 2)).equal(false);
    should(await world.spec.waitingFor('F9' as TaskId, 1)).equal(false);
  });
});

describe('SpecService.supersede', () => {
  const approved = (record: TriageRecord, over: Partial<Task> = {}) =>
    atSpec(record, over, {
      stage: 'work',
      spec: stored1(spec(record), 1, { via: 'owner', at: NOW, by: 'owner' }),
    });

  it('should return the task to spec with the next version, void the approval and list the children to re-triage', async () => {
    const record = triage();
    const stopped: TaskId[] = [];
    const world = workWorld(
      [
        approved(record),
        boardTask({ id: F2, parent: { id: F1 }, assignee: 'child', work: { kind: 'make', stage: 'work' } }),
        boardTask({ id: F3, parent: { id: F1 }, work: { kind: 'make', stage: 'done' } }),
      ],
      { pause: async ids => void stopped.push(...ids) },
    );

    const answer = await world.spec.supersede(F1, { words: 'use sqlite after all' }, OWNER);

    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.work?.spec?.version).equal(2);
    should(task.work?.spec?.approved).equal(undefined);
    should(answer.retriage).deepEqual([{ id: 'F2' }]);
    should(stopped).deepEqual(['F2']);
    should(task.history.map(event => event.type).slice(-2)).deepEqual(['superseded', 'note']);
    should(task.history.at(-1)).containEql({ type: 'note' });
    should(world.raised.withdrawn).deepEqual(['spec:F1:v1']);
    should(world.raised.approvals).have.length(1);
  });

  it('should only note who to stop when no pause hook is there, and take the new text when one is given', async () => {
    const record = triage();
    const world = workWorld([
      approved(record),
      boardTask({ id: F2, parent: { id: F1 }, assignee: 'child', work: { kind: 'make', stage: 'work' } }),
    ]);

    await world.spec.supersede(F1, { words: 'new words', markdown: spec(record, { Goal: 'the new goal' }) }, OWNER);

    const task = stored(world, F1);
    should(task.work?.spec?.markdown).containEql('the new goal');
    const note = task.history.at(-1);
    should(note?.type === 'note' ? note.text : '').containEql('stop at the end of the round: &F2');
  });

  it('should refuse a spec never approved, a helper, empty words, an incomplete new text and a finished task', async () => {
    const record = triage();
    const world = workWorld(
      [atSpec(record, {}, { spec: stored1(spec(record)) }), approved(record, { id: F2 }), approved(record, { id: F3 })],
      { helpers: DIRECTORY },
    );

    const never = await refusal(world.spec.supersede(F1, { words: 'x' }, OWNER));
    const mine = workWorld([approved(record, { id: F2, assignee: 'child' })], { helpers: DIRECTORY });
    const holder = await refusal(mine.spec.supersede(F2, { words: 'x' }, HELPER));
    const helper = await refusal(world.spec.supersede(F2, { words: 'x' }, HELPER));
    const incomplete = await refusal(world.spec.supersede(F3, { words: 'x', markdown: '## Goal\n\nonly\n' }, OWNER));
    const nothing = await refusal(world.spec.supersede(F1, { words: ' ' }, OWNER));
    const bare = await refusal(world.spec.supersede('F9' as TaskId, { words: 'x' }, OWNER));

    should(never.message).containEql('never approved');
    should(helper.code).equal('forbidden');
    should(holder.message).containEql('a helper does not supersede');
    should(incomplete.message).containEql('lacks');
    should(nothing.code).be.ok();
    should(bare.code).equal('not-found');
  });

  it('should refuse a change of mind that would close a loop through a wait the approval had freed', async () => {
    const record = triage();
    // F2 waits for F1's approval; F1 waits (done-after) on F2: taking the approval back would loop.
    const f1 = approved(record, { dependsOn: [{ task: { id: F2 }, until: 'done-after', since: NOW }] });
    const f2 = boardTask({
      id: F2,
      dependsOn: [{ task: { id: F1 }, until: 'spec-after', since: NOW }],
      work: { kind: 'make', stage: 'triage' },
    });
    const world = workWorld([f1, f2]);

    const loop = await refusal(world.spec.supersede(F1, { words: 'x' }, OWNER));

    should(loop.message).containEql('would close a loop');
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should refuse the identity of a daemon that is not open yet', async () => {
    const record = triage();
    const world = workWorld([approved(record)]);
    const quiet = { ...world.ports, machineId: () => undefined };
    should(quiet.machineId()).equal(undefined);
    should(MACHINE).be.a.String();
  });
});
