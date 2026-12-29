import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import type { AcpRun } from '../../contract/index.ts';
import { MemoryRunJournals } from '../support/run-journal-memory.ts';
import { FakeHeldPipes } from '../support/held-pipes.ts';
import { FERRET, until, type World, world } from '../support/world.ts';

/**
 * AGENTS ON HELD PIPES, joined again by a second runner: the fake agent is a real child whose output is kept like a holder's
 * `out.jsonl`; a "restart" is a runner that lets go (`shutdown`) and a new one that reads the same pipes and journals.
 */
const worlds: World[] = [];
const pipesOf = new Map<World, FakeHeldPipes>();
afterEach(async () => {
  for (const made of worlds.splice(0)) {
    for (const ferret of [FERRET, TWO])
      await pipesOf
        .get(made)
        ?.reattach(ferret, 'start')
        .then(found => (found.ok && found.value?.kind === 'held' ? found.value.stop() : undefined));
    await made.done();
  }
});

const TWO = ferretId('f-acp-two');
const text = (message: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });

async function open(journals: MemoryRunJournals = new MemoryRunJournals(), signWaitMs?: number) {
  const pipes = new FakeHeldPipes();
  const w = await world(undefined, [], undefined, false, undefined, {
    pipes: () => pipes,
    journals,
    ...(signWaitMs === undefined ? {} : { signWaitMs }),
  });
  worlds.push(w);
  pipesOf.set(w, pipes);
  return { w, pipes, journals };
}

async function started(w: World, script = {}, ferret = FERRET): Promise<RunnerHandle> {
  const result = await w.runner.start(await w.spec(script, {}, undefined, ferret));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  return result.value.handle;
}

const kinds = (journals: MemoryRunJournals, ferret: FerretId = FERRET) =>
  (journals.chat.get(ferret) ?? []).map(record => record.kind);
const runOf = (journals: MemoryRunJournals, ferret: FerretId = FERRET): AcpRun => journals.runs.get(ferret) as AcpRun;

describe('a held agent: every step one commit', () => {
  test('the handshake makes the run file; a turn is committed, the place moves and the open prompt goes', async () => {
    const { w, journals } = await open();
    const handle = await started(w, {
      prompts: [[{ update: text('hel') }, { update: text('lo') }, { wait: 50 }, { end: 'end_turn' }]],
    });
    const placeAtStart = runOf(journals).place;
    expect(runOf(journals)).toMatchObject({
      life: 1,
      generation: 'g1',
      harness: 'fake-acp',
      handle,
      place: expect.any(Number),
    });
    expect(await w.runner.deliver(handle, { text: 'say hello' })).toBe('turn-started');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(kinds(journals)).toEqual(['user', 'turn', 'assistant', 'usage', 'turn']);
    expect(runOf(journals).prompt).toBeUndefined();
    const moved = runOf(journals).place;
    expect([typeof placeAtStart, typeof moved]).toEqual(['number', 'number']);
    expect(moved > placeAtStart).toBe(true);
    // No streaming word wrote anything on its own: only whole steps went in.
    expect(
      journals.steps.every(
        step => step.records.length > 0 || step.run.place !== placeAtStart || step.run.prompt !== undefined,
      ),
    ).toBe(true);
  });

  test('held pipes that answer unsupported leave the agent a child of the daemon, with no run file', async () => {
    const { w, pipes, journals } = await open();
    pipes.refuse = 'unsupported';
    const handle = await started(w);
    expect(journals.runs.size).toBe(0);
    expect(await w.runner.alive(handle)).toBe(true);
    expect(w.started().length).toBe(1);
    expect(pipes.launched).toBe(0);
  });

  test('a run file that cannot be written runs the agent the old way', async () => {
    const { w, pipes, journals } = await open();
    journals.unavailable = true;
    const handle = await started(w);
    expect(journals.runs.size).toBe(0);
    expect(await w.runner.alive(handle)).toBe(true);
    expect(pipes.launched).toBe(1);
    expect(w.started().length).toBe(1);
  });
});

