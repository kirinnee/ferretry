import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { workSpecOf } from '../../../contract/index.ts';
import { answer, askedNumbers, prNode, prUrl } from '../../unit/github/support.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { TOPIC } from '../../support/work.ts';
import { child, top } from '../../support/work-dispatch-world.ts';
import { okay, plan, refused, world, type World } from './flow-world.ts';
import { boot } from './harness.ts';

setDefaultTimeout(60_000);

/**
 * ONLY A LEAD MOVES A TASK (docs/board.md), over the real Board half: its store, its routes, its hooks and its GitHub watch. `f1` leads, `h1` is its helper.
 */
const PR = 41;
const approved = { via: 'owner', at: '2026-11-06T09:00:00.000Z', by: 'owner' } as const;
const planOf = (markdown: string) => workSpecOf({ version: 1, markdown, approved });
const PLAN = workSpecOf({ version: 1, markdown: '# Spec\n\nThe water comes at six.\n' });
const YES = planOf('# Spec\n\nThe water comes at six.\n');

/** What stands beside the next message of a ferret, and why its commit waits: every word the Board has at that moment. */
const rules = (w: Pick<World, 'contribution'>) =>
  w.contribution('ferret.work-rule') as readonly {
    readonly item: {
      note(ferret: string): Promise<string | undefined>;
      handOver(ferret: string): Promise<string | undefined>;
    };
  }[];
const news = async (w: Pick<World, 'contribution'>, ferret = 'f1'): Promise<string> =>
  (await Promise.all(rules(w).map(async rule => await rule.item.note(ferret))))
    .filter(line => line?.startsWith('Since your last turn') === true)
    .join('\n');
const story = async (w: World, id: string): Promise<string> => JSON.stringify((await w.get(id))?.history ?? []);

/** A planned task at work in the hands of `f1`. */
const planned = async (w: World, work: object = {}, rest: object = {}): Promise<string> => {
  const id = await w.wish('Garden water', 'The garden gets water at six.');
  await w.change(id, { stage: 'work', triage: triage({ size: 'medium' }), spec: YES, ...work }, rest);
  return id;
};
const focus = async (w: World, id: string, who = 'f1'): Promise<void> =>
  okay(await w.send(`ferret:${who}`, `/${id}`, { action: 'focus' }));
const link = async (w: World, id: string, who = 'f1'): Promise<void> =>
  okay(await w.send(`ferret:${who}`, `/${id}`, { action: 'link', pr: prUrl(PR) }));

/** A world whose GitHub answers `pr.state` for the one pull request; `looks` lets the watch look until `seen`. */
const withGitHub = async () => {
  const pr = { state: 'OPEN' as 'OPEN' | 'CLOSED' | 'MERGED' };
  const w = await world(undefined, (program, args) =>
    program === 'gh'
      ? {
          stdout: answer({
            prs: Object.fromEntries(
              askedNumbers(args).map(number => [
                number,
                prNode(number, { state: pr.state, base: 'main', rollup: 'SUCCESS' }),
              ]),
            ),
            branches: [],
            releases: [],
          }),
          ...{ stderr: '', exitCode: 0, signal: null },
        }
      : { stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null },
  );
  const watching = w.host.runJob('board-github-watch').catch(() => undefined);
  return {
    w,
    pr,
    /** The watch goes on until the task says `seen` of itself, at most two hours of the test's clock. */
    looks: async (id: string, seen: (story: string) => boolean, most = 240): Promise<void> => {
      for (let turn = 0; turn < most && !seen(JSON.stringify(await w.get(id))); turn += 1) {
        await w.host.clock.advance(30_000);
        await w.host.settle();
      }
    },
    stop: async (): Promise<void> => {
      await w.host.stop();
      await watching;
    },
  };
};

