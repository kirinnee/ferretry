/**
 * A make plan says how it fits the open work (`## Fits with the open work`): refused in ONE answer when the section is missing, ill
 * formed or names a task it may not; written by the Board itself when the project has no other open task; never asked of a tiny or a
 * quick task; and a plan that needs no yes from the owner may not join or replace anything.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  FITS_SECTION,
  type Task,
  type TaskId,
  type TriageRecord,
  type WorkBlock,
  requiredSections,
  triageDepth,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { FitsGate } from '../../../daemon/lib/work/fits-gate.ts';
import type { HisPress } from '../../../daemon/lib/work/his-press.ts';
import { boardTask, DIRECTORY } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const F1 = 'F1' as TaskId;
const TOPIC = { ferret: 'lead', id: 'A7' } as const;

/** A plan with every section its depth asks for, and the fit lines `fits` (none when `fits` is undefined). */
const plan = (record: TriageRecord, fits?: readonly string[]): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- keep it as it is [rule]' : 'something said',
      '',
    ]),
    ...(fits === undefined ? [] : [`## ${FITS_SECTION}`, '', ...fits, '']),
  ].join('\n');

const atSpec = (record: TriageRecord, over: Partial<Task> = {}, work: Partial<WorkBlock> = {}): Task =>
  boardTask({
    askedBy: 'person',
    work: { kind: record.kind, stage: 'spec', triage: record, topic: TOPIC, ...work },
    ...over,
  });

const other = (id: string, work: Partial<WorkBlock> = {}, over: Partial<Task> = {}): Task =>
  boardTask({ id: id as TaskId, title: `Task ${id}`, work: { kind: 'make', stage: 'plans', ...work }, ...over });

