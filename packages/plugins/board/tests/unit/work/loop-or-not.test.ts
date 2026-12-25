import { describe, it } from 'bun:test';
import should from 'should';
import type { Task, TaskId, WorkBlock } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { LOOP_ASKED_WORDS, loopChange, loopLine } from '../../../daemon/lib/work/loop-decisions.ts';
import {
  type ReviewStanding,
  reviewRefusal,
  standingKey,
  unreviewedDoneWords,
} from '../../../daemon/lib/work/review-gate.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const F12 = 'F12' as TaskId;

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
    const change = loopChange(ownerSaid('no', 'no loop, just a quick check'), { answer: 'yes', why: 'I think so' }, 'ferret', NOW);
    should(change.ok).be.false();
    should(change.ok ? '' : change.words).containEql('no loop, just a quick check').and.containEql('--loop-said');
  });
});

describe('loopLine: the one line the plan item and the task show', () => {
  it('should read "Loop: no. <why>." with one full stop', () => {
    should(loopLine(ferretSaid('no'))).equal('Loop: no. easy to see.');
    should(loopLine({ ...ferretSaid('yes'), why: 'A mistake here hurts.\n  A lot!' })).equal('Loop: yes. A mistake here hurts. A lot.');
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
    should(world.loopNotes).eql(['Loop: no (the ferret): easy to see and undo']);
    should(world.store.cards.get(F12)?.work.triage).not.be.undefined();
  });

  it('should ask nothing of a task that is not a make task, or while Loops is off, or without the port', async () => {
    const findOut = workWorld([fresh({ kind: 'find-out' })], { loops: new MemoryLoopDecisions('on') });
    await findOut.work.triage(F12, { triage: triage({ kind: 'find-out' }) }, LEAD);
    should(findOut.store.cards.get(F12)?.work.triage?.kind).equal('find-out');

    const off = workWorld([fresh()], { loops: new MemoryLoopDecisions('off') });
    await off.work.triage(F12, { triage: triage() }, LEAD);
    should(off.store.cards.get(F12)?.work.triage).not.be.undefined();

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

    const damaged = workWorld([fresh()], { loops: new MemoryLoopDecisions('unreadable') });
    const refused = await refusalOf(damaged.work.triage(F12, { triage: triage() }, LEAD));
    should(refused.message).equal(LOOP_ASKED_WORDS);
  });
});