describe('a lead says done', () => {
  test('its planned task is done with it, and what it lacked stands in the story', async () => {
    const w = await world();
    const id = await planned(w, { stage: 'spec', spec: undefined });
    await focus(w, id);
    await w.done('f1', 'the water comes at six');
    expect((await w.flow(id)).stage).toBe('done');
    expect(await story(w, id)).toContain('moved without a plan with a yes');
    await w.host.stop();
  });

  /** A task whose plan the owner is asked about, through its real question. */
  const askedAbout = async (w: World): Promise<string> => {
    const id = await w.wish('Pond Watch', 'Watch the pond.', { assignee: 'f1' });
    okay(await w.triages(id, { size: 'large', risk: { level: 'high', tags: ['data'] } as never }));
    okay(
      await w.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
        body: { markdown: plan((await w.flow(id)).triage as never) },
        headers: { 'x-test-caller': 'ferret:f1' },
      }),
    );
    await focus(w, id);
    return id;
  };
  const question = (w: World, id: string) => w.openAsks().find(ask => ask.raiseKey?.startsWith(`board.spec:${id}:`));
  /** The owner's answer, and the word of it that Asks gives. */
  const answered = async (w: World, id: string, choice: string, words?: string): Promise<void> => {
    const ask = question(w, id)?.id ?? '';
    await w.ownerAnswer(ask, choice, words);
    const { answerId } = w.asks.answers.findLast(each => each.ask === ask) ?? {};
    w.host.emit(AskAnsweredV2, { ask: ask as never, answerId: answerId as never, raiser: 'board' });
    await w.host.settle();
  };

  test('a plan that waits for the owner stays open: a done is no answer to it, and the lead reads what to do', async () => {
    const w = await world();
    const id = await askedAbout(w);
    expect(question(w, id)).toBeDefined();
    await w.done('f1', 'the plan is written');
    expect(await w.flow(id)).toMatchObject({ stage: 'spec', spec: { version: 1 } });
    expect(await story(w, id)).toContain('its done moved nothing: a question about it waits for the owner');
    expect(question(w, id)).toBeDefined();
    expect(await news(w)).toContain('(next: fy signal done again once it is answered)');
    await w.host.stop();
  });

  test('a plan the owner wants changed asks nothing any more: a done ends its task, without a yes', async () => {
    const w = await world();
    const id = await askedAbout(w);
    await answered(w, id, 'change', 'make it smaller');
    expect((await w.flow(id)).stage).toBe('spec');
    await w.done('f1', 'not worth it');
    expect((await w.flow(id)).stage).toBe('done');
    expect((await w.flow(id)).spec?.approved).toBeUndefined();
    expect(await story(w, id)).toContain('moved without a yes to its plan');
    await w.host.stop();
  });

  test('a plan the owner answered "not now" is put aside by its lead, stays there, and the lead reads the command that ends it', async () => {
    const w = await world();
    const id = await askedAbout(w);
    await answered(w, id, 'not-now');
    expect((await w.flow(id)).stage).toBe('spec');
    okay(await w.stage(id, 'parked'));
    await w.done('f1', 'the plan is written');
    expect((await w.flow(id)).stage).toBe('parked');
    expect(await story(w, id)).toContain('its done moved nothing: it is parked');
    expect(await news(w)).toBe(
      `Since your last turn: &${id} is still open after your done: it is parked (next: fy task stage ${id} done).`,
    );
    okay(await w.stage(id, 'done'));
    expect((await w.flow(id)).stage).toBe('done');
    await w.host.stop();
  });

  test('an open pull request keeps it open, and the merge ends it then', async () => {
    const { w, pr, looks, stop } = await withGitHub();
    const id = await planned(w);
    await focus(w, id);
    await link(w, id);
    await looks(id, seen => seen.includes('"state":"open"'));
    await w.done('f1', 'the water comes at six');
    expect(await w.flow(id)).toMatchObject({ stage: 'work', doneSignalledAt: expect.any(String) });
    pr.state = 'MERGED';
    await looks(id, seen => seen.includes('"stage":"done"'));
    expect((await w.flow(id)).stage).toBe('done');
    expect(await news(w)).toBe('');
    await stop();
  });

  test('an open pull request that is closed without a merge ends no planned task', async () => {
    const { w, pr, looks, stop } = await withGitHub();
    const id = await planned(w);
    await focus(w, id);
    await link(w, id);
    await looks(id, seen => seen.includes('"state":"open"'));
    await w.done('f1', 'the water comes at six');
    pr.state = 'CLOSED';
    await looks(id, seen => seen.includes('"state":"closed"'));
    expect(await w.flow(id)).toMatchObject({ stage: 'work' });
    expect((await w.flow(id)).doneSignalledAt).toBeUndefined();
    await w.done('f1', 'it is not needed');
    expect((await w.flow(id)).stage).toBe('done');
    await stop();
  });

  test('an open wait keeps it open, and its end ends it', async () => {
    const w = await world();
    const first = await planned(w);
    const id = await planned(w);
    okay(await w.send('ferret:f1', `/${id}`, { action: 'depend', task: { id: first }, until: 'done-after' }));
    await focus(w, id);
    await w.done('f1', 'the water comes at six');
    expect((await w.flow(id)).stage).toBe('work');
    okay(await w.stage(first, 'done'));
    await w.host.settle();
    expect((await w.flow(id)).stage).toBe('done');
    await w.host.stop();
  });
});