const refusalOf = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error.message;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('a make plan and the open work', () => {
  it('is refused without the section when other tasks are open, with the lines to copy', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F2')]);
    const said = await refusalOf(world.spec.write(F1, { markdown: plan(record) }, LEAD));
    should(said).containEql(`"## ${FITS_SECTION}"`);
    should(said).containEql('lines to copy:');
    // One shared word is no reason to wait: only "nothing fits" is offered.
    should(said).containEql('nothing fits');
    should(said).not.containEql('waits for &F2');
    should(world.store.cards.get(F1)?.work?.spec).equal(undefined);
  });

  it('offers "nothing fits" first and "waits for" second only for a task that is really alike', async () => {
    const record = triage();
    const place = ['packages/plugins/board/daemon/lib/work/spec-service.ts'];
    const world = workWorld([atSpec(record, { files: place }), other('F2', {}, { files: place })]);
    const said = await refusalOf(world.spec.write(F1, { markdown: plan(record) }, LEAD));
    should(said.indexOf('nothing fits')).be.below(said.indexOf('waits for &F2'));
  });

  it('is stored when it says nothing fits, and the owner is asked as before', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F2')]);
    const answer = await world.spec.write(
      F1,
      { markdown: plan(record, ['- nothing fits: no task touches this']) },
      LEAD,
    );
    should(answer.approval.state).equal('waiting-owner');
    should(world.store.cards.get(F1)?.work?.spec?.markdown).containEql('nothing fits: no task touches this');
  });

  it('tells every fault in ONE answer: a missing section of the depth and every bad fit line', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F2', { stage: 'done' })]);
    const bad = plan(record, [
      '- waits for &F99: nobody',
      '- joins &F1: itself',
      '- waits for &F2: finished',
      'random words',
    ]).replace('## Goal\nsomething said\n', '');
    const said = await refusalOf(world.spec.write(F1, { markdown: bad }, LEAD));
    should(said).containEql('the spec lacks "Goal"');
    should(said).containEql('&F99 is not a task of this board');
    should(said).containEql('&F1 is this task itself');
    should(said).containEql('&F2 is finished');
    should(said).containEql('none of the four forms');
  });

  it('is written by the Board itself, marked, when the project has no other open task', async () => {
    const record = triage();
    const world = workWorld([atSpec(record)]);
    await world.spec.write(F1, { markdown: plan(record) }, LEAD);
    const markdown = world.store.cards.get(F1)?.work?.spec?.markdown ?? '';
    should(markdown).containEql(`## ${FITS_SECTION}`);
    should(markdown).containEql('nothing fits: no other open task (written by Ferretry)');
  });

  it('is not asked of a tiny task or a quick one, and a plan written before this stays valid', async () => {
    for (const record of [triage({ size: 'tiny' }), triage()]) {
      const world = workWorld([
        atSpec(record, {}, record.size === 'tiny' ? {} : { triage: { ...record, quick: true } }),
        other('F2'),
      ]);
      const answer = await world.spec.write(F1, { markdown: plan(record) }, LEAD);
      should(answer.card.work?.spec?.version).equal(1);
      should(world.store.cards.get(F1)?.work?.spec?.markdown).not.containEql(FITS_SECTION);
    }
  });

  it('refuses a task of another project, and replaces a task being built, with the way on', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record),
      other('F2', {}, { projectId: '00000000-0000-4000-8000-000000000002' as Task['projectId'] }),
      other('F3', { stage: 'work' }, { assignee: 'builder' }),
    ]);
    const said = await refusalOf(
      world.spec.write(F1, { markdown: plan(record, ['- waits for &F2: x', '- replaces &F3: older try']) }, LEAD),
    );
    should(said).containEql('&F2 is in another project');
    should(said).containEql('&F3 is being built: write `waits for &F3`');
  });

  it('lets an owner-yes plan join a task that is being built (the part waits) but not a plan that needs no yes', async () => {
    const record = triage();
    const owned = workWorld([atSpec(record), other('F3', { stage: 'work' }, { assignee: 'builder' })]);
    const answer = await owned.spec.write(F1, { markdown: plan(record, ['- joins &F3: same screen']) }, LEAD);
    should(answer.approval.state).equal('waiting-owner');

    // A ferret's own idea on a topic left to run on its own needs no yes: it may not join or replace.
    const free = workWorld([atSpec(record, { askedBy: 'agent' }), other('F4')], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });
    const said = await refusalOf(free.spec.write(F1, { markdown: plan(record, ['- replaces &F4: older']) }, LEAD));
    should(said).containEql("needs a yes to the plan, yours or the owner's, and this plan has none");
    should(said).containEql('waits for &F4');
  });

  it('takes the lead’s yes to a plan that joins or replaces its own tasks alone: another lead’s needs that one, or the owner', async () => {
    const record = triage();
    const NOT_SAID = { topics: { A7: { autonomy: undefined, pinned: [] } } } as const;
    const theirs = { owner: 'stranger', assignee: 'stranger' };
    for (const line of ['- joins &F3: same screen', '- replaces &F3: older try']) {
      const written = async (over: Partial<Task>) => {
        const world = workWorld([atSpec(record), other('F3', {}, over)], { helpers: DIRECTORY, ...NOT_SAID });
        await world.spec.write(F1, { markdown: plan(record, [line]) }, LEAD);
        return world;
      };
      const world = await written(theirs);
      const said = await refusalOf(world.spec.approve(F1, {}, LEAD));
      should(said).startWith('the spec of &F1 joins or replaces &F3, which is not yours');
      should(said).containEql('fy send stranger');
      should(await world.asked('spec:F1:v1')).equal('A1');
      should(world.store.cards.get(F1)?.work.stage).equal('spec');
      await world.spec.approve(F1, {}, { kind: 'owner' });
      should(world.store.cards.get(F1)?.work.spec?.approved?.via).equal('owner');

      // Its own: one it made, and one the owner made and gave to it.
      for (const owner of ['lead', 'device:phone']) {
        const own = await written({ owner, assignee: 'lead' });
        await own.spec.approve(F1, {}, LEAD);
        should(own.store.cards.get(F1)?.work.spec?.approved?.via).equal('lead');
      }
    }
    // One that is finished meanwhile is nobody's to agree about.
    const ended = workWorld([atSpec(record), other('F3', {}, theirs)], { helpers: DIRECTORY, ...NOT_SAID });
    await ended.spec.write(F1, { markdown: plan(record, ['- replaces &F3: older try']) }, LEAD);
    ended.store.cards.set('F3' as TaskId, other('F3', { stage: 'done' }, theirs));
    await ended.spec.approve(F1, {}, LEAD);
    should(ended.store.cards.get(F1)?.work.spec?.approved?.via).equal('lead');
  });
});

