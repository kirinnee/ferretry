import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  TINY_TEMPLATE_NAME,
  requiredSections,
  triageDepth,
  specTemplate,
  tinyAndClear,
  tinySpecTemplate,
  validateSpec,
} from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { needsRounds } from '../../../daemon/lib/work/needs-rounds.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/** Tiny tasks with a loop (brief part 2): a tiny, low risk, clear make task whose decision says "loop: yes" takes its three-line plan at once. */

const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const F1 = 'F1' as TaskId;
const TOPIC = { ferret: 'lead', id: 'A7' } as const;

const tiny = (over: Partial<TriageRecord> = {}): TriageRecord => triage({ size: 'tiny', ...over });

/** The three lines a tiny task with a loop writes for itself. */
const THREE_LINES = [
  '# Tiny make spec',
  '## Goal',
  'the typo in the help line is gone',
  '## Done when',
  '- G1: `fy task --help` prints the word right',
  '## Built check',
  '- run: bun test packages/cli/tests/unit/help.test.ts (proves G1)',
  '',
].join('\n');

/** The owner's own task standing at spec, as the owner's own idea (so, without this rule, his yes is asked). */
const atSpec = (record: TriageRecord, over: Partial<Task> = {}): Task =>
  boardTask({ askedBy: 'person', work: { kind: 'make', stage: 'spec', triage: record, topic: TOPIC }, ...over });

/** The plan of a task that is NOT tiny and clear: every section its depth asks for, filled (the three lines would be refused at once). */
const fullPlan = (record: TriageRecord): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- keep it as it is [rule]' : 'something said',
      '',
    ]),
    '## Fits with the open work',
    '- nothing fits: the other tasks here are about other things',
    '',
  ].join('\n');

const said = (loop: 'yes' | 'no', by: 'ferret' | 'owner' = 'ferret'): LoopDecision => ({
  loop,
  why: 'a mistake here would hurt',
  by,
  ...(by === 'owner' ? { words: 'loop it' } : {}),
  at: NOW,
});

const decidedAs = (mode: 'on' | 'off' | 'unreadable', row?: LoopDecision): MemoryLoopDecisions => {
  const loops = new MemoryLoopDecisions(mode);
  if (row !== undefined) loops.rows.set(F1, row);
  return loops;
};

describe('tinyAndClear: the one test of "tiny, low risk, all clear"', () => {
  it('should hold for a tiny, low risk triage with no tag, emergency, discovery or blocking assumption', () => {
    should(tinyAndClear(tiny())).equal(true);
  });

  it('should not hold for anything else, nor for a triage that is not there', () => {
    should(tinyAndClear(undefined)).equal(false);
    should(tinyAndClear(triage({ size: 'small' }))).equal(false);
    should(tinyAndClear(tiny({ risk: { level: 'medium', tags: [] } }))).equal(false);
    should(tinyAndClear(tiny({ risk: { level: 'low', tags: ['data'] } }))).equal(false);
    should(tinyAndClear(tiny({ emergency: true }))).equal(false);
    should(tinyAndClear(tiny({ discovery: ['spike'] }))).equal(false);
    should(
      tinyAndClear(tiny({ assumptions: [{ text: 'the api is stable', blocking: true }] } as Partial<TriageRecord>)),
    ).equal(false);
  });
});

describe('the spec of a tiny make task with "loop: yes"', () => {
  it('should be approved at once: no yes, no question, no item, and the task goes on to work with rounds', async () => {
    const world = workWorld([atSpec(tiny())], { loops: decidedAs('on', said('yes')), roundsInUse: true });

    const answer = await world.spec.write(F1, { markdown: THREE_LINES }, LEAD);

    should(answer.approval).containEql({ state: 'approved', approver: 'none' });
    should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['tiny-with-loop']);
    should(world.raised.approvals).have.length(0);
    const task = world.store.cards.get(F1) as Task;
    should(task.work?.stage).equal('work');
    should(task.work?.spec?.approved).containEql({ via: 'none' });
    // A loop was decided, so the task is NOT quick: rounds build it, and the gate holds it until a round passed.
    should(task.work?.triage?.quick).not.equal(true);
    should(needsRounds(task)).equal(true);
    should(task.worldBlocks ?? []).have.length(0);
  });

  it('should take the same three lines the template prints', () => {
    const template = tinySpecTemplate();
    should(template).containEql('## Goal');
    should(template).containEql('## Done when');
    should(template).containEql('## Built check');
    should(template).not.containEql('## Approach');
    should(TINY_TEMPLATE_NAME).equal('tiny');
    // The validator that reads every make spec at a tiny depth reads the three lines too.
    should(validateSpec('make', 'minimal', THREE_LINES)).deepEqual([]);
    should(requiredSections('make', 'minimal')).deepEqual(['Goal', 'Done when']);
    should(specTemplate('make', 'minimal')).not.containEql('## Built check');
  });
});

