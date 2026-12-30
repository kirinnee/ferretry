import { describe, expect, it } from 'bun:test';
import { PrLinkSchema, type PrLink, type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { type BoardCaller, BoardIndex } from '../../../daemon/lib/board/index.ts';
import { githubMoved } from '../../../daemon/lib/work/github-moves.ts';
import { drawTopic } from '../../../daemon/lib/work/topic-tree.ts';
import { quickFinish } from '../../../daemon/lib/work/quick-path.ts';
import { chainOf, heldInNew, heldInNewIn, triageFirstSentence } from '../../../daemon/lib/work/triage-first.ts';
import { AGENT_ASK, boardTask, DIRECTORY, MACHINE, NOW } from '../../support/board.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import manifest from '../../../manifest.ts';
import { clarity, triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const HELPER: BoardCaller = { kind: 'ferret', ferret: 'helper' };
/** A helper that only holds the card: `DIRECTORY` says that `lead` started it. */
const CHILD: BoardCaller = { kind: 'ferret', ferret: 'child' };
const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;

/** His own ask: the default fixture's ask names the owner. A ferret's own task has `AGENT_ASK`. */
const his = (over: Partial<Task> = {}): Task => boardTask({ id: 'F1', ...over });
const tiny = (over: Parameters<typeof triage>[0] = {}) => triage({ size: 'tiny', ...over });

const stored = (world: ReturnType<typeof workWorld>, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};

describe('his own ask is triaged before a helper starts on it', () => {
  it('should leave a task of his in Triage when a ferret starts on it (nothing is assigned, nothing moves)', async () => {
    const world = workWorld([his()]);

    expect(await world.work.quickStart(F1, HELPER)).toBeNull();

    expect(stored(world, F1).work.stage).toBe('triage');
    expect(stored(world, F1).work.triage).toBeUndefined();
    expect(stored(world, F1).assignee).toBeNull();
  });

  it('should leave a task a ferret asked for itself in Triage too: everything goes through triage', async () => {
    const world = workWorld([his({ ask: AGENT_ASK })]);

    expect(await world.work.quickStart(F1, HELPER)).toBeNull();
    expect(stored(world, F1).work.stage).toBe('triage');
  });

  it('should read whose ask it is on the TOP task: a child under his untriaged ask is not quick-started either', async () => {
    const world = workWorld([his(), boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } })]);

    expect(await world.work.quickStart(F2, HELPER)).toBeNull();
    expect(stored(world, F2).work.stage).toBe('triage');
  });

  it('should not hold a child up once the top task was triaged', async () => {
    const world = workWorld([
      his({ work: { kind: 'make', stage: 'work', triage: triage() } }),
      boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } }),
    ]);

    const started = await world.work.quickStart(F2, HELPER);
    expect(started?.work).toMatchObject({
      kind: 'make',
      stage: 'work',
      triage: { quick: true },
      origin: { kind: 'part', of: 'F1' },
    });
  });

  it.each([
    ['waits for the yes to its spec', { kind: 'make', stage: 'spec', triage: triage() }],
    ['is a Discovery', { kind: 'find-out', stage: 'work', triage: triage({ kind: 'find-out' }) }],
  ] as const)(
    'should make the part a Discovery, which changes nothing, while the task above it %s',
    async (_what, work) => {
      const world = workWorld([his({ work }), boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } })]);

      expect((await world.work.quickStart(F2, HELPER))?.work).toMatchObject({ kind: 'find-out', stage: 'work' });
    },
  );

  it.each(['parked', 'stalled'] as const)(
    'should send a helper to its lead for a %s task nobody triaged, and take the lead’s triage',
    async stage => {
      const world = workWorld([his({ ask: AGENT_ASK, assignee: 'child', work: { kind: 'make', stage } })], {
        helpers: DIRECTORY,
      });
      const refused = await world.work.move(F1, { stage: 'work' }, CHILD).catch((error: Error) => error.message);
      expect(refused).toContain('&F1 is not triaged yet: ask your lead to triage it');

      await world.work.triage(F1, { triage: triage() }, LEAD);

      expect(stored(world, F1).work).toMatchObject({ stage: 'spec', triage: { size: 'small' } });
      expect(stored(world, F1).work.resumeTo).toBeUndefined();
    },
  );

  it.each([
    ['done', { kind: 'make', stage: 'done', triage: triage() }],
    ['failed at work', { kind: 'make', stage: 'failed', triage: triage(), resumeTo: 'work' }],
    ['an answered Discovery', { kind: 'find-out', stage: 'done', triage: triage({ kind: 'find-out' }) }],
  ] as const)(
    'should not hold what stands under a task that is over (%s): it is triaged, and a tiny one begins',
    async (_what, work) => {
      const world = workWorld(
        [his({ work }), boardTask({ id: 'F2', ask: AGENT_ASK, assignee: 'child', parent: { id: 'F1' } })],
        { helpers: DIRECTORY },
      );
      expect(await world.work.quickStart(F2, HELPER)).toBeNull();
      const refused = await world.work.move(F2, { stage: 'work' }, CHILD).catch((error: Error) => error.message);
      expect(refused).toContain('&F2 is not triaged yet: ask your lead to triage it');

      await world.work.triage(F2, { triage: tiny() }, LEAD);

      expect(stored(world, F2).work.stage).toBe('work');
    },
  );

  it('should hold the pieces of a wish that failed before it ever began: nobody said yes to it', async () => {
    const world = workWorld([
      his({ work: { kind: 'make', stage: 'failed', triage: triage(), resumeTo: 'spec' } }),
      boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } }),
    ]);
    await world.work.triage(F2, { triage: tiny() }, LEAD);
    expect(stored(world, F2).work.stage).toBe('triage');
  });

  it.each([
    [
      'dropped while it waited for its yes',
      'dropped',
      { kind: 'make', stage: 'spec', triage: triage() },
      { reason: 'no', at: NOW },
    ],
    ['dropped before anybody triaged it', 'dropped', { kind: 'make', stage: 'triage' }, { reason: 'no', at: NOW }],
    ['replaced', 'replaced', { kind: 'make', stage: 'superseded', triage: triage() }, null],
  ] as const)(
    'should not begin the pieces of a wish that was %s by itself, also under a task at work: a helper reads the way on, a lead goes',
    async (_what, word, work, dropped) => {
      const world = workWorld(
        [
          boardTask({ id: 'F9', ask: AGENT_ASK, work: { kind: 'make', stage: 'work', triage: triage() } }),
          his({ work, dropped, parent: { id: 'F9' } }),
          boardTask({ id: 'F2', ask: AGENT_ASK, assignee: 'child', parent: { id: 'F1' } }),
        ],
        { helpers: DIRECTORY },
      );
      expect(await world.work.quickStart(F2, HELPER)).toBeNull();

      const answer = await world.work.triage(F2, { triage: tiny() }, LEAD);
      expect(answer.next).toContain(`&F1 was ${word}, so what is under it does not begin`);
      const refused = await world.work.move(F2, { stage: 'work' }, CHILD).catch((error: Error) => error.message);
      expect(refused).toContain('fy task reparent F2 --parent');
      expect(stored(world, F2).work.stage).toBe('triage');
      const moved = await world.work.move(F2, { stage: 'work' }, LEAD);
      expect(moved.next).toContain('without &F1 at work, the task above it');
      expect(stored(world, F2).work.stage).toBe('work');
    },
  );

  it('should still hold a next task when the wish above its Discovery waits for the yes to its spec', async () => {
    const world = workWorld([
      his({ work: { kind: 'make', stage: 'spec', triage: triage() } }),
      boardTask({
        id: 'F2',
        ask: AGENT_ASK,
        parent: { id: 'F1' },
        work: { kind: 'find-out', stage: 'done', triage: triage({ kind: 'find-out' }) },
      }),
      boardTask({ id: 'F3', ask: AGENT_ASK, parent: { id: 'F2' } }),
    ]);
    const answer = await world.work.triage('F3' as TaskId, { triage: tiny() }, LEAD);
    expect(stored(world, 'F3' as TaskId).work.stage).toBe('triage');
    expect(answer.next).toContain('&F1 is not at work yet');
  });

  it('should still hold it when an untriaged ask of the owner stands further up', async () => {
    const world = workWorld([
      his(),
      boardTask({
        id: 'F2',
        ask: AGENT_ASK,
        parent: { id: 'F1' },
        work: { kind: 'make', stage: 'done', triage: triage() },
      }),
      boardTask({ id: 'F3', ask: AGENT_ASK, parent: { id: 'F2' } }),
    ]);
    await world.work.triage('F3' as TaskId, { triage: tiny() }, LEAD);
    expect(stored(world, 'F3' as TaskId).work.stage).toBe('triage');
  });

  it('should tell a helper to ask its lead, and never to triage', async () => {
    const world = workWorld([his({ assignee: 'helper' })], {
      helpers: {
        leadOf: async ferret => (ferret === 'helper' ? 'lead' : undefined),
        addressOf: async ferret => ferret,
      },
    });
    const refused = await world.work.move(F1, { stage: 'work' }, HELPER).catch((error: Error) => error.message);
    expect(refused).toBe('&F1 is not triaged yet: ask your lead to triage it. Your own work goes on.');
  });

  it('should name the command to run in one sentence', () => {
    const sentence = triageFirstSentence({ id: 'F1' as TaskId });

    expect(sentence).toContain('fy task triage F1 --kind');
    expect(sentence).toContain('--size');
    expect(sentence).toContain('--risk');
    expect(sentence).toContain('<discovery|make|act|watch>');
    expect(sentence.split('. ').length).toBe(1);
    expect(sentence).not.toMatch(/loop/iu);
  });
});

