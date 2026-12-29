import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { PrLinkSchema, requiredSections, triageDepth, workSpecOf } from '../../../contract/index.ts';
import { FerretTasks } from '../../../daemon/lib/board/ferret-tasks.ts';
import { admitNamedTask } from '../../../daemon/lib/board/start-hooks.ts';
import { BoardService } from '../../../daemon/lib/board/service.ts';
import { waitingOn } from '../../../daemon/lib/work/dependencies.ts';
import { AGENT_ASK, boardTask, NOW, PROJECT } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const blocker = () => boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
const buildAfter = { task: { id: 'F1' }, until: 'build-after' } as const;
const helper = { kind: 'ferret', ferret: 'child' } as const;
const owner = { kind: 'owner' } as const;

/** F2 waits on F1 (build-after) and nobody triaged it: every real start path meets the same admission. */
async function startRig(boardOver: object = {}) {
  const rig = workWorld([blocker(), boardTask({ ask: AGENT_ASK, id: 'F2', dependsOn: [buildAfter] })], { parts: true });
  const tasks = new FerretTasks({
    board: Object.assign(Object.create(rig.board), boardOver),
    work: rig.work,
    projectBoards: rig.ports.projects,
    starts: { projectForStart: async () => PROJECT },
    switches: { isOn: async () => true, takesStarts: async () => true },
    projects: { nameOf: async () => 'Ferretry' },
    focus: rig.ports.focus,
    diagnostics: { warn: () => undefined },
    bin: 'fy',
  });
  const direct = await rig.work.quickStart('F2', helper).catch((error: unknown) => error as Error & { code?: string });
  expect(direct).toMatchObject({ code: 'blocked-by' });
  return { ...rig, tasks, exactReason: (direct as Error).message };
}

test('fy start --task refuses a blocked quick start in the early judgement, before any launch', async () => {
  const { tasks, store, ports, exactReason } = await startRig();
  const preflight = await tasks.startOn(undefined, 'F2');
  expect({
    refusal: preflight.refusal,
    delegation: preflight.delegation,
    assignee: (await store.get('F2'))?.assignee,
    focus: await ports.focus.focusOf('child'),
  }).toEqual({ refusal: expect.stringContaining(exactReason), delegation: undefined, assignee: null, focus: null });
});

test("the owner's start of a task nobody waits on still gets its delegation", async () => {
  const { tasks } = await startRig();
  expect((await tasks.startOn(undefined, 'F1')).delegation).toMatchObject({ id: 'F1', byOwner: true });
});

test('fy start --task of a lead refuses a blocked quick start the same way', async () => {
  const { tasks, store, exactReason } = await startRig();
  const preflight = await tasks.startOn('lead', 'F2');
  expect({ refusal: preflight.refusal, assignee: (await store.get('F2'))?.assignee }).toEqual({
    refusal: expect.stringContaining(exactReason),
    assignee: null,
  });
});

test('fy new --task refuses a blocked quick start before handing over', async () => {
  const { tasks, store, exactReason } = await startRig();
  const delegated = await tasks.delegate('lead', { card: 'F2', brief: 'Work on F2' }, true);
  if (delegated.delegation !== undefined) {
    await tasks.open({ ferret: 'child', parent: 'lead', brief: 'Work on F2', delegation: delegated.delegation });
  }
  expect({ refusal: delegated.refusal, assignee: (await store.get('F2'))?.assignee }).toEqual({
    refusal: expect.stringContaining(exactReason),
    assignee: null,
  });
});

test('a handover that a dependency overtakes after the judgement still assigns nothing', async () => {
  const { board, store, ports } = workWorld([blocker(), boardTask({ ask: AGENT_ASK, id: 'F2' })], { parts: true });
  const held = { owner: 'lead', assignee: null };
  const stored = await store.get('F2');
  store.cards.set('F2', { ...stored!, owner: 'lead' });
  await board.act('F2', { action: 'depend', ...buildAfter }, { kind: 'ferret', ferret: 'lead' });
  await expect(board.handOver('F2', 'lead', 'child', held)).rejects.toMatchObject({ code: 'blocked-by' });
  expect((await store.get('F2'))?.assignee).toBeNull();
  expect(await ports.focus.focusOf('child')).toBeNull();
});

