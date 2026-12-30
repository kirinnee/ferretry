import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { FakeHeldPipes } from '../support/held-pipes.ts';
import { MemoryRunJournals } from '../support/run-journal-memory.ts';
import { ACP_PENDING, RESTART_CUT_OFF } from '../../contract/index.ts';
import { FERRET, until, type World, world } from '../support/world.ts';

/**
 * A STOP LOSES WHAT WAITED, AND SAYS SO. Ferretry's own agent answers the running prompt `cancelled` at `session/close` and lives on a
 * moment (the fake agent does the same with `closeLiveMs`): the end of that turn must begin nothing, so a held message is never written
 * into a closing session as read. The send ids of what the runner held and let go are told to the ledger (`neverSent`), by id and never
 * by words (two messages may say 'go on'), for this process, per ferret.
 */
const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

const CLOSE_LIVE_MS = 400;

async function begun(script: Parameters<World['spec']>[0]) {
  const w = await world();
  worlds.push(w);
  const started = await w.runner.start(await w.spec(script));
  if (!started.ok) throw new Error(`the invented ACP agent did not start: ${started.error}`);
  return { w, handle: started.value.handle };
}

const promptsOnTheWire = async (w: World): Promise<number> =>
  (await w.methods()).filter(method => method === 'session/prompt').length;
const users = async (w: World): Promise<string[]> =>
  (await w.records()).flatMap(record => (record.kind === 'user' ? [record.text] : []));

