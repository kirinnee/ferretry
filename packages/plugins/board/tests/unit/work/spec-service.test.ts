import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkApproval,
  type WorkBlock,
  livePrs,
  namedOnNote,
  requiredSections,
  triageDepth,
  workSpecOf,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { needsRounds } from '../../../daemon/lib/work/needs-rounds.ts';
import type { HisPress } from '../../../daemon/lib/work/his-press.ts';
import { specEntry } from '../../../daemon/lib/work/spec-service.ts';
import { boardTask, DIRECTORY, MACHINE, NOW, withHistory } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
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
      over[name] ?? (name === 'Decisions' ? '- keep it as it is [rule]' : 'something said'),
      '',
    ]),
    // A make plan says how it fits the open work: these tasks stand beside others that have nothing to do with them.
    '## Fits with the open work',
    '- nothing fits: the other tasks here are about other things',
    '',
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
    work: { kind: record.kind, stage: 'spec', triage: record, topic: TOPIC, ...work },
    ...over,
  });

const stored = (world: ReturnType<typeof workWorld>, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

describe('SpecService.isAsked', () => {
  it('should be a question that is open now: none was raised, one was answered, and one stage further are none', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);
    should(await world.spec.isAsked(stored(world, F1))).be.false();
    await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(await world.spec.isAsked(stored(world, F1))).be.true();
    world.raised.withdrawn.push(specEntry(F1, 1));
    should(await world.spec.isAsked(stored(world, F1))).be.false();
    const task = stored(world, F1);
    should(await world.spec.isAsked({ ...task, work: { ...task.work, stage: 'work' } })).be.false();
  });
});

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
    should(world.raised.approvals[0]).containEql({ version: 1, topic: TOPIC });
    should(specEntry(F1, 1)).equal('spec:F1:v1');
    // The card holds the owner's yes as an open decision block, from the same versioned record.
    should(task.worldBlocks).have.length(1);
    should(task.worldBlocks?.[0]).containEql({ kind: 'decision', on: null, freedBy: 'spec-approval' });
    should(task.worldBlocks?.[0]?.freedAt).equal(undefined);
    should(task.worldBlocks?.[0]?.note).containEql('spec:F1:v1');
  });

  it('should tell the ferret whether the owner sees the question now; the owner who writes it, and one whose Asks is away, hear nothing of it', async () => {
    const record = triage();
    const next = async (options: Parameters<typeof workWorld>[1], caller: BoardCaller = LEAD) =>
      (await workWorld([atSpec(record)], options).spec.write(F1, { markdown: spec(record) }, caller)).next;

    should(await next({ seen: 'nowhere' })).startWith(
      'The owner does NOT see it yet: no open item of yours names &F1.',
    );
    should(await next({ seen: { item: 'A12' } })).containEql('on the item ^A12');
    should(await next({ openFails: 'asks is away' })).equal('Raise no second question about it.');
    should(await next({ seen: 'nowhere' }, OWNER)).equal(undefined);
  });

  it('should store a plan without the template’s remarks to its writer, and with the writer’s own', async () => {
    const record = triage();
    const goal = "<!-- The owner's own words. -->\nStay signed in\n<!-- asked twice -->";
    const yes = stored1(spec(record), 1, { via: 'owner', at: NOW, by: 'owner' });
    const world = workWorld([atSpec(record), atSpec(record, { id: F2 }, { stage: 'work', spec: yes })]);
    await world.spec.write(F1, { markdown: spec(record, { Goal: goal }) }, LEAD);
    await world.spec.supersede(F2, { words: 'on this device', markdown: spec(record, { Goal: goal }) }, OWNER);
    for (const id of [F1, F2])
      should(stored(world, id).work?.spec?.markdown).containEql('## Goal\nStay signed in\n<!-- asked twice -->\n');
  });

  it('should tell the owner’s item the loop decision, and "no loop" as a fact of its own', async () => {
    const record = triage();
    for (const loop of ['yes', 'no'] as const) {
      const loops = new MemoryLoopDecisions('on');
      loops.rows.set('F1', { loop, why: 'easy to see', by: 'ferret', at: NOW });
      const world = workWorld([atSpec(record)], { loops });
      await world.spec.write(F1, { markdown: spec(record) }, LEAD);
      should(world.raised.approvals[0]?.loop).equal(`Loop: ${loop}. easy to see.`);
      should(world.raised.approvals[0]?.noLoop).equal(loop === 'no' ? true : undefined);
    }
    const his = new MemoryLoopDecisions('on');
    his.rows.set('F1', { loop: 'no', why: 'so said', by: 'owner', words: 'no loop', at: NOW });
    const door = workWorld([atSpec(record, { title: 'Stay signed in for weeks' })], { loops: his });
    await door.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(door.raised.approvals[0]?.loop).equal(
      'This is about the sign-in, so I show you the plan first. Loop: no. You said: "no loop".',
    );
    const damaged = workWorld([atSpec(record)], { loops: new MemoryLoopDecisions('unreadable') });
    await damaged.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(damaged.raised.approvals[0]).not.have.any.keys('loop', 'noLoop');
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

  it('should bring the first plans of a task to him on a topic he only named, whatever he said there, and follow the topic after his yes', async () => {
    const record = triage();
    const pinned = [{ id: 'p1', text: 'something said' }];
    const made = atSpec(record, { askedBy: 'agent' }, { topic: TOPIC });
    const put = withHistory(made, [
      ...made.history,
      { seq: made.history.length + 1, at: NOW, type: 'note', text: namedOnNote('#T7'), actor: { kind: 'daemon' } },
    ] as never);
    const asked = async (pins: typeof pinned) => {
      const world = workWorld([put], { topics: { A7: { autonomy: 'own', pinned: pins } } });
      const { approval } = await world.spec.write(F1, { markdown: spec(record) }, LEAD);
      should(approval).containEql({ state: 'waiting-owner', approver: 'owner' });
      should(approval.reasons.map(reason => reason.code)).deepEqual(['topic-asks']);
      return world;
    };
    // An idea pinned there was about the other work, so it does not make this one his idea.
    await asked(pinned);

    const world = await asked([]);
    await world.spec.approve(F1, {}, OWNER);
    await world.spec.supersede(F1, { markdown: spec(record, { Goal: 'a little more' }), words: 'a little more' }, LEAD);
    should(stored(world, F1).work.spec?.version).equal(2);
    should(stored(world, F1).work.spec?.approved).containEql({ via: 'none' });
  });

  it('should bring an act of the four to the owner on a topic left to run on its own, and leave any other act alone', async () => {
    const record = triage({ kind: 'act', size: 'small', risk: { level: 'medium', tags: [] } });
    const steps = spec(record, { Steps: '1. Move them out.\n   Undo: Move them back.' });
    const own = { topics: { A7: { autonomy: 'own' as const, pinned: [] } } };
    const old = workWorld([atSpec(record, { askedBy: 'agent', title: 'Delete the old accounts' })], own);
    const { approval } = await old.spec.write(F1, { markdown: steps }, LEAD);
    should(approval).containEql({ state: 'waiting-owner', approver: 'owner' });
    should(approval.reasons.map(reason => reason.text)).deepEqual([
      'it is about deleting something: such a task always comes to the owner',
    ]);
    should(old.raised.approvals[0]?.loop).equal('This is about deleting something, so I show you the plan first.');

    // The owner's own wish keeps its own reason.
    const his = workWorld([atSpec(record, { askedBy: 'person', title: 'Delete the old accounts' })], own);
    const wished = await his.spec.write(F1, { markdown: steps }, LEAD);
    should(wished.approval.reasons.map(reason => reason.code)).deepEqual(['owner-idea']);

    const sorted = workWorld([atSpec(record, { askedBy: 'agent', title: 'Sort the old accounts' })], own);
    const free = await sorted.spec.write(F1, { markdown: steps }, LEAD);
    should(free.approval).containEql({ state: 'approved', approver: 'none' });
  });

  it('should bring a make task of the four to the owner on such a topic too, whoever had the idea, and leave any other alone', async () => {
    const record = triage({ size: 'small', risk: { level: 'medium', tags: [] } });
    const planOf = async (title: string) => {
      const world = workWorld([atSpec(record, { askedBy: 'agent', title }, { topic: TOPIC })], {
        topics: { A7: { autonomy: 'own', pinned: [] } },
      });
      const { approval } = await world.spec.write(F1, { markdown: spec(record) }, LEAD);
      return { state: approval.state, reasons: approval.reasons.map(reason => reason.text), task: stored(world, F1) };
    };
    const old = await planOf('Delete the old accounts');
    should(old.state).equal('waiting-owner');
    should(old.reasons).deepEqual(['it is about deleting something: such a task always comes to the owner']);
    should(old.task.work?.stage).equal('spec');

    const free = await planOf('Sort the old accounts');
    should(free.state).equal('approved');
    should(free.task.work?.stage).equal('work');
  });

  it('should not ask twice: a part of a task of the four waits for the owner only until the whole has the owner’s yes', async () => {
    const record = triage({ size: 'small', risk: { level: 'medium', tags: [] } });
    const approvedBy = (via: 'owner' | 'none') =>
      stored1(spec(record), 1, { via, at: NOW, ...(via === 'owner' ? { by: 'owner' } : {}) } as WorkApproval);
    const partUnder = async (kind: 'make' | 'act', whole: Partial<WorkBlock>, title = 'Delete the empty accounts') => {
      const its = triage({ kind, size: 'small', risk: { level: 'medium', tags: [] } });
      const above = atSpec(record, { id: F2, askedBy: 'person', title: 'Delete the old accounts' }, whole);
      const part = atSpec(its, { askedBy: 'agent', title, parent: { id: F2 } });
      const world = workWorld([above, part], { topics: { A7: { autonomy: 'own', pinned: [] } } });
      const steps = { Steps: '1. Move them out.\n   Undo: Move them back.' };
      const { approval } = await world.spec.write(F1, { markdown: spec(its, kind === 'act' ? steps : {}) }, LEAD);
      return approval.state;
    };
    for (const kind of ['make', 'act'] as const) {
      should(await partUnder(kind, { topic: TOPIC })).equal('waiting-owner');
      should(await partUnder(kind, { topic: TOPIC, stage: 'work', spec: approvedBy('none') })).equal('waiting-owner');
      should(await partUnder(kind, { topic: TOPIC, stage: 'work', spec: approvedBy('owner') })).equal('approved');
      // A yes to deleting is no yes to money.
      const money = 'Charge the guests';
      should(await partUnder(kind, { topic: TOPIC, stage: 'work', spec: approvedBy('owner') }, money)).equal(
        'waiting-owner',
      );
    }
  });

  it('should not hold what stops the harm of an emergency for a yes, whatever it deletes', async () => {
    const record = triage({ kind: 'act', size: 'small', risk: { level: 'medium', tags: [] } });
    const task = atSpec(record, { askedBy: 'agent', title: 'Delete the broken accounts' }, {
      topic: TOPIC,
      origin: { kind: 'mitigation', of: 'F9' },
    } as Partial<WorkBlock>);
    const world = workWorld([task], { topics: { A7: { autonomy: 'own', pinned: [] } } });
    const steps = spec(record, { Steps: '1. Move them out.\n   Undo: Move them back.' });
    should((await world.spec.write(F1, { markdown: steps }, LEAD)).approval.state).equal('approved');
  });

  it('should ask the owner for an agent idea when the topic has no word yet, and raise NO topic question at the first plan', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], {
      topics: { A7: { autonomy: undefined, pinned: [] } },
    });

    const answer = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['topic-asks']);
    should(world.raised.autonomy).have.length(0);
    should(world.raised.approvals).have.length(1);
  });

  it('should say that the first yes is missing, not that the topic asks, where a topic the owner named says to go on', async () => {
    const record = triage();
    const why = async (autonomy: 'own' | 'ask', facts: object) => {
      const task = atSpec(record, { askedBy: 'agent', facts } as Partial<Task>, { topic: TOPIC });
      const world = workWorld([task], { topics: { A7: { autonomy, pinned: [] } } });
      return (await world.spec.write(F1, { markdown: spec(record) }, LEAD)).approval.reasons[0];
    };
    const asks = 'the topic says ask every time: an agent’s spec comes to the owner';
    should(await why('own', { topicNamed: true })).deepEqual({
      code: 'topic-asks',
      text: 'the owner has not said yes to a plan of this task yet',
    });
    // The topic does say it: that is the reason, before the first yes and after it.
    should((await why('ask', { topicNamed: true }))?.text).equal(asks);
    should((await why('ask', {}))?.text).equal(asks);
    // The ferret's own topic, left to run: nobody is asked.
    should((await why('own', {}))?.code).equal('agent-idea');
  });

  it('should read a spec that names a pinned suggestion as a mix, and a child task as the agent’s idea', async () => {
    const record = triage();
    const pinned = { A7: { autonomy: 'own' as const, pinned: [{ id: 'dark', text: 'dark mode first' }] } };
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], { topics: pinned });

    const mix = await world.spec.write(F1, { markdown: spec(record, { Goal: 'ship Dark Mode   first' }) }, LEAD);

    should(mix.approval.reasons.map(reason => reason.code)).deepEqual(['mix-idea']);
    const child = workWorld(
      [
        atSpec(record, { id: F2, parent: { id: F1 }, askedBy: 'agent' }),
        atSpec(record, { askedBy: 'person' }, { topic: TOPIC }),
      ],
      { topics: { A7: { autonomy: 'own', pinned: [] } } },
    );
    const kid = await child.spec.write(F2, { markdown: spec(record) }, LEAD);
    should(kid.approval.reasons.map(reason => reason.code)).deepEqual(['agent-idea']);
  });

  it('should read an owner-made CHILD as the owner’s idea, and a task no boot has stamped by what its ask says', async () => {
    const record = triage();
    const own = { topics: { A7: { autonomy: 'own' as const, pinned: [] } } };
    const child = workWorld(
      [atSpec(record, { id: F2, parent: { id: F1 }, askedBy: 'person' }), atSpec(record, { askedBy: 'person' })],
      own,
    );
    const kid = await child.spec.write(F2, { markdown: spec(record) }, LEAD);
    should(kid.approval.reasons.map(reason => reason.code)).deepEqual(['owner-idea']);

    // No stored `askedBy`: the ask's source names the owner, so it is his; a source that does not is the agent's.
    const owner = boardTask({ work: { kind: 'make', stage: 'spec', triage: record, topic: TOPIC } });
    const named = { ...owner, askedBy: undefined, ask: { ...owner.ask, source: 'owner via lead jaeda' } } as Task;
    const unnamed = { ...owner, id: F3, askedBy: undefined, ask: { ...owner.ask, source: 'session:lead' } } as Task;
    const stamped = workWorld([named, unnamed], own);
    should((await stamped.spec.write(F1, { markdown: spec(record) }, LEAD)).approval.reasons[0]?.code).equal(
      'owner-idea',
    );
    should((await stamped.spec.write(F3, { markdown: spec(record) }, LEAD)).approval.reasons[0]?.code).equal(
      'agent-idea',
    );
  });

  it('should send a Decisions row marked (new) in any written form to the owner, even on a topic left to run on its own', async () => {
    const record = triage();
    const own = { topics: { A7: { autonomy: 'own' as const, pinned: [] } } };
    for (const decisions of [
      'We will use Redis for the queue (new).',
      '- Use Redis (new), as the lead sees it [lead]',
      'a queue',
    ]) {
      const world = workWorld([atSpec(record, { askedBy: 'agent' })], own);
      const answer = await world.spec.write(F1, { markdown: spec(record, { Decisions: decisions }) }, LEAD);
      should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['new-decision']);
      should(answer.approval.state).equal('waiting-owner');
    }
    const settled = workWorld([atSpec(record, { askedBy: 'agent' })], own);
    const none = await settled.spec.write(F1, { markdown: spec(record, { Decisions: '- keep sqlite [lead]' }) }, LEAD);
    should(none.approval.approver).equal('none');
  });

  // Each Steps text is read by Board's own Markdown parser as a code block (or as no step's own line) in the "ask" rows.
  it.each([
    ['a plain step with its Undo line', '1. Move the marker.\n   Undo: Move the marker back.', 'approved'],
    [
      'ten steps in the taught form (three spaces before Undo)',
      Array.from({ length: 10 }, (_, n) => `${n + 1}. Move marker ${n + 1}.\n   Undo: Move it back ${n + 1}.`).join(
        '\n',
      ),
      'approved',
    ],
    ['a tight step with an unindented Undo line', '1. Move the marker.\nUndo: Move the marker back.', 'approved'],
    ['a nested "- Undo:" line', '1. Move the marker.\n   - Undo: Move the marker back.', 'approved'],
    ['a loose step with a single marker tab', '1.\tMove the marker.\n\n       Undo: Move the marker back.', 'approved'],
    ['a loose step with two marker spaces', '1.  Move the marker.\n\n       Undo: Move the marker back.', 'approved'],
    [
      'an Undo indented less than the step words after a blank line',
      '1. Move the marker.\n\n  Undo: Move the marker back.',
      'asks',
    ],
    [
      'a Check bullet left of the words, then an Undo in its code block',
      '1. Move the marker.\n- Check: it moved.\n\n      Undo: Move the marker back.',
      'asks',
    ],
    ['a thematic break as the step words', '  1. ***\n    Undo: Move the marker back.', 'asks'],
    [
      'a step indented under the one before it',
      '1. Move the marker.\n   Undo: Move the marker back.\n   2. Tell the team.\n\n       Undo: Tell them again.',
      'asks',
    ],
    ['two marker tabs', '1.\t\tMove the marker.\n\n        Undo: Move the marker back.', 'asks'],
    ['a fence opened on the step line', '1. ```\n   Undo: Move the marker back.', 'asks'],
    ['a tilde fence with words on the step line', '1. ~~~ Move it\n   Undo: Move the marker back.', 'asks'],
    ['a nested bullet with wide padding', '1. Move the marker.\n   -      Undo: Move the marker back.', 'asks'],
    ['a nested bullet with two tabs', '1. Move the marker.\n   -\t\tUndo: Move the marker back.', 'asks'],
    ['a heading as the step, no blank line', '1. # Move the marker\n        Undo: Move the marker back.', 'asks'],
  ] as const)('should read %s', async (_shape, steps, answered) => {
    const record = triage({ kind: 'act' });
    const world = workWorld([atSpec(record, { askedBy: 'agent' })], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });
    const answer = await world.spec.write(F1, { markdown: spec(record, { Steps: steps }) }, LEAD);
    should(answer.approval.approver).equal(answered === 'approved' ? 'none' : 'owner');
    should(answer.approval.state).equal(answered === 'approved' ? 'approved' : 'waiting-owner');
    const codes = answer.approval.reasons.map(reason => reason.code);
    should(codes.includes('step-without-undo')).equal(answered === 'asks');
  });

  it('should send an act step with no undo clause to the owner on a topic left to run on its own', async () => {
    const record = triage({ kind: 'act' });
    const world = workWorld([atSpec(record, { askedBy: 'agent' })], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });

    const answer = await world.spec.write(
      F1,
      { markdown: spec(record, { Steps: '1. Drop the prod table\n\nundo: none' }) },
      LEAD,
    );

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['step-without-undo']);
  });

  it('should run a reversible mitigation of an emergency on, and still ask for a step that cannot be undone', async () => {
    const record = triage({ kind: 'act', emergency: true, risk: { level: 'high', tags: ['prod'] } });
    const mitigating = { origin: { kind: 'mitigation' as const, of: 'F9' } };
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, mitigating)]);

    const reversible = await world.spec.write(
      F1,
      { markdown: spec(record, { Steps: '1. scale the pool up\n   - undo: scale it back down' }) },
      LEAD,
    );
    const hard = workWorld([atSpec(record, { askedBy: 'agent' }, mitigating)]);
    const point = await hard.spec.write(F1, { markdown: spec(record, { Steps: '1. drop the cache (no undo)' }) }, LEAD);

    should(reversible.approval).containEql({ state: 'approved', approver: 'none' });
    should(reversible.approval.reasons.map(reason => reason.code)).deepEqual(['emergency-mitigation']);
    should(stored(world, F1).work?.stage).equal('work');
    should(point.approval.reasons.map(reason => reason.code)).deepEqual(['step-without-undo']);
  });

  it('should ask the owner when a discovery ended at its bound, whatever the idea', async () => {
    const record = triage();
    const discovery = {
      outcome: { outcome: 'inconclusive' as const, learned: 'too big', options: ['widen-bound' as const] },
      assumptions: [],
    };
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { discovery })], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });

    const answer = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['crossed-bound']);
  });

  it('should tell the owner when the task has no topic to ask on, and when the question could not be raised', async () => {
    const record = triage();
    const bare = workWorld([atSpec(record, {}, { topic: undefined })]);
    const answer = await bare.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(answer.approval.state).equal('waiting-owner');
    should(bare.raised.approvals).have.length(0);
    should(stored(bare, F1).history.at(-1)).containEql({ type: 'note' });
    should((stored(bare, F1).history.at(-1) as { text: string }).text).containEql('no topic');

    const broken = workWorld([atSpec(record)]);
    const specs = broken.spec as unknown as { asks: { approval: () => Promise<void> } };
    specs.asks.approval = async () => {
      throw new Error('asks is down');
    };
    await broken.spec.write(F1, { markdown: spec(record) }, LEAD);
    should((stored(broken, F1).history.at(-1) as { text: string }).text).containEql('asks is down');
    should(stored(broken, F1).work?.spec?.version).equal(1);
    // A note that cannot be written is never thrown over the write it follows.
    const lost = workWorld([atSpec(record)]);
    const lostSpecs = lost.spec as unknown as { asks: { approval: () => Promise<void> }; host: unknown };
    lostSpecs.asks.approval = async () => {
      throw new Error('asks is down');
    };
    let writes = 0;
    const board = lost.board as unknown as { write: (...args: unknown[]) => Promise<unknown> };
    lostSpecs.host = Object.create(lost.board, {
      write: {
        value: async (...args: unknown[]) => {
          writes += 1;
          if (writes > 1) throw new Error('disk');
          return await board.write(...args);
        },
      },
    });
    should(await lost.spec.write(F1, { markdown: spec(record) }, LEAD)).be.ok();
    // A task that is gone by the time the note is written gets none.
    const gone = workWorld([atSpec(record)]);
    const goneSpecs = gone.spec as unknown as { asks: { approval: () => Promise<void> } };
    goneSpecs.asks.approval = async () => {
      gone.store.cards.delete(F1);
      throw new Error('asks is down');
    };
    should(await gone.spec.write(F1, { markdown: spec(record) }, LEAD)).be.ok();
    should(gone.store.cards.has(F1)).equal(false);
  });

  it('should answer a delivery that lost the race to its own copy with the copy’s answer', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, {}, { spec: stored1(spec(record)) })]);
    const first = await world.spec.change(F1, { version: 1, text: 'smaller' }, OWNER, 'answer-1');
    // The copy committed between this delivery's first look and its write: the first look finds nothing, the write finds the copy.
    const real = world.store.replayed.bind(world.store);
    let looks = 0;
    world.store.replayed = async stamp => {
      looks += 1;
      return looks === 1 ? undefined : await real(stamp);
    };

    const second = await world.spec.change(F1, { version: 1, text: 'smaller' }, OWNER, 'answer-1');

    should(second.approval).deepEqual(first.approval);
    should(stored(world, F1).history.filter(event => event.type === 'note')).have.length(1);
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

    const free = await bounded.spec.write(
      F1,
      { markdown: spec(record, { Bound: 'Time: 2 hours\nMoney: none' }) },
      LEAD,
    );
    const asked = await unbounded.spec.write(F1, { markdown: spec(record, { Bound: 'none' }) }, LEAD);

    should(free.approval).containEql({ state: 'approved', approver: 'none' });
    should(asked.approval).containEql({ state: 'waiting-lead', approver: 'lead' });
  });

  it('should raise the topic’s word once when work starts on a spec that needs no yes, and ask no approval', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    const world = workWorld(
      [atSpec(record, {}, { topic: TOPIC }), { ...atSpec(record, {}, { topic: TOPIC }), id: F2 }],
      {
        topics: { A7: { autonomy: undefined, pinned: [] } },
      },
    );

    const first = await world.spec.write(F1, { markdown: spec(record, { Bound: 'Time: 2 hours' }) }, LEAD);
    await world.spec.write(F2, { markdown: spec(record, { Bound: 'Time: 2 hours' }) }, LEAD);

    should(first.approval).containEql({ state: 'approved', approver: 'none' });
    should(stored(world, F1).work?.stage).equal('work');
    should(world.raised.autonomy).have.length(0);
    should(world.raised.approvals).have.length(0);
  });

  it('should leave a note, and still approve the plan, when the topic’s question cannot be raised after the second yes', async () => {
    const record = triage();
    const waitingOn = (over: Partial<Task> = {}) => atSpec(record, over, { spec: stored1(spec(record)), topic: TOPIC });
    const world = workWorld([waitingOn(), waitingOn({ id: F2 })], {
      topics: { A7: { autonomy: undefined, pinned: [] } },
      autonomyFails: 'Asks is down',
    });

    await world.spec.approve(F1, { version: 1 }, OWNER);
    const approved = await world.spec.approve(F2, { version: 1 }, OWNER);

    should(approved.approval.state).equal('approved');
    const note = stored(world, F2).history.at(-1);
    should(note).containEql({ type: 'note' });
    should((note as { text: string }).text).containEql(
      'the lead of this topic could not be told that its owner may let it go on: Asks is down',
    );
  });

  it('should read a Bound that says none in a list, or with a label, as no bound', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    for (const bound of ['- None', '* **Time:** none\n* **Rounds:** none', '1. unbounded']) {
      const world = workWorld([atSpec(record)]);
      const answer = await world.spec.write(F1, { markdown: spec(record, { Bound: bound }) }, LEAD);
      should(answer.approval).containEql({ state: 'waiting-lead', approver: 'lead' });
    }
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

  describe('the topic’s own word ("keep going on its own / ask me every time")', () => {
    const topicOf = (autonomy?: 'own' | 'ask') => ({ topics: { A7: { autonomy, pinned: [] } } });
    const twoPlans = (autonomy?: 'own' | 'ask') => {
      const record = triage();
      return workWorld(
        [waiting(record, {}, { topic: TOPIC }), { ...waiting(record, {}, { topic: TOPIC }), id: F2 }],
        topicOf(autonomy),
      );
    };

    it('should not be asked with the owner’s yes to the FIRST plan of a topic', async () => {
      const record = triage();
      const world = workWorld([waiting(record, {}, { topic: TOPIC })], topicOf());

      await world.spec.approve(F1, { version: 1 }, OWNER);

      should(world.raised.autonomy).have.length(0);
    });

    it('should be asked once, after the owner’s yes to the SECOND plan of the topic', async () => {
      const world = twoPlans();

      await world.spec.approve(F1, { version: 1 }, OWNER);
      should(world.raised.autonomy).have.length(0);
      await world.spec.approve(F2, { version: 1 }, OWNER);

      should(world.raised.autonomy.map(each => each.topic.id)).deepEqual(['A7']);
    });

    it('should be answered by the word said on the topic itself, and by no other write of the topic', async () => {
      const record = triage();
      const topics: Record<string, { autonomy: 'own' | 'ask' | undefined; pinned: [] }> = {
        A7: { autonomy: undefined, pinned: [] },
      };
      const world = workWorld(
        [waiting(record, {}, { topic: TOPIC }), { ...waiting(record, {}, { topic: TOPIC }), id: F2 }],
        { topics },
      );
      const closed = () => world.raised.closed.filter(each => each.entry === 'autonomy:A7');
      topics.A7 = { autonomy: 'ask', pinned: [] };
      // Nothing was asked yet.
      await world.spec.wordSaid(TOPIC);
      topics.A7 = { autonomy: undefined, pinned: [] };
      await world.spec.approve(F1, { version: 1 }, OWNER);
      await world.spec.approve(F2, { version: 1 }, OWNER);
      await world.spec.wordSaid(TOPIC);
      should(closed()).have.length(0);

      topics.A7 = { autonomy: 'ask', pinned: [] };
      await world.spec.wordSaid(TOPIC);
      await world.spec.wordSaid(TOPIC);
      should(closed()).deepEqual([
        { entry: 'autonomy:A7', reason: 'withdrawn', note: 'You said on the topic how it runs.' },
      ]);
    });

    it('should leave the question alone when the owner answers it at the very moment the topic is written', async () => {
      const record = triage();
      const topics: Record<string, { autonomy: 'own' | undefined; pinned: [] }> = {
        A7: { autonomy: undefined, pinned: [] },
      };
      const world = workWorld(
        [waiting(record, {}, { topic: TOPIC }), { ...waiting(record, {}, { topic: TOPIC }), id: F2 }],
        { topics, answeringNow: true },
      );
      await world.spec.approve(F1, { version: 1 }, OWNER);
      await world.spec.approve(F2, { version: 1 }, OWNER);
      should(world.raised.autonomy).have.length(1);
      topics.A7 = { autonomy: 'own', pinned: [] };
      await world.spec.wordSaid(TOPIC);
      should(world.raised.closed.filter(each => each.entry === 'autonomy:A7')).have.length(0);
    });

    it('should count the first plan whatever became of its task: finished long ago, its yes still makes the next one the second', async () => {
      const record = triage();
      const yes = { via: 'owner' as const, by: 'owner', at: '2026-12-01T00:00:00.000Z' };
      const world = workWorld(
        [
          {
            ...atSpec(record, {}, { topic: TOPIC, stage: 'done', spec: stored1(spec(record), 1, yes as never) }),
            id: F1,
          },
          { ...waiting(record, {}, { topic: TOPIC }), id: F2 },
        ],
        topicOf(),
      );

      await world.spec.approve(F2, { version: 1 }, OWNER);

      should(world.raised.autonomy.map(each => each.topic.id)).deepEqual(['A7']);
    });

    it('should count a plan that stands under a CHILD task: its top task holds the topic', async () => {
      const record = triage();
      const yes = { via: 'owner' as const, by: 'owner', at: '2026-12-01T00:00:00.000Z' };
      const world = workWorld(
        [
          atSpec(record, {}, { topic: TOPIC }),
          {
            ...atSpec(
              record,
              {},
              { stage: 'work', spec: stored1(spec(record), 1, yes as never), topic: undefined as never },
            ),
            id: F3,
            parent: { id: F1 } as never,
          },
          { ...waiting(record, {}, { topic: TOPIC }), id: F2 },
        ],
        topicOf(),
      );

      await world.spec.approve(F2, { version: 1 }, OWNER);

      should(world.raised.autonomy.map(each => each.topic.id)).deepEqual(['A7']);
    });

    it('should not count a plan whose parent cannot be found: it belongs to no topic', async () => {
      const record = triage();
      const yes = { via: 'owner' as const, by: 'owner', at: '2026-12-01T00:00:00.000Z' };
      const world = workWorld(
        [
          {
            ...atSpec(
              record,
              {},
              { stage: 'work', spec: stored1(spec(record), 1, yes as never), topic: undefined as never },
            ),
            id: F3,
            parent: { id: 'F99' } as never,
          },
          { ...waiting(record, {}, { topic: TOPIC }), id: F2 },
        ],
        topicOf(),
      );

      await world.spec.approve(F2, { version: 1 }, OWNER);

      should(world.raised.autonomy).have.length(0);
    });

    it('should never be asked on the project’s standing approvals topic: a word there would hold for every plan of the project', async () => {
      const record = triage();
      const standing = { ferret: 'board', id: 'A900' } as const;
      const world = workWorld(
        [waiting(record, {}, { topic: standing }), { ...waiting(record, {}, { topic: standing }), id: F2 }],
        { topics: { A900: { autonomy: undefined, pinned: [] } } },
      );

      await world.spec.approve(F1, { version: 1 }, OWNER);
      await world.spec.approve(F2, { version: 1 }, OWNER);

      should(world.raised.autonomy).have.length(0);
    });

    it('should ask about the topic a joined one leads to, and end the question that was about the joined one alone, also when that cannot be ended', async () => {
      const record = triage();
      const world = workWorld(
        [waiting(record, {}, { topic: TOPIC }), { ...waiting(record, {}, { topic: TOPIC }), id: F2 }],
        { topics: { A4: { autonomy: undefined, pinned: [] } }, endsAt: { A7: 'A4' }, autonomyWithdrawFails: true },
      );

      await world.spec.approve(F1, { version: 1 }, OWNER);
      await world.spec.approve(F2, { version: 1 }, OWNER);

      // Ending the joined topic's question failed and nothing broke: the owner is asked about the topic it stands on now.
      should(world.raised.autonomy).have.length(1);
      should(world.raised.withdrawn).not.containEql('autonomy:A7');
    });

    it('should read a word given on the standing topic before this rule as "ask", and close the question still open there', async () => {
      const record = triage();
      const standing = { ferret: 'board', id: 'A900' } as const;
      const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: standing })], {
        topics: { A900: { autonomy: 'own', pinned: [] } },
      });

      // A ferret's plan on the standing topic still comes to the owner, though 'own' is stored there.
      await world.spec.write(F1, { markdown: spec(record) }, LEAD);
      should(world.raised.approvals).have.length(1);
      await world.spec.approve(F1, { version: 1 }, OWNER);
      should(world.raised.withdrawn).containEql('autonomy:A900');
      // Closed WITH a sentence that says why, and as withdrawn: never counted as a yes.
      const closed = world.raised.closed.find(each => each.entry === 'autonomy:A900');
      should(closed?.reason).equal('withdrawn');
      should(closed?.note).containEql('No longer asked here');
    });

    it('should not be asked again when its agenda was raised already, in any state', async () => {
      const record = triage();
      const world = workWorld(
        [
          waiting(record, {}, { topic: TOPIC }),
          { ...waiting(record, {}, { topic: TOPIC }), id: F2 },
          { ...waiting(record, {}, { topic: TOPIC }), id: F3 },
        ],
        topicOf(),
      );
      await world.spec.approve(F1, { version: 1 }, OWNER);
      await world.spec.approve(F2, { version: 1 }, OWNER);
      should(world.raised.autonomy).have.length(1);
      // The owner closed it without a pick (the list of open ones is empty again, the raise is remembered): a later yes finds the
      // old agenda and raises nothing. Without the keyed look the third yes would raise it a second time.
      world.raised.autonomy.length = 0;

      await world.spec.approve(F3, { version: 1 }, OWNER);

      should(stored(world, F3).work?.stage).equal('work');
      should(world.raised.autonomy).have.length(0);
    });

    it('should never be asked again once the topic has a word', async () => {
      const world = twoPlans('own');

      await world.spec.approve(F1, { version: 1 }, OWNER);
      await world.spec.approve(F2, { version: 1 }, OWNER);

      should(world.raised.autonomy).have.length(0);
    });
  });

  it('should close the question as APPROVED, never as withdrawn: the Log names how the agenda ended', async () => {
    const record = triage();
    const world = workWorld([waiting(record)]);

    await world.spec.approve(F1, { version: 1 }, OWNER);

    should(world.raised.closed).deepEqual([{ entry: 'spec:F1:v1', reason: 'approved' }]);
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

  it('should tell the lead who changed the plan that the owner does not see the new version yet, and still what to re-triage', async () => {
    const record = triage();
    const child = boardTask({ id: F2, parent: { id: F1 }, assignee: 'child', work: { kind: 'make', stage: 'work' } });
    const world = workWorld([approved(record), child], { seen: 'nowhere' });

    const answer = await world.spec.supersede(F1, { words: 'use sqlite after all' }, LEAD);

    should(answer.next).startWith('The owner does NOT see it yet: no open item of yours names &F1.');
    should(answer.retriage).deepEqual([{ id: 'F2' }]);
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

describe('SpecService.supersede: what a change of mind carries over', () => {
  const approved = (record: TriageRecord, over: Partial<Task> = {}, work: Partial<WorkBlock> = {}) =>
    atSpec(record, over, {
      stage: 'built',
      spec: stored1(spec(record), 1, { via: 'owner', at: NOW, by: 'owner' }),
      milestones: { builtAt: NOW, provenAt: NOW },
      ...work,
    });
  const own = { topics: { A7: { autonomy: 'own' as const, pinned: [] } } };

  it('should approve a replacement that needs no yes inside its own write, never leaving it at spec with nobody to say yes', async () => {
    const record = triage();
    const world = workWorld([approved(record, { askedBy: 'agent' })], own);

    const answer = await world.spec.supersede(F1, { words: 'smaller scope' }, OWNER);

    const task = stored(world, F1);
    should(answer.approval).containEql({ state: 'approved', approver: 'none' });
    should(task.work?.stage).equal('work');
    should(task.work?.spec).containEql({ version: 2 });
    should(task.work?.spec?.approved).containEql({ via: 'none' });
    should(world.raised.approvals).have.length(0);
    should(task.worldBlocks ?? []).deepEqual([]);
  });

  it('should keep the old build and proof as history and stand the new version on none of it', async () => {
    const record = triage();
    const world = workWorld([approved(record)]);

    await world.spec.supersede(F1, { words: 'new words' }, OWNER);

    const work = stored(world, F1).work;
    should(work?.stage).equal('spec');
    should(work?.milestones).deepEqual({ earlier: [{ version: 1, builtAt: NOW, provenAt: NOW }] });
    should(work?.proof).equal(undefined);
    // A second change of mind adds to the history and never drops it.
    await world.spec.approve(F1, {}, OWNER);
    await world.spec.supersede(F1, { words: 'again' }, OWNER);
    should(stored(world, F1).work?.milestones).deepEqual({ earlier: [{ version: 1, builtAt: NOW, provenAt: NOW }] });
  });

  it('should keep nothing from a version that was never built, and a milestone of one half only', async () => {
    const record = triage();
    const world = workWorld([
      approved(record, {}, { stage: 'work', milestones: undefined }),
      approved(record, { id: F2 }, { milestones: { provenAt: NOW } }),
    ]);

    await world.spec.supersede(F1, { words: 'x' }, OWNER);
    await world.spec.supersede(F2, { words: 'x' }, OWNER);

    should(stored(world, F1).work?.milestones).equal(undefined);
    should(stored(world, F2).work?.milestones).deepEqual({ earlier: [{ version: 1, provenAt: NOW }] });
  });

  it('should hold a replacement that moves a find-out’s bound for the owner, however the topic runs', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    const world = workWorld(
      [
        approved(
          record,
          { askedBy: 'agent' },
          { stage: 'work', spec: stored1(spec(record, { Bound: 'Time: 2 hours' }), 1, { via: 'none', at: NOW }) },
        ),
      ],
      own,
    );

    const answer = await world.spec.supersede(
      F1,
      { words: 'it needs more time', markdown: spec(record, { Bound: 'Time: 40 hours' }) },
      OWNER,
    );

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['crossed-bound']);
    should(stored(world, F1).work?.spec).containEql({ version: 2, boundCrossed: true });
    // A rewrite of that version keeps the crossing until a yes settles it.
    await world.spec.write(F1, { markdown: spec(record, { Bound: 'Time: 40 hours\nMoney: none' }) }, LEAD);
    should(stored(world, F1).work?.spec).containEql({ version: 3, boundCrossed: true });
  });
});

describe('SpecService: ONE reader of the Bound section, at the service entry points', () => {
  const own = { topics: { A7: { autonomy: 'own' as const, pinned: [] } } };
  const fence = '```';
  /** A find-out spec whose LAST section is `## Bound` holding `bound` (an unclosed fence there swallows nothing else). */
  const boundLast = (record: TriageRecord, bound: string): string =>
    `${spec(record, { Bound: 'Time: 1 minutes' }).replace(/## Bound\n[\s\S]*?\n\n(?=## )/u, '')}\n## Bound\n\n${bound}\n`;
  const record = triage({ kind: 'find-out', discovery: null });
  const approved = (over: Partial<Task>, work: Partial<WorkBlock>) =>
    atSpec(record, over, { stage: 'built', milestones: { builtAt: NOW, provenAt: NOW }, ...work });

  it('should ask the lead for a Bound that holds a fence on any line, even one opened after a comment, and run the strict one', async () => {
    for (const bound of [
      `<!-- sample --> ${fence}text\nTime: 20 minutes`,
      `<!-- sample --> ${fence}\nTime: 20 minutes\n${fence}`,
      `Time: 20 minutes\n<!-- sample --> ${fence}text`,
      `${fence}\nTime: 20 minutes\n${fence}`,
    ]) {
      const world = workWorld([atSpec(record)]);
      const answer = await world.spec.write(F1, { markdown: boundLast(record, bound) }, LEAD);
      should([bound, answer.approval.state, answer.approval.approver]).deepEqual([bound, 'waiting-lead', 'lead']);
      should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['discovery-no-bound']);
    }
    const strict = workWorld([atSpec(record)]);
    const free = await strict.spec.write(F1, { markdown: boundLast(record, 'Time: 20 minutes') }, LEAD);
    should(free.approval).containEql({ state: 'approved', approver: 'none' });
  });

  it('should hold a replacement that drops the cap behind a fence for the owner, and one that keeps it (a spelling of it) for no one', async () => {
    const approvedAt = (bound: string) =>
      approved(
        { askedBy: 'agent' },
        { stage: 'work', spec: stored1(spec(record, { Bound: bound }), 1, { via: 'none', at: NOW }) },
      );
    const replace = async (bound: string) => {
      const world = workWorld([approvedAt('Time: 20 minutes')], own);
      const answer = await world.spec.supersede(
        F1,
        { words: 'again', markdown: spec(record, { Bound: bound }) },
        OWNER,
      );
      return { answer, world };
    };

    for (const moved of [
      `${fence}\nTime: 20 minutes\n${fence}`,
      `<!-- sample --> ${fence}text\nTime: 20 minutes\n${fence}`,
      'as long as needed',
      'Time: 20 minutes\nTime: 20 minutes',
      'Time: 40 minutes',
    ]) {
      const { answer, world } = await replace(moved);
      should([moved, answer.approval.state, answer.approval.reasons.map(reason => reason.code)]).deepEqual([
        moved,
        'waiting-owner',
        ['crossed-bound'],
      ]);
      should(stored(world, F1).work?.spec).containEql({ version: 2, boundCrossed: true });
    }
    // the same cap, spelled again, is no crossing: the strict replacement runs on without a yes
    const { answer, world } = await replace('time: 20 MINUTES\nMoney: none');
    should(answer.approval).containEql({ state: 'approved', approver: 'none' });
    should(stored(world, F1).work?.spec?.boundCrossed).equal(undefined);
  });

  it('should hold a supersede that removes the Bound section altogether for the owner', async () => {
    const world = workWorld(
      [
        approved(
          { askedBy: 'agent' },
          { stage: 'work', spec: stored1(spec(record, { Bound: 'Time: 20 minutes' }), 1, { via: 'none', at: NOW }) },
        ),
      ],
      own,
    );

    const markdown = spec(record).replace(/## Bound\n[\s\S]*?\n\n(?=## )/u, '');
    // a spec with no Bound fails the find-out template: it is refused, never read as "no cap"
    await refusal(world.spec.supersede(F1, { words: 'again', markdown }, OWNER));
  });
});

describe('SpecService.change and park: the owner’s other answers, once per answer', () => {
  const waiting = (record: TriageRecord) => atSpec(record, {}, { spec: stored1(spec(record)) });

  it('should note the owner’s change once whoever delivers it, and leave the spec waiting', async () => {
    const record = triage();
    const world = workWorld([waiting(record)]);

    const first = await world.spec.change(F1, { version: 1, text: 'smaller' }, OWNER, 'answer-1');
    const again = await world.spec.change(F1, { version: 1, text: 'smaller' }, OWNER, 'answer-1');

    const task = stored(world, F1);
    should(again.approval).deepEqual(first.approval);
    should(task.history.filter(event => event.type === 'note')).have.length(1);
    should((task.history.at(-1) as { text: string }).text).containEql('smaller');
    should(task.work?.stage).equal('spec');
    should(task.worldBlocks?.filter(block => block.freedAt === undefined)).have.length(1);
    // No words is no colon; an answer that is a different request is a second note.
    await world.spec.change(F1, { version: 1 }, OWNER, 'answer-2');
    should((stored(world, F1).history.at(-1) as { text: string }).text).not.containEql(':');
  });

  it('should end the question as CHANGES ASKED on the owner’s change and as NOT NOW on Not now (never "answered")', async () => {
    const record = triage();
    const world = workWorld([waiting(record), atSpec(record, { id: F2 }, { spec: stored1(spec(record)) })]);

    await world.spec.change(F1, { version: 1, text: 'smaller' }, OWNER, 'answer-1');
    await world.spec.park(F2, { version: 1 }, OWNER, 'answer-2');

    should(world.raised.closed).deepEqual([
      { entry: specEntry(F1, 1), reason: 'changes-asked' },
      { entry: specEntry(F2, 1), reason: 'not-now' },
    ]);
  });

  it('should refuse an answer to a version that was replaced, or one that is not waiting, and write nothing', async () => {
    const record = triage();
    const world = workWorld([
      waiting(record),
      atSpec(record, { id: F2 }, { spec: stored1(spec(record), 1, { via: 'owner', at: NOW, by: 'owner' }) }),
      atSpec(record, { id: F3 }),
    ]);

    const stale = await refusal(world.spec.change(F1, { version: 3 }, OWNER, 'a'));
    const done = await refusal(world.spec.park(F2, { version: 1 }, OWNER, 'b'));
    const none = await refusal(world.spec.park(F3, { version: 1 }, OWNER, 'c'));

    should(stale.code).equal('version-conflict');
    should(done.message).containEql('no spec waiting');
    should(none.message).containEql('no spec waiting');
    should(stored(world, F1).history.filter(event => event.type === 'note')).have.length(0);
  });

  it('should park the task once on "Not now", free the decision block and answer a replay with the first answer', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);
    await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    const first = await world.spec.park(F1, { version: 1 }, OWNER, 'answer-1');
    const again = await world.spec.park(F1, { version: 1 }, OWNER, 'answer-1');

    const task = stored(world, F1);
    should(task.work?.stage).equal('parked');
    should(task.history.filter(event => event.type === 'staged' && event.to === 'parked')).have.length(1);
    should(task.worldBlocks?.every(block => block.freedAt !== undefined)).equal(true);
    should(again.approval).deepEqual(first.approval);
  });

  it('should refuse a park the stage table does not allow, and keep the task as it was', async () => {
    const record = triage();
    const untriaged = boardTask({ work: { kind: 'make', stage: 'spec', topic: TOPIC, spec: stored1(spec(record)) } });
    const world = workWorld([untriaged]);

    const refused = await refusal(world.spec.park(F1, { version: 1 }, OWNER, 'x'));

    should(refused.message).containEql('triage');
    should(stored(world, F1).work?.stage).equal('spec');
  });
});

