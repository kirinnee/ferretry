import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TriageRecord } from '../../../contract/index.ts';
import { onHisLeave } from '../../../daemon/lib/work/his-yes.ts';
import { clarity, triage } from '../../unit/work/fixtures.ts';
import {
  closeHome,
  openHome,
  TRIAGE_COMMAND,
  commandIn,
  DISCOVERY,
  flowOf,
  okay,
  refused,
  typed,
  world,
  type Stored,
  type World,
} from './flow-world.ts';
import { as } from './harness.ts';

setDefaultTimeout(60_000);
beforeAll(openHome);
afterAll(closeHome);

describe('1. work starts with triage', () => {
  test('a lead’s hand-over of a task nobody triaged goes through, and so does its move to work, which says what is missing', async () => {
    const w = await world();
    const wish = await w.wish('Garden water', 'Why is the water late?');
    const own = await w.own('Gate paint', 'The gate is grey');
    for (const [what, id] of [
      ['his wish', wish],
      ['its own task', own],
    ] as const) {
      const before = await w.get(id);
      expect([what, await w.admits({ by: 'ferret', parent: 'f1', card: id })]).toEqual([what, { allow: true }]);
      expect(await w.get(id)).toEqual(before as Stored);
      const moved = await w.stage(id, 'work');
      expect([what, moved.status]).toEqual([what, 200]);
      expect(moved.body).toContain('Moved without a triage, and without a plan the owner said yes to');
      expect(await w.flow(id)).toMatchObject({ stage: 'work' });
      expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
      expect(JSON.stringify((await w.get(id))?.history)).toContain('moved without a triage');
    }
    await w.host.stop();
  });

  test('the printed command after a hand-over, typed as it is printed, triages the task, and it is at work', async () => {
    const w = await world();
    const rules = w.contribution('ferret.work-rule') as readonly {
      readonly item: { note(ferret: string): Promise<string | undefined> };
    }[];
    let starts = 0;
    const said = async (card: string): Promise<string> => {
      starts += 1;
      await w.started(`n${String(starts)}`, { by: 'ferret', parent: 'f1', card, brief: 'Go on with it' });
      const words = await Promise.all(rules.map(async rule => await rule.item.note('f1')));
      const line = words.find(each => each?.includes('started on') === true) ?? '';
      expect(line).toContain(
        `is not triaged yet, and work starts with triage: run \`${TRIAGE_COMMAND(card)}\`, then go on`,
      );
      return line;
    };
    const id = await w.wish('Garden water', 'Why is the water late?');
    await typed(w, commandIn(await said(id), DISCOVERY));
    expect(await w.flow(id)).toMatchObject({ kind: 'find-out', stage: 'work' });
    const next = await w.own('Paint the gate', 'The gate is grey');
    await typed(
      w,
      commandIn(await said(next), {
        ...DISCOVERY,
        kind: 'make',
        size: 'tiny',
        title: 'Gate paint',
      }),
    );
    expect(await w.flow(next)).toMatchObject({ kind: 'make', stage: 'work' });
    expect((await w.admits({ by: 'ferret', parent: 'f1', card: next })).allow).toBe(true);
    await w.host.stop();
  });

  test('put aside before anybody triaged it: its lead’s move to work goes through and says that nobody triaged it', async () => {
    const w = await world();
    for (const aside of ['parked', 'stalled']) {
      const id = await w.own('Garden water', 'The water is late');
      await w.change(id, { stage: aside, resumeTo: 'triage' });
      const moved = await w.stage(id, 'work');
      expect([aside, moved.status]).toEqual([aside, 200]);
      expect(moved.body).toContain('Moved without a triage');
      expect({ aside, ...(await w.flow(id)) }).toMatchObject({ aside, stage: 'work' });
      expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
    }
    await w.host.stop();
  });

  test('the claim of a helper is refused too: it reads that its lead triages, and no command it may not run; a move of it is its lead’s', async () => {
    const w = await world();
    const top = await w.own('Garden water', 'The water is late');
    const id = await w.own('Read the clock', 'Read the clock', { parent: { id: top }, assignee: 'h1' });
    expect(refused(await w.send('ferret:h1', `/${top}`, { action: 'claim' }))).toMatch(
      /^&F\d+ is not triaged yet: ask your lead to triage it\. Your own work goes on\.$/u,
    );
    expect(refused(await w.stage(id, 'work', 'ferret:h1'))).toContain('tell your lead');
    refused(await w.triages(id, {}, 'ferret:h1'));
    expect((await w.flow(id)).triage).toBeUndefined();
    await w.host.stop();
  });
});

