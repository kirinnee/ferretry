import { describe, it } from 'bun:test';
import should from 'should';
import {
  requiredSections,
  type Task,
  type TaskId,
  triageDepth,
  type WorkBlock,
  workSpecOf,
} from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import {
  CHANGE_FOR_LOOP,
  DONE_BY_MERGE,
  LOOP_ASKED_WORDS,
  LOOP_BUT_MERGE,
  LOOPS_OFF_WORDS,
  loopChange,
  loopLine,
  OWNER_WANTS_LOOP,
} from '../../../daemon/lib/work/loop-decisions.ts';
import {
  type ReviewStanding,
  reviewRefusal,
  standingKey,
  unreviewedDoneWords,
} from '../../../daemon/lib/work/review-gate.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { WorkOutcomes } from '../../../daemon/lib/work/work-outcomes.ts';
import { reviewStandingOf } from '../../../daemon/lib/work/review-marks.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const OWNER = { kind: 'owner' } as const;
const F12 = 'F12' as TaskId;
const approvedMergedGreen = () =>
  workSpecOf({
    version: 1,
    markdown: '# Make spec\n\n## Goal\n\nShip it.\n\n## Built check\n\nmerged green\n\n## Proven check\n\nnone\n',
    approved: { via: 'owner', at: NOW, by: 'owner' },
  });

/** F12, a make task in New, held by `lead`. */
const fresh = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F12', owner: 'lead', assignee: 'lead', work: { kind: 'make', stage: 'triage', ...work }, ...over });

const refusalOf = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

const ferretSaid = (loop: 'yes' | 'no', at = NOW): LoopDecision => ({ loop, why: 'easy to see', by: 'ferret', at });
const ownerSaid = (loop: 'yes' | 'no', words = 'no loop for this', at = NOW): LoopDecision => ({
  loop,
  why: 'he said so',
  by: 'owner',
  words,
  at,
});

describe('loopChange: what an answer does to the decision already there', () => {
  it('should record a first answer by the ferret, with its why', () => {
    const change = loopChange(undefined, { answer: 'no', why: 'a typo' }, 'ferret', NOW);
    should(change).eql({ ok: true, changed: true, decision: { loop: 'no', why: 'a typo', by: 'ferret', at: NOW } });
  });

  it('should take the owner’s own words and mark the decision his', () => {
    const change = loopChange(undefined, { answer: 'yes', why: 'it matters', said: 'loop it' }, 'ferret', NOW);
    should(change).eql({
      ok: true,
      changed: true,
      decision: { loop: 'yes', why: 'it matters', by: 'owner', words: 'loop it', at: NOW },
    });
  });

  it('should take the owner’s answer as his words when he gives it himself', () => {
    const change = loopChange(undefined, { answer: 'no', why: 'no loop please' }, 'owner', NOW);
    should(change).eql({
      ok: true,
      changed: true,
      decision: { loop: 'no', why: 'no loop please', by: 'owner', words: 'no loop please', at: NOW },
    });
  });

  it('should leave the same answer as it was: the first row and its words stay', () => {
    const prior = ownerSaid('no');
    should(loopChange(prior, { answer: 'no', why: 'again' }, 'ferret', NOW)).eql({
      ok: true,
      changed: false,
      decision: prior,
    });
    const ferret = ferretSaid('yes');
    should(loopChange(ferret, { answer: 'yes', why: 'again' }, 'ferret', NOW)).eql({
      ok: true,
      changed: false,
      decision: ferret,
    });
  });

  it('should let a ferret turn round its own answer, and the owner turn round anyone’s', () => {
    const turned = loopChange(ferretSaid('no'), { answer: 'yes', why: 'it hurts' }, 'ferret', NOW);
    should(turned.ok && turned.decision.loop).equal('yes');
    const byOwner = loopChange(ownerSaid('no'), { answer: 'yes', why: 'now loop', said: 'loop it now' }, 'ferret', NOW);
    should(byOwner.ok && byOwner.decision).containEql({ loop: 'yes', by: 'owner', words: 'loop it now' });
  });

  it('should refuse a ferret that turns the owner’s word round without new words of his', () => {
    const change = loopChange(
      ownerSaid('no', 'no loop, just a quick check'),
      { answer: 'yes', why: 'I think so' },
      'ferret',
      NOW,
    );
    should(change.ok).be.false();
    should(change.ok ? '' : change.words)
      .containEql('no loop, just a quick check')
      .and.containEql('--loop-said');
  });
});

describe('loopLine: the one line the plan item and the task show', () => {
  it('should read "Loop: no. <why>." with one full stop', () => {
    should(loopLine(ferretSaid('no'))).equal('Loop: no. easy to see.');
    should(loopLine({ ...ferretSaid('yes'), why: 'A mistake here hurts.\n  A lot!' })).equal(
      'Loop: yes. A mistake here hurts. A lot.',
    );
  });

  it('should show the owner’s own words, and who brought them when that is known', () => {
    should(loopLine(ownerSaid('yes', 'loop it,\n  please'), 'Ada')).equal(
      'Loop: yes. You said: "loop it, please" (told by Ada).',
    );
    should(loopLine(ownerSaid('no'))).equal('Loop: no. You said: "no loop for this".');
    should(loopLine(ownerSaid('no', 'word '.repeat(90))).length).be.below(200);
  });
});