describe('SpecService: the decision block follows the yes', () => {
  it('should free the decision block when the owner says yes, and replace it with a new one for the next version', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);
    await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    await world.spec.write(F1, { markdown: spec(record, { Goal: 'a changed goal' }) }, LEAD);

    const open = stored(world, F1).worldBlocks ?? [];
    should(open.filter(block => block.freedAt === undefined).map(block => block.note)).have.length(1);
    should(open.filter(block => block.freedAt !== undefined)).have.length(1);

    await world.spec.approve(F1, {}, OWNER);

    should(stored(world, F1).worldBlocks?.every(block => block.freedAt !== undefined)).equal(true);
  });
});

describe('a PR linked by hand carries the spec version it is linked under', () => {
  it('should stamp the version that stands, and none on a task with no spec', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record, {}, { stage: 'work', spec: stored1(spec(record), 2, { via: 'owner', at: NOW, by: 'owner' }) }),
      boardTask({ id: F2 }),
    ]);
    const url = 'https://github.com/o/r/pull/7';

    const linked = await world.board.act(F1, { action: 'link', pr: url }, OWNER);
    const bare = await world.board.act(F2, { action: 'link', pr: url }, OWNER);

    should(linked.card.links.prs[0]?.specVersion).equal(2);
    should(bare.card.links.prs[0]?.specVersion).equal(undefined);
  });
});

