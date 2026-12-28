import { describe, it } from 'bun:test';
import should from 'should';
import {
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkBlock,
  readMakeSpec,
  requiredSections,
  roundSpecRefusal,
  specTemplate,
  triageDepth,
  workSpecOf,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { MemoryLoopDecisions } from '../../support/loop-decisions.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const F1 = 'F1' as TaskId;
const TOPIC = { ferret: 'lead', id: 'A7' } as const;

/** A spec with every section the record's depth asks for filled; `over` replaces a section's words. */
const spec = (record: TriageRecord, over: Readonly<Record<string, string>> = {}): string => {
  const required = requiredSections(record.kind, triageDepth(record));
  // A section the depth does not ask for, but `over` names, is written too (a small task may still carry a Built check).
  const named = [...required, ...Object.keys(over).filter(name => !required.includes(name))];
  return [
    '# Spec',
    ...named.flatMap(name => [
      `## ${name}`,
      over[name] ?? (name === 'Decisions' ? '- keep it as it is [rule]' : 'something said'),
      '',
    ]),
  ].join('\n');
};

/** The two sections as the lead wrote them in the first real run: a bare command, goals no check names, a prose line among the goals. */
const TODAY = {
  'Done when': [
    '- G1: a name not in use comes back unchanged. Check: a test.',
    '- G2: a name in use gets the first free number. Check: a test.',
    'Before it reaches main, a reviewer other than the builder must pass it.',
  ].join('\n'),
  'Built check': 'The tests pass and a reviewer reads the change.',
};

/** Sections with run lines only: no CI, so no repository is needed. */
const RIGHT_RUN = {
  'Done when': '- G1: a name not in use comes back unchanged',
  'Built check': '- run: bun test packages/x (proves G1)',
};

/** The sections written the way the rounds read them. */
const RIGHT = {
  'Done when': '- G1: a name not in use comes back unchanged\n- G2: a name in use gets the first free number',
  'Built check': '- run: bun test packages/x (proves G1)\n- check: lint (proves G2)',
};

const atSpec = (record: TriageRecord, work: Partial<WorkBlock> = {}): Task =>
  boardTask({
    askedBy: 'person',
    work: { kind: record.kind, stage: 'spec', triage: record, topic: TOPIC, ...work },
  });

const stored = (world: ReturnType<typeof workWorld>): Task => {
  const task = world.store.cards.get(F1);
  if (task === undefined) throw new Error('no task F1');
  return task;
};

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('a make spec the rounds cannot read is refused when it is written', () => {
  it('should refuse the case of the first real run at once, with every fault, the form, and nothing stored or asked', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true });

    const refused = await refusal(world.spec.write(F1, { markdown: spec(record, TODAY) }, LEAD));

    should(refused.code).equal('invalid');
    should(refused.message).containEql('a `Done when` line is not a goal');
    should(refused.message).containEql('a `Built check` line must be `- run: <command>` or `- check: <name>`');
    should(refused.message).containEql('no check proves G1');
    should(refused.message).containEql('no check proves G2');
    // The right form comes with the refusal.
    should(refused.message).containEql('- run: bun test packages/x (proves G1)');
    should(refused.message).containEql('Type each command once before you write it');
    // A fault the spec repeats is said once.
    const sentences = refused.message.split('; ');
    should(new Set(sentences).size).equal(sentences.length);
    // Nothing is stored and the owner is asked about nothing.
    should(stored(world).work?.spec).equal(undefined);
    should(stored(world).history.some(event => event.type === 'spec-written')).equal(false);
    should(world.raised.approvals).have.length(0);
  });

  it('should write the form itself: store the plan with the goals numbered and the command a run line, and say so in the history', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true });

    await world.spec.write(
      F1,
      { markdown: spec(record, { 'Done when': '- a name in use\n- a free name', 'Built check': '- run: bun test' }) },
      LEAD,
    );

    const stored1 = stored(world).work?.spec?.markdown ?? '';
    should(stored1).containEql('- G1: a name in use\n- G2: a free name');
    should(stored1).containEql('- run: bun test (proves G1, G2)');
    // What the owner is asked about is what the rounds read.
    should(readMakeSpec(stored1).ok).equal(true);
    const note = stored(world).history.find(event => event.type === 'note');
    should(note).containEql({ type: 'note' });
    should(JSON.stringify(note)).containEql('the Board put the plan in order: ');
    should(world.raised.approvals).have.length(1);
  });

  it('should refuse a check: line when the project names no GitHub repository, with every other fault and the way out', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true, repository: null });
    const written = spec(record, {
      'Done when': '- G1: a name in use\n- G2: it is reviewed',
      'Built check': '- run: bun test packages/x (proves G1)\n- check: independent review (proves G2)\nThe tests pass.',
    });

    const refused = await refusal(world.spec.write(F1, { markdown: written }, LEAD));

    should(refused.code).equal('invalid');
    // ONE answer: the unreadable line and the CI check together, with the way out.
    should(refused.message).containEql('a `Built check` line must be');
    should(refused.message).containEql('no GitHub repository');
    should(refused.message).containEql('An independent review is done by the rounds: leave that line out');
    should(refused.message).containEql('- run: <command> (proves G1)');
    should(stored(world).work?.spec).equal(undefined);
    should(world.raised.approvals).have.length(0);
  });

  it('should say the CI sentence and give no block to copy when a prose goal and a check: line are both wrong', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true, repository: null });
    const written = spec(record, {
      'Done when': '- G1: a name in use\nBefore it reaches main, a reviewer must pass it.\n- G2: it is reviewed',
      'Built check': '- run: bun test packages/x (proves G1)\n- check: independent review (proves G2)',
    });

    const refused = await refusal(world.spec.write(F1, { markdown: written }, LEAD));

    should(refused.message).containEql('no GitHub repository');
    should(refused.message).containEql('a `Done when` line is not a goal');
    // The lines to copy would carry the check: line back, so none are given.
    should(refused.message).not.containEql('Copy these two sections');
  });

  it('should ask for the repository of a check: line written without its bullet too', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true, repository: null });
    const refused = await refusal(
      world.spec.write(
        F1,
        { markdown: spec(record, { 'Done when': '- G1: a', 'Built check': 'check: lint (proves G1)' }) },
        LEAD,
      ),
    );
    should(refused.message).containEql('no GitHub repository');
  });

  it('should ask for the repository of a numbered check: line too', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true, repository: null });
    const refused = await refusal(
      world.spec.write(
        F1,
        { markdown: spec(record, { 'Done when': '- G1: a', 'Built check': '1. check: lint (proves G1)' }) },
        LEAD,
      ),
    );
    should(refused.message).containEql('no GitHub repository');
  });

  it('should tell the lead what start will need when the project has a GitHub repository, and store the plan', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true, repository: 'pebble/garden' });
    await world.spec.write(
      F1,
      {
        markdown: spec(record, {
          'Done when': '- G1: a name in use',
          'Built check': '- check: lint (proves G1)',
        }),
      },
      LEAD,
    );

    should(stored(world).work?.spec?.markdown).containEql('- check: lint (proves G1)');
    should(JSON.stringify(stored(world).history)).containEql('--repo pebble/garden');
    // A sentence of its own, after the form's.
    should(JSON.stringify(stored(world).history)).containEql('The plan names CI checks (lint)');
  });

  it('should refuse a CI check of a plan whose task has no project repository, but leave a plan of run lines alone', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true, repository: null });
    await world.spec.write(F1, { markdown: spec(record, RIGHT_RUN) }, LEAD);
    should(readMakeSpec(stored(world).work?.spec?.markdown ?? '').ok).equal(true);
  });

  it('should store a spec the rounds read, and ask the owner as before', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true });

    const answer = await world.spec.write(F1, { markdown: spec(record, RIGHT) }, LEAD);

    should(answer.approval.state).equal('waiting-owner');
    should(stored(world).work?.spec).containEql({ version: 1 });
    should(world.raised.approvals).have.length(1);
  });

  it('should leave the case alone with rounds not in use, as before', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);

    await world.spec.write(F1, { markdown: spec(record, TODAY) }, LEAD);

    should(stored(world).work?.spec).containEql({ version: 1 });
  });

  it('should leave a find-out and a quick make task alone', async () => {
    const findOut = triage({ kind: 'find-out' });
    const asked = workWorld([atSpec(findOut)], { roundsInUse: true });
    await asked.spec.write(F1, { markdown: spec(findOut, TODAY) }, LEAD);
    should(stored(asked).work?.spec).containEql({ version: 1 });

    const record = triage();
    const quick = workWorld([atSpec(record, { triage: { ...record, quick: true } })], { roundsInUse: true });
    await quick.spec.write(F1, { markdown: spec(record, TODAY) }, LEAD);
    should(stored(quick).work?.spec).containEql({ version: 1 });
  });

  it('should leave a spec whose one built check is "merged green" alone: the merge finishes that task, no rounds', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { roundsInUse: true });

    await world.spec.write(F1, { markdown: spec(record, { 'Built check': 'merged green' }) }, LEAD);

    should(stored(world).work?.spec).containEql({ version: 1 });
  });

  it('should refuse such a plan for one of the four that an older build kept a loop for, and take it for any other wish', async () => {
    const record = triage({ risk: { level: 'medium', tags: [] } });
    const loops = new MemoryLoopDecisions('on');
    loops.rows.set(F1, { loop: 'yes', why: 'a mistake here would hurt', by: 'ferret', at: NOW });
    const markdown = spec(record, { 'Built check': 'merged green' });
    const world = (title: string) => workWorld([{ ...atSpec(record), title } as Task], { roundsInUse: true, loops });

    const refused = await refusal(world('Delete the old accounts').spec.write(F1, { markdown }, LEAD));
    should(refused.message).containEql('name a check there that can be run');

    const other = world('Paint the lid');
    await other.spec.write(F1, { markdown }, LEAD);
    should(stored(other).work?.spec).containEql({ version: 1 });
  });

  it('should say, beside why such a plan needs a yes, what finishes it, and speak of no other ferret while Loops is off', async () => {
    const record = triage();
    const reasons = async (roundsInUse: boolean, check: string) => {
      const world = workWorld([atSpec(record)], { roundsInUse });
      await world.spec.write(F1, { markdown: spec(record, { ...RIGHT_RUN, 'Built check': check }) }, LEAD);
      const state = await world.spec.approvalState(F1, OWNER);
      should(state.state).equal('waiting-owner');
      return state.reasons.filter(reason => reason.code === 'no-loop').map(reason => reason.text);
    };
    const done = 'It is done when it is merged and the tests are green.';
    should(await reasons(true, 'merged green')).eql([`No other ferret checks it. ${done}`]);
    should(await reasons(false, 'merged green')).eql([done]);
    should(await reasons(true, RIGHT_RUN['Built check'])).eql([]);
  });

  it('should not read a plan again that a change of mind keeps as it was, but read new text', async () => {
    const record = triage();
    const approved = atSpec(record, {
      stage: 'work',
      spec: workSpecOf({ version: 1, markdown: spec(record, TODAY), approved: { via: 'owner', at: NOW, by: 'owner' } }),
    });
    const kept = workWorld([approved], { roundsInUse: true });
    await kept.spec.supersede(F1, { words: 'smaller scope' }, OWNER);
    should(stored(kept).work?.spec?.version).equal(2);

    const rewritten = workWorld([approved], { roundsInUse: true });
    const refused = await refusal(
      rewritten.spec.supersede(F1, { words: 'smaller scope', markdown: spec(record, TODAY) }, OWNER),
    );
    should(refused.message).containEql('no check proves G1');
    should(stored(rewritten).work?.spec?.version).equal(1);
  });
});