test('approval settles an open spec-after and finishes a recorded done without a watcher', async () => {
  const triaged = triage();
  const markdown = requiredSections(triaged.kind, triageDepth(triaged))
    .map(
      (section: string) =>
        '## ' + section + '\n\n' + (section === 'Decisions' ? '- keep it as is [rule]' : 'something said'),
    )
    .join('\n\n');
  const before = boardTask({
    id: 'F1',
    work: { kind: 'make', stage: 'spec', triage: triaged, spec: workSpecOf({ version: 1, markdown }) },
    askedBy: 'person',
  });
  const { board, work, spec, store, ports } = workWorld([before, boardTask({ ask: AGENT_ASK, id: 'F2' })], {
    parts: true,
  });
  await work.quickStart('F2', helper);
  await board.act('F2', { action: 'depend', task: { id: 'F1' }, until: 'spec-after' }, owner);
  expect(await waitingOn((await store.get('F2'))!, ports)).toHaveLength(1);
  await board.signalDone('child', 'finished the task');
  expect((await store.get('F2'))?.work.doneSignalledAt).toBe(NOW);
  const approved = await spec.approve('F1', { version: 1 }, owner);
  expect(approved.approval.state).toBe('approved');
  expect((await store.get('F1'))?.work.stage).toBe('work');
  expect(await waitingOn((await store.get('F2'))!, ports)).toEqual([]);
  expect((await store.get('F2'))?.work.stage).toBe('done');
});

test.each([
  ['unknown', 'done'],
  ['open', 'work'],
] as const)(
  'with the watcher off and a cached %s PR, a recorded done goes to %s when its dependency clears',
  async (state, expected) => {
    const { work, store, ports } = workWorld([blocker(), boardTask({ ask: AGENT_ASK, id: 'F2' })], { parts: true });
    await work.quickStart('F2', helper);
    const task = (await store.get('F2'))!;
    const pr = PrLinkSchema.parse({
      url: 'https://github.com/o/r/pull/2',
      number: 2,
      repo: 'o/r',
      state,
      draft: false,
      checks: 'none',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: state === 'unknown' ? null : NOW,
    });
    store.cards.set('F2', { ...task, links: { ...task.links, prs: [pr] } });
    const service = new BoardService({ ...ports, githubWatching: () => false });
    await service.act('F2', { action: 'depend', ...buildAfter }, owner);
    await service.signalDone('child', 'done');
    expect((await store.get('F2'))?.work.stage).toBe('work');
    expect((await store.get('F2'))?.work.doneSignalledAt).toBe(NOW);
    await service.act('F2', { action: 'undepend', task: { id: 'F1' }, reason: 'the wait is removed' }, owner);
    expect((await store.get('F2'))?.work.stage).toBe(expected);
  },
);

/** The awaited `start.decide` taker: both verbs, the reviewer's exact input (F2 waits on F1, build-after), refused before any launch. */
test.each([
  ['fy start --card F2', undefined],
  ['fy new --card F2', 'lead'],
] as const)(
  '%s is refused by the start.decide taker with the stage rules sentence, and F2 is unchanged',
  async (_verb, parent) => {
    const { tasks, store, exactReason } = await startRig();
    const before = await store.get('F2');
    const decision = await admitNamedTask(tasks, {
      card: 'F2',
      by: 'owner',
      ...(parent === undefined ? {} : { parent: parent as FerretId }),
    });
    expect(decision).toEqual({ allow: false, reason: expect.stringContaining(exactReason) });
    expect(await store.get('F2')).toEqual(before);
  },
);