describe('his ask, triaged tiny, low risk and clear, goes to work at once', () => {
  it('should move to work marked quick, in the same write as the triage, with no spec step', async () => {
    const world = workWorld([his({ assignee: 'lead' })]);

    const answer = await world.work.triage(F1, { triage: tiny() }, OWNER);

    const task = stored(world, F1);
    expect(task.work.stage).toBe('work');
    expect(task.work.triage).toMatchObject({ size: 'tiny', quick: true });
    expect(task.work.spec).toBeUndefined();
    expect(task.laneId).toBe('doing');
    expect(task.history.slice(-2).map(event => event.type)).toEqual(['triaged', 'staged']);
    expect(task.history.at(-1)).toMatchObject({ type: 'staged', from: 'triage', to: 'work' });
    expect(answer.route).toBe('spec');
  });

  it.each([
    ['a small size', 'spec', tiny({ size: 'small' })],
    ['a medium risk', 'spec', tiny({ risk: { level: 'medium', tags: [] } })],
    ['a data tag', 'spec', tiny({ risk: { level: 'low', tags: ['data'] } })],
    ['a contract tag', 'spec', tiny({ risk: { level: 'low', tags: ['contract'] } })],
    ['a clarity question answered no', 'spec', tiny({ clarity: clarity({ placeKnown: false }) })],
    ['an inquiry for discovery', 'triage', tiny({ discovery: ['survey'] })],
    ['an emergency', 'triage', tiny({ emergency: true })],
  ] as const)('should keep %s for the spec and his yes: it stands at %s', async (_name, stage, record) => {
    const world = workWorld([his()]);

    await world.work.triage(F1, { triage: record }, OWNER).catch(() => undefined);

    expect(stored(world, F1).work.stage).toBe(stage);
    expect(stored(world, F1).work.triage?.quick).not.toBe(true);
  });

  it('should go to its spec with the triage itself, and be triaged again only until a word of the plan is written', async () => {
    const world = workWorld([his({ assignee: 'lead' })]);
    await world.work.triage(F1, { triage: tiny({ size: 'medium' }) }, OWNER);
    const at = stored(world, F1);
    expect([at.work.stage, at.laneId]).toEqual(['spec', 'spec']);
    expect(at.history.slice(-2).map(event => event.type)).toEqual(['triaged', 'staged']);

    await world.work.triage(F1, { triage: tiny({ size: 'small' }) }, OWNER);
    expect(stored(world, F1).work).toMatchObject({ stage: 'spec', triage: { size: 'small' } });
    await world.work.triage(F1, { triage: tiny() }, OWNER);
    expect(stored(world, F1).work).toMatchObject({ stage: 'work', triage: { quick: true } });
  });

  it('should leave a Watch in Triage: it makes nothing that a plan describes', async () => {
    const world = workWorld([his()]);
    await world.work.triage(F1, { triage: tiny({ kind: 'watch', size: 'small' }) }, OWNER);
    expect(stored(world, F1).work.stage).toBe('triage');
  });

  it('should send a ferret’s own task to work the same way: whoever asked', async () => {
    const world = workWorld([his({ ask: AGENT_ASK })]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('work');
  });

  it('should hold it in Triage while it waits on something (the stage rules decide, not this path)', async () => {
    const blocker = boardTask({ id: 'F2', work: { kind: 'make', stage: 'work' } });
    const world = workWorld([blocker, his({ dependsOn: [{ task: { id: 'F2' }, until: 'build-after' }] })]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('triage');
  });

  it('should show its title and stage on the topic page as it does today (the intent line)', async () => {
    const world = workWorld([
      his({ title: 'Rename the footer link', assignee: 'lead', work: { kind: 'make', stage: 'triage', topic: TOPIC } }),
    ]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);
    const task = stored(world, F1);
    const drawn = drawTopic({ tasks: [task], index: new BoardIndex([task], MACHINE) });

    expect(drawn.todo).toEqual([
      expect.objectContaining({ id: 'F1', title: 'Rename the footer link', stage: 'work', lane: 'doing' }),
    ]);
  });
});

const merged = (): PrLink =>
  PrLinkSchema.parse({
    url: 'https://github.com/kirinnee/ferretry/pull/940',
    number: 940,
    repo: 'kirinnee/ferretry',
    state: 'merged',
    draft: false,
    checks: 'passing',
    checksRevision: 'a'.repeat(40),
    mergedAt: NOW,
    mergeSha: 'a'.repeat(40),
    releasedIn: null,
    polledAt: NOW,
  });

describe('tasks already at work before the update keep going', () => {
  // A task of today's shape: his ask (the owner's source), started on the quick path, so it stands at `work` with the quick mark.
  const before = (): Task => ({
    ...his({
      assignee: 'helper',
      work: { kind: 'make', stage: 'work', triage: triage({ size: 'tiny', quick: true }) },
    }),
    links: { prs: [merged()], branch: null, commits: [], docs: [] },
  });

  it('should be built on its merged PR with no spec and no new triage', async () => {
    const outcome = await githubMoved(
      before(),
      { task: null, nudges: [] },
      { now: NOW, actor: { kind: 'daemon' } },
      async () => [],
    );

    expect(outcome.task?.work.stage).toBe('built');
  });

  it('should not be moved or refused by a start: it is not untriaged', async () => {
    const world = workWorld([before()]);

    expect(await world.work.quickStart(F1, LEAD)).toBeNull();
    expect(stored(world, F1).work.stage).toBe('work');
    expect(stored(world, F1).assignee).toBe('helper');
  });
});

describe('the paths round the rule are closed', () => {
  it('should hold his ask put UNDER an agent’s task: the task itself counts, not only the top', async () => {
    const world = workWorld([boardTask({ id: 'F9', ask: AGENT_ASK }), his({ parent: { id: 'F9' } })]);

    expect(await world.work.quickStart(F1, HELPER)).toBeNull();
    expect(stored(world, F1).work.stage).toBe('triage');
  });

  it('should hold a task under a grandparent that is his untriaged ask', async () => {
    const world = workWorld([
      his(),
      boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } }),
      boardTask({ id: 'F3', ask: AGENT_ASK, parent: { id: 'F2' } }),
    ]);

    expect(await world.work.quickStart('F3' as TaskId, HELPER)).toBeNull();
  });

  it('should hold the ferret that triages it as its holder when nobody held it, so the task shows in Doing', async () => {
    const world = workWorld([his({ owner: 'lead' })]);

    await world.work.triage(F1, { triage: tiny() }, LEAD);

    expect(stored(world, F1).work.stage).toBe('work');
    expect(stored(world, F1).assignee).toBe('lead');
    expect(stored(world, F1).laneId).toBe('doing');
  });
});