describe('a restart in the middle of an answer', () => {
  const script = {
    prompts: [[{ update: text('part one ') }, { wait: 500 }, { update: text('part two') }, { end: 'end_turn' }]],
  };

  test('clean: the new daemon joins, reads on from the place, and nothing is written twice or lost', async () => {
    const { w, pipes, journals } = await open();
    const handle = await started(w, script);
    await w.runner.deliver(handle, { text: 'go' });
    await until(() => kinds(journals).includes('user'));
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true, value: { handle } });
    expect(runOf(journals).life).toBe(2);
    await until(async () => (await next.look(handle))?.atPrompt === true);
    expect(kinds(journals)).toEqual(['user', 'turn', 'assistant', 'usage', 'turn']);
    expect((journals.chat.get(FERRET) ?? []).find(record => record.kind === 'assistant')).toMatchObject({
      text: 'part one part two',
    });
    expect(pipes.launched).toBe(1);
  });

  test('a message in the first moment after boot starts no second agent', async () => {
    const { w, pipes, journals } = await open();
    const handle = await started(w, {
      prompts: [
        [{ update: text('a') }, { end: 'end_turn' }],
        [{ update: text('b') }, { end: 'end_turn' }],
      ],
    });
    await w.runner.deliver(handle, { text: 'one' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    expect(await next.send(FERRET, 'two')).toBe('handed');
    await until(() => (journals.chat.get(FERRET) ?? []).filter(record => record.kind === 'user').length === 2);
    expect(pipes.launched).toBe(1);
    expect(w.started().length).toBe(0);
  });

  test('a prompt queued before the restart is still queued after it, and goes out once', async () => {
    const { w, journals } = await open();
    const handle = await started(w, {
      prompts: [[{ wait: 300 }, { end: 'end_turn' }], [{ update: text('second') }], []],
    });
    await w.runner.deliver(handle, { text: 'one' });
    expect(await w.runner.queue?.(handle, 'two')).toBe('held');
    expect(runOf(journals).queue).toEqual(['two']);
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    await until(() => (journals.chat.get(FERRET) ?? []).filter(record => record.kind === 'user').length === 2);
    expect(runOf(journals).queue).toEqual([]);
    const users = (journals.chat.get(FERRET) ?? [])
      .filter(record => record.kind === 'user')
      .map(record => (record.kind === 'user' ? record.text : ''));
    expect(users).toEqual(['one', 'two']);
  });

  test('the agent ended while the daemon was away: the rest is read, then the end is said', async () => {
    const { w, pipes, journals } = await open();
    const handle = await started(w, { prompts: [[{ update: text('last words') }, { hang: true }]] });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.status !== undefined || kinds(journals).includes('user'));
    await w.runner.shutdown();
    pipes.endBehindBack(FERRET);
    const next = w.restarted();
    next.boot();
    await until(async () => (await next.exited(FERRET, handle)) !== undefined);
    expect(kinds(journals)).toContain('assistant');
    expect(JSON.stringify(journals.chat.get(FERRET))).toContain('agent-exited');
    expect(JSON.stringify(journals.chat.get(FERRET))).not.toContain('daemon restarted');
    expect(journals.runs.has(FERRET)).toBe(false);
  });
});

describe('every door waits for its own ferret', () => {
  /** The first ferret's run file opens only when the test lets it, once `hold()` was called: no clock says what "slow" means. */
  class Slow extends MemoryRunJournals {
    #gate: PromiseWithResolvers<void> | undefined;
    hold(): void {
      this.#gate = Promise.withResolvers<void>();
    }
    release(): void {
      this.#gate?.resolve();
    }
    override async open(ferret: FerretId) {
      if (ferret === FERRET) await this.#gate?.promise;
      return await super.open(ferret);
    }
  }

  test('stop of a ferret that is not joined yet ends exactly that agent', async () => {
    const slow = new Slow();
    const { w, pipes } = await open(slow);
    const handle = await started(w);
    await w.runner.shutdown();
    slow.hold();
    const next = w.restarted();
    next.boot();
    const stopping = next.stop(handle, 'now', FERRET);
    slow.release();
    await stopping;
    expect(await pipes.alive(FERRET)).toBe(false);
  });

  test('one slow join holds no other ferret', async () => {
    const slow = new Slow();
    const { w } = await open(slow);
    const one = await started(w);
    const two = await started(w, {}, TWO);
    await w.runner.shutdown();
    slow.hold();
    const next = w.restarted();
    next.boot();
    // The other ferret is joined and answers while the first one's run file is still closed.
    expect(await next.alive(two, TWO)).toBe(true);
    slow.release();
    expect(await next.alive(one, FERRET)).toBe(true);
  });
});