test("the start.decide taker admits an unblocked task, a start naming no task, Board's own start and a relaunch", async () => {
  const { tasks } = await startRig();
  expect(await admitNamedTask(tasks, { card: 'F1', by: 'owner' })).toEqual({ allow: true });
  expect(await admitNamedTask(tasks, { by: 'owner' })).toEqual({ allow: true });
  expect(await admitNamedTask(tasks, { card: 'F2', by: 'board' })).toEqual({ allow: true });
  expect(await admitNamedTask(tasks, { card: 'F2', by: 'resume' })).toEqual({ allow: true });
});

test('the start.decide taker names the task when the early judgement gives no sentence', async () => {
  const bare = { startOn: async () => ({ notes: [] }) };
  expect(await admitNamedTask(bare, { card: 'F2', by: 'owner' })).toEqual({
    allow: false,
    reason: 'task F2 cannot be handed over',
  });
});

test("an unexpected failure of the owner's admission reads as the board being unreadable, not a launch", async () => {
  const { tasks } = await startRig({
    requireHandOver: async () => {
      throw new Error('disk gone');
    },
  });
  expect(await tasks.startOn(undefined, 'F1')).toEqual({
    refusal: 'the board could not be read: disk gone',
    notes: [],
  });
});

test('fy new with no task, by a lead anchored on his untriaged ask, is refused by the start.decide taker before any launch', async () => {
  const tasks = {
    startOn: async () => ({ notes: [] }),
    newUnderRefusal: async () => 'F1 is the owner’s own ask: triage it',
  };
  expect(await admitNamedTask(tasks, { by: 'ferret', parent: 'lead' as FerretId })).toEqual({
    allow: false,
    reason: 'F1 is the owner’s own ask: triage it',
  });
  expect(await admitNamedTask(tasks, { by: 'owner' })).toEqual({ allow: true });
  expect(await admitNamedTask({ startOn: tasks.startOn }, { by: 'ferret', parent: 'lead' as FerretId })).toEqual({
    allow: true,
  });
});

test('fy new by a lead with no triaged task is held by the same rule as its commit; no answer holds nothing, and a named task is not asked about', async () => {
  const asked: string[] = [];
  const rule = { handOver: async (ferret: string) => (asked.push(ferret), 'No open task of yours is triaged') };
  const tasks = { startOn: async () => ({ delegation: { id: 'F1' } as never, notes: [] }) };
  const lead = { by: 'ferret', parent: 'lead' as FerretId } as const;
  expect(await admitNamedTask(tasks, lead, rule)).toEqual({ allow: false, reason: 'No open task of yours is triaged' });
  expect(await admitNamedTask(tasks, { ...lead, card: 'F1' }, rule)).toEqual({ allow: true });
  expect(await admitNamedTask(tasks, { by: 'owner' }, rule)).toEqual({ allow: true });
  expect(asked).toEqual(['lead']);
  const broken = {
    handOver: async () => {
      throw new Error('no board');
    },
  };
  expect(await admitNamedTask(tasks, lead, broken)).toEqual({ allow: true });
});

test('fy start --task of HIS ask that waits on another task is refused for the dependency first: the hold does not hide it', async () => {
  const rig = workWorld([blocker(), boardTask({ id: 'F2', dependsOn: [buildAfter] })]);
  const tasks = new FerretTasks({
    board: rig.board,
    work: rig.work,
    projectBoards: rig.ports.projects,
    starts: { projectForStart: async () => PROJECT },
    switches: { isOn: async () => true, takesStarts: async () => true },
    projects: { nameOf: async () => 'Ferretry' },
    focus: rig.ports.focus,
    diagnostics: { warn: () => undefined },
    bin: 'fy',
  });
  const owner = await tasks.startOn(undefined, 'F2');
  const lead = await tasks.startOn('lead', 'F2');
  expect(owner.delegation).toBeUndefined();
  expect(owner.refusal).toContain('waits on &F1');
  expect(lead.refusal).toContain('waits on &F1');
  expect((await rig.store.get('F2'))?.assignee).toBeNull();
});