describe('a no-loop standing holds nothing back and says nothing', () => {
  const noLoop: ReviewStanding = { kind: 'no-loop' };
  const atWork = boardTask({
    id: 'F12',
    work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }) },
  });

  it('should let a ferret move it to built and say no "have it reviewed" on its done', () => {
    should(reviewRefusal(atWork, 'built', noLoop)).be.null();
    should(unreviewedDoneWords(atWork, noLoop)).be.null();
    should(reviewRefusal(atWork, 'built', { kind: 'none' })).not.be.null();
  });

  it('should have its own key apart from the others', () => {
    should(standingKey(noLoop)).equal('no-loop');
  });
});

describe('fy task triage: the loop answer of a make task', () => {
  it('should refuse a make task triaged without the answer while Loops is live, and show the words to add', async () => {
    const loops = new MemoryLoopDecisions('on');
    const world = workWorld([fresh()], { loops });

    const refused = await refusalOf(world.work.triage(F12, { triage: triage() }, LEAD));

    should(refused.message).equal(LOOP_ASKED_WORDS);
    should(world.store.cards.get(F12)?.work.stage).equal('triage');
    should(loops.rows.size).equal(0);
  });

  it('should write the decision and a history line when the answer comes with the triage', async () => {
    const loops = new MemoryLoopDecisions('on');
    const world = workWorld([fresh()], { loops });

    await world.work.triage(F12, { triage: triage(), loop: { answer: 'no', why: 'easy to see and undo' } }, LEAD);

    should(loops.rows.get('F12')).containEql({ loop: 'no', why: 'easy to see and undo', by: 'ferret' });
    should(world.loopNotes).have.length(1);
    should(world.loopNotes[0]).match(/^Loop: no \(.*: easy to see and undo\)$/u);
    should(world.store.cards.get(F12)?.work.triage).not.be.undefined();
  });

  it('should ask nothing of a task that is not a make task, or while Loops is off, or without the port', async () => {
    const findOut = workWorld([fresh({ kind: 'find-out' })], { loops: new MemoryLoopDecisions('on') });
    await findOut.work.triage(F12, { triage: triage({ kind: 'find-out' }) }, LEAD);
    should(findOut.store.cards.get(F12)?.work.triage?.kind).equal('find-out');

    const off = workWorld([fresh()], { loops: new MemoryLoopDecisions('off') });
    await off.work.triage(F12, { triage: triage() }, LEAD);
    should(off.store.cards.get(F12)?.work.triage).not.be.undefined();

    // An answer given all the same is no failure, and nothing is kept of it.
    const loops = new MemoryLoopDecisions('off');
    const given = workWorld([fresh()], { loops });
    await given.work.triage(F12, { triage: triage(), loop: { answer: 'yes', why: 'it hurts' } }, LEAD);
    should(given.store.cards.get(F12)?.work.triage).not.be.undefined();
    should(loops.rows.size).equal(0);
    should(given.loopNotes).eql([]);

    const plain = workWorld([fresh()]);
    await plain.work.triage(F12, { triage: triage() }, LEAD);
    should(plain.store.cards.get(F12)?.work.triage).not.be.undefined();
  });

  it('should keep the owner’s word: a ferret cannot turn it round, and new words of his can', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ownerSaid('no', 'no loop, just a quick check'));
    const world = workWorld([fresh()], { loops });

    const refused = await refusalOf(
      world.work.triage(F12, { triage: triage(), loop: { answer: 'yes', why: 'I think it hurts' } }, LEAD),
    );
    should(refused.code).equal('forbidden');
    should(loops.rows.get('F12')?.loop).equal('no');

    await world.work.triage(
      F12,
      { triage: triage(), loop: { answer: 'yes', why: 'he asked for a loop', said: 'loop it' } },
      LEAD,
    );
    should(loops.rows.get('F12')).containEql({ loop: 'yes', by: 'owner', words: 'loop it' });
  });

  it('should not ask again when the task already has its answer (a re-triage), nor treat an unreadable file as one', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('yes'));
    const world = workWorld([fresh()], { loops });
    await world.work.triage(F12, { triage: triage() }, LEAD);
    should(loops.rows.get('F12')?.loop).equal('yes');

    // A file that cannot be read asks nothing and writes nothing: a review is asked for as before.
    const unreadable = new MemoryLoopDecisions('unreadable');
    const damaged = workWorld([fresh()], { loops: unreadable });
    await damaged.work.triage(F12, { triage: triage(), loop: { answer: 'no', why: 'easy' } }, LEAD);
    await damaged.work.triage(F12, { triage: triage() }, LEAD);
    should(unreadable.rows.size).equal(0);
    should(damaged.store.cards.get(F12)?.work.triage).not.be.undefined();
  });
});

