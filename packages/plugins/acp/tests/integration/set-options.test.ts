import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { FERRET, until, type Script, type World, world } from '../support/world.ts';

/**
 * Changing the options of a LIVE ACP session (`setOptions`), against the fake agent: what is sent, what is counted, and when
 * nothing is sent at all. What counts is what the agent returns as current; an option it does not report is absent.
 */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});

async function started(script: Script = {}) {
  const made = await world();
  worlds.push(made);
  const result = await made.runner.start(await made.spec(script));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${made.logLines()}`);
  handles.push([made, result.value.handle]);
  return { w: made, handle: result.value.handle };
}

const setCalls = async (w: World) =>
  (await w.methods()).filter(method => method === 'session/set_config_option').length;

describe('setOptions on an idle agent', () => {
  test('sends one set per option and answers what the agent reports as current', async () => {
    const { w } = await started({ setAnswer: 'echo' });
    const outcome = await w.runner.setOptions(FERRET, { model: 'm2', thought_level: 'high' });
    expect(outcome).toEqual({ kind: 'set', confirmed: { model: 'm2', thought_level: 'high' } });
    expect(await setCalls(w)).toBe(2);
  });

  test('an agent that answers OK and reports nothing confirms nothing: the answer is not filled in from the request', async () => {
    const { w } = await started({ setAnswer: 'empty' });
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'set', confirmed: {} });
  });

  test('an agent that keeps another model says so, and that is what is answered', async () => {
    const { w } = await started({ setAnswer: 'other' });
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({
      kind: 'set',
      confirmed: { model: 'kept-model' },
    });
  });

  test('an agent that does not know the method is refused, not failed', async () => {
    const { w } = await started({ setAnswer: 'error' });
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'refused' });
  });

  test('an empty change is a look: nothing is sent', async () => {
    const { w } = await started({ setAnswer: 'echo' });
    expect(await w.runner.setOptions(FERRET, {})).toEqual({ kind: 'set', confirmed: {} });
    expect(await setCalls(w)).toBe(0);
  });
});

describe('setOptions when it must not be sent', () => {
  test('a turn is running: busy, and nothing reaches the agent', async () => {
    const { w, handle } = await started({
      setAnswer: 'echo',
      prompts: [[{ wait: 400 }, { end: 'end_turn' }]],
    });
    await w.runner.deliver(handle, { text: 'work' });
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'busy' });
    expect(await setCalls(w)).toBe(0);
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect((await w.runner.setOptions(FERRET, { model: 'm2' })).kind).toBe('set');
  });

  test('a change asked while a delivery waits in its beforeWrite is busy, nothing is sent, and the message arrives once', async () => {
    const { w, handle } = await started({ setAnswer: 'echo', prompts: [[{ end: 'end_turn' }]] });
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let wrote = 0;
    // The delivery has passed its idle look and waits in its `beforeWrite` (where a first turn writes its ledger entry).
    const delivered = w.runner.deliver(handle, {
      text: 'first',
      beforeWrite: async () => {
        await gate;
        wrote += 1;
      },
    });
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'busy' });
    expect(await setCalls(w)).toBe(0);
    release();
    expect(await delivered).toBe('turn-started');
    expect(wrote).toBe(1);
    await until(async () => (await w.records()).some(record => record.kind === 'user'));
    expect((await w.records()).filter(record => record.kind === 'user')).toHaveLength(1);
  });

  test('a message held while the options go through is sent after, never dropped', async () => {
    const { w } = await started({ setAnswer: 'echo', setDelayMs: 300, prompts: [[{ end: 'end_turn' }]] });
    const change = w.runner.setOptions(FERRET, { model: 'm2' });
    expect(await w.runner.send(FERRET, 'held')).toBe('handed');
    expect((await change).kind).toBe('set');
    await until(async () => (await w.records()).some(record => record.kind === 'user' && record.text === 'held'));
  });

  test('a ferret with no live agent: unavailable', async () => {
    const made = await world();
    worlds.push(made);
    expect(await made.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'unavailable' });
  });
});

describe('what the agent says about its models', () => {
  test('is kept after session/new: the model it runs and its list, cleaned and bounded', async () => {
    const many = Array.from({ length: 300 }, (_, index) => ({ modelId: `x${index}`, name: `Model ${index}` }));
    const { w } = await started({
      models: {
        currentModelId: 'm1',
        availableModels: [{ modelId: 'm0', name: 'First\u0000\nline' }, { modelId: 'm0', name: 'dup' }, ...many],
      },
    });
    const models = w.runner.agentModels(FERRET);
    expect(models?.current).toBe('m1');
    expect(models?.available[0]).toEqual({ id: 'm0', name: 'First line' });
    // 200 entries are read; one of them repeats an id and is kept once.
    expect(models?.available.length).toBe(199);
    expect(new Set(models?.available.map(model => model.id)).size).toBe(models?.available.length ?? -1);
  });

  test('follows a confirmed change, and is absent for an agent that listed none', async () => {
    const { w } = await started({
      setAnswer: 'echo',
      models: { currentModelId: 'a', availableModels: [{ modelId: 'a' }] },
    });
    await w.runner.setOptions(FERRET, { model: 'b' });
    expect(w.runner.agentModels(FERRET)?.current).toBe('b');
    const none = await started();
    expect(none.w.runner.agentModels(FERRET)).toBeUndefined();
  });
});

describe('what the agent says it runs, after the start options were sent', () => {
  const models = { currentModelId: 'm1', availableModels: [{ modelId: 'm1' }, { modelId: 'm2' }] };
  const startedWith = async (script: Script) => {
    const made = await world();
    worlds.push(made);
    const result = await made.runner.start(await made.spec({ ...script, models }, { config: { model: 'm2' } }));
    if (!result.ok) throw new Error(`start refused: ${result.error}\n${made.logLines()}`);
    handles.push([made, result.value.handle]);
    return made;
  };

  test('an agent that took the model at start reports it: the ferret that was started on m2 is not said to run m1', async () => {
    const w = await startedWith({ setAnswer: 'echo' });
    expect(w.runner.agentModels?.(FERRET)?.current).toBe('m2');
  });

  test('a model taken at start and not reported leaves no current model, so the record counts', async () => {
    const w = await startedWith({ setAnswer: 'empty' });
    expect(w.runner.agentModels?.(FERRET)?.current).toBeUndefined();
  });

  test('a model the agent refused at start leaves what the agent said it runs', async () => {
    const w = await startedWith({ setAnswer: 'error' });
    expect(w.runner.agentModels?.(FERRET)?.current).toBe('m1');
  });
});

describe('is anything under way (the one answer setOptions and the move gate both read)', () => {
  test('at rest it is idle, and a handle nothing runs has no answer', async () => {
    const { w, handle } = await started({ setAnswer: 'echo' });
    expect(await w.runner.quiet?.(handle, FERRET)).toBe('idle');
    expect(await w.runner.quiet?.('%none' as RunnerHandle, FERRET)).toBeUndefined();
  });

  test('a turn under way is busy, and idle again when it ends', async () => {
    const { w, handle } = await started({ setAnswer: 'echo', prompts: [[{ wait: 300 }, { end: 'end_turn' }]] });
    await w.runner.deliver(handle, { text: 'work' });
    expect(await w.runner.quiet?.(handle, FERRET)).toBe('busy');
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    expect(await w.runner.quiet?.(handle, FERRET)).toBe('idle');
  });

  test('a message held or being written between two turns is busy: a restart there would lose it', async () => {
    const { w, handle } = await started({ setAnswer: 'echo', prompts: [[{ end: 'end_turn' }]] });
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const delivered = w.runner.deliver(handle, { text: 'first', beforeWrite: async () => await gate });
    expect(await w.runner.quiet?.(handle, FERRET)).toBe('busy');
    release();
    await delivered;
    await until(async () => (await w.runner.quiet?.(handle, FERRET)) === 'idle');
  });

  test('an approved extension call runs outside a turn and still counts: busy for the gate and for setOptions, idle once it ends', async () => {
    const { w, handle } = await started({ setAnswer: 'echo' });
    const call = w.runner.request(FERRET, '_ferretry/hang' as never, {}, 400);
    await until(async () => (await w.runner.quiet?.(handle, FERRET)) === 'busy');
    expect(await w.runner.setOptions(FERRET, { model: 'm2' })).toEqual({ kind: 'busy' });
    expect(await setCalls(w)).toBe(0);
    await call;
    expect(await w.runner.quiet?.(handle, FERRET)).toBe('idle');
    expect((await w.runner.setOptions(FERRET, { model: 'm2' })).kind).toBe('set');
  });
});

describe('setOptions while the daemon lets go', () => {
  test('a change on its way when the daemon lets go is busy, never refused (Ferrets would restart the ferret with the new model)', async () => {
    const { w } = await started({ setAnswer: 'echo', setDelayMs: 600 });
    const changing = w.runner.setOptions(FERRET, { model: 'm2' });
    await until(async () => (await w.methods()).includes('session/set_config_option'));
    await w.runner.shutdown();
    expect(await changing).toEqual({ kind: 'busy' });
  });
});