describe('SpecService.approvalState: where the yes stands NOW, for a label and a button', () => {
  it('after a replacement (write v1, approve v1, supersede to v2) offers the yes for version 2, and says so by version', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, {}, { stage: 'spec' })]);
    await world.spec.write(F1, { markdown: spec(record) }, OWNER);
    await world.spec.approve(F1, { version: 1 }, OWNER);
    should(await world.spec.approvalState(F1, OWNER)).containEql({ version: 1, state: 'approved', canApprove: false });

    await world.spec.supersede(F1, { words: 'use sqlite after all' }, OWNER);

    const now = await world.spec.approvalState(F1, OWNER);
    should(now).containEql({ version: 2, stage: 'spec', state: 'waiting-owner', approver: 'owner', canApprove: true });
    should(now.reasons.length).be.above(0);
  });

  it('names the agenda that is the yes to the version the task holds now, and none once it is approved or no yes is awaited', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, {}, { stage: 'spec' })]);
    should((await world.spec.approvalState(F1, OWNER)).agenda).be.undefined();
    await world.spec.write(F1, { markdown: spec(record) }, OWNER);
    const first = (await world.spec.approvalState(F1, OWNER)).agenda;
    should(first).be.a.String();
    // A new version is a new question: the agenda of version 1 is not the yes to version 2.
    await world.spec.write(F1, { markdown: spec(record) }, OWNER);
    const second = (await world.spec.approvalState(F1, OWNER)).agenda;
    should(second).be.a.String();
    should(second).not.equal(first);
    await world.spec.approve(F1, { version: 2 }, OWNER);
    should((await world.spec.approvalState(F1, OWNER)).agenda).be.undefined();
  });

  it('names no agenda while the yes is the lead’s to say: the owner has no question open', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    const world = workWorld([atSpec(record)]);
    await world.spec.write(F1, { markdown: spec(record, { Bound: 'none' }) }, LEAD);
    const now = await world.spec.approvalState(F1, OWNER);
    should(now).containEql({ state: 'waiting-lead', approver: 'lead' });
    should(now.agenda).be.undefined();
  });

  it('says no agenda, and still the state, when Asks cannot say which one is open', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, {}, { stage: 'spec' })], { openFails: 'asks is down' });
    await world.spec.write(F1, { markdown: spec(record) }, OWNER);
    const now = await world.spec.approvalState(F1, OWNER);
    should(now).containEql({ state: 'waiting-owner', canApprove: true });
    should(now.agenda).be.undefined();
  });

  it('offers no yes for a spec parked at version 1: the approve route would refuse it', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, {}, { stage: 'parked', spec: stored1(spec(record)) })]);
    should(await world.spec.approvalState(F1, OWNER)).containEql({
      version: 1,
      stage: 'parked',
      state: 'none',
      canApprove: false,
    });
    await refusal(world.spec.approve(F1, { version: 1 }, OWNER));
  });

  it('reads the stored task, not its history window: a task with no events still says waiting-owner', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, { history: [] }, { spec: stored1(spec(record)) })]);
    should(await world.spec.approvalState(F1, OWNER)).containEql({ state: 'waiting-owner', canApprove: true });
  });

  it('says a helper cannot say the owner’s yes, a task with no spec has none, and a yes that needed none is approved', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record, {}, { spec: stored1(spec(record)) }),
      boardTask({ id: F2, work: { kind: 'make', stage: 'triage', triage: record } }),
      atSpec(record, { id: F3 }, { stage: 'work', spec: stored1(spec(record), 1, { via: 'none', at: NOW }) }),
    ]);
    should(await world.spec.approvalState(F1, HELPER)).containEql({ state: 'waiting-owner', canApprove: false });
    should(await world.spec.approvalState(F2, OWNER)).containEql({ version: null, state: 'none', canApprove: false });
    should(await world.spec.approvalState(F3, OWNER)).containEql({ state: 'approved', approver: 'none' });
    const plain = boardTask({ id: 'F4' as TaskId });
    const bare = workWorld([plain]);
    should(await bare.spec.approvalState('F4' as TaskId, OWNER)).containEql({ stage: 'triage', state: 'none' });
    await refusal(bare.spec.approvalState('F9' as TaskId, OWNER));
  });
});