describe('what the loops plugin reads: board.work.loopOf and withoutLoop', () => {
  const portOf = (loops: MemoryLoopDecisions) => {
    const world = workWorld([fresh()], { loops });
    const settle = async <T>(work: () => Promise<T>) => ({ ok: true as const, value: await work() });
    // The ports of the world's work service are the ones WorkOutcomes reads.
    const ports = { loops } as unknown as ConstructorParameters<typeof WorkOutcomes>[0];
    return new WorkOutcomes(ports, world.board as never, async () => ({ raised: true })).port(settle as never);
  };

  it('should answer the decision, and undefined when none was made or the file cannot be read', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('no'));
    loops.rows.set('F13', ferretSaid('yes'));
    const port = portOf(loops);
    should(await port.loopOf(F12)).equal('no');
    should(await port.loopOf('F13' as TaskId)).equal('yes');
    should(await port.loopOf('F14' as TaskId)).be.undefined();
    loops.mode = 'unreadable';
    should(await port.loopOf(F12)).be.undefined();
  });

  it('should say "without a loop" only for a decision no', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ownerSaid('no'));
    loops.rows.set('F13', ferretSaid('yes'));
    should(await loops.withoutLoop(F12)).be.true();
    should(await loops.withoutLoop('F13' as TaskId)).be.false();
    should(await loops.withoutLoop('F14' as TaskId)).be.false();
    loops.mode = 'unreadable';
    should(await loops.withoutLoop(F12)).be.false();
  });
});

describe('his word through the service (lazaro, 24 Dec)', () => {
  it('should keep his word on an answer the ferret already gave: ferret yes, his yes, then a ferret no is refused', async () => {
    const loops = new MemoryLoopDecisions('on');
    const world = workWorld([fresh()], { loops });
    await world.work.triage(F12, { triage: triage(), loop: { answer: 'yes', why: 'it hurts' } }, LEAD);
    should(loops.rows.get('F12')?.by).equal('ferret');

    await world.work.triage(F12, { loop: { answer: 'yes', why: 'he asked', said: 'yes, loop it' } }, LEAD);
    should(loops.rows.get('F12')).containEql({ loop: 'yes', by: 'owner', words: 'yes, loop it' });
    should(world.loopNotes.at(-1)).containEql('says the owner said: "yes, loop it"');

    const refused = await refusalOf(world.work.triage(F12, { loop: { answer: 'no', why: 'I think not' } }, LEAD));
    should(refused.code).equal('forbidden');
    should(loops.rows.get('F12')?.loop).equal('yes');
  });
});

describe('fy task loop: the answer alone, after the triage', () => {
  const at = (stage: WorkBlock['stage']) => fresh({ stage, triage: triage({ size: 'small' }) });

  it('should write the file and a note at spec and at work, and never touch the task itself', async () => {
    for (const stage of ['spec', 'work'] as const) {
      const loops = new MemoryLoopDecisions('on');
      const world = workWorld([at(stage)], { loops });
      const before = world.store.cards.get(F12);

      await world.work.triage(F12, { loop: { answer: 'no', why: 'he said no loop', said: 'no loop' } }, OWNER);

      should(loops.rows.get('F12')).containEql({ loop: 'no', by: 'owner', words: 'no loop' });
      should(world.loopNotes[0]).containEql('the owner: "no loop"');
      should(world.store.cards.get(F12)).equal(before);
    }
  });

  it('should refuse a task that is not a make task before built, a helper, an unreadable file, and a ferret over his word', async () => {
    const loops = new MemoryLoopDecisions('on');
    const done = workWorld([fresh({ stage: 'built' })], { loops });
    should((await refusalOf(done.work.triage(F12, { loop: { answer: 'no', why: 'x' } }, LEAD))).code).equal('invalid');
    const findOut = workWorld([fresh({ kind: 'find-out', stage: 'work' })], { loops });
    should((await refusalOf(findOut.work.triage(F12, { loop: { answer: 'no', why: 'x' } }, LEAD))).code).equal(
      'invalid',
    );

    const damaged = workWorld([at('work')], { loops: new MemoryLoopDecisions('unreadable') });
    should((await refusalOf(damaged.work.triage(F12, { loop: { answer: 'no', why: 'x' } }, LEAD))).message).containEql(
      'cannot be read',
    );

    const kept = new MemoryLoopDecisions('on');
    kept.rows.set('F12', ownerSaid('yes', 'loop it'));
    const held = workWorld([at('work')], { loops: kept });
    should((await refusalOf(held.work.triage(F12, { loop: { answer: 'no', why: 'x' } }, LEAD))).code).equal(
      'forbidden',
    );
  });
});

describe('a plan that says merged green keeps that check with no loop', () => {
  it('should answer merge-built, not no-loop', async () => {
    const merged = boardTask({
      id: 'F12',
      work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }), spec: approvedMergedGreen() },
    });
    const marks = { standing: async () => ({ kind: 'no-loop' }) as const, mark: async () => undefined };
    const standing = await reviewStandingOf(merged, marks);
    should(standing.kind).equal('merge-built');
    const plain = boardTask({ id: 'F12', work: { kind: 'make', stage: 'work', triage: triage({ size: 'small' }) } });
    should((await reviewStandingOf(plain, marks)).kind).equal('no-loop');
  });
});

