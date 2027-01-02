/** Tasks about one thing become one, and can be parted again: every rule of it over the store in memory. */
import { describe, expect, test } from 'bun:test';
import { type PrLink, type Task, type TaskId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { ferretActor, NOW, OTHER_PROJECT } from '../../support/board.ts';
import { joinWorld, LEAD, OWNER, refusal, still, task, waits } from '../../support/merge.ts';
import { APPROVED_SPEC } from '../../support/work.ts';

const pr = (number: number, over: Partial<PrLink> = {}): PrLink => ({
  url: `https://github.com/example/garden/pull/${String(number)}`,
  repo: 'example/garden',
  number,
  state: 'open',
  draft: false,
  checks: 'none',
  mergedAt: over.state === 'merged' ? NOW : null,
  mergeSha: over.state === 'merged' ? 'a'.repeat(40) : null,
  releasedIn: null,
  polledAt: NOW,
  ...over,
});
const links = (over: Partial<Task['links']>): Pick<Task, 'links'> => ({
  links: { prs: [], branch: null, commits: [], docs: [], ...over },
});
const dropped = (id: string, kind: 'owner' | 'lead'): Task => {
  const base = task(id);
  const actor = kind === 'owner' ? ({ kind: 'owner' } as const) : ferretActor('lead');
  return {
    ...base,
    work: { ...base.work, stage: 'dropped' },
    laneId: 'done',
    dropped: { reason: 'not now', at: NOW },
    history: [...base.history, { seq: 2, at: NOW, actor, type: 'dropped', reason: 'not now' }],
  };
};
const parents = (parent: string): Pick<Task, 'parent'> => ({ parent: { id: parent as TaskId } });

describe('the old task', () => {
  test('ends as a dropped one that says where it went, and stays whole', async () => {
    const w = joinWorld([task('F8', { brief: 'Dig first.', files: ['beds/'] }), task('F2')]);
    const before = w.get('F8');
    const answer = await w.join('F8', 'F2');

    expect([answer.into, answer.tasks]).toEqual(['F2', ['F8']]);
    const old = w.get('F8');
    expect(old.dropped).toEqual({ reason: 'joined into &F2: the same work', at: NOW });
    expect(old.work.stage).toBe('dropped');
    const back: unknown = { ...still(old), dropped: null, work: before.work, laneId: before.laneId };
    expect(back).toEqual(still(before));
    expect(old.history.slice(0, before.history.length)).toEqual(before.history);
    expect(w.moved).toEqual([`F8 ${before.laneId} ${old.laneId}`]);
    expect(w.after.toSorted()).toEqual(['F2', 'F8']);
  });

  test('its number leads to the end of the way; the task that goes on shows an entry with its words, which are no clarification', async () => {
    const w = joinWorld([
      task('F8', {
        brief: 'Dig first.',
        ask: { text: 'a bed for beans', source: 'chat, Monday' },
        ...links({ branch: 'beds', prs: [pr(1, { state: 'merged' })] }),
      }),
      task('F2', links({ branch: 'garden' })),
      task('F5', links({ branch: 'all' })),
    ]);
    await w.join('F8', 'F2');
    await w.join('F2', 'F5');

    expect([await w.merges.endOf('F8'), await w.merges.endOf('F2'), await w.merges.endOf('F5')]).toEqual([
      'F5',
      'F5',
      undefined,
    ]);
    expect([...(await w.merges.ends())]).toEqual([
      ['F8', 'F5'],
      ['F2', 'F5'],
    ]);
    const told = async (id: string) => (await w.merges.told({ card: w.get(id) as never })).card;
    expect((await told('F8')).joinedInto).toMatchObject({
      id: 'F5',
      title: 'Title of F5',
      first: 'F2',
      by: 'lead',
      why: 'the same work',
      until: '2026-11-29T10:00:00.000Z',
    });
    expect((await told('F2')).joinedInto?.first).toBeUndefined();
    expect((await told('F2')).joinedFrom).toEqual([
      expect.objectContaining({
        id: 'F8',
        title: 'Title of F8',
        brief: 'Dig first.',
        ask: { text: 'a bed for beans', source: 'chat, Monday' },
        branch: 'beds',
        ended: [{ url: pr(1).url, number: 1, state: 'merged' }],
      }),
    ]);
    expect(w.get('F2').clarifications).toEqual([]);
    expect((await w.merges.branches()).get('F5')).toEqual([
      { from: 'F8', branch: 'beds' },
      { from: 'F2', branch: 'garden' },
    ]);
    // A task nobody joined is answered as it is.
    const plain = joinWorld([task('F1')]);
    const answer = { card: plain.get('F1') as never };
    expect(await plain.merges.told(answer)).toBe(answer);
  });

  test('a read of the joins that fails leaves the task as it is and says so in the log', async () => {
    const w = joinWorld([dropped('F8', 'lead')], {
      records: { of: async () => await Promise.reject(new Error('busy')) } as never,
    });
    const answer = { card: w.get('F8') as never };
    expect(await w.merges.told(answer)).toBe(answer);
    expect(w.warnings).toEqual(['what was joined with &F8 could not be read: Error: busy']);
  });

  test.each<[string, Parameters<typeof task>[1]]>([
    ['done', { laneId: 'done' }],
    ['at work', { laneId: 'doing', assignee: 'child' }],
  ])('%s: its state is no reason to refuse', async (_name, over) => {
    const w = joinWorld([task('F8', over), task('F2')]);
    await w.join('F8', 'F2');
    expect(w.get('F8').dropped?.reason).toContain('joined into &F2');
  });

  test('one that a ferret dropped before leads there too, and stays dropped after an undo', async () => {
    const w = joinWorld([dropped('F8', 'lead'), task('F2')]);
    await w.join('F8', 'F2');
    expect(w.get('F8').dropped?.reason).toBe('not now');
    expect(await w.merges.endOf('F8')).toBe('F2');
    expect(w.told).toEqual([]);
    expect((await w.undo('F8')).left).toEqual([
      '&F8 was dropped before the join, and stays dropped: the owner brings it back (fy task bring-back F8).',
    ]);
    expect(w.get('F8').dropped?.reason).toBe('not now');
    expect([await w.merges.endOf('F8'), w.asked]).toEqual([undefined, []]);
  });
});

describe('what goes along', () => {
  test('its parts go under the other task; one that holds the other one goes up to where the old one stood', async () => {
    const topic = { ferret: 'lead', id: 'A7' } as const;
    const w = joinWorld([
      task('F8', { work: { kind: 'make', stage: 'spec', topic } }),
      task('F3', { ...parents('F8'), visibility: 'private' }),
      { ...dropped('F4', 'lead'), ...parents('F8') },
      task('F6', { ...parents('F8'), visibility: 'private' }),
      task('F2', parents('F6')),
    ]);
    await w.join('F8', 'F2');

    expect(w.get('F3').parent).toEqual({ id: 'F2' });
    // It holds the task that goes on: at the top now, with the topic it had from the old one.
    expect([w.get('F6').parent, w.get('F6').work.topic]).toEqual([null, topic]);
    expect(w.get('F4').parent).toEqual({ id: 'F8' });

    await w.undo('F8');
    expect([w.get('F3').parent, w.get('F6').parent, w.get('F6').work.topic]).toEqual([
      { id: 'F8' },
      { id: 'F8' },
      undefined,
    ]);
  });

  test('what waited on it waits on the other task: once, never on itself, never in a circle, and each of these is told', async () => {
    const w = joinWorld([
      task('F8'),
      // The other task waits on the old one, and on one more that waits on the old one: a circle.
      task('F2', waits('F8', 'F4')),
      task('F3', waits('F1', 'F8')),
      task('F4', waits('F8')),
      task('F5', waits('F8', { task: { id: 'F2' as TaskId }, until: 'stack-after' })),
      task('F1'),
      { ...dropped('F6', 'lead'), ...waits('F8') },
    ]);
    const { left } = await w.join('F8', 'F2');

    const on = (id: string) => w.get(id).dependsOn.map(each => `${each.task.id} ${each.until}`);
    expect([on('F2'), on('F3'), on('F4'), on('F5'), on('F6')]).toEqual([
      ['F4 done-after'],
      ['F1 done-after', 'F2 done-after'],
      [],
      ['F2 stack-after'],
      ['F8 done-after'],
    ]);
    expect(left).toContain('&F2 waited on &F8: it does not wait on itself, so that wait is gone.');
    expect(left.some(line => line.startsWith('&F4 does not wait on &F2, that would close a circle: '))).toBe(true);
    expect(left).toContain('&F5 waited on both &F8 (done-after) and &F2 (stack-after): only the second one stands.');

    await w.undo('F8');
    expect([on('F2'), on('F3'), on('F4'), on('F5')]).toEqual([
      ['F8 done-after', 'F4 done-after'],
      ['F1 done-after', 'F8 done-after'],
      ['F8 done-after'],
      ['F8 done-after', 'F2 stack-after'],
    ]);
  });

  test('a wait the owner let go is not carried and is named; one that is over stays over, also when its task is a dropped one now', async () => {
    const override = { by: { kind: 'owner' as const }, reason: 'go on', at: NOW };
    const w = joinWorld([
      task('F8', { laneId: 'done' }),
      task('F2'),
      task('F3', waits({ task: { id: 'F8' as TaskId }, until: 'done-after', override } as never)),
      task('F4', waits('F8')),
      task('F5', waits({ task: { id: 'F8' as TaskId }, until: 'done-after', freedAt: NOW })),
    ]);
    const { left } = await w.join('F8', 'F2');
    expect(left).toContain(
      '&F3 was let go on without &F8 by the owner. That word is not taken along: &F3 does not wait on &F2.',
    );
    expect(w.get('F3').dependsOn).toEqual([{ task: { id: 'F8' }, until: 'done-after', override }] as never);
    expect(w.get('F4').dependsOn[0]?.freedAt).toBe(NOW);
    expect(w.after).not.toContain('F5');
    await w.undo('F8');
    expect(w.get('F4').dependsOn).toEqual(waits('F8').dependsOn);
  });

  test('a wait for what the other task has done already is over at once, and the answer says so', async () => {
    const w = joinWorld([task('F8'), task('F2', { work: { kind: 'make', stage: 'done' } }), task('F3', waits('F8'))]);
    expect((await w.join('F8', 'F2')).left).toContain(
      '&F3 waits for nothing here any more: what it waited for has happened to &F2, so it may start.',
    );
  });

  test('the wait of two claims that clash is left to the queue', async () => {
    const waiter = task('F3', waits('F8'));
    const w = joinWorld([
      task('F8'),
      task('F2'),
      {
        ...waiter,
        facts: {
          ...(waiter.facts as NonNullable<Task['facts']>),
          claimWaits: [{ id: 'F8', until: 'done-after' }],
        } as never,
      },
    ]);
    await w.join('F8', 'F2');
    expect(w.get('F3').dependsOn[0]?.task.id).toBe('F8');
  });

  test('a wait for something that can never happen to the other task becomes a wait for its end, and says so', async () => {
    const w = joinWorld([
      task('F8'),
      task('F2', { work: { kind: 'find-out', stage: 'work' } }),
      task('F3', waits({ task: { id: 'F8' as TaskId }, until: 'build-after' })),
      task('F4', waits({ task: { id: 'F8' as TaskId }, until: 'legal-review' })),
    ]);
    const { left } = await w.join('F8', 'F2');
    expect(w.get('F3').dependsOn[0]).toEqual({ task: { id: 'F2' }, until: 'build-after', freedBy: 'done' });
    expect(left).toEqual([
      '&F3 waited for &F8 to be built, which &F2 never will be: it waits until &F2 is done.',
      '&F4 waits on &F2 now until somebody frees it by hand, as it did on &F8.',
    ]);
  });

  test('its links are there once; what merged or closed before is only told, and a branch comes where there is none', async () => {
    const w = joinWorld([
      task(
        'F8',
        links({
          prs: [pr(1), pr(2), pr(3, { state: 'merged' })],
          branch: 'beds',
          commits: ['abc', 'def'],
          docs: ['a.md'],
        }),
      ),
      task('F2', links({ prs: [pr(1)], commits: ['abc'] })),
    ]);
    await w.join('F8', 'F2');
    const now = w.get('F2').links;
    expect([now.prs.map(each => each.number), now.branch, now.commits, now.docs]).toEqual([
      [1, 2],
      'beds',
      ['abc', 'def'],
      ['a.md'],
    ]);
    expect(w.get('F8').links.prs).toHaveLength(3);

    await w.undo('F8');
    expect(w.get('F2').links).toEqual(links({ prs: [pr(1)], commits: ['abc'] }).links);
  });

  test('a word for the merge stays with the old task and is named; the one of the other task counts for what came', async () => {
    const said = (to: 'built' | 'done') => ({ from: 'work', to, at: '2026-11-01T09:00:00.000Z', by: 'lead' }) as const;
    const w = joinWorld([
      task('F8', links({ prs: [pr(1)], onMerge: said('built') })),
      task('F2', links({ prs: [pr(2)], onMerge: said('done') })),
    ]);
    const { left } = await w.join('F8', 'F2');
    expect(left).toEqual([
      'What its lead said for the merge of &F8 stays there: say it for &F2 (fy task on-merge F2 built).',
    ]);
    expect(w.get('F2').links).toMatchObject({ onMerge: said('done') });
    expect(w.get('F2').links.prs).toHaveLength(2);
  });

  test('what has no room stays behind and is named, and so does a branch beside the one that is there', async () => {
    const many = Array.from({ length: 64 }, (_, at) => String(at));
    const w = joinWorld([
      task('F8', links({ prs: [pr(100)], branch: 'beds', commits: ['more'], docs: ['more.md'] })),
      task('F2', links({ prs: many.map(at => pr(Number(at) + 1)), commits: many, docs: many, branch: 'garden' })),
    ]);
    const { left } = await w.join('F8', 'F2');
    expect(left).toEqual([
      `&F2 has no room for pull request ${pr(100).url}: it stays on &F8.`,
      '&F2 has no room for commit more: it stays on &F8.',
      '&F2 has no room for doc more.md: it stays on &F8.',
      '&F2 keeps its own branch; beds of &F8 stands beside it, and a new pull request from it is linked to &F2 too.',
    ]);
    const same = joinWorld([task('F8', links({ branch: 'one' })), task('F2', links({ branch: 'one' }))]);
    expect((await same.join('F8', 'F2')).left).toEqual([]);
    expect(await same.merges.branches()).toEqual(new Map());
  });

  test('no yes goes along: the plan, its waits and its files stay behind, and each is named', async () => {
    const w = joinWorld([
      task('F8', { work: { kind: 'make', stage: 'work', spec: APPROVED_SPEC }, files: ['beds/'], ...waits('F1') }),
      task('F9', { files: ['a', 'b'] }),
      task('F2', { work: { kind: 'make', stage: 'done' } }),
      task('F1'),
    ]);
    const { left } = await w.join(['F8', 'F9'], 'F2');
    expect(w.get('F2').work).toEqual({ kind: 'make', stage: 'done' });
    expect([w.get('F2').files, w.get('F2').dependsOn]).toEqual([[], []]);
    expect(left).toEqual([
      '&F8 itself waited on &F1: &F2 does not, unless you add it.',
      '&F8 had claimed 1 file: they are free now, and &F2 claims none of them by this.',
      'The yes to the plan of &F8 stays there: &F2 goes by its own plan.',
      '&F2 is done, so nobody works on what came with &F8 until it goes on.',
      '&F9 had claimed 2 files: they are free now, and &F2 claims none of them by this.',
      '&F2 is done, so nobody works on what came with &F9 until it goes on.',
    ]);
  });

  test('what everybody sees does not go out of sight in a private task, and an undo hides that one again', async () => {
    const w = joinWorld([
      task('F8', { visibility: 'public' }),
      task('F2', { visibility: 'private', visibilitySource: 'chosen' }),
    ]);
    await w.join('F8', 'F2');
    expect(w.get('F2').visibility).toBe('public');
    await w.undo('F8');
    expect([w.get('F2').visibility, w.get('F2').visibilitySource]).toEqual(['private', 'chosen']);

    // Three came, two of them public: the last public one that goes gives it back.
    const three = joinWorld([
      task('F8', { visibility: 'public' }),
      task('F9', { visibility: 'private' }),
      task('F10', { visibility: 'public' }),
      task('F2', { visibility: 'private', visibilitySource: 'chosen' }),
    ]);
    await three.join(['F8', 'F9'], 'F2');
    await three.join('F10', 'F2');
    expect((await three.undo('F9')).left).toEqual([]);
    expect(three.get('F2').visibility).toBe('public');
    expect((await three.undo('F8')).left).toEqual([
      '&F2 was private before the join: it stays public while another public task is still in it.',
    ]);
    expect(three.get('F2').visibility).toBe('public');
    await three.undo('F10');
    expect([three.get('F2').visibility, three.get('F2').visibilitySource]).toEqual(['private', 'chosen']);

    // One whose sight nobody had chosen, and that somebody took out of sight again since.
    const again = joinWorld([
      task('F8', { visibility: 'public' }),
      task('F2', { ask: { text: 'tidy', source: 'session:lead' }, askedBy: 'agent' }),
    ]);
    await again.join('F8', 'F2');
    expect(again.get('F2').visibility).toBe('public');
    await again.undo('F8');
    expect(again.get('F2').visibility).toBeUndefined();
    await again.join('F8', 'F2');
    again.store.cards.set('F2' as TaskId, { ...again.get('F2'), visibility: 'private' });
    await again.undo('F8');
    expect(again.get('F2').visibility).toBe('private');
  });
});

describe('who may', () => {
  const pair = [task('F8'), task('F2')];
  test('a helper asks its lead; another lead’s task is that lead’s to say, and the sentence says how to write to it', async () => {
    const w = joinWorld([task('F8', { owner: 'stranger' }), task('F2'), task('F3', { owner: 'child' })]);
    expect(await refusal(w.join('F2', 'F3', { kind: 'ferret', ferret: 'child' }))).toContain("so you can't join tasks");
    const other =
      'forbidden: &F8 is not yours: it is stranger\'s to say. Write to it (fy send stranger "…"), or ask the lead above you';
    expect(await refusal(w.join('F8', 'F2'))).toBe(other);
    expect(await refusal(w.join('F2', 'F8'))).toBe(other);
    expect(w.after).toEqual([]);
    // A task of a ferret below it is its own.
    expect((await w.join('F3', 'F2')).tasks).toEqual(['F3']);
  });

  test('a lead that ended for good: any lead of the project may, once nobody above it lives', async () => {
    const ended = new Set(['aide']);
    const w = joinWorld([task('F8', { owner: 'aide' }), task('F2')], { ended: async ferret => ended.has(ferret) });
    expect(await refusal(w.join('F8', 'F2'))).toContain("it is stranger's to say");
    ended.add('stranger');
    expect((await w.join('F8', 'F2')).tasks).toEqual(['F8']);
    const far = joinWorld([task('F8', { owner: 'aide' }), task('F2')], {
      ended: async () => true,
      projectOf: async () => OTHER_PROJECT,
    });
    expect(await refusal(far.join('F8', 'F2'))).toBe(
      'forbidden: &F8 is on another project than the one you work on: ask the owner',
    );
  });

  test('outside any project two folders have nothing in common: only the owner, or a lead above, speaks for a task there', async () => {
    const tasks = [
      task('F8', { owner: 'aide', projectId: UNFILED_PROJECT_ID }),
      task('F2', { projectId: UNFILED_PROJECT_ID }),
      task('F3', { owner: 'child', projectId: UNFILED_PROJECT_ID }),
    ];
    const w = joinWorld(tasks, { ended: async () => true, projectOf: async () => UNFILED_PROJECT_ID });
    expect(await refusal(w.join('F8', 'F2'))).toBe(
      'forbidden: &F8 is on no project, so nobody can tell that it belongs to the work of yours: ask the owner',
    );
    expect(w.after).toEqual([]);
    expect((await w.join('F3', 'F2')).tasks).toEqual(['F3']);
    expect((await w.join('F8', 'F2', OWNER)).tasks).toEqual(['F8']);
  });

  test('a join the owner made is the owner’s to take back, also of a task a ferret had dropped before', async () => {
    const w = joinWorld([dropped('F8', 'lead'), task('F2')]);
    await w.join('F8', 'F2', OWNER);
    expect(await refusal(w.undo('F8'))).toBe(
      'forbidden: the owner joined &F8 into &F2, so only the owner takes that back',
    );
    expect((await w.undo('F8', OWNER)).tasks).toEqual(['F8']);
    // One that a ferret made, any lead of theirs takes back.
    await w.join('F8', 'F2');
    expect((await w.undo('F8')).tasks).toEqual(['F8']);
  });

  test('two projects are the owner’s to join', async () => {
    const w = joinWorld([task('F8', { projectId: OTHER_PROJECT }), task('F2')]);
    expect(await refusal(w.join('F8', 'F2'))).toBe(
      'forbidden: &F8 and &F2 are on two projects: only the owner joins them'.replace('&F8 and &F2', '&F2 and &F8'),
    );
    expect((await w.join('F8', 'F2', OWNER)).tasks).toEqual(['F8']);
  });

  test('what the owner dropped or closed no ferret touches; the owner does', async () => {
    const closed = task('F9', { laneId: 'done' });
    const done: Task = {
      ...closed,
      history: [
        ...closed.history,
        {
          seq: 2,
          at: NOW,
          actor: { kind: 'owner' },
          type: 'staged',
          from: 'work',
          to: 'done',
          reason: null,
          lane: 'done',
        } as never,
      ],
    };
    const w = joinWorld([dropped('F8', 'owner'), done, task('F2')]);
    expect(await refusal(w.join('F8', 'F2'))).toBe('forbidden: the owner dropped &F8, so only the owner touches it');
    expect(await refusal(w.join('F9', 'F2'))).toBe('forbidden: the owner closed &F9, so only the owner touches it');
    await w.join('F9', 'F2', OWNER);
    const his = (id: string) => `forbidden: the owner joined &${id} into &F2, so only the owner takes that back`;
    expect(await refusal(w.undo('F9'))).toBe(his('F9'));
    expect((await w.undo('F9', OWNER)).tasks).toEqual(['F9']);
  });

  test('a task is not joined into itself, into a dropped one, twice, or with one that is not there', async () => {
    const w = joinWorld([...pair, dropped('F7', 'lead'), task('F5')]);
    expect(await refusal(w.join('F2', 'F2'))).toBe('invalid: &F2 cannot be joined into itself');
    expect(await refusal(w.join('F2', 'F7'))).toContain('&F7 was dropped, and what goes into it would be out of sight');
    expect(await refusal(w.join('F77', 'F2'))).toBe('not-found: there is no task &F77 on this machine');
    await w.join('F8', 'F2');
    expect(await refusal(w.join('F8', 'F5'))).toBe('invalid: &F8 was joined into &F2 already: name &F2 instead');
    expect(await refusal(w.join('F5', 'F8'))).toBe('invalid: &F8 was joined into &F2 already: name &F2 instead');
  });

  test('a taker of lane changes that says no keeps everything as it is, and so does an archived project', async () => {
    const held = joinWorld(pair, { moving: async () => ({ allow: false, reason: 'its round runs' }) });
    expect(await refusal(held.join('F8', 'F2'))).toBe('forbidden: its round runs');
    const free = joinWorld(pair, { moving: async () => ({ allow: true }) });
    expect((await free.join('F8', 'F2')).tasks).toEqual(['F8']);
    const shut = joinWorld(pair, { archived: async () => 'Garden' });
    expect(await refusal(shut.join('F8', 'F2'))).toContain('Garden is archived');
    expect([held, shut].map(w => w.get('F8').dropped)).toEqual([null, null]);
    const early = joinWorld(pair, { machineId: () => undefined });
    expect(early.join('F8', 'F2')).rejects.toBeInstanceOf(BoardUnavailableError);
  });
});

describe('one write', () => {
  test('the same request again is answered as the first, and joins nothing twice', async () => {
    const w = joinWorld([task('F8', { files: ['a'] }), task('F2')]);
    const first = await w.join('F8', 'F2', LEAD, 'press-1');
    expect(await w.join('F8', 'F2', LEAD, 'press-1')).toEqual(first);
    const parted = await w.undo('F8', LEAD, {}, 'press-2');
    expect(await w.undo('F8', LEAD, {}, 'press-2')).toEqual(parted);
    // Two presses, two lines.
    expect(w.get('F2').history.filter(event => event.type === 'note')).toHaveLength(2);
    // Whoever joined them hears nothing of it; that the task is its own again is said once.
    expect(w.told.map(each => each.key)).toEqual([`apart.F8.${NOW}`]);
    const lost = joinWorld([task('F8'), task('F2')]);
    await lost.join('F8', 'F2', LEAD, 'press-1');
    Object.assign(lost.store, { replayed: async () => undefined });
    expect(lost.join('F8', 'F2', LEAD, 'press-1')).rejects.toBeInstanceOf(BoardUnavailableError);
  });

  test('a wait that came in between is read again and goes along; one that never holds still is refused', async () => {
    const w = joinWorld([task('F8'), task('F2'), task('F3')]);
    w.between.hit = () => void w.store.cards.set('F3' as TaskId, { ...w.get('F3'), ...waits('F8') });
    await w.join('F8', 'F2');
    expect(w.get('F3').dependsOn.map(each => each.task.id)).toEqual(['F2']);

    let tries = 0;
    const busy = joinWorld([
      task('F8'),
      task('F2'),
      ...Array.from({ length: 6 }, (_, at) => task(`F${String(at + 20)}`)),
    ]);
    const come = (): void => {
      const id = `F${String(tries + 20)}` as TaskId;
      busy.store.cards.set(id, { ...busy.get(id), ...waits('F8') });
      tries += 1;
      busy.between.hit = come;
    };
    busy.between.hit = come;
    expect(await refusal(busy.join('F8', 'F2'))).toBe('version-conflict: another task came to it in the same moment');
    expect([tries, busy.get('F8').dropped]).toEqual([5, null]);
  });
});

describe('nobody is stopped', () => {
  test('the one that holds the old task hears one line, and everybody who stood on it stands on the other task', async () => {
    const w = joinWorld([task('F8', { assignee: 'child' }), task('F2', { assignee: 'worker' })]);
    for (const ferret of ['child', 'grandchild']) await w.focus.setFocus(ferret, { id: 'F8' as TaskId });
    await w.join('F8', 'F2');
    const text = '&F8 was joined into &F2: go on there. worker has it. Read it first: fy task show F2';
    // A ferret that only looked at it is not told: there is no line for everybody who once had it in focus.
    expect(w.told).toEqual([{ ferret: 'child', text, key: `joined.F8.${NOW}` }]);
    const stand = async () => [await w.focus.focusOf('child'), await w.focus.focusOf('grandchild')];
    expect(await stand()).toEqual([{ id: 'F2' }, { id: 'F2' }]);
    expect([await w.merges.cameAlong('F2', 'child'), await w.merges.cameAlong('F2', 'worker')]).toEqual([true, false]);

    expect([await w.merges.standsJoined('F8'), await w.merges.standsJoined('F2')]).toEqual([true, false]);
    await w.undo('F8');
    expect(await w.merges.standsJoined('F8')).toBe(false);
    expect(w.told.slice(1).map(each => [each.ferret, each.text])).toEqual([
      [
        'child',
        '&F8 stands by itself again, the join into &F2 was taken back. Go on with it where it was: fy task show F8',
      ],
    ]);
    expect([await stand(), w.asked]).toEqual([[{ id: 'F8' }, { id: 'F8' }], ['F8']]);
  });

  describe('with the rule that names who hears for the holder', () => {
    const SAID = '&F8 was joined into &F2: go on there. worker has it. Read it first: fy task show F2';
    /** The owner joins them, so every ferret of the rule is told: child holds the old task and lead is its interactive lead. */
    const world = (hears: (ferret: string) => Promise<string | undefined>) =>
      joinWorld([task('F8', { assignee: 'child' }), task('F2', { assignee: 'worker' })], { hears });
    const countOf = (told: readonly { readonly ferret: string }[], ferret: string): number =>
      told.filter(each => each.ferret === ferret).length;

    test('should tell the holder and the one ferret that hears for it, once each, and nobody else', async () => {
      const w = world(async ferret => (ferret === 'child' ? 'lead' : ferret));
      for (const ferret of ['child', 'stranger', 'grandchild']) await w.focus.setFocus(ferret, { id: 'F8' as TaskId });
      await w.join('F8', 'F2', OWNER);
      expect(w.told).toEqual([
        { ferret: 'child', text: SAID, key: `joined.F8.${NOW}` },
        { ferret: 'lead', text: SAID, key: `joined.F8.${NOW}` },
      ]);
      expect([countOf(w.told, 'stranger'), countOf(w.told, 'grandchild')]).toEqual([0, 0]);
      // Taken back: the same two hear it, once each again.
      await w.undo('F8', OWNER);
      expect(w.told.slice(2).map(each => each.ferret)).toEqual(['child', 'lead']);
      expect(w.told.slice(2).every(each => each.text.startsWith('&F8 stands by itself again'))).toBe(true);
    });

    test('should tell one ferret once when the holder hears for itself', async () => {
      const w = world(async ferret => ferret);
      await w.join('F8', 'F2', OWNER);
      expect(w.told.map(each => each.ferret)).toEqual(['child']);
    });

    test('should tell only the holder when nobody hears for it', async () => {
      const w = world(async () => undefined);
      await w.join('F8', 'F2', OWNER);
      expect(w.told.map(each => each.ferret)).toEqual(['child']);
    });

    test('should not tell a hearer that joined them itself', async () => {
      const w = world(async ferret => (ferret === 'child' ? 'lead' : ferret));
      await w.join('F8', 'F2', LEAD);
      expect(w.told.map(each => each.ferret)).toEqual(['child']);
    });

    test('should be tried again at the next look when it could not be known who hears it', async () => {
      let known = false;
      const w = world(async ferret => {
        if (!known) throw new Error('not all ferrets could be read yet');
        return ferret === 'child' ? 'lead' : ferret;
      });
      await w.join('F8', 'F2', OWNER);
      expect(w.told).toEqual([]);
      known = true;
      await w.merges.look();
      expect(w.told.map(each => each.ferret)).toEqual(['child', 'lead']);
    });
  });

  test('a lead that joins two of its own stands on the old one again after the undo, and a start moves nobody', async () => {
    const w = joinWorld([task('F8'), task('F2'), task('F9')]);
    const at = async () => [await w.focus.focusOf('lead'), await w.focus.anchorOf('lead')].map(each => each?.id);
    await w.focus.setFocus('lead', { id: 'F8' as TaskId }, undefined, { anchor: true });
    await w.join('F8', 'F2');
    expect(await at()).toEqual(['F2', 'F2']);
    await w.undo('F8');
    expect(await at()).toEqual(['F8', 'F8']);
    // It goes to the other one by itself: the next start leaves it there.
    await w.focus.setFocus('lead', { id: 'F2' as TaskId });
    await w.merges.look();
    expect(await at()).toEqual(['F2', 'F8']);
  });

  test('a start says once more what a stop kept back; what failed is in the log and never undoes the join', async () => {
    const w = joinWorld(
      [task('F8', { assignee: 'child' }), task('F2', { assignee: 'child' }), task('F9', { assignee: 'child' })],
      {
        askAgain: async () => 'It waits for a yes.',
      },
    );
    await w.join(['F8', 'F9'], 'F2');
    await w.undo('F9');
    w.told.length = 0;
    await w.merges.look();
    expect(w.told.map(each => each.text)).toEqual([
      '&F8 was joined into &F2: go on there. Read it first: fy task show F2',
      '&F9 stands by itself again, the join into &F2 was taken back. It waits for a yes.',
    ]);
    // Brought back in another way since: nothing is said of the join any more.
    w.store.cards.set('F8' as TaskId, { ...w.get('F8'), dropped: null });
    w.told.length = 0;
    await w.merges.look();
    expect(w.told).toHaveLength(1);

    const deaf = joinWorld([task('F8', { assignee: 'child' }), task('F2')], {
      tell: async () => await Promise.reject(new Error('no words')),
    });
    await deaf.join('F8', 'F2');
    expect([deaf.warnings, deaf.get('F8').work.stage]).toEqual([
      ['what follows a join of &F8 is not all done: Error: no words'],
      'dropped',
    ]);
  });

  test('a task that is gone since is told of nobody', async () => {
    const w = joinWorld([task('F8', { assignee: 'child' }), task('F2')]);
    await w.join('F8', 'F2');
    w.told.length = 0;
    const get = w.store.get.bind(w.store);
    Object.assign(w.store, { get: async (id: TaskId) => (id === 'F2' ? undefined : await get(id)) });
    await w.merges.look();
    expect(w.told).toEqual([]);
    expect((await w.merges.told({ card: w.get('F8') as never })).card.joinedInto?.title).toBe('');
  });
});

describe('a word the owner has not given', () => {
  test('stands for the other task and all under it, by every way, until the join is taken back', async () => {
    const w = joinWorld([task('F8'), task('F2'), task('F3', parents('F2')), task('F5'), task('F6')], {
      asks: async old => old.id === 'F8',
    });
    const asks = async () =>
      await Promise.all(['F2', 'F3', 'F5', 'F6'].map(async id => await w.merges.asksAlong(w.get(id))));
    expect(await asks()).toEqual([false, false, false, false]);
    await w.join('F8', 'F2');
    expect(await asks()).toEqual([true, true, false, false]);
    await w.join('F2', 'F5');
    expect(await asks()).toEqual([true, true, true, false]);
    await w.undo('F2');
    await w.undo('F8');
    expect(await asks()).toEqual([false, false, false, false]);

    // Three into one, and the middle one taken back: the word of the others holds until the one that brought it goes.
    const three = joinWorld([task('F8'), task('F9'), task('F10'), task('F2')], { asks: async old => old.id === 'F8' });
    await three.join(['F8', 'F9', 'F10'], 'F2');
    await three.undo('F9');
    expect(await three.merges.asksAlong(three.get('F2'))).toBe(true);
    await three.undo('F8');
    expect(await three.merges.asksAlong(three.get('F2'))).toBe(false);
  });
});

describe('taking a join back', () => {
  test('both are as they were, to the letter, but for the story', async () => {
    const before = [
      task('F8', {
        work: { kind: 'make', stage: 'parked', resumeTo: 'work', spec: APPROVED_SPEC },
        assignee: 'child',
        files: ['beds/'],
        ...links({ prs: [pr(1)], branch: 'beds' }),
        ...waits('F1'),
      }),
      task('F2', { ...links({ prs: [pr(2)] }), ...waits('F1') }),
      task('F3', parents('F8')),
      task('F4', waits('F8', 'F1')),
      task('F1'),
    ];
    const w = joinWorld(before);
    await w.join('F8', 'F2');
    const { left } = await w.undo('F8', LEAD, { why: 'two things after all' });
    expect(left).toEqual([]);
    for (const each of before) expect(still(w.get(each.id))).toEqual(still(each));
    expect(w.get('F2').history.at(-1)).toMatchObject({
      text: '&F8 stands by itself again, the join was taken back: two things after all. What came after it stays here',
    });
  });

  test('what was changed since is the newer word and stays, and each is told', async () => {
    const w = joinWorld([
      task('F8', links({ prs: [pr(1), pr(2), pr(3)] })),
      task('F2'),
      ...['F3', 'F4', 'F5'].map(id => task(id, parents('F8'))),
      ...['F11', 'F12', 'F13', 'F14', 'F15'].map(id => task(id, waits('F8'))),
      task('F1'),
    ]);
    await w.join('F8', 'F2');
    const put = (id: string, over: Partial<Task>) => w.store.cards.set(id as TaskId, { ...w.get(id), ...over });
    put('F3', parents('F1'));
    put('F11', waits('F1'));
    put('F12', { dropped: { reason: 'no', at: NOW } });
    put('F13', waits('F8'));
    put('F14', { dependsOn: [{ task: { id: 'F2' as TaskId }, until: 'done-after', freedAt: NOW }] });
    // It holds the old task now, and the old one waits on it: neither goes back.
    put('F8', { ...parents('F5'), ...waits('F15') });
    put('F2', {
      ...links({ prs: [pr(1, { state: 'merged' }), pr(2), pr(2, { specVersion: 2 }), pr(9)], commits: ['new'] }),
    });
    const { left } = await w.undo('F8');

    expect(left).toEqual([
      '&F3 was put elsewhere since: it stays there.',
      '&F5 holds &F8 now, so it cannot go under it again: it stays where it is.',
      'The wait of &F11 was changed since: it stays as it is.',
      'The wait of &F14 was changed since: it stays as it is.',
      expect.stringContaining('&F15 does not wait on &F8 again, that would close a circle now: '),
      `Pull request ${pr(1).url} merged since: it stands on both tasks.`,
      `Pull request ${pr(2).url} was linked to &F2 again since: it stays there too.`,
    ]);
    expect(w.get('F4').parent).toEqual({ id: 'F8' });
    expect(w.get('F15').dependsOn.map(each => each.task.id)).toEqual(['F2']);
    expect(w.get('F2').links.prs.map(each => each.number)).toEqual([1, 2, 2, 9]);
    expect(w.get('F2').links.commits).toEqual(['new']);
    // What GitHub said meanwhile stands on the old task as well.
    expect(w.get('F8').links.prs.map(each => each.state)).toEqual(['merged', 'open', 'open']);
  });

  test('a part at the top that was put on another topic since stays there', async () => {
    const topic = { ferret: 'lead', id: 'A7' } as const;
    const w = joinWorld([
      task('F8', { work: { kind: 'make', stage: 'spec', topic } }),
      task('F6', parents('F8')),
      task('F2', parents('F6')),
    ]);
    await w.join('F8', 'F2');
    w.store.cards.set('F6' as TaskId, {
      ...w.get('F6'),
      work: { ...w.get('F6').work, topic: { ferret: 'lead', id: 'A9' } },
    });
    expect((await w.undo('F8')).left).toEqual([
      '&F6 was put on another topic since: it stays at the top, and does not go under &F8 again.',
    ]);
  });

  test('a wait that was over and gave its place to the moved one has it again', async () => {
    const over = { task: { id: 'F2' as TaskId }, until: 'done-after', freedAt: NOW } as const;
    const w = joinWorld([task('F8'), task('F2'), task('F3', waits(over, 'F8'))]);
    await w.join('F8', 'F2');
    expect(w.get('F3').dependsOn).toEqual([{ task: { id: 'F2' }, until: 'done-after' }]);
    await w.undo('F8');
    expect(w.get('F3').dependsOn).toEqual([{ task: { id: 'F8' as TaskId }, until: 'done-after' }, over]);
  });

  test('goes backwards along the way, for 30 days, and only where there is a join', async () => {
    const w = joinWorld([task('F8'), task('F2'), task('F5')]);
    await w.join('F8', 'F2');
    await w.join('F2', 'F5');
    expect(await refusal(w.undo('F8'))).toBe(
      'invalid: &F2 was joined into &F5 since: undo &F2 into &F5 first (fy task merge --undo F2)',
    );
    await w.undo('F2');
    w.at('2026-11-29T10:00:00.000Z');
    expect(await refusal(w.undo('F8'))).toContain('more than 30 days ago');
    w.at('2026-11-29T09:59:59.000Z');
    expect((await w.undo('F8')).into).toBe('F2');
    expect(await refusal(w.undo('F8'))).toBe(
      'invalid: &F8 is not joined into another task: there is nothing to take back',
    );
  });
});

describe('several tasks at once, or one after the other', () => {
  test.each([
    ['together', [['F8', 'F9', 'F7']]],
    ['together, the other way round', [['F7', 'F9', 'F8']]],
    ['one by one', [['F9'], ['F7'], ['F8']]],
  ])(
    '%s: a part and a waiting one that went too stand under it and wait on it again, whichever is taken back first',
    async (_name, calls) => {
      const before = [task('F8'), task('F9', parents('F8')), task('F7', waits('F8')), task('F2')];
      for (const order of [
        ['F8', 'F9', 'F7'],
        ['F7', 'F9', 'F8'],
      ]) {
        const w = joinWorld(before);
        for (const from of calls) await w.join(from, 'F2');
        for (const id of order) await w.undo(id);
        for (const each of before) expect([order, still(w.get(each.id))]).toEqual([order, still(each)]);
      }
    },
  );
});

describe('an act on a number that was joined', () => {
  const rig = async () => {
    const w = joinWorld([task('F8'), task('F2'), task('F5')]);
    await w.join('F8', 'F2');
    await w.join('F2', 'F5');
    const seen: string[] = [];
    const board = {
      act: async (id: TaskId) => {
        seen.push(`act ${id}`);
        return { card: w.get(id) as never };
      },
      card: async (id: TaskId) => {
        seen.push(`read ${id}`);
        return { card: w.get(id) as never };
      },
    };
    return {
      w,
      seen,
      on: async (id: string, request: object, caller = LEAD) =>
        await w.merges.acts(id as TaskId, request as never, caller, undefined, board),
    };
  };
  test('what adds to a task goes to the end of the way; anything else names it; the daemon and a task by itself are left alone', async () => {
    const { seen, on } = await rig();
    for (const action of ['note', 'link', 'clarify', 'focus']) await on('F8', { action });
    expect(seen).toEqual(['act F5', 'act F5', 'act F5', 'act F5']);
    expect(await refusal(on('F8', { action: 'assign' }))).toBe(
      'invalid: &F8 was joined into &F5: do this on &F5, or take the join back first (fy task merge --undo F8)',
    );
    expect(await refusal((await rig()).w.merges.requireItself('F8'))).toContain('do this on &F5');
    await (await rig()).w.merges.requireItself('F5');
    expect(await refusal((await rig()).w.merges.requireNamed([undefined, 'F5', 'F2']))).toBe(
      'invalid: &F2 was joined into &F5: name &F5 instead',
    );
    expect(await on('F8', { action: 'note' }, { kind: 'daemon' } as never)).toBeUndefined();
    expect(await on('F5', { action: 'assign' })).toBeUndefined();
  });

  test('"bring back" of one that was dropped before the join brings it back from that too, in one press', async () => {
    const w = joinWorld([dropped('F8', 'lead'), task('F2')]);
    await w.join('F8', 'F2', OWNER);
    const seen: string[] = [];
    const said = (what: string) => async (id: TaskId) => {
      seen.push(`${what} ${id}`);
      return { card: w.get(id) as never };
    };
    const board = { act: said('act'), card: said('read') };
    await w.merges.acts('F8', { action: 'bring-back' }, OWNER, 'press-1', board);
    expect([seen, await w.merges.endOf('F8')]).toEqual([['act F8'], undefined]);
  });

  test('"bring back" takes the join back; after 30 days it is a plain one', async () => {
    const { w, seen, on } = await rig();
    expect((await on('F2', { action: 'bring-back', reason: 'two things' }, OWNER as never))?.card.id).toBe('F2');
    expect([seen, await w.merges.endOf('F2'), w.get('F2').dropped]).toEqual([['read F2'], undefined, null]);
    w.at('2026-12-30T10:00:00.000Z');
    expect(await on('F8', { action: 'bring-back' }, OWNER as never)).toBeUndefined();
    w.at(NOW);
    expect((await on('F8', { action: 'bring-back' }, OWNER as never))?.card.id).toBe('F8');
  });
});