describe('SpecService: a retried mutation follows up for the version it was made for', () => {
  const owned = (record: TriageRecord) => atSpec(record, {}, { spec: stored1(spec(record)) });

  it('should not withdraw the newer version’s question when v1’s approval is replayed after v2 exists', async () => {
    const record = triage();
    const world = workWorld([owned(record)]);
    const first = await world.spec.approve(F1, { version: 1 }, OWNER, 'approve-1');
    await world.spec.supersede(F1, { words: 'new words' }, OWNER, 'supersede-1');
    should(stored(world, F1).work?.spec?.version).equal(2);
    const before = [...world.raised.withdrawn];

    const again = await world.spec.approve(F1, { version: 1 }, OWNER, 'approve-1');

    should(again.approval).eql(first.approval);
    should(stored(world, F1).work?.spec?.version).equal(2);
    should(stored(world, F1).work?.stage).equal('spec');
    should(world.raised.withdrawn.filter(entry => entry === specEntry(F1, 2))).have.length(0);
    should(world.raised.withdrawn.slice(before.length)).deepEqual([specEntry(F1, 1)]);
  });

  it('should finish a follow-up the process never reached, once, on the replay', async () => {
    const record = triage();
    const world = workWorld([owned(record)], { firstWithdrawalLost: true });

    await world.spec.approve(F1, { version: 1 }, OWNER, 'approve-1');
    should(world.raised.withdrawn).deepEqual([]);

    await world.spec.approve(F1, { version: 1 }, OWNER, 'approve-1');

    should(world.raised.withdrawn).deepEqual([specEntry(F1, 1)]);
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should leave the newer version’s question and the pause alone when a write or a supersede is replayed after it', async () => {
    const record = triage();
    const paused: TaskId[] = [];
    const world = workWorld([owned(record)], { pause: async ids => void paused.push(...ids) });
    await world.spec.write(F1, { markdown: spec(record, { Goal: 'two' }) }, LEAD, 'write-2');
    await world.spec.write(F1, { markdown: spec(record, { Goal: 'three' }) }, LEAD, 'write-3');
    const asked = world.raised.approvals.length;
    const withdrawn = [...world.raised.withdrawn];

    await world.spec.write(F1, { markdown: spec(record, { Goal: 'two' }) }, LEAD, 'write-2');

    should(world.raised.approvals).have.length(asked);
    should(world.raised.withdrawn.filter(entry => entry === specEntry(F1, 3))).have.length(0);
    should(world.raised.withdrawn.slice(withdrawn.length)).deepEqual([specEntry(F1, 1)]);
    should(paused).deepEqual([]);
    should(stored(world, F1).work?.spec?.version).equal(3);
  });
});