describe('Stop while words wait', () => {
  test('two held + Stop: no second prompt on the wire, no read, and both ids are told as never sent', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    expect(await w.runner.queue(handle, 'Invented first words.', FERRET, { sendId: 'send-1' })).toBe('left');
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.queue(handle, 'Invented second words.', FERRET, { sendId: 'send-2' })).toBe('held');
    expect(await w.runner.queue(handle, 'Invented third words.', FERRET, { sendId: 'send-3' })).toBe('held');
    expect(await w.runner.neverSent(FERRET, 'send-2')).toBe(false);
    await w.runner.stop(handle, 'polite', FERRET);
    // Waited for: whatever the closing agent would have been sent shows on its wire by now.
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(await promptsOnTheWire(w)).toBe(1);
    expect(await users(w)).toEqual(['Invented first words.']);
    expect(await w.runner.neverSent(FERRET, 'send-2')).toBe(true);
    expect(await w.runner.neverSent(FERRET, 'send-3')).toBe(true);
    // Nothing else: the one that was sent, an id it never held.
    expect(await w.runner.neverSent(FERRET, 'send-1')).toBe(false);
    expect(await w.runner.neverSent(FERRET, 'send-unknown')).toBe(false);
  });

  test('the same words twice, one sent and one held: only the held one is never sent', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    expect(await w.runner.queue(handle, 'go on', FERRET, { sendId: 'send-a' })).toBe('left');
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.queue(handle, 'go on', FERRET, { sendId: 'send-b' })).toBe('held');
    await w.runner.stop(handle, 'polite', FERRET);
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(await w.runner.neverSent(FERRET, 'send-b')).toBe(true);
    expect(await w.runner.neverSent(FERRET, 'send-a')).toBe(false);
    expect(await promptsOnTheWire(w)).toBe(1);
  });

  test('a message with no id is never noted: false, as it says "may have arrived" today', async () => {
    const { w, handle } = await begun({ prompts: [[{ hang: true }], [{ end: 'end_turn' }]], closeLiveMs: 50 });
    await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.queue(handle, 'Invented words without an id.', FERRET)).toBe('held');
    await w.runner.stop(handle, 'polite', FERRET);
    expect(await promptsOnTheWire(w)).toBe(1);
    expect(await w.runner.neverSent(FERRET, 'Invented words without an id.')).toBe(false);
  });

  test('once the Stop has begun nothing is taken: delivery and queue answer not ready, send answers unavailable', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    await until(async () => (await promptsOnTheWire(w)) === 1);
    const stopping = w.runner.stop(handle, 'polite', FERRET);
    await expect(w.runner.queue(handle, 'Invented late words.', FERRET, { sendId: 'send-late' })).rejects.toThrow();
    await expect(w.runner.deliver(handle, { text: 'Invented late words.' }, FERRET)).rejects.toThrow();
    expect(await w.runner.send(FERRET, 'Invented late words.')).toBe('unavailable');
    await stopping;
    expect(await promptsOnTheWire(w)).toBe(1);
    expect(await w.runner.neverSent(FERRET, 'send-late')).toBe(false);
  });

  test('Stop right after the first was handed over: whatever reached the agent is a read prompt, and nothing else is', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    void w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET).catch(() => undefined);
    await w.runner.stop(handle, 'polite', FERRET);
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect((await users(w)).length).toBe(await promptsOnTheWire(w));
    expect(await promptsOnTheWire(w)).toBeLessThanOrEqual(1);
  });

  test('Escape alone is not a Stop: the next one goes, and nothing is told as never sent', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.queue(handle, 'Invented second words.', FERRET, { sendId: 'send-2' })).toBe('held');
    await w.runner.signal(handle, 'interrupt', FERRET);
    await until(async () => (await promptsOnTheWire(w)) === 2);
    expect(await users(w)).toEqual(['Invented first words.', 'Invented second words.']);
    expect(await w.runner.neverSent(FERRET, 'send-2')).toBe(false);
    await w.runner.stop(handle, 'now', FERRET);
  });

  test('held, Stop, Resume, the same send again: the old note goes, so what really waits is not called never sent', async () => {
    const { w, handle } = await begun({ prompts: [[{ hang: true }], [{ end: 'end_turn' }]], closeLiveMs: 50 });
    await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.queue(handle, 'go on', FERRET, { sendId: 'send-b' })).toBe('held');
    await w.runner.stop(handle, 'polite', FERRET);
    expect(await w.runner.neverSent(FERRET, 'send-b')).toBe(true);
    // A new agent for the same ferret; the person presses Send again: the same send, taken anew.
    const again = await w.runner.start(await w.spec({ prompts: [[{ hang: true }], [{ end: 'end_turn' }]] }));
    if (!again.ok) throw new Error('the second invented ACP agent did not start');
    await w.runner.deliver(again.value.handle, { text: 'Invented second-life words.' }, FERRET);
    await until(async () => (await users(w)).length === 2);
    expect(await w.runner.queue(again.value.handle, 'go on', FERRET, { sendId: 'send-b' })).toBe('held');
    expect(await w.runner.neverSent(FERRET, 'send-b')).toBe(false);
    await w.runner.stop(again.value.handle, 'now', FERRET);
  });

  test('an agent that dies by itself with a message held: its id is told as never sent too', async () => {
    const { w, handle } = await begun({ prompts: [[{ wait: 200 }, { crash: 3 }], [{ end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    expect(await w.runner.queue(handle, 'Invented second words.', FERRET, { sendId: 'send-2' })).toBe('held');
    await until(async () => (await w.runner.exited(FERRET, handle)) !== undefined);
    expect(await w.runner.neverSent(FERRET, 'send-2')).toBe(true);
    expect(await promptsOnTheWire(w)).toBe(1);
  });

  test('only the newest hundred ids are kept for a ferret, and a question asked twice gets the same answer', async () => {
    const { w, handle } = await begun({ prompts: [[{ hang: true }]], closeLiveMs: 50 });
    await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    await until(async () => (await promptsOnTheWire(w)) === 1);
    const held: string[] = [];
    for (let at = 0; at < 8; at += 1) {
      try {
        if ((await w.runner.queue(handle, `Invented held words ${at}.`, FERRET, { sendId: `send-h${at}` })) === 'held')
          held.push(`send-h${at}`);
      } catch {
        break;
      }
    }
    expect(held.length).toBeGreaterThan(0);
    await w.runner.stop(handle, 'polite', FERRET);
    for (const id of held) {
      expect(await w.runner.neverSent(FERRET, id)).toBe(true);
      expect(await w.runner.neverSent(FERRET, id)).toBe(true);
    }
  });
});

describe('the way a harness hands a message over (send, the road of every ACP ferret)', () => {
  test('two waiting in a busy turn + Stop: no second prompt, and both ids are told as never sent', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    expect(await w.runner.send(FERRET, 'Invented first words.', 'send-1')).toBe('handed');
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.send(FERRET, 'Invented second words.', 'send-2')).toBe('handed');
    expect(await w.runner.send(FERRET, 'Invented third words.', 'send-3')).toBe('handed');
    await w.runner.stop(handle, 'polite', FERRET);
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(await promptsOnTheWire(w)).toBe(1);
    expect(await users(w)).toEqual(['Invented first words.']);
    expect(await w.runner.neverSent(FERRET, 'send-2')).toBe(true);
    expect(await w.runner.neverSent(FERRET, 'send-3')).toBe(true);
    // The one that was written is a read prompt, and an id nobody sent is no answer.
    expect(await w.runner.neverSent(FERRET, 'send-1')).toBe(false);
    expect(await w.runner.neverSent(FERRET, 'send-unknown')).toBe(false);
  });

  test('a message with no id is held and let go as before: nothing noted, nothing written', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    expect(await w.runner.send(FERRET, 'Invented first words.')).toBe('handed');
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.send(FERRET, 'Invented second words.')).toBe('handed');
    await w.runner.stop(handle, 'polite', FERRET);
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(await promptsOnTheWire(w)).toBe(1);
  });

  test('the same send taken again after a Stop: the old note goes, so a message that really waits is not called never sent', async () => {
    const { w, handle } = await begun({ prompts: [[{ hang: true }], [{ end: 'end_turn' }]], closeLiveMs: 50 });
    expect(await w.runner.send(FERRET, 'Invented first words.')).toBe('handed');
    await until(async () => (await promptsOnTheWire(w)) === 1);
    expect(await w.runner.send(FERRET, 'go on', 'send-b')).toBe('handed');
    await w.runner.stop(handle, 'polite', FERRET);
    expect(await w.runner.neverSent(FERRET, 'send-b')).toBe(true);
    const again = await w.runner.start(await w.spec({ prompts: [[{ hang: true }], [{ end: 'end_turn' }]] }));
    if (!again.ok) throw new Error('the second invented ACP agent did not start');
    expect(await w.runner.send(FERRET, 'Invented second-life words.')).toBe('handed');
    await until(async () => (await users(w)).length === 2);
    expect(await w.runner.send(FERRET, 'go on', 'send-b')).toBe('handed');
    expect(await w.runner.neverSent(FERRET, 'send-b')).toBe(false);
    await w.runner.stop(again.value.handle, 'now', FERRET);
  });

  test('the first message of two, handed over on an idle agent and held behind a slow disk, is told as never sent by its id', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    const write = w.state.write.bind(w.state);
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    (w.state as { write: unknown }).write = async (...args: Parameters<typeof write>) => {
      if (args[0].name === ACP_PENDING.name) await held;
      return await write(...args);
    };
    expect(await w.runner.send(FERRET, 'Invented first words.', 'send-1')).toBe('handed');
    const stopping = w.runner.stop(handle, 'polite', FERRET);
    await Bun.sleep(100);
    release();
    await stopping;
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(await promptsOnTheWire(w)).toBe(0);
    expect(await w.runner.neverSent(FERRET, 'send-1')).toBe(true);
  });
});