describe('what keeps the plan and the yes as they were', () => {
  const asked = async (record: TriageRecord, loops: MemoryLoopDecisions | undefined, over: Partial<Task> = {}) => {
    const world = workWorld([atSpec(record, over)], loops === undefined ? {} : { loops });
    const answer = await world.spec.write(
      F1,
      { markdown: tinyAndClear(record) ? THREE_LINES : fullPlan(record) },
      LEAD,
    );
    return { answer, world };
  };

  it('should ask the owner when the decision is "no", turned round by him, missing or unreadable, and with no decision store at all', async () => {
    for (const loops of [
      decidedAs('on', said('no')),
      decidedAs('on', said('no', 'owner')),
      decidedAs('on'),
      decidedAs('unreadable'),
      decidedAs('off'),
      undefined,
    ]) {
      const { answer, world } = await asked(tiny(), loops);
      should(answer.approval.state).equal('waiting-owner');
      should(answer.approval.reasons.map(reason => reason.code)).deepEqual(['owner-idea']);
      should(world.raised.approvals).have.length(1);
      should((world.store.cards.get(F1) as Task).work?.stage).equal('spec');
    }
  });

  it('should take the plan at once when a stored "loop: yes" stands and Loops is switched off later: the gate is off then, nothing stands still', async () => {
    const { answer, world } = await asked(tiny(), decidedAs('off', said('yes')));
    should(answer.approval).containEql({ state: 'approved', approver: 'none' });

    const off = workWorld([atSpec(tiny())], { loops: decidedAs('off', said('yes')), roundsInUse: false });
    const { approval } = await off.spec.write(F1, { markdown: THREE_LINES }, LEAD);
    should(approval.reasons).eql([
      { code: 'tiny-with-loop', text: 'it is tiny, low risk and clear: its short plan is taken at once' },
    ]);
    should((world.store.cards.get(F1) as Task).work?.stage).equal('work');
  });

  it('should ask the owner when the task is not tiny, even with "loop: yes" (plan, yes, loop as ever)', async () => {
    const { answer } = await asked(triage({ size: 'small' }), decidedAs('on', said('yes')));
    should(answer.approval.state).equal('waiting-owner');
  });

  it('should ask the owner when a tiny task carries a risk, a tag or a new decision, "loop: yes" or not', async () => {
    for (const record of [
      tiny({ risk: { level: 'low', tags: ['data'] } }),
      tiny({ risk: { level: 'high', tags: [] } }),
      tiny({ emergency: true }),
    ]) {
      const { answer } = await asked(record, decidedAs('on', said('yes')));
      should(answer.approval.state).equal('waiting-owner');
    }
  });

  it('should leave a find-out, an act and a watch to their own rules', async () => {
    for (const kind of ['act', 'watch'] as const) {
      const world = workWorld(
        [boardTask({ askedBy: 'person', work: { kind, stage: 'spec', triage: tiny({ kind }), topic: TOPIC } })],
        { loops: decidedAs('on', said('yes')) },
      );
      const answer = await world.spec.write(F1, { markdown: THREE_LINES }, LEAD).catch(() => undefined);
      should(answer?.approval.reasons.map(reason => reason.code) ?? []).not.containEql('tiny-with-loop');
    }
  });
});

describe('the owner turns the loop answer to yes while the plan of a tiny task waits for him', () => {
  it('should take the item back and tell the one who turned the answer; its plan written again is taken at once, with no new item', async () => {
    const loops = decidedAs('on', said('no'));
    const world = workWorld([atSpec(tiny())], { loops, roundsInUse: true });
    await world.spec.write(F1, { markdown: THREE_LINES }, LEAD);
    // "loop: no": the owner is asked, as ever.
    should(world.raised.approvals).have.length(1);

    const turned = await world.spec.turnLoop(F1, LEAD, async () => {
      loops.rows.set(F1, said('yes', 'owner'));
    });

    // The old item is taken back and, with the rule "tiny + loop yes", nothing asks him again: the one who turned the answer is told.
    should(turned.notAsked).equal('write-again');
    should(world.raised.approvals).have.length(1);
    should((world.store.cards.get(F1) as Task).work?.stage).equal('spec');

    // Its plan written again is taken at once, and no new item is raised.
    const again = await world.spec.write(F1, { markdown: THREE_LINES }, LEAD);
    should(again.approval).containEql({ state: 'approved', approver: 'none' });
    should(world.raised.approvals).have.length(1);
    should((world.store.cards.get(F1) as Task).work?.stage).equal('work');
  });
});