describe('what cannot be joined', () => {
  test('a run file that cannot be read ends exactly that agent and says so in the chat', async () => {
    const { w, pipes, journals } = await open();
    const handle = await started(w);
    await w.runner.shutdown();
    journals.outcome.set(FERRET, 'unreadable');
    const next = w.restarted();
    next.boot();
    expect(await next.gone(FERRET)).toBe(true);
    expect(await pipes.alive(FERRET)).toBe(false);
    expect(await next.attach(handle, undefined, undefined, FERRET)).toEqual({ ok: false, error: 'gone' });
  });
});

const FULL = [
  { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'no', name: 'Deny', kind: 'reject_once' },
];
const asking = (tool: string) => ({
  toolCall: { toolCallId: tool, title: `Run ${tool}`, kind: 'execute', rawInput: { command: tool } },
  options: FULL,
});
const said = (journals: MemoryRunJournals) =>
  (journals.chat.get(FERRET) ?? []).flatMap(record => (record.kind === 'assistant' ? [record.text] : []));

describe('a line and its place are ONE commit', () => {
  const script = {
    prompts: [
      [{ update: text('before ') }, { permissions: [asking('t1')] }, { update: text('after') }, { end: 'end_turn' }],
    ],
  };

  test('a line that closes a message with a question: the words, the card and the place are one commit', async () => {
    const { w, journals } = await open();
    const handle = await started(w, script);
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const closing = journals.steps.filter(step =>
      step.records.some(record => record.kind === 'assistant' && record.text === 'before '),
    );
    expect(closing).toHaveLength(1);
    expect(closing[0]?.run.asks).toHaveLength(1);
    // The place stands behind the question's line in that same commit, not in a later one.
    const after = journals.steps.slice(journals.steps.indexOf(closing[0] as never) + 1);
    expect(after.filter(step => step.records.length === 0 && step.run.place !== closing[0]?.run.place)).toHaveLength(0);
  });

  test('the daemon dies right after that commit: joined again, the reply stands once', async () => {
    const { w, journals } = await open();
    const handle = await started(w, script);
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const at = journals.steps.findIndex(step =>
      step.records.some(record => record.kind === 'assistant' && record.text === 'before '),
    );
    const kept = journals.steps.slice(0, at + 1);
    await w.runner.shutdown();
    // What the disk held at the moment of the kill: nothing after that commit.
    journals.runs.set(FERRET, (kept.at(-1) as (typeof kept)[number]).run);
    journals.chat.set(
      FERRET,
      kept.flatMap(step => [...step.records]),
    );
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true });
    await until(async () => (await next.look(handle))?.permission === true);
    const request = (await next.look(handle))?.request as { id: string };
    expect(await next.answerRequest?.(handle, request.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await next.look(handle))?.atPrompt === true);
    expect(said(journals)).toEqual(['before ', 'after']);
  });
});

describe('a long question over a restart', () => {
  test('4,600 characters stand open whole after it, and the press answers that same request', async () => {
    const { w, journals } = await open();
    const command = Array.from({ length: 200 }, (_, row) => `echo "bed ${row}"`)
      .join('\n')
      .padEnd(4_600, '#');
    const long = { ...asking('t1'), toolCall: { ...asking('t1').toolCall, rawInput: { command } } };
    const handle = await started(w, {
      prompts: [[{ permissions: [long] }, { update: text('after') }, { end: 'end_turn' }]],
    });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const before = (await w.runner.look(handle))?.request as { id: string; what: string };
    expect(before.what).toBe(command);
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true });
    await until(async () => (await next.look(handle))?.permission === true);
    expect((await next.look(handle))?.request as unknown).toEqual(before);
    expect(await next.answerRequest?.(handle, before.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(async () => (await next.look(handle))?.atPrompt === true);
    expect(said(journals)).toEqual(['after']);
  });
});