describe('his quick ask finishes by its done, whatever its kind', () => {
  it('should never end a Watch: only its window, its lead or the owner does', () => {
    const work = {
      kind: 'watch',
      stage: 'work',
      triage: triage({ kind: 'watch', size: 'tiny', quick: true }),
    } as const;
    expect(quickFinish(his({ assignee: 'lead', work }), NOW, true)).toBeNull();
  });

  it.each(['make', 'find-out', 'act'] as const)('should reach done on a %s task', kind => {
    const task = his({
      assignee: 'lead',
      work: { kind, stage: 'work', triage: triage({ kind, size: 'tiny', quick: true }) },
    });

    const steps = quickFinish(task, NOW, true) ?? [];

    expect(steps.at(-1)?.to).toBe('done');
    expect(steps.map(step => step.to)).toEqual(kind === 'make' ? ['built', 'done'] : ['done']);
  });
});

describe('the one answer: is this task still in Triage, why, who does what', () => {
  const ask = (over: Partial<Task> = {}): Task => his(over);
  const answer = (task: Task, others: readonly Task[] = []) => {
    const all = new Map([task, ...others].map(each => [each.id, each] as const));
    return heldInNew(
      task,
      chainOf(task, id => all.get(id)),
    );
  };

  it('should say "triage it" with the command for his ask nobody triaged', () => {
    expect(answer(ask())).toMatchObject({ kind: 'triage', sentence: expect.stringContaining('fy task triage F1') });
  });

  it('should say the same for a child under it, naming his ask', () => {
    const child = boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } });

    expect(answer(child, [ask()])).toMatchObject({ kind: 'triage', sentence: expect.stringContaining('&F1') });
  });

  it('should say nothing for a task in discovery, plans or with a plan written, even under his ask: it is not in Triage', () => {
    for (const stage of ['discovery', 'plans'] as const)
      expect(answer(ask({ work: { kind: 'make', stage, triage: triage({ size: 'small' }) } }))).toBeUndefined();
    const spec = { kind: 'make', stage: 'spec', triage: triage({ size: 'small' }) } as const;
    expect(answer(ask({ work: { ...spec, spec: workSpecOf({ version: 1, markdown: '# A plan' }) } }))).toBeUndefined();
    expect(answer(ask({ work: spec }))).toMatchObject({ kind: 'spec' });
  });

  it('should say "needs its spec" for his ask triaged small and still in Triage', () => {
    const task = ask({ work: { kind: 'make', stage: 'triage', triage: triage({ size: 'small' }) } });

    expect(answer(task)).toMatchObject({ kind: 'spec', sentence: expect.stringContaining('needs its spec') });
  });

  it('should say nothing once the task itself is at work, even under his untriaged ask', () => {
    const child = boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' }, work: { kind: 'make', stage: 'work' } });

    expect(answer(child, [ask()])).toBeUndefined();
  });

  it('should say "triage it" for a ferret’s own task too, and nothing of whose ask it is', () => {
    expect(answer(boardTask({ id: 'F1', ask: AGENT_ASK }))).toMatchObject({ kind: 'triage', his: false });
  });

  it('should read the chain and the tree from the store', async () => {
    const world = workWorld([ask(), boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } })]);

    expect((await heldInNewIn(world.store, stored(world, 'F2' as TaskId)))?.kind).toBe('triage');
    expect((await heldInNewIn(world.store, boardTask({ id: 'F7', ask: AGENT_ASK })))?.sentence).toContain('&F7');
  });
});