describe('a helper moves nothing', () => {
  test('its stage move is refused with "tell your lead"; its note, its link and its claim go through', async () => {
    const w = await world();
    const id = await planned(w, {}, { assignee: 'h1' });
    for (const to of ['built', 'spec', 'work'])
      expect(refused(await w.stage(id, to, 'ferret:h1'))).toMatch(/tell your lead: fy send \S+ /u);
    okay(await w.send('ferret:h1', `/${id}`, { action: 'note', text: 'the pipe is laid' }));
    await link(w, id, 'h1');
    const held = await planned(w);
    okay(await w.send('ferret:h1', `/${held}`, { action: 'claim' }));
    expect((await w.get(held))?.assignee).toBe('h1');
    expect((await w.flow(id)).stage).toBe('work');
    okay(await w.stage(id, 'built'));
    await w.host.stop();
  });

  test('its done moves nothing and is one line for its lead, beside the next message, once', async () => {
    const w = await world();
    const id = await planned(w, { triage: triage({ size: 'tiny', quick: true } as never) }, { assignee: 'h1' });
    await focus(w, id, 'h1');
    await w.done('h1', 'the pipe is laid');
    expect((await w.flow(id)).stage).toBe('work');
    expect(await story(w, id)).toContain('the pipe is laid');
    expect(await w.heard('f1')).toBe('');
    expect(await news(w, 'h1')).toBe('');
    expect(await news(w)).toMatch(
      new RegExp(`^Since your last turn: \\S+ says &${id} is done \\(next: fy task stage ${id} done\\)\\.$`, 'u'),
    );
    expect(await news(w)).toBe('');
    await w.host.stop();
  });
});

describe('a line no message came for', () => {
  test('goes to its lead by itself after ten minutes, once for a task, and starts nobody', async () => {
    const w = await world();
    const id = await planned(w, { triage: triage({ size: 'tiny', quick: true } as never) }, { assignee: 'h1' });
    await focus(w, id, 'h1');
    await w.done('h1', 'the pipe is laid');
    const looks = async (minutes: number): Promise<void> => {
      await w.host.clock.advance(minutes * 60_000);
      await w.jobs.get('board-sweep')?.run(new AbortController().signal);
      await w.host.settle();
    };
    await looks(1);
    await looks(9);
    expect(await w.heard('f1')).toBe('');
    await looks(1);
    expect(await w.heard('f1')).toMatch(new RegExp(`^Since your last turn: \\S+ says &${id} is done`, 'u'));
    expect(await story(w, id)).toContain('no message went to its lead for ten minutes');
    expect(await news(w)).toBe('');
    await w.done('h1', 'the pipe is laid again');
    await looks(1);
    await looks(30);
    expect((await w.heard('f1')).split('Since your last turn')).toHaveLength(2);
    expect((await w.flow(id)).stage).toBe('work');
    await w.host.stop();
  });
});