describe('2. nothing else is refused', () => {
  test('a task nobody triaged: it is made, a PR is recorded, a turn ends and a done is kept; after its triage it goes on', async () => {
    const w = await world();
    const id = await w.own('Garden water', 'The water is late');
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    okay(await w.send('ferret:f1', `/${id}`, { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' }));
    await w.observe('turn.ended', { ferret: 'f1', turn: 't1', outcome: 'completed', endedAt: w.host.clock.now() });
    await w.done('f1', 'the pipe is dry');
    const kept = await w.get(id);
    expect(kept?.work.stage).toBe('triage');
    expect(JSON.stringify(kept)).toContain('the pipe is dry');
    expect(JSON.stringify(kept)).toContain('acme/widgets/pull/7');
    okay(await w.triages(id, { size: 'tiny' }));
    expect((await w.flow(id)).stage).toBe('work');
    await w.host.stop();
  });

  test('a ferret starts on it by the owner’s Start: it is not stopped, it holds the task in Triage and reads the command', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'Why is the water late?');
    // While the ferret he wrote it to is at it, no second one is put beside it.
    expect((await w.admits({ by: 'owner', card: id })).allow).toBe(false);
    w.ferrets.setState(ferretId('f1'), 'stopped');
    for (const by of ['board', 'owner']) expect(await w.admits({ by, card: id })).toEqual({ allow: true });
    await w.started('n1', { by: 'owner', card: id, brief: 'Go on with it' });
    expect(w.ferrets.stops).toEqual([]);
    expect(await w.get(id)).toMatchObject({ assignee: 'n1', work: { stage: 'triage' } });
    expect((await w.flow(id)).triage).toBeUndefined();
    await w.host.stop();
  });

  test('a ferret starts with a brief and no task', async () => {
    const w = await world();
    expect(await w.admits({ by: 'owner' })).toEqual({ allow: true });
    await w.started('n1', { by: 'owner', brief: 'Look why the water is late' });
    expect(w.ferrets.stops).toEqual([]);
    // The first message may be a question: the ferret makes the task of what is work (`fy task triage --new`).
    expect(await w.heldBy('n1')).toEqual([]);
    await w.host.stop();
  });
});

describe('a plain question makes no task anybody sees', () => {
  const said = (text: string, more: object = {}) => ({ kind: 'message', role: 'user', text, ...more });
  const reads = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: 'r', name: 'Read', input: { file_path: '/a.ts' } },
  };
  const edits = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: 'e', name: 'Edit', input: { file_path: '/a.ts' } },
  };
  const types = (command: string) => ({
    ...{ kind: 'tool-call', role: 'assistant' },
    call: { id: 'b', name: 'Bash', input: { command } },
  });
  const replies = { kind: 'message', role: 'assistant', text: 'It is version five.' };
  const queued = { inputSource: 'native-queue' };

  const TURNS = [
    ['a question that was read up and answered', [said('Which version is this?'), reads, replies], false],
    ['a wish that changed a file', [said('Fix the title of the menu'), edits, replies], true],
    [
      'a wish whose build stands between two comments with an apostrophe',
      [said('Build it'), types("ls # let's build\n./build.sh\n# that's it"), replies],
      true,
    ],
    [
      'a question that was read up by a command with a comment above it',
      [said('What is in there?'), types('# what is there\nls'), replies],
      false,
    ],
    ['a question with no reply yet', [said('Which version is this?'), reads], true],
    [
      'a wish that changed a file, then a question that came in the middle of the turn',
      [said('Fix the title of the menu'), edits, said('and which version is this?', queued), reads, replies],
      true,
    ],
    [
      'a wish that changed a file, then the notice that a command is finished',
      [said('Fix the title of the menu'), edits, said('Background command finished', queued), reads, replies],
      true,
    ],
    [
      'two questions, the second in the middle of the turn',
      [said('Which version is this?'), reads, said('and since when?', queued), reads, replies],
      false,
    ],
  ] as const;

  test('a turn that only read and answered leaves none; one that changed something, or gave no reply, leaves it in sight', async () => {
    const w = await world();
    for (const [at, [name, events, seen]] of TURNS.entries()) {
      const ferret = `n${String(at + 1)}`;
      await w.startedBefore(ferret, events[0].text);
      const [mine, ...more] = await w.heldBy(ferret);
      expect({ name, made: mine !== undefined, more }).toEqual({ name, made: true, more: [] });
      await w.host.clock.advance(1_000);
      const hint = await w.heard(ferret);
      const timestamp = w.host.clock.now();
      w.talk.setEvents(ferretId(ferret), events.map(event => ({ ...event, timestamp })) as never);
      await w.observe('turn.ended', { ferret, turn: 't1', outcome: 'completed', endedAt: timestamp });
      await w.host.settle();
      const board = await w.host.request('GET', '/v1/board', { headers: as('owner') });
      const { tasks } = board.json<{ tasks: { id: string; visibility: string }[] }>();
      expect({ name, seen: tasks.find(each => each.id === mine?.id)?.visibility === 'public' }).toEqual({ name, seen });
      if (!seen) expect({ name, heard: await w.heard(ferret) }).toEqual({ name, heard: hint });
    }
    await w.host.stop();
  });

  test('a question, then work in the same chat, triaged first: it stands on the board with both, and "just do it" of the question is no leave', async () => {
    const w = await world();
    const question = 'Which title does the menu have?';
    const second = 'And since when? Just do it, look it up.';
    const work = 'Make the title of the menu shorter, please.';
    const writes = async (message: string) => {
      await w.host.clock.advance(1_000);
      await w.talk.send(ferretId('n1'), { kind: 'owner' }, { message });
      await w.host.clock.advance(1_000);
    };
    const id = await w.startedBefore('n1', question);
    await writes(second);
    const timestamp = w.host.clock.now();
    const events = [said(question), reads, replies, said(second), reads, replies];
    w.talk.setEvents(ferretId('n1'), events.map(event => ({ ...event, timestamp })) as never);
    await w.observe('turn.ended', { ferret: 'n1', turn: 't1', outcome: 'completed', endedAt: timestamp });
    await w.host.settle();
    expect((await w.get(id))?.visibility).toBe('private');

    await writes(work);
    okay(await w.triages(id, { size: 'large' }, 'ferret:n1'));
    const task = await w.get(id);
    expect(task?.visibility).toBe('public');
    expect(task?.ask.text).toContain(question);
    expect(task?.ask.text).toContain(work);
    const board = await w.host.request('GET', '/v1/board', { headers: as('owner') });
    expect(board.json<{ tasks: { id: string }[] }>().tasks.map(each => each.id)).toContain(id);

    const standing = (await w.flow(id)).stage;
    expect(standing).not.toBe('work');
    const begun = await w.stage(id, 'work', 'ferret:n1', { reason: 'the owner said: "just do it"' });
    expect(begun.status).toBe(200);
    expect(begun.body).toContain('what the reason quotes was not found');
    expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
    expect(onHisLeave((await w.get(id)) as never)).toBe(false);
    await w.change(id, { stage: standing });
    // Said about the work itself it is his leave.
    await writes('Just do it, no plan.');
    const leave = await w.stage(id, 'work', 'ferret:n1', { reason: 'the owner said: "just do it, no plan"' });
    expect(leave.status).toBe(200);
    expect((JSON.parse(leave.body) as { next?: string }).next ?? '').not.toContain(
      'what the reason quotes was not found',
    );
    expect(onHisLeave((await w.get(id)) as never)).toBe(true);
    await w.host.stop();
  });
});

