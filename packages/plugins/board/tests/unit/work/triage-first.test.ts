import { describe, expect, it } from 'bun:test';
import { PrLinkSchema, type PrLink, type Task, type TaskId } from '../../../contract/index.ts';
import { type BoardCaller, BoardIndex } from '../../../daemon/lib/board/index.ts';
import { githubMoved } from '../../../daemon/lib/work/github-moves.ts';
import { drawTopic } from '../../../daemon/lib/work/topic-tree.ts';
import { quickFinish } from '../../../daemon/lib/work/quick-path.ts';
import { triagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import {
  chainOf,
  heldInNew,
  heldInNewIn,
  saysTiny,
  tinyAskPromotion,
  triageFirstSentence,
} from '../../../daemon/lib/work/triage-first.ts';
import { doneSignalled } from '../../../daemon/lib/work/recorded-done.ts';
import { AGENT_ASK, boardTask, MACHINE, NOW } from '../../support/board.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import manifest from '../../../manifest.ts';
import { clarity, triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const HELPER: BoardCaller = { kind: 'ferret', ferret: 'helper' };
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
  it('should leave a task of his in New when a ferret starts on it (nothing is assigned, nothing moves)', async () => {
    const world = workWorld([his()]);

    expect(await world.work.quickStart(F1, HELPER)).toBeNull();

    expect(stored(world, F1).work.stage).toBe('triage');
    expect(stored(world, F1).work.triage).toBeUndefined();
    expect(stored(world, F1).assignee).toBeNull();
  });

  it('should still take the quick path for a task a ferret asked for itself', async () => {
    const world = workWorld([his({ ask: AGENT_ASK })]);

    const started = await world.work.quickStart(F1, HELPER);

    expect(started?.work.stage).toBe('work');
    expect(started?.work.triage?.quick).toBe(true);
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

    expect((await world.work.quickStart(F2, HELPER))?.work.stage).toBe('work');
  });

  it('should name the command to run in one sentence', () => {
    const sentence = triageFirstSentence({ id: 'F1' as TaskId });

    expect(sentence).toContain('fy task triage &F1 --kind');
    expect(sentence).toContain('--size');
    expect(sentence).toContain('--risk');
    expect(sentence).toContain('`--no <question>` answer needs `--discovery <inquiry>`');
    expect(sentence.split('. ').length).toBe(1);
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
    ['a small size', tiny({ size: 'small' })],
    ['a medium risk', tiny({ risk: { level: 'medium', tags: [] } })],
    ['a data tag', tiny({ risk: { level: 'low', tags: ['data'] } })],
    ['a contract tag', tiny({ risk: { level: 'low', tags: ['contract'] } })],
    ['a clarity question answered no', tiny({ clarity: clarity({ placeKnown: false }) })],
    ['an inquiry for discovery', tiny({ discovery: ['survey'] })],
    ['an emergency', tiny({ emergency: true })],
  ])('should keep %s for the spec and his yes', async (_name, record) => {
    const world = workWorld([his()]);

    await world.work.triage(F1, { triage: record }, OWNER).catch(() => undefined);

    expect(stored(world, F1).work.stage).toBe('triage');
    expect(stored(world, F1).work.triage?.quick).not.toBe(true);
  });

  it('should leave a ferret’s own task to the normal rule: tiny does not move it by itself', async () => {
    const world = workWorld([his({ ask: AGENT_ASK })]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('triage');
  });

  it('should hold it in New while it waits on something (the stage rules decide, not this path)', async () => {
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

describe('his tiny ask that grows is stopped', () => {
  /** His ask, quick and at work as a TRIAGE left it (the history has the triage), held by `lead`. */
  const quickAsk = (over: Partial<Task> = {}): Task => {
    const base = boardTask({ id: 'F1' });
    return his({
      assignee: 'lead',
      work: { kind: 'make', stage: 'work', triage: triage({ size: 'tiny', quick: true }) },
      history: [
        ...base.history,
        {
          seq: 2,
          at: NOW,
          actor: { kind: 'daemon' },
          type: 'triaged',
          kind: 'make',
          size: 'tiny',
          risk: 'low',
          route: 'spec',
          made: [],
          lane: 'new',
        },
      ],
      ...over,
    });
  };
  const child = (id: string, over: Partial<Task> = {}): Task =>
    boardTask({ id, ask: AGENT_ASK, parent: { id: 'F1' }, ...over });

  it('should let the first task under it start as quick, and hold the second ("this has grown")', async () => {
    const world = workWorld([quickAsk(), child('F2'), child('F3')]);

    expect((await world.work.quickStart('F2' as TaskId, HELPER))?.work.stage).toBe('work');
    expect(await world.work.quickStart('F3' as TaskId, HELPER)).toBeNull();
    expect(stored(world, 'F3' as TaskId).work.stage).toBe('triage');
  });

  it('should read a task that already runs under it as the first one', async () => {
    const running = child('F2', { work: { kind: 'make', stage: 'work', triage: triage({ quick: true }) } });
    const world = workWorld([quickAsk(), running, child('F3')]);

    expect(await world.work.quickStart('F3' as TaskId, HELPER)).toBeNull();
  });

  it('should send his quick ask back to triage on a new triage that no longer says tiny, with no quick mark', async () => {
    const world = workWorld([quickAsk()]);

    await world.work.triage(F1, { triage: triage({ size: 'small' }) }, OWNER);

    const task = stored(world, F1);
    expect(task.work.stage).toBe('triage');
    expect(task.work.triage?.quick).not.toBe(true);
    expect(task.history.at(-1)).toMatchObject({ type: 'staged', from: 'work', to: 'triage' });
  });

  it('should send it back on a money tag too: a tag the new triage stores is the one the Board can see', async () => {
    const world = workWorld([quickAsk()]);

    await world.work.triage(F1, { triage: tiny({ risk: { level: 'low', tags: ['money'] } }) }, OWNER);

    expect(stored(world, F1).work.stage).toBe('triage');
  });

  it('should keep it at work, quick, on a new triage that still says tiny, low risk and clear', async () => {
    const world = workWorld([quickAsk()]);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('work');
    expect(stored(world, F1).work.triage?.quick).toBe(true);
    expect(stored(world, F1).history.at(-1)?.type).toBe('triaged');
  });

  it('should allow the new triage even though a task already runs under it', async () => {
    const world = workWorld([quickAsk(), child('F2', { work: { kind: 'make', stage: 'work' } })]);

    await world.work.triage(F1, { triage: triage({ size: 'medium' }) }, OWNER);

    expect(stored(world, F1).work.stage).toBe('triage');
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

  it('should give the normal spec, never the tiny path, with the one constant turned off', async () => {
    const held = his({ assignee: 'lead' });
    const decided = triagedWork(held, tiny(), { hasChildren: false });
    if (!decided.ok) throw new Error('the record was refused');

    expect(tinyAskPromotion(held, decided.value, held, NOW, [])).not.toBeNull();
    expect(tinyAskPromotion(held, decided.value, held, NOW, [], false)).toBeNull();
  });
});

describe('his quick ask finishes by its done, whatever its kind', () => {
  it.each(['make', 'find-out', 'act', 'watch'] as const)('should reach done on a %s task', kind => {
    const task = his({
      assignee: 'lead',
      work: { kind, stage: 'work', triage: triage({ kind, size: 'tiny', quick: true }) },
    });

    const steps = quickFinish(task, NOW, true) ?? [];

    expect(steps.at(-1)?.to).toBe('done');
    expect(steps.map(step => step.to)).toEqual(kind === 'make' ? ['built', 'done'] : ['done']);
  });
});

describe('his asks at work before the update are left alone', () => {
  /** His ask at work on the quick mark a quick START wrote (no triage event), as every ask of his at work is today, a big one too. */
  const inFlight = (): Task =>
    his({ assignee: 'lead', work: { kind: 'make', stage: 'work', triage: triage({ size: 'tiny', quick: true }) } });
  const child = (id: string, over: Partial<Task> = {}): Task =>
    boardTask({ id, ask: AGENT_ASK, parent: { id: 'F1' }, ...over });

  it('should start the next task under it even with one running: no "has grown" for work in flight', async () => {
    const running = child('F2', { work: { kind: 'make', stage: 'work', triage: triage({ quick: true }) } });
    const world = workWorld([inFlight(), running, child('F3')]);

    expect((await world.work.quickStart('F3' as TaskId, HELPER))?.work.stage).toBe('work');
  });

  it('should never send it back to New on a new triage, whatever its size', async () => {
    const world = workWorld([inFlight()]);

    await world.work.triage(F1, { triage: triage({ size: 'large' }) }, OWNER).catch(() => undefined);

    expect(stored(world, F1).work.stage).toBe('work');
  });
});

describe('the one answer: is this task still in New, why, who does what', () => {
  const ask = (over: Partial<Task> = {}): Task => his(over);
  const answer = (task: Task, others: readonly Task[] = []) => {
    const all = new Map([task, ...others].map(each => [each.id, each] as const));
    return heldInNew(
      task,
      chainOf(task, id => all.get(id)),
    );
  };

  it('should say "triage it" with the command for his ask nobody triaged', () => {
    expect(answer(ask())).toMatchObject({ kind: 'triage', sentence: expect.stringContaining('fy task triage &F1') });
  });

  it('should say the same for a child under it, naming his ask', () => {
    const child = boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } });

    expect(answer(child, [ask()])).toMatchObject({ kind: 'triage', sentence: expect.stringContaining('&F1') });
  });

  it('should say "needs its spec and his yes" for his ask triaged small and still in New', () => {
    const task = ask({ work: { kind: 'make', stage: 'triage', triage: triage({ size: 'small' }) } });

    expect(answer(task)).toMatchObject({ kind: 'spec', sentence: expect.stringContaining('needs its spec') });
  });

  it('should say nothing once the task itself is at work, even under his untriaged ask', () => {
    const child = boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' }, work: { kind: 'make', stage: 'work' } });

    expect(answer(child, [ask()])).toBeUndefined();
  });

  it('should say nothing for a ferret’s own task', () => {
    expect(answer(boardTask({ id: 'F1', ask: AGENT_ASK }))).toBeUndefined();
  });

  it('should read the chain and the tree from the store', async () => {
    const world = workWorld([ask(), boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' } })]);

    expect((await heldInNewIn(world.store, stored(world, 'F2' as TaskId)))?.kind).toBe('triage');
    expect(await heldInNewIn(world.store, boardTask({ id: 'F7', ask: AGENT_ASK }))).toBeUndefined();
  });
});

describe('a done said while his ask is in New is kept and counts at the promotion', () => {
  it('should keep the done on his untriaged ask and finish the task when its triage says tiny', async () => {
    const world = workWorld([his({ assignee: 'lead' })]);
    const task = stored(world, F1);
    const kept = doneSignalled(
      task,
      { now: NOW, actor: { kind: 'daemon' }, index: new BoardIndex([task], MACHINE) },
      true,
    );
    expect(kept.work.doneSignalledAt).toBe(NOW);
    expect(kept.work.stage).toBe('triage');
    world.store.cards.set(F1, kept);

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('done');
  });
});

describe('his quick ask grown or promoted: who is told and what starts', () => {
  const quickAskOf = (over: Partial<Task> = {}): Task => {
    const base = boardTask({ id: 'F1' });
    return his({
      assignee: 'helper',
      work: { kind: 'make', stage: 'work', triage: triage({ size: 'tiny', quick: true }) },
      history: [
        ...base.history,
        {
          seq: 2,
          at: NOW,
          actor: { kind: 'daemon' },
          type: 'triaged',
          kind: 'make',
          size: 'tiny',
          risk: 'low',
          route: 'spec',
          made: [],
          lane: 'new',
        },
      ],
      ...over,
    });
  };

  it('should tell the holder to stop when its triage says it has grown', async () => {
    const told: string[] = [];
    const world = workWorld([quickAskOf()], { grown: async (task, holder) => void told.push(`${holder}:${task.id}`) });

    await world.work.triage(F1, { triage: triage({ size: 'medium' }) }, OWNER);

    expect(stored(world, F1).work.stage).toBe('triage');
    expect(told).toEqual(['helper:F1']);
  });

  it('should keep it at work, with no untrue "grown" move, when a still-tiny triage finds it waits on something', async () => {
    const blocker = boardTask({ id: 'F2', work: { kind: 'make', stage: 'work' } });
    const told: string[] = [];
    const world = workWorld([blocker, quickAskOf({ dependsOn: [{ task: { id: 'F2' }, until: 'build-after' }] })], {
      grown: async (_task, holder) => void told.push(holder),
    });

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, F1).work.stage).toBe('work');
    expect(stored(world, F1).history.at(-1)?.type).not.toBe('staged');
    expect(told).toEqual([]);
  });

  it('should start the task a helper holds under his untriaged ask once the ask is triaged tiny', async () => {
    const world = workWorld([
      his({ assignee: 'lead' }),
      boardTask({ id: 'F2', ask: AGENT_ASK, parent: { id: 'F1' }, assignee: 'helper' }),
    ]);
    expect(stored(world, 'F2' as TaskId).work.stage).toBe('triage');

    await world.work.triage(F1, { triage: tiny() }, OWNER);

    expect(stored(world, 'F2' as TaskId).work.stage).toBe('work');
  });

  it('should say yes to a still-tiny record and no to a small one', () => {
    const held = his({ assignee: 'lead' });
    const small = triagedWork(held, tiny({ size: 'small' }), { hasChildren: false });
    const yes = triagedWork(held, tiny(), { hasChildren: false });
    if (!small.ok || !yes.ok) throw new Error('refused');

    expect(saysTiny(yes.value)).toBe(true);
    expect(saysTiny(small.value)).toBe(false);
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

    expect(sentence).toContain('`fy task triage &F1 ');
    expect(verbs.some(each => each.verb === 'task triage')).toBe(true);
    for (const flag of named) expect(flagsOf('task triage')).toContain(flag);
  });

  it('should name `fy task focus` as a verb that exists', () => {
    expect(verbs.some(each => each.verb === 'task focus')).toBe(true);
  });
});