describe('FitsGate.list', () => {
  it('lists the other open tasks of the project, alike first, never itself, a finished one or another project', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record, { title: 'Passkey login for pairing' }),
      other('F2', {}, { title: 'Footer links' }),
      other('F3', {}, { title: 'Pairing with a passkey' }),
      other('F4', { stage: 'done' }),
      other('F5', {}, { projectId: '00000000-0000-4000-8000-000000000002' as Task['projectId'] }),
    ]);
    const list = await new FitsGate(world.store).list(stored(world, F1));
    should(list.lines.map(line => line.slice(0, 3))).deepEqual(['&F3', '&F2']);
    should(list.total).equal(2);
    should(list.cut).equal(0);
  });
});

const stored = (world: ReturnType<typeof workWorld>, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

describe('waits for is a real wait', () => {
  it('is on the task the moment the plan is written, once, with the Board’s own words in its history', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F2')]);
    await world.spec.write(F1, { markdown: plan(record, ['- waits for &F2: it needs its types']) }, LEAD);
    const task = stored(world, F1);
    should(task.dependsOn.map(dependency => [dependency.task.id, dependency.until])).deepEqual([['F2', 'shipped']]);
    should(task.history.some(event => event.type === 'depended')).equal(true);
    // A second version of the plan does not wait twice.
    await world.spec.write(F1, { markdown: plan(record, ['- waits for &F2: still true']) }, LEAD);
    should(stored(world, F1).dependsOn).have.length(1);
  });

  it('is refused when it would close a loop, naming the loop, with no wait written', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record),
      other('F2', {}, { dependsOn: [{ task: { id: 'F1' as TaskId }, until: 'shipped' }] }),
    ]);
    const said = await refusalOf(world.spec.write(F1, { markdown: plan(record, ['- waits for &F2: x']) }, LEAD));
    should(said).containEql('would close a loop');
    should(said).containEql('&F1 -> &F2 -> &F1');
    should(stored(world, F1).dependsOn).have.length(0);
  });

  it('holds a plan that needs no yes at its spec until the task it waits for is done', async () => {
    const record = triage();
    const free = workWorld([atSpec(record, { askedBy: 'agent' }), other('F4')], {
      topics: { A7: { autonomy: 'own', pinned: [] } },
    });
    const answer = await free.spec.write(F1, { markdown: plan(record, ['- waits for &F4: needs it first']) }, LEAD);
    should(answer.approval.state).equal('approved');
    should(stored(free, F1).work?.stage).equal('spec');
  });
});

describe('the owner’s yes and the other tasks of the plan', () => {
  const OWNER: BoardCaller = { kind: 'owner' };

  it('says in his words what the yes also does, before the button', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record),
      other('F9', {}, { title: 'Badge colour' }),
      other('F12', {}, { title: 'Login page' }),
    ]);
    await world.spec.write(
      F1,
      { markdown: plan(record, ['- replaces &F9: older try', '- joins &F12: same screen']) },
      LEAD,
    );
    should(world.raised.approvals[0]?.fits).equal(
      [
        'How it fits the open work:',
        '- replaces Badge colour: older try',
        '- joins Login page: same screen',
        '',
        'Your yes also:',
        '- closes Badge colour: this one replaces it',
        '- makes this a part of Login page',
      ].join('\n'),
    );
  });

  it('closes the replaced task and joins the other with the yes, and the lead is told what was done', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F9'), other('F12')]);
    await world.spec.write(
      F1,
      { markdown: plan(record, ['- replaces &F9: older try', '- joins &F12: same screen']) },
      LEAD,
    );
    should(stored(world, 'F9' as TaskId).dropped).equal(null);
    await world.spec.approve(F1, {}, OWNER, 'answer-1');
    should(stored(world, 'F9' as TaskId).dropped).not.equal(null);
    should(stored(world, F1).parent?.id).equal('F12');
    should(stored(world, F1).work?.spec?.approved?.via).equal('owner');
  });

  it('leaves a task that started since the plan was written, and says so on the task', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F9')]);
    await world.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD);
    // Between the writing and the yes a ferret takes F9 and starts.
    world.store.cards.set('F9' as TaskId, other('F9', { stage: 'work' }, { assignee: 'builder' }));
    await world.spec.approve(F1, {}, OWNER, 'answer-2');
    should(stored(world, 'F9' as TaskId).dropped).equal(null);
    should(JSON.stringify(stored(world, F1).history.at(-1))).containEql('being built now: not replaced');
  });

  it('holds a part of a task that is being built at its spec until that task is free: the wait is in the yes itself', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F12', { stage: 'work' }, { assignee: 'builder' })]);
    await world.spec.write(F1, { markdown: plan(record, ['- joins &F12: same screen']) }, LEAD);
    await world.spec.approve(F1, {}, OWNER, 'answer-3');
    const task = stored(world, F1);
    should(task.work?.stage).equal('spec');
    should(task.dependsOn.map(dependency => dependency.task.id)).deepEqual(['F12']);
    should(task.parent?.id).equal('F12');
  });
});