describe('no event moves a task', () => {
  test('a merge moves nothing and is no quiet line; what others said stands in one', async () => {
    const { w, pr, looks, stop } = await withGitHub();
    const id = await planned(w, { spec: planOf('# Spec\n\n## Built check\n\nmerged green\n') });
    const [one, two] = [await planned(w, {}, { assignee: 'h1' }), await planned(w, {}, { assignee: 'h1' })];
    await link(w, id);
    pr.state = 'MERGED';
    await looks(id, seen => seen.includes('#41 merged'));
    expect((await w.flow(id)).stage).toBe('work');
    expect(await story(w, id)).toContain('PR #41 merged: its lead says where the task stands now');
    // The task knows it however long its story gets, and a move by hand ends it.
    for (let at = 0; at < 30; at += 1)
      okay(await w.send('ferret:f1', `/${id}`, { action: 'note', text: `step ${String(at)}` }));
    const [open] = await w.store.many([id as never]);
    expect(open?.facts?.merge?.at).toBeDefined();
    okay(await w.stage(id, 'built', 'ferret:f1'));
    expect((await w.store.many([id as never]))[0]?.facts?.merge).toBeUndefined();
    for (const each of [one, two]) {
      await focus(w, each, 'h1');
      await w.done('h1', 'the pipe is laid');
    }
    const said = await news(w);
    expect(said).not.toContain('merged');
    expect(said).toContain(`says &${one} is done`);
    expect(said).toContain(`says &${two} is done`);
    expect(said.split('\n')).toHaveLength(1);
    await stop();
  });

  test('where its lead said it before, the merge moves the task as that lead’s own move; a helper says no such word', async () => {
    const { w, pr, looks, stop } = await withGitHub();
    const id = await planned(w, {}, { assignee: 'h1' });
    await link(w, id);
    const says = async (who: string, body: object) =>
      await w.host.request('POST', `/v1/board/tasks/${id}/on-merge`, {
        body,
        headers: { 'x-test-caller': `ferret:${who}` },
      });
    expect((await says('h1', { to: 'built' })).status).toBe(403);
    expect((await says('f1', { to: 'built', from: 'work', pr: prUrl(PR) })).status).toBe(200);
    expect((await w.get(id))?.links).toMatchObject({ onMerge: { from: 'work', to: 'built', by: 'f1' } });
    pr.state = 'MERGED';
    await looks(id, seen => seen.includes('"stage":"built"') && !seen.includes('"onMerge"'));
    expect((await w.flow(id)).stage).toBe('built');
    const moved = (await w.get(id))?.history.findLast(each => each.type === 'staged');
    expect(moved).toMatchObject({ from: 'work', to: 'built', actor: { kind: 'ferret', ferret: 'f1' } });
    await stop();
  });

  test('a ferret follows a pull request for itself, sees what it follows, and follows it no more', async () => {
    const { w, looks, stop } = await withGitHub();
    const ask = async (method: 'GET' | 'POST', path: string, body?: object, who = 'f1') =>
      await w.host.request(method, `/v1/board/follows${path}`, {
        ...(body === undefined ? {} : { body }),
        headers: { 'x-test-caller': `ferret:${who}` },
      });
    expect((await ask('POST', '', { url: prUrl(77), on: ['merged', 'comment'] })).status).toBe(200);
    expect(JSON.stringify((await ask('GET', '')).body)).toContain(prUrl(77));
    expect(JSON.stringify((await ask('GET', '', undefined, 'h1')).body)).not.toContain(prUrl(77));
    // It is there after looks at GitHub too: the ferret is still here.
    await looks('F0', () => false, 6);
    expect(JSON.stringify((await ask('GET', '')).body)).toContain(prUrl(77));
    expect((await ask('POST', '/end', { url: prUrl(77) })).status).toBe(200);
    expect((await ask('POST', '/end', { url: prUrl(77) })).status).toBe(404);
    await stop();
  });

  test('where the lead has ended for good, its own lead reads the line', async () => {
    const w = await world();
    w.ferrets.add({ id: ferretId('b1'), parent: ferretId('h1') });
    const id = await planned(w, {}, { owner: 'h1', assignee: 'b1' });
    await focus(w, id, 'b1');
    await w.done('b1', 'the pipe is laid');
    w.ferrets.add({
      id: ferretId('h1'),
      parent: ferretId('f1'),
      state: 'stopped',
      cause: { kind: 'completed' },
    } as never);
    expect(await news(w)).toContain(`says &${id} is done`);
    await w.host.stop();
  });

  test('a lead that said done and is written to again reads what happened since', async () => {
    const w = await world();
    const id = await planned(w, {}, { assignee: 'h1' });
    await focus(w, id, 'h1');
    w.ferrets.add({ id: ferretId('f1'), state: 'stopped', cause: { kind: 'completed' } } as never);
    await w.done('h1', 'the pipe is laid');
    w.ferrets.add({ id: ferretId('f1') });
    expect(await news(w)).toContain(`says &${id} is done`);
    await w.host.stop();
  });

  test('a line whose task moved meanwhile is no news', async () => {
    const w = await world();
    const id = await planned(w, {}, { assignee: 'h1' });
    await focus(w, id, 'h1');
    await w.done('h1', 'the pipe is laid');
    okay(await w.stage(id, 'built'));
    expect(await news(w)).toBe('');
    await w.host.stop();
  });

  test('a built task with nothing left to prove stays built on the Board’s clock, and its lead reads it', async () => {
    const { w, pr, looks, stop } = await withGitHub();
    pr.state = 'MERGED';
    const id = await planned(w);
    await link(w, id);
    await looks(id, seen => seen.includes('#41 merged'));
    okay(await w.stage(id, 'built'));
    await news(w);
    await w.jobs.get('board-sweep')?.run(new AbortController().signal);
    await w.host.settle();
    expect((await w.flow(id)).stage).toBe('built');
    expect(await news(w)).toContain(`(next: fy task stage ${id} done)`);
    await stop();
  });
});