describe('a tiny ask decided loop yes is not quick', () => {
  const his = (): Task => boardTask({ id: 'F12', assignee: 'lead' });

  it('should stay in New for its plan, where a tiny with no loop goes to work at once', async () => {
    const loopsNo = new MemoryLoopDecisions('on');
    const quick = workWorld([his()], { loops: loopsNo });
    await quick.work.triage(F12, { triage: triage({ size: 'tiny' }), loop: { answer: 'no', why: 'a typo' } }, OWNER);
    should(quick.store.cards.get(F12)?.work.stage).equal('work');
    should(quick.store.cards.get(F12)?.work.triage?.quick).equal(true);

    const loopsYes = new MemoryLoopDecisions('on');
    const looped = workWorld([his()], { loops: loopsYes });
    await looped.work.triage(
      F12,
      { triage: triage({ size: 'tiny' }), loop: { answer: 'yes', why: 'it hurts' } },
      OWNER,
    );
    should(looped.store.cards.get(F12)?.work.stage).equal('triage');
    should(looped.store.cards.get(F12)?.work.triage?.quick).not.equal(true);
  });
});

describe('once a round has run, the ferret does not switch the review off (dominik, 25 Dec)', () => {
  const NO = { loop: { answer: 'no', why: 'I think it is fine' } } as const;
  const atWork = (work: Partial<WorkBlock> = {}) =>
    fresh({ stage: 'work', triage: triage({ size: 'small' }), ...work });
  const decidedYes = () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('yes'));
    return loops;
  };

  it('should refuse its no after a run, also when the run is over, and leave the answer yes', async () => {
    const loops = decidedYes();
    const world = workWorld([atWork()], { loops });
    await world.rounds.running([F12]);
    should((await refusalOf(world.work.triage(F12, NO, LEAD))).code).equal('forbidden');

    await world.rounds.running([]);
    const refused = await refusalOf(world.work.triage(F12, NO, LEAD));

    should(refused.code).equal('forbidden');
    should(refused.message).containEql('a round has already run on this task').and.containEql('--said');
    should(loops.rows.get('F12')?.loop).equal('yes');
    should(world.loopNotes).eql([]);
  });

  it('should refuse it from the trip on the task alone, as after a restart, and at a second triage too', async () => {
    const loops = decidedYes();
    const world = workWorld([atWork({ roundTrips: ['loops.trip:F12:g1:3'] })], { loops });
    should((await refusalOf(world.work.triage(F12, NO, LEAD))).code).equal('forbidden');
    // A second triage is written only while the task stands at triage.
    const again = workWorld([fresh({ triage: triage(), roundTrips: ['loops.trip:F12:g1:3'] })], { loops });
    should((await refusalOf(again.work.triage(F12, { triage: triage(), ...NO }, LEAD))).code).equal('forbidden');
    should(loops.rows.get('F12')?.loop).equal('yes');
  });

  it('should hold it through a restart while the faults of a round are being fixed (no trip is stored yet)', async () => {
    const loops = decidedYes();
    const world = workWorld([atWork()], { loops });
    const early = await refusalOf(world.work.triage(F12, NO, LEAD));
    should(early.code).equal('forbidden');
    should(early.message).containEql('ask again in a minute');

    await world.rounds.running([F12]);
    should((await refusalOf(world.work.triage(F12, NO, LEAD))).message).containEql('a round has already run');
    should(loops.rows.get('F12')?.loop).equal('yes');
  });

  it('should refuse a first answer no as well: a task with no answer is reviewed', async () => {
    const loops = new MemoryLoopDecisions('on');
    const world = workWorld([atWork()], { loops });
    await world.rounds.running([F12]);
    should((await refusalOf(world.work.triage(F12, NO, LEAD))).code).equal('forbidden');
    should(loops.rows.size).equal(0);
  });

  it('should take the owner’s word at any time: his own, and his words brought by the ferret', async () => {
    for (const [caller, said] of [
      [OWNER, undefined],
      [LEAD, 'stop looping on this'],
    ] as const) {
      const loops = decidedYes();
      const world = workWorld([atWork()], { loops });
      await world.rounds.running([F12]);
      await world.work.triage(
        F12,
        { loop: { answer: 'no', why: 'enough', ...(said === undefined ? {} : { said }) } },
        caller,
      );
      should(loops.rows.get('F12')).containEql({ loop: 'no', by: 'owner' });
    }
  });

  it('should let it change its mind while no round has run, and from no to yes always', async () => {
    const loops = decidedYes();
    const world = workWorld([atWork()], { loops });
    await world.rounds.running(['F99' as TaskId]);
    await world.work.triage(F12, NO, LEAD);
    should(loops.rows.get('F12')?.loop).equal('no');

    await world.rounds.running([F12]);
    await world.work.triage(F12, { loop: { answer: 'yes', why: 'it hurts' } }, LEAD);
    should(loops.rows.get('F12')?.loop).equal('yes');
  });
});