describe('a revised spec keeps its branch, so it keeps that branch’s open PR (re-association)', () => {
  const URL7 = 'https://github.com/o/r/pull/7';
  const v1Pr = (over: Record<string, unknown> = {}) =>
    ({
      url: URL7,
      number: 7,
      repo: 'o/r',
      state: 'open',
      draft: false,
      checks: 'passing',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
      specVersion: 1,
      headRefName: 'feature/a',
      ...over,
    }) as never;
  const kept = (record: TriageRecord, pr: unknown, branch: string | null = 'feature/a') =>
    atSpec(
      record,
      { links: { prs: [pr as never], branch, commits: [], docs: [] } },
      { stage: 'work', spec: stored1(spec(record), 1, { via: 'owner', at: NOW, by: 'owner' }) },
    );

  it('should link the open PR of the kept branch again for v2, keep the v1 row as history, and refuse a second link', async () => {
    const record = triage();
    const world = workWorld([kept(record, v1Pr())]);
    await world.spec.supersede(F1, { words: 'bigger' }, OWNER);
    should(livePrs(stored(world, F1))).have.length(0);

    const answer = await world.board.act(F1, { action: 'link', pr: URL7 }, OWNER);

    const task = stored(world, F1);
    should(task.links.prs.map(pr => pr.specVersion)).deepEqual([1, 2]);
    should(livePrs(task).map(pr => pr.number)).deepEqual([7]);
    should(answer.card.links.prs).have.length(2);
    should(task.history.filter(event => event.type === 'linked').length).equal(1);
    should(task.history.at(-1)).containEql({ type: 'note' });
    should((await refusal(world.board.act(F1, { action: 'link', pr: URL7 }, OWNER))).message).match(/already links/u);
  });

  it('should refuse a PR that merged, one opened from another branch, and a task with no kept branch, saying why', async () => {
    const record = triage();
    const supersede = async (task: Task) => {
      const world = workWorld([task]);
      await world.spec.supersede(F1, { words: 'bigger' }, OWNER);
      return world;
    };
    const merged = await supersede(kept(record, v1Pr({ state: 'merged', mergedAt: NOW, mergeSha: 'a'.repeat(40) })));
    const other = await supersede(kept(record, v1Pr({ headRefName: 'feature/other' })));
    const none = await supersede(kept(record, v1Pr(), null));

    should((await refusal(merged.board.act(F1, { action: 'link', pr: URL7 }, OWNER))).message).match(/is merged/u);
    should((await refusal(other.board.act(F1, { action: 'link', pr: URL7 }, OWNER))).message).match(/feature\/other/u);
    should((await refusal(none.board.act(F1, { action: 'link', pr: URL7 }, OWNER))).message).match(/no branch/u);
    for (const world of [merged, other, none]) should(livePrs(stored(world, F1))).have.length(0);
  });
});