describe('a start', () => {
  test('a helper under a wish nobody triaged goes through, and the lead reads what is left to do', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The garden gets water at six.');
    await focus(w, id);
    expect(await w.admits({ by: 'ferret', parent: 'f1' })).toMatchObject({ allow: true });
    await w.started('n1', { by: 'ferret', parent: 'f1', brief: 'Lay the pipe.' });
    expect(await news(w)).toContain(`fy task triage ${id}`);
    await w.host.stop();
  });

  test('a helper handed the wish itself gets it, untriaged as it is: its lead reads the command, and the helper is told to triage nothing', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The garden gets water at six.');
    expect(await w.admits({ by: 'ferret', parent: 'f1', card: id })).toEqual({ allow: true });
    await w.started('n1', { by: 'ferret', parent: 'f1', card: id, brief: 'Lay the pipe.' });
    expect(w.ferrets.stops).toEqual([]);
    expect(await w.get(id)).toMatchObject({ owner: 'f1', assignee: 'n1', work: { stage: 'triage' } });
    expect(await w.heard('n1')).toBe('');
    expect(await news(w)).toMatch(
      new RegExp(
        `^Since your last turn: \\S+ started on &${id}\\. &${id} is not triaged yet, .*fy task triage ${id} `,
        'u',
      ),
    );
    expect(await news(w)).toBe('');
    okay(await w.triages(id, { size: 'tiny' }));
    expect(await w.get(id)).toMatchObject({ assignee: 'n1', work: { stage: 'work' } });
    await w.host.stop();
  });

  test('one on a part that waits for another task goes through too, and the lead reads what comes after the wait', async () => {
    const w = await world();
    const top = await planned(w);
    const first = await planned(w);
    const id = await w.own('Lay the pipe', 'Lay the pipe', { parent: { id: top } });
    okay(await w.send('ferret:f1', `/${id}`, { action: 'depend', task: { id: first }, until: 'done-after' }));
    expect(await w.admits({ by: 'ferret', parent: 'f1', card: id })).toEqual({ allow: true });
    await w.started('n1', { by: 'ferret', parent: 'f1', card: id, brief: 'Lay the pipe.' });
    expect(w.ferrets.stops).toEqual([]);
    expect(await w.get(id)).toMatchObject({ assignee: 'n1', work: { stage: 'triage' } });
    expect(await news(w)).toContain(`started on &${id}, which stays in Triage while it waits for another task`);
    await w.host.stop();
  });

  test('a lead takes its own wish back before anybody triaged it', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The garden gets water at six.', { assignee: 'h1' });
    okay(await w.send('ferret:f1', `/${id}`, { action: 'claim' }));
    expect(await w.get(id)).toMatchObject({ assignee: 'f1', work: { stage: 'triage' } });
    await w.host.stop();
  });
});

