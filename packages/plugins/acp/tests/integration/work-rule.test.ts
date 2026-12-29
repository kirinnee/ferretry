import { afterEach, describe, expect, test } from 'bun:test';
import type { HandOver } from '@ferretry/core-ferrets/contract';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { FakeHeldPipes } from '../support/held-pipes.ts';
import { MemoryRunJournals } from '../support/run-journal-memory.ts';
import { FERRET, type Script, until, type World, world } from '../support/world.ts';

/**
 * EVERY WISH GETS ITS TASK, for a harness that has no hook of its own (docs/board.md): a real child speaks ACP to the runner; what the
 * keeper of the work says is made up here. The rule itself is Board's, and stands in its own rows.
 */
const FIRST = 'Triage the wish first: fy task triage --new';
const opened: { readonly w: World; readonly handle: RunnerHandle; readonly runner?: World['runner'] }[] = [];
afterEach(async () => {
  for (const { w, handle, runner } of opened.splice(0)) {
    await (runner ?? w.runner).stop(handle, 'now', FERRET).catch(() => undefined);
    await w.done();
  }
});

const run = (id: string, rawInput: unknown) => ({
  permission: {
    toolCall: { toolCallId: id, title: `Run ${id}`, kind: 'execute', rawInput },
    options: [
      { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
    ],
  },
});
const DONE = { end: 'end_turn' };

/** A runner whose keeper of the work says what `says` holds now, and writes down what it was asked. */
const start = async (prompts: Script['prompts'], says: { note?: string; handOver?: string }) => {
  const asked: (readonly HandOver[])[] = [];
  const w = await world(undefined, [], undefined, false, undefined, undefined, {
    note: async () => says.note,
    handOver: async (_ferret, acts) => {
      asked.push(acts);
      return says.handOver;
    },
  });
  const started = await w.runner.start(await w.spec({ prompts }, { permissions: 'allow-once' }));
  if (!started.ok) throw new Error(`start refused: ${started.error}`);
  const { handle } = started.value;
  opened.push({ w, handle });
  const lines = async (): Promise<readonly Record<string, unknown>[]> =>
    (await Bun.file(w.logPath).text())
      .split('\n')
      .filter(line => line !== '')
      .map(line => JSON.parse(line) as Record<string, unknown>);
  const heard = async () =>
    (await lines()).flatMap(line =>
      line.prompt === undefined ? [] : [line.prompt as readonly Record<string, unknown>[]],
    );
  const answers = async () =>
    (await lines()).flatMap(line =>
      line.permissionAnswer === undefined ? [] : [JSON.stringify(line.permissionAnswer)],
    );
  const said = async () => (await w.records()).flatMap(record => (record.kind === 'user' ? [record.text] : []));
  const idle = async (turns: number) =>
    await until(async () => (await heard()).length === turns && (await w.runner.look(handle))?.atPrompt === true);
  return { w, handle, asked, heard, answers, said, idle };
};

describe('the word beside a prompt', () => {
  test('goes as a block of its own, for the agent alone; the chat holds the person’s words, and a held prompt is asked again', async () => {
    const says: { note?: string } = { note: 'Is this a wish? Triage it.' };
    const r = await start([[{ wait: 60 }, DONE], [DONE]], says);
    await r.w.runner.deliver(r.handle, { text: 'Please add a search box.' });
    expect(await r.w.runner.queue?.(r.handle, 'thanks')).toBe('held');
    await until(async () => (await r.heard()).length === 1);
    says.note = undefined;
    await r.idle(2);
    expect(await r.heard()).toEqual([
      [
        { type: 'text', text: 'Please add a search box.' },
        {
          type: 'text',
          text: '<system-reminder>\nIs this a wish? Triage it.\n</system-reminder>',
          annotations: { audience: ['assistant'] },
        },
      ],
      [{ type: 'text', text: 'thanks' }],
    ]);
    expect(await r.said()).toEqual(['Please add a search box.', 'thanks']);
  });

  test('a command of the agent’s own goes alone', async () => {
    const r = await start([[DONE]], { note: 'Is this a wish?' });
    expect(await r.w.runner.queue?.(r.handle, '/compact')).toBe('left');
    await r.idle(1);
    expect(await r.heard()).toEqual([[{ type: 'text', text: '/compact' }]]);
  });
});

describe('the lock at a command that hands work over', () => {
  test('a commit is refused with our sentence; a look at the log is allowed and never asked about', async () => {
    const says: { handOver?: string } = { handOver: FIRST };
    const r = await start(
      [[run('log', { command: 'git log' }), run('commit', { command: 'cd a && git commit -m x' }), DONE], [DONE]],
      says,
    );
    await r.w.runner.deliver(r.handle, { text: 'commit it' });
    await until(async () => (await r.answers()).length === 2);
    says.handOver = undefined;
    const [look, commit] = await r.answers();
    expect(look).toContain('"optionId":"yo"');
    expect(commit).toContain('"optionId":"no"');
    expect(commit).toContain(FIRST);
    expect(r.asked[0]).toEqual([{ act: 'commit', folder: 'a' }]);
  });

  test('an agent that ends its turn with the rule still unmet hears the sentence once, as Ferretry’s and not the owner’s', async () => {
    const commit = run('commit', { command: ['git', 'commit'] });
    const r = await start([[commit, DONE], [commit, DONE], [DONE]], {
      note: 'never beside our own word',
      handOver: FIRST,
    });
    await r.w.runner.deliver(r.handle, { text: 'ship the page' });
    await r.idle(2);
    expect((await r.heard())[1]).toEqual([
      { type: 'text', text: `[message from Ferretry, not from the owner]\n${FIRST}` },
    ]);
    // The second refusal came inside that telling: it is not told again, and the ferret waits for a person.
    expect(await r.answers()).toHaveLength(2);
    expect(await r.heard()).toHaveLength(2);
  });

  test('one that triaged in the same turn, one that was stopped and one that names no command hear nothing more', async () => {
    const says: { handOver?: string } = { handOver: FIRST };
    const triaged = await start(
      [
        [run('push', { cmd: 'git push' }), { wait: 40 }, DONE],
        [run('odd', 'git push'), run('list', { command: [1] }), DONE],
      ],
      says,
    );
    await triaged.w.runner.deliver(triaged.handle, { text: 'push' });
    await until(async () => (await triaged.answers()).length === 1);
    says.handOver = undefined;
    await triaged.idle(1);
    await triaged.w.runner.deliver(triaged.handle, { text: 'and again' });
    await triaged.idle(2);
    expect(triaged.asked).toHaveLength(2);

    const stopped = await start([[run('push', { command: 'git push' }), { hang: true }]], { handOver: FIRST });
    await stopped.w.runner.deliver(stopped.handle, { text: 'push' });
    await until(async () => (await stopped.answers()).length === 1);
    await stopped.w.runner.stopTurn?.(stopped.handle, { key: 'Escape', whenIdle: false });
    await stopped.idle(1);
    expect(stopped.asked).toHaveLength(1);
  });

  test('after a Stop nothing is sent by itself, even when the agent says it ended as usual', async () => {
    const says: { handOver?: string } = { handOver: FIRST };
    const r = await start([[run('push', { command: 'git push' }), { wait: 80 }, DONE], [DONE]], says);
    await r.w.runner.deliver(r.handle, { text: 'push' });
    await until(async () => (await r.answers()).length === 1);
    // Pressed twice: the second one finds nothing to take back.
    await r.w.runner.signal(r.handle, 'interrupt');
    await r.w.runner.signal(r.handle, 'interrupt');
    await r.idle(1);
    expect(r.asked).toHaveLength(1);
    // The next prompt of a person is an ordinary one again.
    await r.w.runner.deliver(r.handle, { text: 'and now?' });
    await r.idle(2);
    expect(await r.said()).toEqual(['push', 'and now?']);
  });

  test('a daemon that restarts while the rule is read: the request is read again, and the held agent gets its answer', async () => {
    const pipes = new FakeHeldPipes();
    let letGo = (_: undefined): void => undefined;
    let asked = 0;
    const w = await world(
      undefined,
      [],
      undefined,
      false,
      undefined,
      { pipes: () => pipes, journals: new MemoryRunJournals() },
      {
        note: async () => undefined,
        handOver: async () => {
          asked += 1;
          return asked === 1 ? await new Promise<undefined>(resolve => (letGo = resolve)) : FIRST;
        },
      },
    );
    const started = await w.runner.start(
      await w.spec(
        { prompts: [[run('push', { command: 'git push' }), { hang: true }]] },
        { permissions: 'allow-once' },
      ),
    );
    if (!started.ok) throw new Error('start refused');
    const { handle } = started.value;
    await w.runner.deliver(handle, { text: 'push' });
    await until(() => asked === 1);
    const down = w.runner.shutdown();
    letGo(undefined);
    await down;
    const next = w.restarted();
    opened.push({ w, handle, runner: next });
    next.boot();
    await next.attach(handle, undefined, undefined, FERRET);
    await until(async () => (await Bun.file(w.logPath).text()).includes('permissionAnswer'));
    const heard = await Bun.file(w.logPath).text();
    expect(heard).toContain(FIRST);
    expect(heard).not.toContain('"optionId":"yo"');
  });

  test('a keeper that breaks holds nothing', async () => {
    const broken = async () => await Promise.reject(new Error('no'));
    const w = await world(undefined, [], undefined, false, undefined, undefined, { note: broken, handOver: broken });
    const started = await w.runner.start(
      await w.spec({ prompts: [[run('commit', { command: 'git commit' }), DONE]] }, { permissions: 'allow-once' }),
    );
    if (!started.ok) throw new Error('start refused');
    opened.push({ w, handle: started.value.handle });
    await w.runner.deliver(started.value.handle, { text: 'commit it' });
    await until(async () => (await Bun.file(w.logPath).text()).includes('"optionId":"yo"'));
  });
});