describe('re-association is one canonical PR, with no evidence carried over (r6)', () => {
  const lower = 'https://github.com/o/r/pull/7';
  const upper = 'https://github.com/O/R/pull/7';
  const v1Pr = (over: Record<string, unknown> = {}) =>
    ({
      url: lower,
      number: 7,
      repo: 'o/r',
      state: 'open',
      draft: false,
      checks: 'passing',
      checksRevision: 'c'.repeat(40),
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: NOW,
      specVersion: 1,
      headRefName: 'feature/a',
      ...over,
    }) as never;
  const revised = async (pr: unknown) => {
    const record = triage();
    const world = workWorld([
      atSpec(
        record,
        { links: { prs: [pr as never], branch: 'feature/a', commits: [], docs: [] } },
        { stage: 'work', spec: stored1(spec(record), 1, { via: 'owner', at: NOW, by: 'owner' }) },
      ),
    ]);
    await world.spec.supersede(F1, { words: 'bigger' }, OWNER);
    return world;
  };

  it('should read /o/r/pull/7 and /O/R/pull/7 as one PR, in the link action', async () => {
    const world = await revised(v1Pr());

    await world.board.act(F1, { action: 'link', pr: upper }, OWNER);

    should(livePrs(stored(world, F1)).map(pr => pr.number)).deepEqual([7]);
    should((await refusal(world.board.act(F1, { action: 'link', pr: lower }, OWNER))).message).match(/already links/u);
    should((await refusal(world.board.act(F1, { action: 'link', pr: upper }, OWNER))).message).match(/already links/u);
  });

  it('should refuse a merged PR in either spelling, and carry no checks, merge or poll over to the new row', async () => {
    const merged = await revised(v1Pr({ state: 'merged', mergedAt: NOW, mergeSha: 'a'.repeat(40) }));
    for (const url of [lower, upper])
      should((await refusal(merged.board.act(F1, { action: 'link', pr: url }, OWNER))).message).match(/is merged/u);
    should(livePrs(stored(merged, F1))).have.length(0);

    const open = await revised(v1Pr());
    await open.board.act(F1, { action: 'link', pr: lower }, OWNER);
    const row = livePrs(stored(open, F1))[0];
    should(row?.checks).equal('none');
    should(row?.checksRevision).equal(undefined);
    should(row?.polledAt).equal(null);
    should(row?.state).equal('unknown');
    should(row?.reassociatedAt).equal(NOW);
  });
});