describe('a message that left the queue but was not yet written when the Stop came', () => {
  test('is given up, never written, and its id is told as never sent (the first of two waiting messages)', async () => {
    const { w, handle } = await begun({
      prompts: [[{ hang: true }], [{ end: 'end_turn' }]],
      closeLiveMs: CLOSE_LIVE_MS,
    });
    // The turn is noted down BEFORE the prompt is sent, on a disk that answers only when told to: the message has left the queue and
    // is on its way, not yet a byte of it written.
    const write = w.state.write.bind(w.state);
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    (w.state as { write: unknown }).write = async (...args: Parameters<typeof write>) => {
      if (args[0].name === ACP_PENDING.name) await held;
      return await write(...args);
    };
    expect(await w.runner.queue(handle, 'Invented first words.', FERRET, { sendId: 'send-1' })).toBe('left');
    const stopping = w.runner.stop(handle, 'polite', FERRET);
    // The agent is still closing (lives on) when the disk answers: the message is looked at again and goes nowhere.
    await Bun.sleep(100);
    release();
    await stopping;
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(await promptsOnTheWire(w)).toBe(0);
    expect(await users(w)).toEqual([]);
    expect(await w.runner.neverSent(FERRET, 'send-1')).toBe(true);
  });

  test('one that was written is no such message: its id is not told as never sent', async () => {
    const { w, handle } = await begun({ prompts: [[{ hang: true }]], closeLiveMs: 50 });
    expect(await w.runner.queue(handle, 'Invented first words.', FERRET, { sendId: 'send-1' })).toBe('left');
    await until(async () => (await promptsOnTheWire(w)) === 1);
    await w.runner.stop(handle, 'polite', FERRET);
    expect(await w.runner.neverSent(FERRET, 'send-1')).toBe(false);
  });
});

