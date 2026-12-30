import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkApproval,
  type WorkBlock,
  livePrs,
  requiredSections,
  triageDepth,
  workSpecOf,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError, BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { needsRounds } from '../../../daemon/lib/work/needs-rounds.ts';
import type { HisPress } from '../../../daemon/lib/work/his-press.ts';
import { LEAD_SAID_YES } from '../../../daemon/lib/work/spec-rules.ts';
import { type SpecTold, type TopicFields, specEntry } from '../../../daemon/lib/work/spec-service.ts';
import { boardTask, DIRECTORY, MACHINE, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { HE_ASKS, workWorld } from '../../support/work.ts';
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

/** A topic on which the owner said nothing. */
const NOT_SAID = { topics: { A7: { autonomy: undefined, pinned: [] } } } as const;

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
  it('should store the spec, wait for the owner on a topic where he said "Ask me first", and raise ONE ask for that version', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);

    const answer = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.work?.spec).containEql({ version: 1 });
    should(task.work?.spec?.approved).equal(undefined);
    should(answer.approval.state).equal('waiting-owner');
    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['topic-said-ask']);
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
  });

  it('should bring an act of the four to the owner on a topic left to run on its own, and leave any other act alone', async () => {
    const record = triage({ kind: 'act', size: 'small', risk: { level: 'medium', tags: [] } });
    const steps = spec(record, { Steps: '1. Move them out.\n   Undo: Move them back.' });
    const own = { topics: { A7: { autonomy: 'own' as const, pinned: [] } } };
    const old = workWorld([atSpec(record, { askedBy: 'agent', title: 'Delete the old accounts' })], own);
    const { approval } = await old.spec.write(F1, { markdown: steps }, LEAD);
    should(approval).containEql({ state: 'waiting-owner', approver: 'owner' });
    should(approval.reasons).have.length(1);
    should(approval.reasons[0]?.text).match(
      /^it is about deleting something \("delete the old[^"]*"\): such a task always comes to the owner$/iu,
    );
    should(old.raised.approvals[0]?.loop).equal('This is about deleting something, so I show you the plan first.');

    // The owner's own wish has the same reason: whose idea it was says nothing.
    const his = workWorld([atSpec(record, { askedBy: 'person', title: 'Delete the old accounts' })], own);
    const wished = await his.spec.write(F1, { markdown: steps }, LEAD);
    should(wished.approval.reasons.map(reason => reason.code)).deepEqual(['the-four']);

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
    should(old.reasons).have.length(1);
    should(old.reasons[0]).match(
      /^it is about deleting something \("delete the old[^"]*"\): such a task always comes to the owner$/iu,
    );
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

  it('should let what stops the harm of an emergency run on, but never delete or spend without the owner’s yes', async () => {
    const record = triage({ kind: 'act', size: 'small', risk: { level: 'medium', tags: [] } });
    // The title names the harm, not what will be done.
    const task = atSpec(record, { askedBy: 'agent', title: 'Somebody deleted the accounts' }, {
      topic: TOPIC,
      origin: { kind: 'mitigation', of: 'F9' },
    } as Partial<WorkBlock>);
    const answered = async (step: string) => {
      const world = workWorld([task], { topics: { A7: { autonomy: 'own', pinned: [] } } });
      const markdown = spec(record, { Steps: `1. ${step}\n   Undo: put it back.` });
      return (await world.spec.write(F1, { markdown }, LEAD)).approval.state;
    };
    for (const step of ['Move them out.', 'Roll the release back and deploy the old one.', 'Turn the login page off.'])
      should(`${step} ${await answered(step)}`).equal(`${step} approved`);
    // Also where another of the four stands before it.
    for (const step of [
      'Delete the stored records.',
      'Log everybody out and delete the accounts.',
      'Buy a second server.',
    ])
      should(`${step} ${await answered(step)}`).equal(`${step} waiting-owner`);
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

  it('should ask for a yes to a Decisions row marked (new) in any written form, even on a topic left to run on its own', async () => {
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
      should(answer.approval.state).equal('waiting-lead');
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
    should(answer.approval.approver).equal(answered === 'approved' ? 'none' : 'lead');
    should(answer.approval.state).equal(answered === 'approved' ? 'approved' : 'waiting-lead');
    const codes = answer.approval.reasons.map(reason => reason.code);
    should(codes.includes('step-without-undo')).equal(answered === 'asks');
  });

  it('should ask for a yes to an act step with no undo clause on a topic left to run on its own', async () => {
    const record = triage({ kind: 'act' });
    const world = workWorld([atSpec(record, { askedBy: 'agent' })], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });

    const answer = await world.spec.write(
      F1,
      { markdown: spec(record, { Steps: '1. Move the marker\n\nundo: none' }) },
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
    const point = await hard.spec.write(F1, { markdown: spec(record, { Steps: '1. cut the pipe (no undo)' }) }, LEAD);

    should(reversible.approval).containEql({ state: 'approved', approver: 'none' });
    should(reversible.approval.reasons.map(reason => reason.code)).deepEqual(['emergency-mitigation']);
    should(stored(world, F1).work?.stage).equal('work');
    should(point.approval.reasons.map(reason => reason.code)).deepEqual(['topic-said-ask', 'step-without-undo']);
  });

  it('should ask for a yes when a discovery ended at its bound, whatever the idea', async () => {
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

  it('should raise the question on no topic for a task that lies on none, and say in its story when it could not be raised', async () => {
    const record = triage();
    const bare = workWorld([atSpec(record, {}, { topic: undefined })]);
    const answer = await bare.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(answer.approval.state).equal('waiting-lead');
    should(bare.raised.approvals.map(each => each.topic)).deepEqual([undefined]);
    should(stored(bare, F1).work.topic).equal(undefined);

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

    should(second.approval.state).equal(first.approval.state);
    should(stored(world, F1).history.filter(event => event.type === 'note')).have.length(1);
  });

  it('should ask for a yes to a step with no undo even on a topic left to run on its own', async () => {
    const record = triage({ kind: 'act' });
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });

    const answer = await world.spec.write(F1, { markdown: spec(record, { Steps: '1. cut the pipe (no undo)' }) }, LEAD);

    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['step-without-undo']);
    should(answer.approval.state).equal('waiting-lead');
  });

  it('should let a find-out inside its bound run on, and ask the lead when it states none', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    const bounded = workWorld([atSpec(record)], NOT_SAID);
    const unbounded = workWorld([atSpec(record)], NOT_SAID);

    const free = await bounded.spec.write(
      F1,
      { markdown: spec(record, { Bound: 'Time: 2 hours\nMoney: none' }) },
      LEAD,
    );
    const asked = await unbounded.spec.write(F1, { markdown: spec(record, { Bound: 'none' }) }, LEAD);

    should(free.approval).containEql({ state: 'approved', approver: 'none' });
    should(asked.approval).containEql({ state: 'waiting-lead', approver: 'lead' });
  });

  it('should read a Bound that says none in a list, or with a label, as no bound', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    for (const bound of ['- None', '* **Time:** none\n* **Rounds:** none', '1. unbounded']) {
      const world = workWorld([atSpec(record)], NOT_SAID);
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

  it('should end a question of before about the topic’s word once the owner said it on the topic, and by no other write of the topic', async () => {
    const topics: Record<string, { autonomy: 'own' | 'ask' | undefined; pinned: [] }> = {
      A7: { autonomy: undefined, pinned: [] },
    };
    const world = workWorld([], { topics, wordAsked: 'autonomy:A7' });
    await world.spec.wordSaid(TOPIC);
    should(world.raised.closed).have.length(0);
    topics.A7 = { autonomy: 'ask', pinned: [] };
    await world.spec.wordSaid(TOPIC);
    await world.spec.wordSaid(TOPIC);
    should(world.raised.closed).deepEqual([
      { entry: 'autonomy:A7', reason: 'withdrawn', note: 'You said on the topic how it runs.' },
    ]);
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
      { helpers: DIRECTORY, ...NOT_SAID },
    );

    const lacking = await refusal(owned.spec.approve(F1, {}, LEAD));
    const helper = await refusal(lead.spec.approve(F1, {}, { ...HELPER }));
    const findOut = triage({ kind: 'find-out' });
    const held = workWorld(
      [waiting(findOut, { assignee: 'child' }, { spec: stored1(spec(findOut, { Bound: 'none' })) })],
      { helpers: DIRECTORY, ...NOT_SAID },
    );
    const holder = await refusal(held.spec.approve(F1, {}, HELPER));
    const allowed = await lead.spec.approve(F1, {}, LEAD);

    should(lacking.code).equal('forbidden');
    should(lacking.message).containEql('only the owner approves');
    should(helper.code).equal('forbidden');
    should(holder.message).startWith("You are a helper, so you can't say yes to the spec of &F1.");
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

  it('should hold a replacement that moves a find-out’s bound for a yes, however the topic runs', async () => {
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
      const world = workWorld([atSpec(record)], NOT_SAID);
      const answer = await world.spec.write(F1, { markdown: boundLast(record, bound) }, LEAD);
      should([bound, answer.approval.state, answer.approval.approver]).deepEqual([bound, 'waiting-lead', 'lead']);
      should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['discovery-no-bound']);
    }
    const strict = workWorld([atSpec(record)], NOT_SAID);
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
        'waiting-lead',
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
    should(again.approval.state).equal(first.approval.state);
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

  it('should leave the task where it stands on "Not now", say it once in the story, free the decision block and answer a replay with the first answer', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);
    await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    const first = await world.spec.park(F1, { version: 1 }, OWNER, 'answer-1');
    const again = await world.spec.park(F1, { version: 1 }, OWNER, 'answer-1');

    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.history.filter(event => event.type === 'note' && event.text.includes('said not now'))).have.length(1);
    should(task.worldBlocks?.every(block => block.freedAt !== undefined)).equal(true);
    should(again.approval).deepEqual(first.approval);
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

  it('names the agenda also while the lead decides who says yes: the owner may press there', async () => {
    const record = triage({ kind: 'find-out', discovery: null });
    const world = workWorld([atSpec(record)], NOT_SAID);
    await world.spec.write(F1, { markdown: spec(record, { Bound: 'none' }) }, LEAD);
    const now = await world.spec.approvalState(F1, OWNER);
    should(now).containEql({ state: 'waiting-lead', approver: 'lead', canApprove: true, agenda: 'A1' });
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

describe('with topics switched off (docs/board.md "Topics off")', () => {
  const OFF = { topicsOff: true } as const;
  const bare = (record: TriageRecord, over: Partial<Task> = {}): Task => atSpec(record, over, { topic: undefined });
  const notes = (world: ReturnType<typeof workWorld>): readonly unknown[] =>
    stored(world, F1).history.filter(event => event.type === 'note');

  it('should raise the question on no topic, put the task on none, and take his yes', async () => {
    const record = triage();
    const world = workWorld([bare(record)], OFF);

    const written = await world.spec.write(F1, { markdown: spec(record) }, LEAD);

    should(written.approval.state).equal('waiting-lead');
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

  it('should ask for a yes to a ferret’s own idea whatever word the topic had', async () => {
    const record = triage();
    const world = workWorld([atSpec(record, { askedBy: 'agent' }, { topic: TOPIC })], {
      ...OFF,
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });
    const { approval } = await world.spec.write(F1, { markdown: spec(record) }, LEAD);
    should(approval.state).equal('waiting-lead');
    should(approval.reasons).deepEqual([{ code: 'topic-asks', text: 'a ferret’s own idea: its lead decides' }]);
  });
});

describe('from tiny to a plan and on', () => {
  it('should take its short plan at once and go back to work, as a task its ferret may finish', async () => {
    const record = triage({ size: 'tiny' });
    const world = workWorld(
      [
        boardTask({
          askedBy: 'person',
          assignee: 'lead',
          work: { kind: 'make', stage: 'work', triage: { ...record, quick: true }, topic: TOPIC },
        }),
      ],
      NOT_SAID,
    );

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
    should(alone.approval.reasons.map(reason => reason.code)).deepEqual(['topic-said-ask', 'new-decision']);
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

describe('SpecService: who says yes is the lead’s choice (docs/board.md "Who says yes to a plan")', () => {
  const record = triage();
  const BESIDE = { Decisions: '- a new colour (new)' };
  const his = { code: 'forbidden', said: /^only the owner approves the spec of &F1 \(/u };
  const last = (world: ReturnType<typeof workWorld>): string =>
    stored(world, F1)
      .history.flatMap(event => (event.type === 'note' ? [event.text] : []))
      .at(-1) ?? '';
  /** A plan of the owner's own wish, written by its lead on a topic where the owner said nothing. */
  const written = async (
    options: Parameters<typeof workWorld>[1] = {},
    task: Partial<Task> = {},
    markdown = spec(record),
  ) => {
    const world = workWorld([atSpec(record, task)], { helpers: DIRECTORY, ...NOT_SAID, ...options });
    const answer = await world.spec.write(F1, { markdown }, LEAD);
    return { world, answer };
  };
  const refusedAsHis = async (world: ReturnType<typeof workWorld>) => {
    const refused = await refusal(world.spec.approve(F1, {}, LEAD));
    should(refused.code).equal(his.code);
    should(refused.message).match(his.said);
    should(stored(world, F1).work.stage).equal('spec');
    return refused.message;
  };

  it('should let the lead say yes to the owner’s small wish: work starts, its question is taken back, and nothing waited for the owner', async () => {
    for (const markdown of [spec(record), spec(record, BESIDE)]) {
      const { world, answer } = await written({ seen: 'nowhere' }, {}, markdown);
      should(answer.approval).containEql({ state: 'waiting-lead', approver: 'lead' });
      should(answer.next).startWith(
        'You decide who says yes: say yes yourself (fy task approve F1), or let a ferret you pick',
      );
      should(stored(world, F1).worldBlocks ?? []).deepEqual([]);
      should(world.raised.approvals).have.length(1);

      const done = await world.spec.approve(F1, {}, LEAD);

      should(done.approval.state).equal('approved');
      const task = stored(world, F1);
      should(task.work.stage).equal('work');
      should(task.work.spec?.approved).containEql({ via: 'lead', by: 'lead' });
      should(world.raised.closed[0]).deepEqual({ entry: 'spec:F1:v1', reason: 'withdrawn', note: LEAD_SAID_YES });
      should(await world.asked('spec:F1:v1')).equal(undefined);
    }
  });

  it('should take the owner’s press on the item that shows the plan, and tell the lead to wait for it', async () => {
    const { world, answer } = await written({ seen: { item: 'A12' } });
    should(answer.next).startWith('The owner sees it, with Approve, on the item ^A12: wait for their press.');
    await world.spec.approve(F1, { version: 1 }, OWNER);
    should(stored(world, F1).work.spec?.approved?.via).equal('owner');
    should(world.raised.closed).deepEqual([{ entry: 'spec:F1:v1', reason: 'approved' }]);
    const two = await written({ seen: { item: 'A12', alsoAsks: 'Build it?' } });
    should(two.answer.next).containEql('that item asks "Build it?" of its own beside it');
    should(two.answer.next).containEql('If the choice is not really theirs, say yes yourself (fy task approve F1)');
  });

  it('should leave the question where it is when the lead’s yes is about another version, or comes a second time', async () => {
    const { world } = await written();
    should((await refusal(world.spec.approve(F1, { version: 9 }, LEAD))).code).equal('version-conflict');
    should(await world.asked('spec:F1:v1')).equal('A1');
    should(world.raised.closed).be.empty();
    await world.spec.approve(F1, {}, LEAD);
    should((await refusal(world.spec.approve(F1, {}, LEAD))).message).containEql('has no spec waiting for a yes');
    should(world.raised.closed.filter(each => each.reason === 'withdrawn')).have.length(1);
  });

  it('should refuse the lead’s yes to each of the four, wherever it is said', async () => {
    for (const title of [
      'Stay signed in for weeks',
      'Charge the guests',
      'Delete the old accounts',
      'Put the site live',
    ])
      await refusedAsHis((await written({}, { title })).world);
    for (const Risk of ['the old rows are wiped for good', 'then publish it'])
      await refusedAsHis((await written({}, {}, spec(record, { Risk }))).world);
    const beside = await written({ beside: async () => 'and buy the domain too' });
    should(await refusedAsHis(beside.world)).containEql('it is about money');
    for (const tag of ['money', 'prod'] as const) {
      const risky = triage({ risk: { level: 'medium', tags: [tag] } });
      const world = workWorld([atSpec(risky)], NOT_SAID);
      await world.spec.write(F1, { markdown: spec(risky) }, LEAD);
      should(await refusedAsHis(world)).containEql('money or something people use now');
    }
    // A plan that only says what it leaves alone, and the tags that are to be weighed, are the lead's.
    const weighed = triage({ risk: { level: 'medium', tags: ['data', 'hard-to-undo'] } });
    const world = workWorld([atSpec(weighed)], NOT_SAID);
    await world.spec.write(F1, { markdown: spec(weighed, { Risk: 'Nothing is deleted.' }) }, LEAD);
    should((await world.spec.approve(F1, {}, LEAD)).approval.state).equal('approved');
  });

  it('should refuse it where the owner said "Ask me first", and take it where they said nothing or the topic is gone', async () => {
    should(await refusedAsHis((await written({ topics: { A7: HE_ASKS } })).world)).containEql('Ask me first');
    // The word an older build reads into a topic with none is no word of theirs.
    const none: readonly Record<string, TopicFields>[] = [{ A7: { autonomy: 'ask', pinned: [] } }, {}];
    for (const topics of none) {
      const { world } = await written({ topics });
      should((await world.spec.approve(F1, {}, LEAD)).approval.state).equal('approved');
    }
  });

  it('should say "again in a moment" while something of the owner’s cannot be read, and bring nothing to the owner for that', async () => {
    const away = [
      { topics: { A7: { autonomy: undefined, pinned: [], unread: true as const } } },
      { saidFails: true as const },
      { beside: async () => Promise.reject(new Error('asks is away')) },
    ];
    for (const options of away) {
      const { world, answer } = await written(options);
      should(answer.approval.state).equal('waiting-lead');
      const failed = await world.spec.approve(F1, {}, LEAD).catch((error: unknown) => error);
      should(failed).be.instanceOf(BoardUnavailableError);
      should((failed as Error).message).containEql('run the same command again in a moment');
      await world.spec.approve(F1, {}, OWNER);
      should(stored(world, F1).work.stage).equal('work');
    }
    // One that would need no yes at all does not go on past words nobody read either.
    const free = await written(
      { topics: { A7: { autonomy: 'own', pinned: [] } }, saidFails: true },
      { askedBy: 'agent' },
    );
    should(free.answer.approval.state).equal('waiting-lead');
  });

  it('should take the yes of the ferret that holds a task the owner made themselves, and of no ferret that has no part in it', async () => {
    const task = atSpec(record, { owner: 'device:phone', assignee: 'lead' }, { spec: stored1(spec(record)) });
    const world = workWorld([task], { helpers: DIRECTORY, ...NOT_SAID });
    should((await refusal(world.spec.approve(F1, {}, { kind: 'ferret', ferret: 'stranger' }))).code).equal('forbidden');
    await world.spec.approve(F1, {}, LEAD);
    should(stored(world, F1).work.spec?.approved).containEql({ via: 'lead', by: 'lead' });
  });

  it('should never take a helper’s yes, its own work least of all, and tell it whom to tell', async () => {
    for (const task of [{}, { assignee: 'child' }, { owner: 'child' }]) {
      const world = workWorld([atSpec(record, task, { spec: stored1(spec(record)) })], {
        helpers: DIRECTORY,
        ...NOT_SAID,
      });
      const refused = await refusal(world.spec.approve(F1, {}, HELPER));
      should(refused.code).equal('forbidden');
      if (task.owner !== undefined) should(refused.message).containEql('lizzette');
    }
    const own = workWorld([atSpec(record, { owner: 'child' })], { helpers: DIRECTORY, ...NOT_SAID });
    const answer = await own.spec.write(F1, { markdown: spec(record) }, HELPER);
    should(answer.next).equal('Your lead decides who says yes: tell it that the spec is ready, and say none yourself.');
    // Whether it is a helper cannot be read: nobody says yes on a guess.
    const unread = { ...DIRECTORY, leadOf: async () => Promise.reject(new Error('away')) };
    const world = workWorld([atSpec(record, {}, { spec: stored1(spec(record)) })], { helpers: unread, ...NOT_SAID });
    const failed = await world.spec.approve(F1, {}, LEAD).catch((error: unknown) => error);
    should((failed as Error).message).startWith('who started you cannot be read right now');
  });

  it('should keep the yes the owner’s after "Change it" and after "Not now", through a version nobody answered and for a tiny task', async () => {
    for (const answer of ['change', 'park'] as const) {
      const { world } = await written();
      await world.spec[answer](F1, { version: 1 }, OWNER, 'answer-1');
      if (answer === 'park')
        world.store.cards.set(F1, { ...stored(world, F1), work: { ...stored(world, F1).work, stage: 'spec' } });
      for (const Goal of ['smaller', 'smaller still']) {
        await world.spec.write(F1, { markdown: spec(record, { Goal }) }, LEAD);
        should(await refusedAsHis(world)).containEql('something other than yes');
      }
    }
    const tiny = triage({ size: 'tiny' });
    const world = workWorld([atSpec(tiny, {}, { spec: stored1(spec(tiny)) })], NOT_SAID);
    world.raised.closed.push({ entry: 'spec:F1:v1', reason: 'changes-asked' });
    should((await world.spec.write(F1, { markdown: spec(tiny) }, LEAD)).approval.state).equal('waiting-owner');
  });

  it('should give the version after the owner’s yes to the lead, say so in the story, and back to the owner when it brings one of the four', async () => {
    const { world } = await written();
    await world.spec.approve(F1, {}, OWNER);
    const answer = await world.spec.supersede(F1, { words: 'bold too', markdown: spec(record, BESIDE) }, LEAD);
    should(answer.approval.state).equal('waiting-lead');
    should(last(world)).containEql('changed after the owner’s yes to version 1');
    await world.spec.approve(F1, {}, LEAD);
    should(stored(world, F1).work.spec?.approved?.via).equal('lead');
    await world.spec.supersede(
      F1,
      { words: 'more', markdown: spec(record, { Risk: 'the old rows are wiped for good' }) },
      LEAD,
    );
    await refusedAsHis(world);
  });

  it('should give way to the owner who is answering just now, and put the question up again when the yes could not be written', async () => {
    const { world } = await written({ answeringNow: true });
    const busy = await refusal(world.spec.approve(F1, {}, LEAD));
    should(busy.message).containEql('the owner is just answering the plan of &F1');
    should(stored(world, F1).work.stage).equal('spec');

    const held = triage({ discovery: ['investigation'] } as Partial<TriageRecord>);
    const stuck = workWorld([atSpec(held, {}, { spec: stored1(spec(held)) })], NOT_SAID);
    stuck.raised.approvals.push({ task: stored(stuck, F1), topic: TOPIC, version: 1 } as never);
    await refusal(stuck.spec.approve(F1, {}, LEAD));
    should(stuck.raised.approvals.map(each => each.after)).deepEqual([undefined, 'A1']);
  });

  it('should let the owner’s Change win that comes a moment after the lead’s yes: back at the plan, and the same question is up for it', async () => {
    for (const stage of ['work', 'built'] as const) {
      const { world } = await written();
      await world.spec.approve(F1, {}, LEAD);
      const at = stored(world, F1);
      world.store.cards.set(F1, { ...at, work: { ...at.work, stage } });
      const press = { version: 1, yes: false, words: 'smaller', after: 'A1' } as const;

      const taken = await world.spec.pressedLate(F1, press, OWNER, 'late-1');

      const task = stored(world, F1);
      should(task.work.stage).equal('spec');
      should(task.work.spec?.approved).equal(undefined);
      should(taken).deepEqual({ ask: 'A2' });
      should(world.raised.approvals.at(-1)?.after).equal('A1');
      // The press lands on that question like any other; the same press again finds it.
      should(await world.spec.pressedLate(F1, press, OWNER, 'late-1')).deepEqual({ ask: 'A2' });
      await world.spec.change(F1, { version: 1, text: 'smaller' }, OWNER, 'answer-1');
      await world.spec.write(F1, { markdown: spec(record, { Goal: 'smaller' }) }, LEAD);
      await refusedAsHis(world);
    }
  });

  it('should put a yes the task did not move with back the same way, and say on the task why it counts no more', async () => {
    const { world } = await written();
    await world.spec.approve(F1, {}, LEAD);
    const at = stored(world, F1);
    world.store.cards.set(F1, { ...at, work: { ...at.work, stage: 'spec' } });
    const press = { version: 1, yes: false, words: 'smaller', after: 'A1' } as const;
    should(await world.spec.pressedLate(F1, press, OWNER, 'late-1')).deepEqual({ ask: 'A2' });
    should(stored(world, F1).work.spec?.approved).equal(undefined);
    should(last(world)).containEql('in the moment its lead said yes: that yes counts no more');
  });

  it('should ask the owner to press again when the task went on meanwhile, or the question could not be put up', async () => {
    const press = { version: 1, yes: false, words: 'smaller', after: 'A1' } as const;
    const moved = (await written()).world;
    await moved.spec.approve(F1, {}, LEAD);
    const get = moved.store.get.bind(moved.store);
    moved.store.get = async id => {
      const task = await get(id);
      moved.store.cards.set(F1, atSpec(record, {}, { spec: stored1(spec(record), 2) }));
      return task;
    };
    should((await refusal(moved.spec.pressedLate(F1, press, OWNER, 'late-1'))).code).equal('version-conflict');
    should(stored(moved, F1).work.spec?.version).equal(2);

    const { world } = await written({ askedAnewFails: 'asks is away' });
    await world.spec.approve(F1, {}, LEAD);
    const failed = await world.spec.pressedLate(F1, press, OWNER, 'late-1').catch((error: unknown) => error);
    should(failed).be.instanceOf(BoardUnavailableError);
    should((failed as Error).message).containEql('press again in a moment');
  });

  it('should note no wait for the owner on a task that left its plan while they were being asked', async () => {
    const world = workWorld([atSpec(record, {}, { spec: stored1(spec(record)) })], {
      whileAsking: () => {
        const at = stored(world, F1);
        world.store.cards.set(F1, { ...at, work: { ...at.work, stage: 'parked' } });
      },
    });
    await world.spec.arrived(F1, LEAD);
    should(world.raised.approvals).have.length(1);
    should(stored(world, F1).work.stage).equal('parked');
    should(stored(world, F1).worldBlocks ?? []).be.empty();
  });

  it('should only keep and tell the words of a late yes, or of a late answer about work that has ended', async () => {
    const told: SpecTold[] = [];
    const { world } = await written({ told: async event => void told.push(event) });
    await world.spec.approve(F1, {}, LEAD);
    const late = async (yes: boolean, words?: string) =>
      await world.spec.pressedLate(
        F1,
        { version: 1, yes, after: 'A1', ...(words === undefined ? {} : { words }) },
        OWNER,
        `late-${String(words)}`,
        NOW,
      );
    should(await late(true)).equal('applied');
    should(told).have.length(0);
    should(await late(true, 'mind the phones')).equal('applied');
    should(stored(world, F1).work.stage).equal('work');
    should(stored(world, F1).clarifications.at(-1)?.text).equal('mind the phones');
    const at = stored(world, F1);
    world.store.cards.set(F1, { ...at, work: { ...at.work, stage: 'done' } });
    should(await late(false, 'smaller')).equal('applied');
    should(stored(world, F1).work.stage).equal('done');
    should(told.map(({ verb, late: after, note, words }) => ({ verb, after, words: note ?? words }))).deepEqual([
      { verb: 'approve', after: true, words: 'mind the phones' },
      { verb: 'change', after: true, words: 'smaller' },
    ]);
  });

  it('should leave a late answer alone that is about another version, or about a plan the owner approved', async () => {
    const { world } = await written();
    const press = async (version: number) =>
      await world.spec.pressedLate(F1, { version, yes: false, after: 'A1' }, OWNER, `late-${String(version)}`);
    should(await press(1)).deepEqual({ ask: 'A1' });
    await world.spec.approve(F1, {}, OWNER);
    should(await press(1)).equal(undefined);
    should(await press(2)).equal(undefined);
  });

  it('should make a plan of before the lead’s once, and free what waited for the owner', async () => {
    const { world } = await written();
    const at = stored(world, F1);
    const waits = {
      kind: 'decision',
      on: null,
      freedBy: 'spec-approval',
      since: NOW,
      note: 'the owner’s yes to spec version 1 (spec:F1:v1)',
    };
    world.store.cards.set(F1, { ...at, worldBlocks: [waits] } as Task);
    should(await world.spec.whoseYes(stored(world, F1))).deepEqual({ yes: 'lead', changed: true });
    should(stored(world, F1).worldBlocks?.every(block => block.freedAt !== undefined)).be.true();
    should(await world.spec.whoseYes(stored(world, F1))).deepEqual({ yes: 'lead' });
    const four = await written({}, { title: 'Delete the old accounts' });
    should(await four.world.spec.whoseYes(stored(four.world, F1))).deepEqual({ yes: 'owner' });
    await world.spec.approve(F1, {}, LEAD);
    should(await world.spec.whoseYes(stored(world, F1))).deepEqual({ yes: 'owner' });
  });
});