describe('a task not started from a topic is put on its project’s one standing approvals topic (r6)', () => {
  const owned = (record: TriageRecord, over: Partial<Task> = {}): Task => {
    const made = atSpec(record, over, {});
    const { topic: _none, ...work } = made.work as WorkBlock;
    return { ...made, work };
  };
  const needsOwner = (record: TriageRecord): string => `${spec(record)}\n## Decisions\n\n- a brand new colour (new)\n`;

  it('should raise the owner’s yes on it, hold the topic on the task, and reuse the same topic for the next task', async () => {
    const record = triage();
    const world = workWorld([owned(record), owned(record, { id: F2 })], { standingTopics: true });

    await world.spec.write(F1, { markdown: needsOwner(record) }, LEAD);
    await world.spec.write(F2, { markdown: needsOwner(record) }, LEAD);

    should(stored(world, F1).work?.topic).eql({ ferret: 'board', id: 'A900' });
    should(stored(world, F2).work?.topic).eql({ ferret: 'board', id: 'A900' });
    should(world.raised.approvals.map(each => [each.task.id, each.topic?.id])).deepEqual([
      ['F1', 'A900'],
      ['F2', 'A900'],
    ]);
    // The topic's word is not raised with the plans: it follows the owner's yes to the second one.
    should(world.raised.autonomy).have.length(0);
  });

  it('should leave a task that already has its own topic on it, and note the failure only when no topic can be made at all', async () => {
    const record = triage();
    const own = workWorld([owned(record, {}), owned(record, { id: F2 })], { standingTopics: true });
    own.store.cards.set(F1, {
      ...stored(own, F1),
      work: { ...(stored(own, F1).work as WorkBlock), topic: { ferret: 'lead', id: 'A9' } },
    });
    await own.spec.write(F1, { markdown: needsOwner(record) }, LEAD);
    should(stored(own, F1).work?.topic).eql({ ferret: 'lead', id: 'A9' });

    const down = workWorld([owned(record)], { standingTopics: 'throws' });
    await down.spec.write(F1, { markdown: needsOwner(record) }, LEAD);
    should(down.raised.approvals).have.length(0);
    should(stored(down, F1).work?.topic).equal(undefined);

    const raced = workWorld([owned(record)], { standingTopics: 'raced' });
    await raced.spec.write(F1, { markdown: needsOwner(record) }, LEAD);
    should(stored(raced, F1).work?.topic).eql({ ferret: 'lead', id: 'A9' });

    const none = workWorld([owned(record)]);
    await none.spec.write(F1, { markdown: needsOwner(record) }, LEAD);
    should(none.raised.approvals).have.length(0);
    should(
      stored(none, F1).history.some(event => event.type === 'note' && /no topic could be made/u.test(event.text)),
    ).be.true();
  });
});