describe('a long prompt is never doubted after a clean restart', () => {
  const long = 'x'.repeat(6_000);
  const quiet = {
    prompts: [[{ update: text('thinking ') }, { wait: 4_000 }, { end: 'end_turn' }]],
  };
  const errorsOf = (journals: MemoryRunJournals) =>
    (journals.chat.get(FERRET) ?? []).filter(record => record.kind === 'error');

  test('it spoke before, a clean stop, then a long quiet: the agent is alive and nothing is said', async () => {
    const { w, pipes, journals } = await open(undefined, 150);
    const handle = await started(w, quiet);
    await w.runner.deliver(handle, { text: long });
    await until(() => runOf(journals).prompt?.heard === true);
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(await pipes.alive(FERRET)).toBe(true);
    expect(errorsOf(journals)).toEqual([]);
  });

  test('the same after a hard kill: it spoke before, so it is alive', async () => {
    const { w, pipes, journals } = await open(undefined, 150);
    const handle = await started(w, quiet);
    await w.runner.deliver(handle, { text: long });
    await until(() => runOf(journals).prompt?.heard === true);
    const kept = { run: runOf(journals), chat: [...(journals.chat.get(FERRET) ?? [])] };
    await w.runner.shutdown();
    journals.runs.set(FERRET, kept.run);
    journals.chat.set(FERRET, kept.chat);
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(await pipes.alive(FERRET)).toBe(true);
  });

  test('never a word and a hard kill: the agent is ended and the chat says why', async () => {
    const { w, pipes, journals } = await open(undefined, 150);
    const handle = await started(w, { prompts: [[{ wait: 4_000 }, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: long });
    await until(() => runOf(journals).prompt?.sent === true);
    const kept = { run: runOf(journals), chat: [...(journals.chat.get(FERRET) ?? [])] };
    await w.runner.shutdown();
    journals.runs.set(FERRET, kept.run);
    journals.chat.set(FERRET, kept.chat);
    const next = w.restarted();
    next.boot();
    await next.attach(handle, undefined, undefined, FERRET);
    await until(async () => !(await pipes.alive(FERRET)));
    expect(errorsOf(journals).some(record => record.message.includes('cut off'))).toBe(true);
  });
});

describe('only words of work are a sign that a prompt arrived', () => {
  test('a commands update read after the join is no sign: "not sure it arrived" is said', async () => {
    const { w, journals } = await open(undefined, 150);
    const handle = await started(w, {
      prompts: [
        [
          { update: { sessionUpdate: 'available_commands_update', availableCommands: [] } },
          { wait: 4_000 },
          { end: 'end_turn' },
        ],
      ],
    });
    await w.runner.deliver(handle, { text: 'go' });
    await until(() => journals.steps.some(step => step.run.prompt?.sent === false));
    // The disk as it was when the daemon died: the prompt committed, nothing after it.
    const at = journals.steps.findIndex(step => step.run.prompt?.sent === false);
    const kept = journals.steps.slice(0, at + 1);
    await w.runner.shutdown();
    journals.runs.set(FERRET, (kept.at(-1) as (typeof kept)[number]).run);
    journals.chat.set(
      FERRET,
      kept.flatMap(step => [...step.records]),
    );
    const next = w.restarted();
    next.boot();
    await next.attach(handle, undefined, undefined, FERRET);
    await until(() =>
      (journals.chat.get(FERRET) ?? []).some(record => record.kind === 'error' && record.message.includes('not sure')),
    );
  });
});

describe('only an agent whose harness says it runs on is held', () => {
  test('without the word the agent is a child of the daemon: no held pipe, no run file', async () => {
    const { w, pipes, journals } = await open();
    const result = await w.runner.start(
      await w.spec({ prompts: [[{ update: text('hi') }, { end: 'end_turn' }]] }, { runsOn: false }),
    );
    if (!result.ok) throw new Error(w.logLines());
    expect(pipes.launched).toBe(0);
    expect(journals.runs.size).toBe(0);
    await w.runner.stop(result.value.handle, 'now');
  });

  test('with the word it is held and its run file is there', async () => {
    const { w, pipes, journals } = await open();
    await started(w);
    expect(pipes.launched).toBe(1);
    expect(journals.runs.has(FERRET)).toBe(true);
  });
});

describe('the moment of letting go', () => {
  test('a tool that completes with a question open: the record, the closed card and the place are ONE commit', async () => {
    const { w, journals } = await open();
    const handle = await started(w, {
      prompts: [
        [
          { permission: asking('t1'), proceed: true },
          { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } },
          { wait: 300 },
          { end: 'end_turn' },
        ],
      ],
    });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    const completing = journals.steps.filter(step =>
      step.records.some(record => record.kind === 'tool-update' && JSON.stringify(record).includes('completed')),
    );
    expect(completing).toHaveLength(1);
    expect(completing[0]?.run.asks).toHaveLength(0);
    expect(completing[0]?.records.some(record => record.kind === 'error')).toBe(true);
  });

  test('a message sent in the very moment of the stop is heard exactly once', async () => {
    const { w, journals } = await open();
    const handle = await started(w, { prompts: [[{ update: text('heard') }, { wait: 100 }, { end: 'end_turn' }]] });
    expect(await w.runner.deliver(handle, { text: 'in the last second' })).toBe('turn-started');
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true });
    await until(async () => (await next.look(handle))?.atPrompt === true);
    expect((journals.chat.get(FERRET) ?? []).filter(record => record.kind === 'user')).toHaveLength(1);
    expect(said(journals)).toEqual(['heard']);
  });

  test('a new message is refused while the daemon lets go', async () => {
    const { w } = await open();
    const handle = await started(w);
    const stopping = w.runner.shutdown();
    await expect(w.runner.deliver(handle, { text: 'too late' })).rejects.toBeDefined();
    await stopping;
  });
});