describe('a change of mind never leaves a task waiting for ever', () => {
  const OWNER: BoardCaller = { kind: 'owner' };

  it('takes out the wait of the last version when the new one replaces that task, and the yes then frees it', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F9')]);
    await world.spec.write(F1, { markdown: plan(record, ['- waits for &F9: it needs its colour']) }, LEAD);
    should(stored(world, F1).dependsOn.map(dependency => dependency.task.id)).deepEqual(['F9']);
    await world.spec.write(F1, { markdown: plan(record, ['- replaces &F9: the older try is wrong']) }, LEAD);
    should(stored(world, F1).dependsOn).have.length(0);
    await world.spec.approve(F1, {}, OWNER, 'answer-7');
    should(stored(world, 'F9' as TaskId).dropped).not.equal(null);
    const task = stored(world, F1);
    should(task.dependsOn.filter(dependency => dependency.freedAt === undefined)).have.length(0);
    should(task.work?.stage).equal('work');
  });

  it('takes out the wait when the new version stands alone, and keeps one it still says', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F2'), other('F3')]);
    await world.spec.write(F1, { markdown: plan(record, ['- waits for &F2: first', '- waits for &F3: second']) }, LEAD);
    should(stored(world, F1).dependsOn).have.length(2);
    await world.spec.write(F1, { markdown: plan(record, ['- waits for &F3: second']) }, LEAD);
    should(stored(world, F1).dependsOn.map(dependency => dependency.task.id)).deepEqual(['F3']);
    await world.spec.write(
      F1,
      { markdown: plan(record, ['- nothing fits: the other tasks are about something else']) },
      LEAD,
    );
    should(stored(world, F1).dependsOn).have.length(0);
  });

  it('closes a replaced task even when the new one already waited for it before the plan was written', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record, { dependsOn: [{ task: { id: 'F9' as TaskId }, until: 'shipped' }] }),
      other('F9'),
    ]);
    await world.spec.write(F1, { markdown: plan(record, ['- replaces &F9: the older try is wrong']) }, LEAD);
    await world.spec.approve(F1, {}, OWNER, 'answer-8');
    should(stored(world, 'F9' as TaskId).dropped).not.equal(null);
    should(stored(world, F1).dependsOn.filter(dependency => dependency.freedAt === undefined)).have.length(0);
  });
});

describe('his “Build it” on the ferret’s item and a plan that touches another task', () => {
  const PRESS: HisPress = {
    item: 'A9',
    topic: 'A8',
    names: [],
    raisedAt: '2026-12-25T00:00:00.000Z',
    words: 'Build it',
    at: '2026-12-25T00:00:00.000Z',
    shown: 'The colour is the new green.',
    option: 'The colour is the new green.',
    unchanged: true,
  };

  it('is taken for a plan that stands alone, and is NOT taken for one that replaces a task: he is asked about that', async () => {
    const record = triage();
    const alone = workWorld([atSpec(record), other('F9')], { hisPress: async () => PRESS });
    await alone.spec.write(
      F1,
      { markdown: plan(record, ['- nothing fits: the other task is about something else']) },
      LEAD,
    );
    should(stored(alone, F1).work?.spec?.approved?.via).equal('owner');

    const touching = workWorld([atSpec(record), other('F9')], { hisPress: async () => PRESS });
    await touching.spec.write(F1, { markdown: plan(record, ['- replaces &F9: the older try is wrong']) }, LEAD);
    should(stored(touching, F1).work?.spec?.approved).equal(undefined);
    should(stored(touching, 'F9' as TaskId).dropped).equal(null);
    should(touching.raised.approvals).have.length(1);
  });
});