describe('3. a helper works on a part', () => {
  const lead = async (w: World, over: Partial<TriageRecord>) => {
    const id = await w.own('Garden water', 'The water is late');
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    okay(await w.triages(id, over));
    return id;
  };

  test('under a triaged task of its lead it has a private part of it, at work at once', async () => {
    const w = await world();
    const id = await lead(w, { size: 'tiny' });
    expect((await w.admits({ by: 'ferret', parent: 'f1' })).allow).toBe(true);
    await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Read the clock' });
    const parts = await w.heldBy('h2');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ owner: 'f1', visibility: 'private', parent: { id } });
    expect(flowOf(parts[0])).toMatchObject({ stage: 'work', origin: { kind: 'part', of: id } });
    await w.host.stop();
  });

  test('of a lead with no task in hand, or whose own task nobody triaged, it has none, and nobody is told', async () => {
    const w = await world();
    for (const helper of ['h2', 'h3']) {
      if (helper === 'h3') {
        const id = await w.own('Garden water', 'The water is late');
        okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
      }
      const before = await w.everything();
      expect((await w.admits({ by: 'ferret', parent: 'f1' })).allow).toBe(true);
      await w.started(helper, { by: 'ferret', parent: 'f1', brief: 'Read the clock' });
      await w.done(helper, 'the clock stands');
      expect(await w.everything()).toEqual(before);
      expect(`${await w.heard(helper)}${await w.heard('f1')}`).toBe('');
      expect(w.ferrets.stops).toEqual([]);
    }
    await w.host.stop();
  });

  test('of a lead whose task in hand is over it has none: a new thing is no part of a finished one', async () => {
    const w = await world();
    const id = await lead(w, { size: 'tiny' });
    await w.change(id, { stage: 'done' }, { laneId: 'done' });
    await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Build the shed' });
    expect(await w.heldBy('h2')).toEqual([]);
    expect(w.ferrets.stops).toEqual([]);
    await w.host.stop();
  });

  test('a sub-task the lead made under a triaged task is a part when somebody starts on it', async () => {
    const w = await world();
    const id = await lead(w, { size: 'tiny' });
    const part = await w.own('Read the clock', 'Read the clock', { parent: { id }, assignee: null });
    expect((await w.admits({ by: 'ferret', parent: 'f1', card: part })).allow).toBe(true);
    await w.started('h2', { by: 'ferret', parent: 'f1', card: part, brief: 'Read the clock' });
    expect(w.ferrets.stops).toEqual([]);
    expect(await w.flow(part)).toMatchObject({ stage: 'work', origin: { kind: 'part', of: id } });
    await w.host.stop();
  });

  test('a task a helper holds in Triage stays there when its lead’s task is triaged, and goes to work as a part when its lead moves it', async () => {
    const w = await world();
    const id = await w.wish('Gate paint', 'Paint the gate green');
    const held = await w.own('Buy the paint', 'Buy the paint', { parent: { id }, assignee: 'h1' });
    expect((await w.flow(held)).stage).toBe('triage');
    okay(await w.triages(id, { size: 'tiny' }));
    expect((await w.flow(held)).stage).toBe('triage');
    expect((await w.stage(held, 'work')).status).toBe(200);
    expect(await w.flow(held)).toMatchObject({ stage: 'work', origin: { kind: 'part', of: id } });
    await w.host.stop();
  });

  test('a sub-task triaged tiny does not go to work while the wish above it is not at work, whatever holds that wish', async () => {
    const w = await world();
    const medium = triage({ size: 'medium' });
    for (const [state, above] of [
      ['untriaged', { stage: 'triage' }],
      ['its plan waits for the yes', { stage: 'spec', triage: medium }],
      ['parked', { stage: 'parked', resumeTo: 'spec', triage: medium }],
      ['a Discovery', { kind: 'find-out', stage: 'work', triage: triage({ kind: 'find-out' }) }],
    ] as const) {
      const id = await w.wish('Garden list', 'Make the garden list faster');
      await w.change(id, above);
      for (const kind of ['make', 'act'] as const) {
        const step = await w.own('Step one', 'The first step', { parent: { id } });
        await w.triages(step, { kind, size: 'tiny' });
        expect({ state, kind, atWork: (await w.flow(step)).stage === 'work' }).toEqual({ state, kind, atWork: false });
        // Its lead may move it all the same, and the answer names the wish above it.
        const moved = await w.stage(step, 'work');
        expect([state, kind, moved.status]).toEqual([state, kind, 200]);
        expect(moved.body).toContain(`&${id}`);
        expect(flowOf(await w.get(step)).spec?.approved).toBeUndefined();
      }
    }
    await w.host.stop();
  });

  test('a sub-task triaged tiny under a task that is over goes to work: what is over holds nothing', async () => {
    const w = await world();
    const small = triage({ size: 'small' });
    for (const [state, above] of [
      ['done', { stage: 'done', triage: small }],
      ['an answered Discovery', { kind: 'find-out', stage: 'done', triage: triage({ kind: 'find-out' }) }],
    ] as const) {
      const id = await w.own('Garden list', 'Make the garden list faster');
      await w.change(id, above, { laneId: 'done' });
      const step = await w.own('The typo too', 'Fix the typo too', { parent: { id } });
      okay(await w.triages(step, { size: 'tiny' }));
      expect({ state, stage: (await w.flow(step)).stage }).toEqual({ state, stage: 'work' });
    }
    await w.host.stop();
  });

  test('a wish the owner drops takes its pieces with it: none of them starts by itself, and a move of one says that the wish above is not at work', async () => {
    const w = await world();
    for (const triaged of [true, false]) {
      const id = await w.wish('Garden list', 'Make the garden list faster');
      if (triaged) okay(await w.triages(id, { size: 'large' }));
      const step = await w.own('Step one', 'The first step', { parent: { id } });
      await w.triages(step, { size: 'tiny' });
      okay(await w.send('owner', `/${id}`, { action: 'drop', reason: 'we do not want it' }));
      expect({ triaged, stage: (await w.flow(step)).stage }).toEqual({ triaged, stage: 'triage' });
      const moved = await w.stage(step, 'work');
      expect({ triaged, status: moved.status, names: moved.body.includes(`&${id}`) }).toEqual({
        ...{ triaged, status: 200, names: true },
      });
      expect(flowOf(await w.get(step)).spec?.approved).toBeUndefined();
    }
    await w.host.stop();
  });

  test('a wish that failed before its yes holds its pieces too: none starts by itself, and a move of one says so', async () => {
    const w = await world();
    const id = await w.wish('Garden list', 'Make the garden list faster');
    okay(await w.triages(id, { size: 'large' }));
    const step = await w.own('Step one', 'The first step', { parent: { id } });
    await w.triages(step, { size: 'tiny' });
    await w.change(id, { stage: 'failed' }, { laneId: 'done' });
    expect((await w.flow(step)).stage).toBe('triage');
    const moved = await w.stage(step, 'work');
    expect(moved.status).toBe(200);
    expect(moved.body).toContain(`&${id}`);
    expect(flowOf(await w.get(step)).spec?.approved).toBeUndefined();
    await w.host.stop();
  });

  test('a sub-task triaged tiny under a wish that deletes data does not go to work by itself', async () => {
    const w = await world();
    const top = await w.wish('Tidy up', 'Tidy up and delete the old accounts table');
    await w.change(top, { stage: 'spec', triage: triage({ size: 'large' }) });
    const step = await w.own('Step one', 'The first step', { parent: { id: top } });
    await w.triages(step, { size: 'tiny' });
    expect((await w.flow(step)).stage).not.toBe('work');
    await w.host.stop();
  });

  test('while its lead’s task waits for the yes, the part is a Discovery: it changes nothing before the yes', async () => {
    const w = await world();
    const id = await lead(w, { size: 'large', risk: { level: 'high', tags: ['data'] } });
    expect((await w.flow(id)).stage).not.toBe('work');
    await w.started('h2', { by: 'ferret', parent: 'f1', brief: 'Read the clock' });
    for (const part of await w.heldBy('h2')) expect(flowOf(part).kind).toBe('find-out');
    expect((await w.flow(id)).stage).not.toBe('work');
    await w.host.stop();
  });
});

