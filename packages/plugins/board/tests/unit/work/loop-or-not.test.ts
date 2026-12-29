import { describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import { loopLine } from '../../../daemon/lib/work/loop-decisions.ts';
import {
  type ReviewStanding,
  reviewRefusal,
  standingKey,
  unreviewedDoneWords,
} from '../../../daemon/lib/work/review-gate.ts';
import { WorkOutcomes } from '../../../daemon/lib/work/work-outcomes.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { reviewStandingOf } from '../../../daemon/lib/work/review-marks.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const F12 = 'F12' as TaskId;
const approvedMergedGreen = () =>
  workSpecOf({
    version: 1,
    markdown: '# Make spec\n\n## Goal\n\nShip it.\n\n## Built check\n\nmerged green\n\n## Proven check\n\nnone\n',
    approved: { via: 'owner', at: NOW, by: 'owner' },
  });

/** F12, a make task in Triage, held by `lead`. */
const fresh = (work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({ id: 'F12', owner: 'lead', assignee: 'lead', work: { kind: 'make', stage: 'triage', ...work }, ...over });

const ferretSaid = (loop: 'yes' | 'no', at = NOW): LoopDecision => ({ loop, why: 'easy to see', by: 'ferret', at });
const ownerSaid = (loop: 'yes' | 'no', words = 'no loop for this', at = NOW): LoopDecision => ({
  loop,
  why: 'he said so',
  by: 'owner',
  words,
  at,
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

describe('an answer an older build kept', () => {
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

describe('the owner’s own "no loop", as the loops plugin reads it', () => {
  it('should answer their words, and nothing for a ferret’s no, a yes, no row or a file that cannot be read, whatever the switch says', async () => {
    for (const mode of ['on', 'off'] as const) {
      const loops = new MemoryLoopDecisions(mode);
      const { words: _none, ...wordless } = ownerSaid('no') as { words: string } & LoopDecision;
      loops.rows.set('F12', ownerSaid('no'));
      loops.rows.set('F13', ferretSaid('no'));
      loops.rows.set('F14', ownerSaid('yes'));
      loops.rows.set('F15', wordless);
      const world = workWorld([], { loops });
      const port = new WorkOutcomes(world.workPorts, world.board).port(async work => ({
        ok: true,
        value: await work(),
      }));
      should(await port.ownerSaidNoLoop(F12)).equal('no loop for this');
      should(await port.ownerSaidNoLoop('F15' as TaskId)).equal('');
      for (const id of ['F13', 'F14', 'F16']) should(await port.ownerSaidNoLoop(id as TaskId)).be.undefined();
      loops.mode = 'unreadable';
      should(await port.ownerSaidNoLoop(F12)).be.undefined();
    }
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

describe('fy task triage asks nothing about a loop', () => {
  it('should take a make task without an answer, note none, and send a tiny one to work, whatever an older build kept', async () => {
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set(F12, ferretSaid('yes'));
    const tiny = workWorld([boardTask({ id: 'F12', assignee: 'lead' })], { loops });
    await tiny.work.triage(F12, { triage: triage({ size: 'tiny' }) }, { kind: 'owner' });
    should(tiny.store.cards.get(F12)?.work.stage).equal('work');
    should(tiny.store.cards.get(F12)?.work.triage?.quick).equal(true);

    const small = workWorld([fresh()], { loops: new MemoryLoopDecisions('on') });
    const answer = await small.work.triage(F12, { triage: triage() }, LEAD);
    should(answer.route).equal('spec');
    should(JSON.stringify(small.store.cards.get(F12)?.history)).not.match(/loop/iu);
  });
});