describe('once the plan is before the owner, a ferret turns the loop answer round in neither direction (catlin, 25 Dec)', () => {
  const small = triage({ size: 'small' });
  const plan = [
    '# Spec',
    ...requiredSections(small.kind, triageDepth(small)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- as it was [rule]' : 'said',
      '',
    ]),
  ].join('\n');
  const other = { yes: 'no', no: 'yes' } as const;
  /** F12 at spec, decided `loop`, with its plan written: the owner's own ask, so the yes is the owner's (an agent's on a topic left to run needs none). */
  const written = async (loop: 'yes' | 'no', askedBy: 'person' | 'agent' = 'person') => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid(loop));
    const world = workWorld(
      [fresh({ stage: 'spec', triage: small, topic: { ferret: 'lead', id: 'A7' } }, { askedBy })],
      { loops, ...(askedBy === 'agent' ? { topics: { A7: { autonomy: 'own' as const, pinned: [] } } } : {}) },
    );
    await world.spec.write(F12, { markdown: plan }, LEAD);
    const turn = async (said?: string, caller: typeof LEAD | typeof OWNER = LEAD) =>
      await world.work.triage(
        F12,
        { loop: { answer: other[loop], why: 'I think again', ...(said === undefined ? {} : { said }) } },
        caller,
      );
    return { loops, world, turn, answer: () => loops.rows.get('F12')?.loop };
  };

  it('should refuse the other answer while the plan waits for the owner’s yes, and after it', async () => {
    for (const loop of ['no', 'yes'] as const) {
      const { world, turn, answer } = await written(loop);
      should(world.raised.approvals[0]?.loop).startWith(`Loop: ${loop}.`);
      const open = await refusalOf(turn());
      should(open.code).equal('forbidden');
      should(open.message).containEql(`says "loop: ${loop}"`).and.containEql('--said');
      // True with the agenda off too.
      should(open.message).not.match(/agenda/iu);

      await world.spec.approve(F12, { version: 1 }, OWNER);
      should(world.store.cards.get(F12)?.work?.stage).equal('work');
      await world.rounds.running(['F99' as TaskId]);
      should((await refusalOf(turn())).message).containEql('not yours to change now');
      should(answer()).equal(loop);
      should(world.loopNotes).eql([]);
      // The same answer again is no change, so it is no refusal.
      await world.work.triage(F12, { loop: { answer: loop, why: 'as before' } }, LEAD);
      should(answer()).equal(loop);
    }
  });

  it('should read a plan with no answer yet as one that promises the check', async () => {
    const { loops, world } = await written('yes');
    loops.rows.clear();
    should((await refusalOf(world.work.triage(F12, { loop: { answer: 'no', why: 'x' } }, LEAD))).code).equal(
      'forbidden',
    );
    await world.work.triage(F12, { loop: { answer: 'yes', why: 'x' } }, LEAD);
    should(loops.rows.get('F12')?.loop).equal('yes');
  });

  it('should refuse it with a triage too: both doors ask the same question', async () => {
    const { world, answer } = await written('no');
    const held = world.store.cards.get(F12) as Task;
    world.store.cards.set(F12, { ...held, work: { ...(held.work as WorkBlock), stage: 'triage' } });
    const again = world.work.triage(F12, { triage: small, loop: { answer: 'yes', why: 'I think again' } }, LEAD);
    should((await refusalOf(again)).message).containEql('not yours to change now');
    should(answer()).equal('no');
  });

  it('should take the owner’s word at any time: brought by the ferret, or the owner’s own', async () => {
    for (const loop of ['no', 'yes'] as const) {
      const brought = await written(loop);
      await brought.turn('turn it round');
      should(brought.loops.rows.get('F12')).containEql({ loop: other[loop], by: 'owner', words: 'turn it round' });
      const own = await written(loop);
      await own.world.spec.approve(F12, { version: 1 }, OWNER);
      await own.turn(undefined, OWNER);
      should(own.answer()).equal(other[loop]);
    }
  });

  it('should ask about the plan anew when the owner’s words turn the answer while its item is open: the new line, one open item', async () => {
    for (const loop of ['no', 'yes'] as const) {
      const { world, turn } = await written(loop);
      should(await world.spec.approvalState(F12, OWNER)).containEql({ agenda: 'A1' });
      await turn('turn it round');

      should(world.raised.approvals).have.length(2);
      const [, anew] = world.raised.approvals;
      should(anew?.after).equal('A1');
      should(anew?.version).equal(1);
      should(anew?.loop).match(
        new RegExp(`^Loop: ${other[loop]}\\. You said: "turn it round" \\(told by .+\\)\\.$`, 'u'),
      );
      should(anew?.noLoop).equal(other[loop] === 'no' ? true : undefined);
      // The first is closed, so exactly one is open, and it is the new one.
      const state = await world.spec.approvalState(F12, OWNER);
      should(state).containEql({ agenda: 'A2', state: 'waiting-owner' });
      should(state.reasons.map(reason => reason.code).includes('no-loop')).equal(other[loop] === 'no');
      // Turned back again: the third takes the place of the second.
      await world.work.triage(F12, { loop: { answer: loop, why: 'as at first', said: 'no, as before' } }, LEAD);
      should(world.raised.approvals.map(draft => draft.after)).eql([undefined, 'A1', 'A2']);
      should(await world.spec.approvalState(F12, OWNER)).containEql({ agenda: 'A3' });
    }
  });

  it('should leave one open item with the last words when two turns come at once', async () => {
    const { world, turn, loops } = await written('no');
    const say = async (answer: 'yes' | 'no', said: string) =>
      await world.work.triage(F12, { loop: { answer, why: 'said so', said } }, LEAD);
    await turn('loop it');
    await Promise.all([say('no', 'no loop'), say('no', 'really no loop')]);
    const open = (await world.spec.approvalState(F12, OWNER)).agenda;
    should(open).equal(`A${String(world.raised.approvals.length)}`);
    should(world.raised.approvals.at(-1)?.loop).startWith(
      `Loop: no. You said: "${String(loops.rows.get('F12')?.words)}"`,
    );
  });

  const merged = plan.replace(/## Built check\n[\s\S]*?(?=\n## |$)/u, '## Built check\nmerged green\n');

  it('should promise no check for a plan that is built by its merge, whatever the loop answer is, and say why there is none', async () => {
    const topic = { ferret: 'lead', id: 'A7' };
    for (const [decision, line, reason] of [
      [ferretSaid('yes'), `Loop: yes. easy to see. ${LOOP_BUT_MERGE} ${CHANGE_FOR_LOOP}`, DONE_BY_MERGE],
      // The owner is never asked to say "loop" a second time. (Where rounds are in use such a plan is refused: the next row.)
      [ownerSaid('yes', 'loop it'), `Loop: yes. You said: "loop it". ${LOOP_BUT_MERGE}`, DONE_BY_MERGE],
      [undefined, undefined, DONE_BY_MERGE],
      [ferretSaid('no'), 'Loop: no. easy to see.', 'Loop: no. easy to see.'],
    ] as const) {
      const loops = new MemoryLoopDecisions('on');
      if (decision !== undefined) loops.rows.set('F12', decision);
      const world = workWorld([fresh({ stage: 'spec', triage: small, topic }, { askedBy: 'person' })], { loops });
      await world.spec.write(F12, { markdown: merged }, LEAD);
      const [draft] = world.raised.approvals;
      should(draft?.byMerge).equal(true);
      should(draft?.loop).equal(line);
      const { reasons } = await world.spec.approvalState(F12, OWNER);
      should(reasons.filter(each => each.code === 'no-loop')).eql([{ code: 'no-loop', text: reason }]);
    }
    const { world } = await written('yes');
    should(world.raised.approvals[0]?.byMerge).be.undefined();
  });

  it('should refuse a plan no loop can read when the OWNER wants a loop, and take one that names a check', async () => {
    const readable = merged
      .replace(/## Done when\n[\s\S]*?(?=\n## |$)/u, '## Done when\n- G1: it is so\n')
      .replace('merged green', '- run: bun test packages/x (proves G1)');
    const topic = { ferret: 'lead', id: 'A7' };
    for (const [decision, refused] of [
      [ownerSaid('yes', 'use a loop'), true],
      [ferretSaid('yes'), false],
      [undefined, false],
    ] as const) {
      const loops = new MemoryLoopDecisions('on');
      if (decision !== undefined) loops.rows.set('F12', decision);
      const world = workWorld([fresh({ stage: 'spec', triage: small, topic }, { askedBy: 'person' })], {
        loops,
        roundsInUse: true,
      });
      if (refused) {
        const answer = await refusalOf(world.spec.write(F12, { markdown: merged }, LEAD));
        should(answer.message).containEql(OWNER_WANTS_LOOP);
        should(world.raised.approvals).have.length(0);
        await world.spec.write(F12, { markdown: readable }, LEAD);
        should(world.raised.approvals[0]?.byMerge).be.undefined();
      } else await world.spec.write(F12, { markdown: merged }, LEAD);
      should(world.raised.approvals).have.length(1);
    }
  });

  it('should refuse a plan no loop can read for what always gets a second look, and say one plain sentence on the item of the next', async () => {
    const topic = { ferret: 'lead', id: 'A7' };
    const paid = { askedBy: 'person', title: 'Set it to 6 dollars' } as const;
    const worldWith = (decision: LoopDecision) => {
      const loops = new MemoryLoopDecisions('on');
      loops.rows.set('F12', decision);
      return workWorld([fresh({ stage: 'spec', triage: small, topic }, paid)], { loops, roundsInUse: true });
    };
    const world = worldWith(ferretSaid('yes'));
    const answer = await refusalOf(world.spec.write(F12, { markdown: merged }, LEAD));
    should(answer.message).startWith('&F12 is about money ("6 dollars"), which always gets a second look');
    should(world.raised.approvals).have.length(0);
    const readable = merged
      .replace(/## Done when\n[\s\S]*?(?=\n## |$)/u, '## Done when\n- G1: it is so\n')
      .replace('merged green', '- run: bun test packages/x (proves G1)');
    await world.spec.write(F12, { markdown: readable }, LEAD);
    should(world.raised.approvals[0]?.loop).equal(
      'This is about money, so I show you the plan first, and another ferret checks it.',
    );
    // The owner's own no loop wins: the merge may finish it.
    const his = worldWith(ownerSaid('no', 'no loop'));
    await his.spec.write(F12, { markdown: merged }, LEAD);
    should(his.raised.approvals[0]?.loop).equal(
      'This is about money, so I show you the plan first. Loop: no. You said: "no loop".',
    );
  });

  it('should tell the ferret, not the owner, when the owner wants a loop while a plan no loop can read waits', async () => {
    const topic = { ferret: 'lead', id: 'A7' };
    // Whatever its ferret had answered: a yes of the ferret's is no reason to leave "press Change" before an owner who said it.
    for (const prior of ['yes', 'no'] as const) {
      const loops = new MemoryLoopDecisions('on');
      loops.rows.set('F12', ferretSaid(prior));
      const world = workWorld([fresh({ stage: 'spec', triage: small, topic }, { askedBy: 'person' })], {
        loops,
        roundsInUse: true,
      });
      await world.spec.write(F12, { markdown: merged }, LEAD);
      const said = { loop: { answer: 'yes', why: 'said so', said: 'use a loop' } } as const;
      const { next } = await world.work.triage(F12, said, LEAD);
      should(next).containEql('The answer is written, but its plan is not before the owner now');
      should(next).containEql(OWNER_WANTS_LOOP);
      should(loops.rows.get('F12')).containEql({ loop: 'yes', by: 'owner' });
      should(world.loopNotes).have.length(1);
      should(world.raised.approvals).have.length(1);
      should((await world.spec.approvalState(F12, OWNER)).agenda).be.undefined();
    }
  });

  it('should leave the item as it is when the owner’s words say what it says already, or when no item is open', async () => {
    const { world, answer } = await written('yes');
    await world.work.triage(F12, { loop: { answer: 'yes', why: 'said so', said: 'yes, loop it' } }, LEAD);
    should(world.raised.approvals).have.length(1);
    await world.spec.approve(F12, { version: 1 }, OWNER);
    await world.work.triage(F12, { loop: { answer: 'no', why: 'said so', said: 'no loop' } }, LEAD);
    should(world.raised.approvals).have.length(1);
    should(answer()).equal('no');
  });

  it('should change nothing while the owner is just answering the item, and say so', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('no'));
    const topic = { ferret: 'lead', id: 'A7' };
    const world = workWorld([fresh({ stage: 'spec', triage: small, topic }, { askedBy: 'person' })], {
      loops,
      answeringNow: true,
    });
    await world.spec.write(F12, { markdown: plan }, LEAD);
    const refused = await refusalOf(
      world.work.triage(F12, { loop: { answer: 'yes', why: 'said so', said: 'loop it' } }, LEAD),
    );
    should(refused.message).containEql('the owner is just answering the plan of &F12');
    should(loops.rows.get('F12')?.loop).equal('no');
    should(world.raised.approvals).have.length(1);
    should(world.loopNotes).eql([]);
  });

  it('should tell the ferret when the plan could not be put before the owner again, and ask with the next version', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('no'));
    const topic = { ferret: 'lead', id: 'A7' };
    const world = workWorld([fresh({ stage: 'spec', triage: small, topic }, { askedBy: 'person' })], {
      loops,
      askedAnewFails: 'Asks is down',
    });
    await world.spec.write(F12, { markdown: plan }, LEAD);
    const said = { loop: { answer: 'yes', why: 'said so', said: 'loop it' } } as const;
    const { next } = await world.work.triage(F12, said, LEAD);
    should(next).containEql('is written, but its plan is not before the owner now');
    should(next).containEql('fy task spec F12 --file');
    // The answer stands, its history line too, and no item is open.
    should(loops.rows.get('F12')?.loop).equal('yes');
    should(world.loopNotes).have.length(1);
    should((await world.spec.approvalState(F12, OWNER)).agenda).be.undefined();
    // What the ferret is told to do puts it before the owner.
    await world.spec.write(F12, { markdown: plan }, LEAD);
    should(world.raised.approvals.at(-1)).containEql({ version: 2, loop: 'Loop: yes. You said: "loop it".' });
    should((await world.spec.approvalState(F12, OWNER)).agenda).be.a.String();
  });

  it('should tell the ferret when the item was taken back and the plan needs no yes any more: it does not stand still in silence', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('no'));
    const topics: Record<string, { autonomy: 'ask' | 'own'; pinned: [] }> = { A7: { autonomy: 'ask', pinned: [] } };
    const topic = { ferret: 'lead', id: 'A7' };
    const world = workWorld([fresh({ stage: 'spec', triage: small, topic }, { askedBy: 'agent' })], { loops, topics });
    await world.spec.write(F12, { markdown: plan }, LEAD);
    should(world.raised.approvals).have.length(1);
    // Meanwhile the topic may run on its own.
    topics.A7 = { autonomy: 'own', pinned: [] };
    const said = { loop: { answer: 'yes', why: 'said so', said: 'loop it' } } as const;
    const { next } = await world.work.triage(F12, said, LEAD);
    should(next).containEql('is written, but its plan is not before the owner now');
    should(next).containEql('then it goes on, or the owner is asked if a yes is needed');
    should(world.raised.approvals).have.length(1);
    // Written again as it is told, the plan goes on.
    await world.spec.write(F12, { markdown: plan }, LEAD);
    should(world.store.cards.get(F12)?.work?.spec?.approved).containEql({ via: 'none' });
  });

  it('should ask with the answer that stands when the new one cannot be written', async () => {
    const { loops, world, turn } = await written('no');
    loops.decide = async () => {
      throw new Error('the disk is full');
    };
    await turn('loop it').then(
      () => should.fail('written', 'refused'),
      (error: unknown) => should(String(error)).containEql('the disk is full'),
    );
    should(world.raised.approvals.map(draft => draft.loop)).eql(['Loop: no. easy to see.', 'Loop: no. easy to see.']);
    should(await world.spec.approvalState(F12, OWNER)).containEql({ agenda: 'A2' });
  });

  it('should be free before a plan, and refused after the owner’s "Change" unless the ferret brings those words', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set('F12', ferretSaid('no'));
    const early = workWorld([fresh({ stage: 'spec', triage: small })], { loops });
    await early.work.triage(F12, { loop: { answer: 'yes', why: 'it hurts' } }, LEAD);
    should(loops.rows.get('F12')?.loop).equal('yes');

    const { world, turn, answer } = await written('no');
    await world.spec.change(F12, { version: 1, text: 'please check it in a loop' }, OWNER, 'answer-1');
    should((await refusalOf(turn())).code).equal('forbidden');
    should(answer()).equal('no');
    await turn('please check it in a loop');
    await world.spec.write(F12, { markdown: plan }, LEAD);
    // The first item is over by that "Change": it is not asked again, and the second version shows the words.
    should(world.raised.approvals.map(draft => draft.version)).eql([1, 2]);
    should(world.raised.approvals.at(-1)).containEql({
      version: 2,
      loop: 'Loop: yes. You said: "please check it in a loop".',
    });
  });

  it('should keep it after a later version that needs no yes: what the owner approved on the first stands', async () => {
    const { world, turn, answer } = await written('no');
    await world.spec.approve(F12, { version: 1 }, OWNER);
    const held = world.store.cards.get(F12) as Task;
    const work = held.work as WorkBlock;
    const next = workSpecOf({ version: 2, markdown: plan, approved: { via: 'none', at: NOW } });
    world.store.cards.set(F12, { ...held, work: { ...work, spec: next } });
    should((await refusalOf(turn())).code).equal('forbidden');
    should(answer()).equal('no');
  });

  it('should leave a plan nobody put to the owner to the ferret', async () => {
    const { world, turn, answer } = await written('no', 'agent');
    should(world.raised.approvals).have.length(0);
    should(world.store.cards.get(F12)?.work?.spec?.approved).containEql({ via: 'none' });
    await turn();
    should(answer()).equal('yes');
  });
});