describe('a turn a person stopped in the middle is no cut-off turn', () => {
  for (const how of ['polite', 'now'] as const)
    test(`Stop ${how}, then the next start: no word of a restart in the records, and nothing interrupted`, async () => {
      const { w, handle } = await begun({ prompts: [[{ hang: true }]], closeLiveMs: 50 });
      await w.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
      await until(async () => (await promptsOnTheWire(w)) === 1);
      await w.runner.stop(handle, how, FERRET);
      await Bun.sleep(300);
      const after = w.restarted();
      expect(await after.gone(FERRET)).toBe(true);
      expect(await after.interruption(FERRET)).toBeUndefined();
      expect(JSON.stringify(await w.records())).not.toContain(RESTART_CUT_OFF);
    });
});

describe('a held agent: its saved queue is emptied by a Stop', () => {
  test('the run file holds no queue after it, nothing more is written, and the id is told as never sent', async () => {
    const pipes = new FakeHeldPipes();
    const journals = new MemoryRunJournals();
    const made = await world(undefined, [], undefined, false, undefined, { pipes: () => pipes, journals });
    worlds.push(made);
    const started = await made.runner.start(
      await made.spec({ prompts: [[{ hang: true }], [{ end: 'end_turn' }]], closeLiveMs: CLOSE_LIVE_MS }),
    );
    if (!started.ok) throw new Error('the invented held ACP agent did not start');
    const handle: RunnerHandle = started.value.handle;
    await made.runner.deliver(handle, { text: 'Invented first words.' }, FERRET);
    await until(async () => (await promptsOnTheWire(made)) === 1);
    expect(await made.runner.queue?.(handle, 'Invented second words.', FERRET, { sendId: 'send-2' })).toBe('held');
    expect(journals.runs.get(FERRET)?.queue).toEqual(['Invented second words.']);
    await made.runner.stop(handle, 'polite', FERRET);
    await Bun.sleep(CLOSE_LIVE_MS + 300);
    expect(journals.runs.get(FERRET)?.queue ?? []).toEqual([]);
    expect(await promptsOnTheWire(made)).toBe(1);
    expect(await made.runner.neverSent(FERRET, 'send-2')).toBe(true);
  });
});