describe('an answer that was not written is not given', () => {
  test('the writer refuses an allow: the agent is ended, said in the chat, never left waiting', async () => {
    const { w, pipes, journals } = await open();
    pipes.failWriteMatching = /optionId/;
    const result = await w.runner.start(
      await w.spec(
        { prompts: [[{ permission: asking('t1'), proceed: false }, { wait: 5_000 }, { end: 'end_turn' }]] },
        { permissions: 'allow-once' },
      ),
    );
    if (!result.ok) throw new Error(w.logLines());
    await w.runner.deliver(result.value.handle, { text: 'go' });
    await until(async () => !(await pipes.alive(FERRET)));
    await until(() =>
      (journals.chat.get(FERRET) ?? []).some(record => record.kind === 'turn' && record.state === 'aborted'),
    );
    // The place never moved behind the question that was not answered.
    expect(journals.steps.every(step => step.run.place >= 0)).toBe(true);
  });
});

describe('a commit made from outside the line in hand', () => {
  test('a tap while the agent goes on writing: the text is in the chat once, even if the daemon dies right after the tap', async () => {
    const { w, journals } = await open();
    const handle = await started(w, {
      prompts: [
        [
          { permission: asking('t1'), proceed: true },
          { update: text('more words') },
          { wait: 3_000 },
          { end: 'end_turn' },
        ],
      ],
    });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    const card = (await w.runner.look(handle))?.request as { id: string };
    expect(await w.runner.answerRequest?.(handle, card.id, { kind: 'choice', number: 1 })).toBe('answered');
    await until(() => said(journals).includes('more words'));
    const at = journals.steps.findIndex(step =>
      step.records.some(record => record.kind === 'assistant' && record.text === 'more words'),
    );
    const kept = journals.steps.slice(0, at + 1);
    await w.runner.shutdown();
    // The disk as it was right after the commit that closed the text: nothing after it.
    journals.runs.set(FERRET, (kept.at(-1) as (typeof kept)[number]).run);
    journals.chat.set(
      FERRET,
      kept.flatMap(step => [...step.records]),
    );
    const next = w.restarted();
    next.boot();
    expect(await next.attach(handle, undefined, undefined, FERRET)).toMatchObject({ ok: true });
    await until(async () => (await next.look(handle))?.atPrompt === true);
    expect(said(journals).filter(words => words === 'more words')).toHaveLength(1);
  });
});

/** The first ferret's run file opens only when the test lets it, once `hold()` was called. */
class GatedJournals extends MemoryRunJournals {
  #gate: PromiseWithResolvers<void> | undefined;
  hold(): void {
    this.#gate = Promise.withResolvers<void>();
  }
  release(): void {
    this.#gate?.resolve();
  }
  override async open(ferret: FerretId) {
    if (ferret === FERRET) await this.#gate?.promise;
    return await super.open(ferret);
  }
}