describe('with topics switched off (docs/board.md "Topics off")', () => {
  const OFF = { topicsOff: true } as const;
  const bare = (record: TriageRecord, over: Partial<Task> = {}): Task => atSpec(record, over, { topic: undefined });
  const notes = (world: ReturnType<typeof workWorld>): readonly unknown[] =>
    stored(world, F1).history.filter(event => event.type === 'note');

  it('should ask for the owner’s yes on no topic, put the task on none, and take his yes', async () => {
    const record = triage();
    const world = workWorld([bare(record)], { ...OFF, standingTopics: true });

    const written = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    should(written.approval.state).equal('waiting-owner');
    should(world.raised.approvals.map(each => [each.task.id, each.topic])).deepEqual([['F1', undefined]]);
    should(stored(world, F1).work?.topic).equal(undefined);
    should(notes(world)).deepEqual([]);
    await world.spec.approve(F1, { version: 1 }, { kind: 'owner' });
    should(stored(world, F1).work?.stage).equal('work');
  });

  it('should keep a task on the topic it has, and ask there', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, {}, { topic: TOPIC })], OFF);
    await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(world.raised.approvals.map(each => each.topic)).deepEqual([TOPIC]);
    should(stored(world, F1).work?.topic).eql(TOPIC);
  });

  it('should bring a ferret’s own idea to him whatever word the topic had, and name no topic for a reason', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], {
      ...OFF,
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });
    const { approval } = await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(approval.state).equal('waiting-owner');
    should(approval.reasons).deepEqual([
      { code: 'topic-asks', text: 'a ferret’s own idea: its plan comes to the owner' },
    ]);
  });

  it('should not ask how the topic runs after the second yes, when topics are off or the topic cannot be read', async () => {
    const record = triage();
    const at = (over: Partial<Task> = {}) => atSpec(record, over, { spec: stored1(spec(record)), topic: TOPIC });
    for (const options of [{ ...OFF, topics: { A7: { autonomy: undefined, pinned: [] } } }, {}]) {
      const world = workWorld([at(), at({ id: F2 })], options);
      await world.spec.approve(F1, { version: 1 }, { kind: 'owner' });
      await world.spec.approve(F2, { version: 1 }, { kind: 'owner' });
      should(stored(world, F2).work?.stage).equal('work');
      should(world.raised.autonomy).have.length(0);
    }
  });
});

describe('from tiny to a plan and on', () => {
  it('should take its short plan at once and go back to work, as a task its ferret may finish', async () => {
    const record = triage({ size: 'tiny' });
    const world = workWorld([
      boardTask({
        askedBy: 'person',
        assignee: 'lead',
        work: { kind: 'make', stage: 'work', triage: { ...record, quick: true }, topic: TOPIC },
      }),
    ]);

    await world.work.move(F1, { stage: 'spec', reason: 'it needs a plan after all' }, LEAD);
    should(needsRounds(stored(world, F1))).be.true();
    await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(stored(world, F1).work.stage).equal('work');
    should(stored(world, F1).work.spec?.approved).containEql({ via: 'none' });
    await world.work.move(F1, { stage: 'built' }, LEAD);
    should(stored(world, F1).work.stage).equal('built');
  });
});

describe('SpecService.write with his “Build it” behind it', () => {
  const PRESS: HisPress = {
    item: 'A9',
    topic: 'A8',
    names: [],
    raisedAt: NOW,
    words: 'Build it',
    at: NOW,
    shown: 'The time stands first on small cards. Large cards stay as they are.',
    option: 'The time stands first on small cards.',
    unchanged: true,
  };
  const small = triage();
  const looked = (press: HisPress | undefined | Error, task = atSpec(small)) => {
    const asked: string[] = [];
    const world = workWorld([task], {
      hisPress: async (_task, ferret) => {
        asked.push(ferret);
        if (press instanceof Error) throw press;
        return press;
      },
    });
    return { world, asked };
  };

  it('should approve the first version on his press, say so in the history, and raise no question', async () => {
    const { world } = looked(PRESS);

    await world.spec.write(F1, { markdown: spec(small) }, LEAD);

    const task = stored(world, F1);
    should(task.work.spec?.approved?.via).equal('owner');
    should(world.raised.approvals).be.empty();
    const notes = task.history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    should(notes.filter(text => text.includes('"Build it" on ^A9'))).have.length(1);
  });

  it('should judge the plan as the rounds read it: put in their form, approved on his press, and the press is the newest line', async () => {
    const world = workWorld([atSpec(small)], { roundsInUse: true, hisPress: async () => PRESS });
    const sections = { 'Done when': '- the time stands first\n- large cards stay', 'Built check': '- run: bun test' };
    const written = Object.entries(sections).reduce(
      (text, [name, words]) =>
        text.includes(`## ${name}\n`)
          ? text.replace(new RegExp(`## ${name}\\n[^#]*`, 'u'), `## ${name}\n${words}\n\n`)
          : `${text}\n## ${name}\n${words}\n`,
      spec(small),
    );

    await world.spec.write(F1, { markdown: written }, LEAD);

    const task = stored(world, F1);
    should(task.work.spec?.markdown).containEql('- G1: the time stands first\n- G2: large cards stay');
    should(task.work.spec?.approved?.via).equal('owner');
    should(world.raised.approvals).be.empty();
    const notes = task.history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    should(notes[0]).containEql('the Board put the plan in order: ');
    should(notes[1]).containEql('"Build it" on ^A9');
  });

  it('should take the press with words beside it once the plan holds them, and store nothing of a plan that leaves them out', async () => {
    const { world } = looked({ ...PRESS, beside: 'and bold on phones' });
    const missing = await refusal(world.spec.write(F1, { markdown: spec(small) }, LEAD));
    should(missing.message).containEql('wrote beside it: "and bold on phones"');
    should(stored(world, F1).work.spec).be.undefined();

    const markdown = spec(small, { Decisions: '- And bold on phones (owner)' });
    const answer = await world.spec.write(F1, { markdown }, LEAD);
    const task = stored(world, F1);
    should(task.work.spec?.approved?.via).equal('owner');
    should(world.raised.approvals).be.empty();
    // Whoever builds it reads the plan, and the history says it as well.
    should(task.work.spec?.markdown).containEql('And bold on phones (owner)');
    const notes = task.history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    should(notes.filter(text => text.includes('He wrote beside it: "and bold on phones"'))).have.length(1);
    should(answer.approval.reasons[0]?.text).containEql('"and bold on phones" (part of the order)');
  });

  it('should hold a plan nobody is asked about to his words beside the press as well', async () => {
    const task = atSpec(small, { askedBy: 'agent' }, { topic: TOPIC });
    const world = workWorld([task], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
      hisPress: async () => ({ ...PRESS, beside: 'and bold on phones' }),
    });
    const missing = await refusal(world.spec.write(F1, { markdown: spec(small) }, LEAD));
    should(missing.message).containEql('wrote beside it: "and bold on phones"');
    await world.spec.write(F1, { markdown: spec(small, { Decisions: '- And bold on phones (owner)' }) }, LEAD);
    should(stored(world, F1).work.spec?.approved).be.ok();
    should(world.raised.approvals).be.empty();
  });

  it('should show him the plan when his words beside the press speak of deleting', async () => {
    const { world } = looked({ ...PRESS, beside: 'and delete the old accounts' });
    await world.spec.write(F1, { markdown: spec(small) }, LEAD);
    should(stored(world, F1).work.spec?.approved).be.undefined();
    should(world.raised.approvals).have.length(1);
  });

  it('should tell him of a new detail in the history and in the answer, and ask nothing', async () => {
    const { world } = looked(PRESS);
    const decisions = '- the date is short (new)\n- the time is bold (new)';

    const answer = await world.spec.write(F1, { markdown: spec(small, { Decisions: decisions }) }, LEAD);

    const told = 'Decided on the way: the date is short; the time is bold.';
    const notes = stored(world, F1).history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    should(notes.filter(text => text.includes(told))).have.length(1);
    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['his-press']);
    should(answer.approval.reasons[0]?.text).containEql(`where: "Being built. ${told}"`);
    should(world.raised.approvals).be.empty();
  });

  it('should ask him about a new detail with no press, and about one that hides his pinned suggestion', async () => {
    const decisions = '- the date is short (new)';
    const { world: bare } = looked(undefined);
    const alone = await bare.spec.write(F1, { markdown: spec(small, { Decisions: decisions }) }, LEAD);
    should(alone.approval.reasons.map(reason => reason.code)).deepEqual(['new-decision']);
    should(bare.raised.approvals).have.length(1);

    // Without the new line the reason would be the pinned suggestion; a new decision is named first and hides it.
    const world = workWorld([atSpec(small, { askedBy: 'agent' }, { topic: TOPIC })], {
      topics: { A7: { autonomy: 'own', pinned: [{ id: 'dark', text: 'dark mode first' }] } },
      hisPress: async () => PRESS,
    });
    const hidden = await world.spec.write(
      F1,
      { markdown: spec(small, { Goal: 'ship dark mode first', Decisions: decisions }) },
      LEAD,
    );
    should(hidden.approval.reasons.map(reason => reason.code)).deepEqual(['new-decision']);
    should(world.raised.approvals).have.length(1);
  });

  it('should ask him as ever when there is no press, or it cannot be read', async () => {
    for (const press of [undefined, new Error('Asks is down')]) {
      const { world } = looked(press);
      await world.spec.write(F1, { markdown: spec(small) }, LEAD);
      should(stored(world, F1).work.spec?.approved).be.undefined();
      should(world.raised.approvals).have.length(1);
    }
  });

  it('should not even look for one where none can count: the owner writes, another holds the task, a plan stands, it is bigger', async () => {
    const large = triage({ size: 'large' });
    const cases: readonly [Task, TriageRecord, BoardCaller][] = [
      [atSpec(small), small, OWNER],
      [atSpec(small, { assignee: 'child' }), small, LEAD],
      [atSpec(small, {}, { spec: stored1(spec(small)) }), small, LEAD],
      [atSpec(large), large, LEAD],
    ];
    for (const [task, record, caller] of cases) {
      const { world, asked } = looked(PRESS, task);
      await world.spec.write(F1, { markdown: spec(record) }, caller);
      should(asked).be.empty();
    }
  });
});