describe('no loop while its rounds run: whoever says it is told (dominik, 25 Dec)', () => {
  const HIS_NO = { loop: { answer: 'no', why: 'he said so', said: 'no loop' } } as const;
  const atWork = () => fresh({ stage: 'work', triage: triage({ size: 'small' }) });

  it('should answer that rounds run, alone and with a triage, and nothing for a yes', async () => {
    const world = workWorld([atWork()], { loops: new MemoryLoopDecisions('on') });
    await world.rounds.running([F12]);
    should((await world.work.triage(F12, { loop: { answer: 'yes', why: 'it hurts' } }, LEAD)).rounds).be.undefined();
    should((await world.work.triage(F12, HIS_NO, LEAD)).rounds).equal('running');
    should((await world.work.triage(F12, HIS_NO, OWNER)).rounds).equal('running');

    const again = workWorld([fresh({ triage: triage() })], { loops: new MemoryLoopDecisions('on') });
    await again.rounds.running([F12]);
    should((await again.work.triage(F12, { triage: triage(), ...HIS_NO }, LEAD)).rounds).equal('running');
  });

  it('should answer not-known for a task at work whose run the Board has not heard of, before and after Loops said its runs', async () => {
    const world = workWorld([atWork()], { loops: new MemoryLoopDecisions('on') });
    should((await world.work.triage(F12, HIS_NO, LEAD)).rounds).equal('not-known');
    // Loops said "none runs"; then rounds start, and he says no before it says its runs again (15 s).
    await world.rounds.running([]);
    should((await world.work.triage(F12, HIS_NO, LEAD)).rounds).equal('not-known');
    await world.rounds.running([F12]);
    should((await world.work.triage(F12, HIS_NO, LEAD)).rounds).equal('running');
  });

  it('should answer nothing where no rounds can run: Loops is off, the task is not at work, or it is triaged for the first time', async () => {
    const off = workWorld([atWork()], { loops: new MemoryLoopDecisions('off'), loopsOff: true });
    should((await refusalOf(off.work.triage(F12, HIS_NO, LEAD))).message).equal(LOOPS_OFF_WORDS);
    const planned = workWorld([fresh({ stage: 'spec', triage: triage() })], { loops: new MemoryLoopDecisions('on') });
    should((await planned.work.triage(F12, HIS_NO, LEAD)).rounds).be.undefined();

    // A first triage meets no rounds, also in the first moment after a start.
    const early = workWorld([fresh()], { loops: new MemoryLoopDecisions('on') });
    const first = await early.work.triage(F12, { triage: triage(), loop: { answer: 'no', why: 'a typo' } }, LEAD);
    should(first.rounds).be.undefined();
  });
});

describe('where a loop stopped, the answer can still be asked', () => {
  it('should take an answer for a make task that stalled', async () => {
    const loops = new MemoryLoopDecisions('on');
    const world = workWorld([fresh({ stage: 'stalled', resumeTo: 'work', triage: triage() })], { loops });
    await world.work.triage(
      F12,
      { loop: { answer: 'no', why: 'a loop stopped here', said: 'no loop for this one' } },
      OWNER,
    );
    should((await loops.of(F12)) as { loop: string }).containEql({ loop: 'no' });
  });
});