describe('a change of the model on a held agent, and a restart', () => {
  const echo = { setAnswer: 'echo' as const, setDelayMs: 200 };
  const usersOf = (journals: MemoryRunJournals) =>
    (journals.chat.get(FERRET) ?? []).flatMap(record => (record.kind === 'user' ? [record.text] : []));

  test('a message held during a change that is cut by a restart is in the run file and goes out once', async () => {
    const { w, journals } = await open();
    const handle = await started(w, { ...echo, prompts: [[{ update: text('ok') }], []] });
    const changing = w.runner.setOptions(FERRET, { model: 'm2' });
    expect(await w.runner.queue?.(handle, 'held while the model changes')).toBe('held');
    expect(runOf(journals).queue).toEqual(['held while the model changes']);
    await w.runner.shutdown();
    await changing.catch(() => undefined);
    const next = w.restarted();
    next.boot();
    await until(() => usersOf(journals).length === 1);
    await until(async () => (await next.look(handle, FERRET))?.atPrompt === true);
    expect(usersOf(journals)).toEqual(['held while the model changes']);
    expect(runOf(journals).queue).toEqual([]);
  });

  test("a message held during a change that ends first starts by the prompt's own step: a restart then sends it no second time", async () => {
    const { w, journals } = await open();
    const handle = await started(w, { ...echo, prompts: [[{ update: text('ok') }], []] });
    const changing = w.runner.setOptions(FERRET, { model: 'm2' });
    expect(await w.runner.queue?.(handle, 'held while the model changes')).toBe('held');
    expect(await changing).toMatchObject({ kind: 'set' });
    await until(() => usersOf(journals).length === 1);
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(runOf(journals).queue).toEqual([]);
    await w.runner.shutdown();
    const next = w.restarted();
    next.boot();
    await until(async () => (await next.look(handle, FERRET))?.atPrompt === true);
    expect(usersOf(journals)).toEqual(['held while the model changes']);
  });

  test('a change right after a restart waits for the join: it is not "unavailable" for an agent that is alive', async () => {
    const slow = new GatedJournals();
    const { w } = await open(slow);
    const handle = await started(w, echo);
    await w.runner.shutdown();
    slow.hold();
    const next = w.restarted();
    next.boot();
    let outcome: unknown;
    const asked = next.setOptions(FERRET, { model: 'm2' }).then(result => {
      outcome = result;
    });
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(outcome).toBeUndefined();
    slow.release();
    await asked;
    expect(outcome).toMatchObject({ kind: 'set' });
    expect(await next.alive(handle, FERRET)).toBe(true);
  });

  test('a question open is busy: nothing is sent to the agent', async () => {
    const { w } = await open();
    const handle = await started(w, {
      ...echo,
      prompts: [[{ permission: asking('t1'), proceed: true }, { wait: 5_000 }, { end: 'end_turn' }]],
    });
    await w.runner.deliver(handle, { text: 'go' });
    await until(async () => (await w.runner.look(handle))?.permission === true);
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'busy' });
    expect(await w.methods()).not.toContain('session/set_config_option');
  });

  test('a ferret whose join is not proved is busy for quiet() and for a change, never gone and never unavailable', async () => {
    const { w, pipes } = await open();
    const handle = await started(w, echo);
    await w.runner.shutdown();
    pipes.unreadable = true;
    const next = w.restarted();
    next.boot();
    expect(await next.quiet?.(handle, FERRET)).toBe('busy');
    expect(await next.setOptions(FERRET, {})).toEqual({ kind: 'busy' });
    expect(await next.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'busy' });
    expect(await next.gone(FERRET)).toBe(false);
    pipes.unreadable = false;
  });

  test('a list of runs that cannot be read is busy for quiet() and for a change, never gone and never unavailable', async () => {
    const journals = new MemoryRunJournals();
    const { w } = await open(journals);
    const handle = await started(w, echo);
    await w.runner.shutdown();
    journals.listFails = true;
    const next = w.restarted();
    next.boot();
    expect(await next.quiet?.(handle, FERRET)).toBe('busy');
    expect(await next.setOptions(FERRET, {})).toEqual({ kind: 'busy' });
    journals.listFails = false;
  });

  test('a change on its way when the daemon lets go is busy, never refused: the held agent is alive and no stop reached it', async () => {
    const { w, pipes } = await open();
    await started(w, { setAnswer: 'echo' as const, setDelayMs: 600 });
    const changing = w.runner.setOptions(FERRET, { model: 'm2' });
    await until(async () => (await w.methods()).includes('session/set_config_option'));
    await w.runner.shutdown();
    expect(await changing).toEqual({ kind: 'busy' });
    expect(await pipes.alive(FERRET)).toBe(true);
  });
});