test('the owner’s "no plan" is a mark on the task: it stands however long the story gets', async () => {
  const w = await world();
  const id = await planned(w, { stage: 'triage', spec: undefined });
  await w.talk.send(ferretId('f1'), { kind: 'owner' }, { message: 'Just do it, no plan.' });
  await w.host.clock.advance(1_000);
  okay(await w.stage(id, 'work', 'ferret:f1', { reason: 'the owner said: "just do it, no plan"' }));
  const since = (await w.get(id))?.facts as { leaveAt?: string } | undefined;
  expect(since?.leaveAt).toEqual(expect.any(String));
  for (let at = 0; at < 8; at += 1)
    okay(await w.send('ferret:f1', `/${id}`, { action: 'note', text: `step ${String(at)}` }));
  expect((await w.get(id))?.facts).toMatchObject({ leaveAt: since?.leaveAt as string });
  okay(await w.stage(id, 'triage'));
  expect((await w.get(id))?.facts).not.toHaveProperty('leaveAt');
  await w.host.stop();
});

test('a ferret whose lead cannot be read is no lead', async () => {
  const w = await world();
  const id = await planned(w, {}, { owner: 'f2', assignee: 'h1' });
  await focus(w, id, 'h1');
  const { get } = w.ferrets;
  w.ferrets.get = async ferret => {
    if (ferret === ferretId('h1')) throw new Error('its record cannot be read');
    return await get.call(w.ferrets, ferret);
  };
  await w.done('h1', 'the pipe is laid');
  w.ferrets.get = get;
  expect((await w.flow(id)).stage).toBe('work');
  await w.host.stop();
});

test('the Board starts nobody by itself on a task with no yes: it waits, and its lead reads why', async () => {
  const w = await boot({
    config: { 'board.yaml': { work: { dispatch: 'on' } } },
    uses: {
      projects: { list: async () => [], find: async () => ({ path: '/work/p' }), settings: async () => undefined },
    },
  });
  w.ferrets.add({ id: ferretId(TOPIC.ferret), folder: '/work/p' });
  // The rounds of a make task are its lead's own, so the Board never starts one: a thing to do once is what it starts.
  const unsaid = triage({ kind: 'act', size: 'medium' });
  for (const task of [
    top(),
    child('F2', { kind: 'act', triage: unsaid, spec: PLAN }),
    child('F3', { kind: 'act', triage: unsaid, spec: YES }),
    // What a lead's own move to work leaves of a wish nobody triaged.
    child('F4', { kind: 'act', triage: undefined, spec: undefined }),
    // A part of the one with no yes: its own record is the smallest, so it stands on the yes of that one.
    child('F5', {
      kind: 'act',
      triage: triage({ size: 'tiny', quick: true }),
      origin: { kind: 'part', of: 'F2' },
    } as never),
    // A part of one that was put away: the yes to that plan went with it.
    child('F6', { kind: 'act', triage: unsaid, spec: YES }, {
      dropped: { at: approved.at, reason: 'joined into &F3' },
    } as never),
    child('F7', {
      kind: 'act',
      triage: triage({ size: 'tiny', quick: true }),
      origin: { kind: 'part', of: 'F6' },
    } as never),
  ])
    await w.store.write(task.id, async () => ({ task, result: null }));
  for (let beat = 0; beat < 3; beat += 1) {
    await w.host.runJob('board-work-plan');
    await w.host.settle();
  }
  expect(w.ferrets.starts.map(start => start.options?.title)).toEqual(['Work &F3']);
  const told = await news(w, (await w.store.get('F2' as never))?.owner);
  expect(told).toContain('&F2 waits: the owner has not said yes to its plan');
  expect(told).toContain('&F4 waits: nobody triaged it');
  expect(told).toContain('&F5 waits: it is a part of &F2, and there the owner has not said yes to its plan');
  expect(told).toContain('&F7 waits: &F6, which it is a part of, was put away');
  expect(w.everyAsk().filter(ask => ask.raiseKey?.includes('F2') === true)).toEqual([]);
  await w.host.stop();
});