describe('a change of mind with words only', () => {
  it('keeps the waits the kept text made, and writes none of its own', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F2')]);
    await world.spec.write(F1, { markdown: plan(record, ['- waits for &F2: it needs its types']) }, LEAD);
    const OWNER: BoardCaller = { kind: 'owner' };
    await world.spec.approve(F1, {}, OWNER, 'answer-9');
    await world.spec.supersede(F1, { words: 'use a smaller button' }, OWNER, 'change-1');
    should(stored(world, F1).dependsOn.map(dependency => dependency.task.id)).deepEqual(['F2']);
  });
});

describe('a yes never closes work that is done or running (dominik)', () => {
  const OWNER: BoardCaller = { kind: 'owner' };
  const part = (id: string, parent: string, work: Partial<WorkBlock>, over: Partial<Task> = {}): Task =>
    other(id, work, { parent: { id: parent as TaskId } as Task['parent'], ...over });

  it('refuses to replace a task that is built and waits for its check', async () => {
    const record = triage();
    const world = workWorld([atSpec(record), other('F9', { stage: 'built' })]);
    const said = await refusalOf(world.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD));
    should(said).containEql('&F9 is built and waits for its check: write `waits for &F9`');
  });

  it('refuses to replace a parent whose part is being built, naming the part', async () => {
    const record = triage();
    const world = workWorld([
      atSpec(record),
      other('F9'),
      part('F10', 'F9', { stage: 'work' }, { assignee: 'builder' }),
    ]);
    const said = await refusalOf(world.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD));
    should(said).containEql('&F9 has a part (&F10) that is at work or built: write `waits for &F9`');
  });

  it('refuses a part that stands at work with nobody on it (it only waits for its turn), written and at the yes', async () => {
    const record = triage();
    const waiting = workWorld([atSpec(record), other('F9'), part('F10', 'F9', { stage: 'work' })]);
    const said = await refusalOf(
      waiting.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD),
    );
    should(said).containEql('&F9 has a part (&F10) that is at work or built: write');

    const later = workWorld([atSpec(record), other('F9'), part('F10', 'F9', { stage: 'plans' })]);
    await later.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD);
    later.store.cards.set('F10' as TaskId, part('F10', 'F9', { stage: 'work' }));
    await later.spec.approve(F1, {}, OWNER, 'answer-b3');
    should(stored(later, 'F9' as TaskId).dropped).equal(null);
    should(JSON.stringify(stored(later, F1).history.at(-1))).containEql('is at work or built now: not replaced');
  });

  it('refuses a part that is only a part of a part, and lets a parent whose parts are only planned go', async () => {
    const record = triage();
    const deep = workWorld([
      atSpec(record),
      other('F9'),
      part('F10', 'F9', { stage: 'plans' }),
      part('F11', 'F10', { stage: 'built' }),
    ]);
    await refusalOf(deep.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD));
    const planned = workWorld([atSpec(record), other('F9'), part('F10', 'F9', { stage: 'plans' })]);
    await planned.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD);
  });

  it('at the yes: leaves a task out that became built, or whose part started, since the plan was written, and says so', async () => {
    const record = triage();
    const built = workWorld([atSpec(record), other('F9')]);
    await built.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD);
    built.store.cards.set('F9' as TaskId, other('F9', { stage: 'built' }));
    await built.spec.approve(F1, {}, OWNER, 'answer-b1');
    should(stored(built, 'F9' as TaskId).dropped).equal(null);
    should(JSON.stringify(stored(built, F1).history.at(-1))).containEql(
      'is built and waits for its check now: not replaced',
    );

    const parted = workWorld([atSpec(record), other('F9'), part('F10', 'F9', { stage: 'plans' })]);
    await parted.spec.write(F1, { markdown: plan(record, ['- replaces &F9: older try']) }, LEAD);
    parted.store.cards.set('F10' as TaskId, part('F10', 'F9', { stage: 'work' }, { assignee: 'builder' }));
    await parted.spec.approve(F1, {}, OWNER, 'answer-b2');
    should(stored(parted, 'F9' as TaskId).dropped).equal(null);
    should(JSON.stringify(stored(parted, F1).history.at(-1))).containEql(
      'has a part (&F10) that is at work or built now',
    );
  });
});