describe('a plan with a long run of spaces is refused at the door, whatever its kind', () => {
  const long = (record: TriageRecord): string => `${spec(record, TODAY)}\n${' '.repeat(201)}x\n`;

  it('should refuse it when written and when it supersedes, at once, in one sentence, and store nothing', async () => {
    const record = triage();
    const written = workWorld([atSpec(record)], { roundsInUse: true });
    const refused = await refusal(written.spec.write(F1, { markdown: long(record) }, LEAD));
    should(refused.code).equal('invalid');
    should(refused.message).equal('a line holds more than 200 spaces or tabs in a row: take them out');
    should(stored(written).work?.spec).equal(undefined);

    const approved = atSpec(record, {
      stage: 'work',
      spec: workSpecOf({ version: 1, markdown: spec(record, TODAY), approved: { via: 'owner', at: NOW, by: 'owner' } }),
    });
    const kept = workWorld([approved], { roundsInUse: true });
    const superseded = await refusal(
      kept.spec.supersede(F1, { words: 'smaller scope', markdown: long(record) }, OWNER),
    );
    should(superseded.message).equal('a line holds more than 200 spaces or tabs in a row: take them out');
    should(stored(kept).work?.spec?.version).equal(1);
  });
});

describe('the template shows the form the rounds read', () => {
  const filled = (): string =>
    specTemplate('make', 'full')
      .replace(/(## Done when\n\n)<!--[\s\S]*?-->/u, '$1- G1: plain words')
      .replace(/(## Built check\n\n)<!--[\s\S]*?-->/u, '$1- run: bun test (proves G1)');

  it('should hold the goal line and the check line in the Done when and Built check hints', () => {
    const template = specTemplate('make', 'full');
    should(template).containEql('- G1: what is true when it is done');
    should(template).containEql('- run: bun test packages/x (proves G1)');
    should(template).containEql('(proves G1)');
  });

  it('should pass the reader once filled in with plain words', () => {
    should(readMakeSpec(filled()).ok).equal(true);
    should(roundSpecRefusal(filled())).equal(undefined);
  });

  it('should still be refused as it stands: a comment says nothing', () => {
    should(roundSpecRefusal(specTemplate('make', 'full'))).not.equal(undefined);
  });
});

describe('the rounds and the Board read a spec the same way', () => {
  const texts = [
    spec(triage(), TODAY),
    spec(triage(), RIGHT),
    spec(triage(), { ...RIGHT, 'Built check': '- run: bun test (proves G1)' }),
    spec(triage(), { ...RIGHT, 'Done when': '- G1: a\n- G1: b' }),
    spec(triage(), { ...RIGHT, 'Built check': '- check: lint (proves G1, G9)' }),
    spec(triage(), { ...RIGHT, 'Done when': '- G1: a\n  - G2: indented' }),
    spec(triage(), { 'Done when': 'prose only', 'Built check': 'prose only' }),
    spec(triage(), { ...RIGHT, 'Built check': '- run: `   `\n- run: x (proves G1, G2)' }),
    '# Make spec\n\n## Goal\n\nWords.\n',
    spec(triage(), { ...RIGHT, 'Built check': '1. run: bun test (proves G1, G2)' }),
  ];

  it('should give one answer per text: the Board refuses exactly what the reader refuses, with the reader’s words', () => {
    for (const text of texts) {
      const read = readMakeSpec(text);
      const refused = roundSpecRefusal(text);
      should(refused === undefined).equal(read.ok);
      if (!read.ok) for (const problem of new Set(read.error)) should(refused).containEql(problem);
    }
  });
});

describe('a plan with Loops on: a task is a task, and a loop started later reads the plan the owner said yes to', () => {
  it('should put the plan in order, with no word of a loop, so what gets the one yes is what a loop reads', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)], { loopsOn: true });
    const written = { 'Done when': '- a name in use\n- a free name', 'Built check': '- run: bun test' };
    await world.spec.write(F1, { markdown: spec(record, written) }, LEAD);
    await world.spec.approve(F1, { version: 1 }, OWNER);

    const plan = stored(world).work?.spec;
    should(plan?.version).equal(1);
    should(plan?.approved?.via).equal('owner');
    should(roundSpecRefusal(plan?.markdown ?? '')).equal(undefined);
    should(world.raised.approvals).have.length(1);
    const notes = stored(world).history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    should(notes[0]).containEql('the Board put the plan in order: ');
    should(notes.join(' ')).not.match(/\bloops?\b|\brounds?\b/iu);
  });

  it('should take a plan no loop could read as it was written, and a merged green one too: nothing is refused for a loop', async () => {
    const record = triage();
    for (const written of [TODAY, { ...RIGHT_RUN, 'Built check': 'merged green' }]) {
      const world = workWorld([atSpec(record)], { loopsOn: true });
      const { approval } = await world.spec.write(F1, { markdown: spec(record, written) }, LEAD);
      should(approval.state).equal('waiting-owner');
      should(stored(world).work?.spec?.markdown).containEql(written['Built check']);
      should(stored(world).history.some(event => event.type === 'note')).equal(false);
    }
  });
});