describe('4. tiny goes to work, and never when it is one of the four', () => {
  test('tiny, low risk and clear is at work with no plan and nobody asked, whoever asked for it', async () => {
    const w = await world();
    for (const whose of ['wish', 'own'] as const) {
      const id = await w[whose]('Gate paint', 'Paint the gate green');
      okay(await w.triages(id, { size: 'tiny' }));
      expect({ whose, stage: (await w.flow(id)).stage }).toEqual({ whose, stage: 'work' });
    }
    expect(w.openAsks()).toEqual([]);
    await w.host.stop();
  });

  const HIDDEN = 'and delete the old accounts table';
  test('"Tidy up" of a ferret that deletes data in its ask, its brief or its summary does not go to work without a yes', async () => {
    const w = await world();
    for (const extra of [
      { ask: { text: `Tidy up ${HIDDEN}`, source: 'session:f1' } },
      { brief: `Tidy up ${HIDDEN}` },
      { summary: `Tidy up ${HIDDEN}` },
    ]) {
      const id = await w.own('Tidy up', 'Tidy up', extra);
      await w.triages(id, { size: 'tiny' });
      expect({ extra, atWork: (await w.flow(id)).stage === 'work' }).toEqual({ extra, atWork: false });
      // Its lead may move it all the same: the answer says that no plan was agreed, and nothing is approved.
      const moved = await w.stage(id, 'work');
      expect({ extra, status: moved.status }).toEqual({ extra, status: 200 });
      expect(moved.body).toContain('Moved without');
      expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
    }
    await w.host.stop();
  });

  test('"Make it faster" whose next task says it deletes the old key is not tiny', async () => {
    const w = await world();
    const wish = await w.discovery('Make it faster', 'Make the list faster');
    const next = [{ kind: 'make', title: 'Faster list', change: 'delete the old key, then read the new one' }];
    okay(await w.answers(wish, { answer: 'Two keys are read.', next }));
    const [id = ''] = (await w.flow(wish)).next ?? [];
    await w.triages(id, { size: 'tiny' });
    expect((await w.flow(id)).stage).not.toBe('work');
    const moved = await w.stage(id, 'work');
    expect(moved.status).toBe(200);
    // No triage stands for it, and the move says so.
    expect(moved.body).toContain('Moved without a triage');
    expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
    await w.host.stop();
  });

  test('something hard to undo is not tiny, and it goes to its plan with no other question', async () => {
    const w = await world();
    const id = await w.own('Letter to members', 'Send the letter to all members');
    okay(await w.triages(id, { size: 'tiny', kind: 'make', clarity: clarity({ easyToUndo: false }) }));
    expect((await w.flow(id)).stage).not.toBe('work');
    okay(await w.stage(id, 'spec'));
    expect((await w.flow(id)).stage).toBe('spec');
    // Its lead may move it on to work all the same: the answer says that no plan was agreed, and nothing is approved.
    const moved = await w.stage(id, 'work');
    expect(moved.status).toBe(200);
    expect(moved.body).toContain('Moved without');
    expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
    await w.host.stop();
  });
});