describe('every command a sentence names exists', () => {
  const verbs = manifest.actions.cli;
  const flagsOf = (verb: string): string[] =>
    (verbs.find(each => each.verb === verb)?.options ?? []).map(
      option => option.flag.replace(/^-\w, /u, '').split(' ')[0] ?? '',
    );

  it('should name a triage command whose verb and flags are the manifest’s own', () => {
    const sentence = triageFirstSentence({ id: 'F1' as TaskId });
    const named = [...sentence.matchAll(/--[a-z-]+/gu)].map(match => match[0]);

    expect(sentence).toContain('`fy task triage F1 ');
    expect(verbs.some(each => each.verb === 'task triage')).toBe(true);
    for (const flag of named) expect(flagsOf('task triage')).toContain(flag);
  });

  it('should name `fy task focus` as a verb that exists', () => {
    expect(verbs.some(each => each.verb === 'task focus')).toBe(true);
  });
});

describe('the tasks a helper holds under his ask start after every triage of it', () => {
  const held = (): Task[] => [
    his({ assignee: 'lead' }),
    boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' }, assignee: 'helper' }),
  ];

  it.each([
    ['tiny', tiny()],
    ['small', tiny({ size: 'small' })],
    ['medium', tiny({ size: 'medium' })],
  ])('should start the held task once the ask is triaged %s', async (_name, record) => {
    const world = workWorld(held());
    expect(stored(world, 'F2' as TaskId).work.stage).toBe('triage');

    await world.work.triage(F1, { triage: record }, OWNER);

    expect(stored(world, 'F2' as TaskId).work.stage).toBe('work');
  });

  it('should start it even when the tiny ask waits on another task and stays in Triage', async () => {
    const blocker = boardTask({ id: 'F3', work: { kind: 'make', stage: 'work' } });
    const world = workWorld([
      blocker,
      his({ assignee: 'lead', dependsOn: [{ task: { id: 'F3' }, until: 'build-after' }] }),
      boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' }, assignee: 'helper' }),
    ]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('triage');
    expect(stored(world, 'F2' as TaskId).work.stage).toBe('work');
  });

  it('should tell the holder why a held task could not start (it waits on another task), and answer for it as still in Triage', async () => {
    const blocker = boardTask({ id: 'F3', work: { kind: 'make', stage: 'work' } });
    const told: string[] = [];
    const world = workWorld(
      [
        blocker,
        his({ assignee: 'lead' }),
        boardTask({
          id: 'F2',
          ask: AGENT_ASK,
          parent: { id: 'F1' },
          assignee: 'helper',
          dependsOn: [{ task: { id: 'F3' }, until: 'build-after' }],
        }),
      ],
      { startRefused: async (task, holder, sentence) => void told.push(`${holder}|${task.id}|${sentence}`) },
    );

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    const child = stored(world, 'F2' as TaskId);
    expect(child.work.stage).toBe('triage');
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('helper|F2|&F2 stays in Triage');
    expect(told[0]).toContain('cannot start work while it waits on &F3');
    expect(told[0]).toContain('Start it with `fy new --task F2 …`');
    const all = new Map([stored(world, F1), child].map(each => [each.id, each] as const));
    expect(
      heldInNew(
        child,
        chainOf(child, id => all.get(id)),
      )?.kind,
    ).toBe('waits');
  });

  it('should leave a task nobody holds alone: it is not waiting for a ferret', async () => {
    const world = workWorld([his({ assignee: 'lead' }), boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } })]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    const child = stored(world, 'F2' as TaskId);
    expect(child.work.stage).toBe('triage');
    const all = new Map([stored(world, F1), child].map(each => [each.id, each] as const));
    expect(
      heldInNew(
        child,
        chainOf(child, id => all.get(id)),
      ),
    ).toBeUndefined();
  });
});
