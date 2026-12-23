import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ACP_PENDING, ACP_TRANSCRIPTS } from '../../contract/index.ts';
import { FERRET, until, type World, world } from '../support/world.ts';

/** `AcpApi.written`: the runner says when nothing more will be written to a record file, the late final reply included. */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});

const chunk = (message: string) => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text: message },
});

describe('a ferret whose conversation log cannot be written', () => {
  test('says so in its live readout while it fails, and the records are in the file, in order, once the disk takes them', async () => {
    const w = await world();
    worlds.push(w);
    const append = w.state.append.bind(w.state);
    let refusing = true;
    (w.state as { append: unknown }).append = async (...args: Parameters<typeof append>) => {
      if (refusing) throw Object.assign(new Error('/a/path: no space'), { code: 'ENOSPC' });
      return await append(...args);
    };
    const started = await w.runner.start(await w.spec({ prompts: [[{ update: chunk('hello') }]] }));
    if (!started.ok) throw new Error(w.logLines());
    handles.push([w, started.value.handle]);
    await w.runner.deliver(started.value.handle, { text: 'go' });
    await until(
      async () => (await w.runner.look(started.value.handle))?.status?.startsWith('conversation log') === true,
    );
    expect((await w.runner.look(started.value.handle))?.status).toBe('conversation log not written: ENOSPC');
    refusing = false;
    await until(async () => (await w.runner.look(started.value.handle))?.status === undefined);
    const name = w.transcripts.nameOf(FERRET, 'sess-1');
    await w.transcripts.settled(name);
    const records = [...(await w.state.records(ACP_TRANSCRIPTS, name)).records] as { kind: string; text?: string }[];
    expect(records.map(record => record.kind)).toEqual(['user', 'turn', 'assistant', 'turn']);
    expect(records.some(record => record.kind === 'gap')).toBe(false);
  });
});

describe('a message whose agent ends before it was handed over', () => {
  test('is never written as received: the record is what proves a message arrived', async () => {
    const w = await world();
    worlds.push(w);
    // The turn is noted down before the prompt is sent, on a disk that answers only after the agent has died.
    const write = w.state.write.bind(w.state);
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    (w.state as { write: unknown }).write = async (...args: Parameters<typeof write>) => {
      if (args[0].name === ACP_PENDING.name) await held;
      return await write(...args);
    };
    const started = await w.runner.start(await w.spec({ prompts: [[{ update: chunk('hello') }]] }));
    if (!started.ok) throw new Error(w.logLines());
    const { handle } = started.value;
    handles.push([w, handle]);
    await w.runner.deliver(handle, { text: 'delete nothing, please' });
    // Busy at once, though nothing is recorded yet: a second message is not typed over the first.
    expect((await w.runner.look(handle))?.working).toBe(true);
    process.kill(-(w.pids()[0] as number), 'SIGKILL');
    await until(async () => !(await w.runner.alive(handle)));
    release();
    await w.runner.stop(handle, 'polite');

    expect(await w.methods()).not.toContain('session/prompt');
    const records = await w.records();
    expect(records.filter(record => record.kind === 'user')).toEqual([]);
    expect(records.at(-1)).toMatchObject({ kind: 'turn', state: 'aborted', cause: 'agent-exited' });
  });
});

describe('when a record file has been written to its end', () => {
  test('the final reply that is still in the write queue when the agent ends is in the file before it says so', async () => {
    const w = await world();
    worlds.push(w);
    // A disk that is slow: every append lands 80 ms after it was asked.
    const append = w.state.append.bind(w.state);
    (w.state as { append: unknown }).append = async (...args: Parameters<typeof append>) => {
      await new Promise(resolve => setTimeout(resolve, 80));
      return await append(...args);
    };
    const started = await w.runner.start(await w.spec({ prompts: [[{ update: chunk('last words') }, { crash: 3 }]] }));
    if (!started.ok) throw new Error(w.logLines());
    handles.push([w, started.value.handle]);
    const file = w.state.pathOf(ACP_TRANSCRIPTS, w.transcripts.nameOf(FERRET, 'sess-1'));
    await w.runner.deliver(started.value.handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(started.value.handle)));

    await w.runner.written(FERRET, file);

    const records = await w.state.records(ACP_TRANSCRIPTS, w.transcripts.nameOf(FERRET, 'sess-1'));
    expect(records.records.some(record => (record as { text?: string }).text === 'last words')).toBe(true);
    expect(records.records.at(-1)).toMatchObject({ kind: 'turn', state: 'aborted', cause: 'agent-exited' });
  });

  test('a polite stop returns only when the agent has written its last records', async () => {
    const w = await world();
    worlds.push(w);
    const append = w.state.append.bind(w.state);
    (w.state as { append: unknown }).append = async (...args: Parameters<typeof append>) => {
      await new Promise(resolve => setTimeout(resolve, 80));
      return await append(...args);
    };
    const started = await w.runner.start(
      await w.spec({ prompts: [[{ update: chunk('before the stop') }, { crash: 3 }]] }),
    );
    if (!started.ok) throw new Error(w.logLines());
    await w.runner.deliver(started.value.handle, { text: 'go' });
    await until(async () => !(await w.runner.alive(started.value.handle)));
    await w.runner.stop(started.value.handle, 'polite');
    const records = await w.state.records(ACP_TRANSCRIPTS, w.transcripts.nameOf(FERRET, 'sess-1'));
    expect(records.records.at(-1)).toMatchObject({ kind: 'turn', state: 'aborted', cause: 'agent-exited' });
  });

  test('a file nothing is writing to is settled at once, and a file of a running agent waits for it to end', async () => {
    const w = await world();
    worlds.push(w);
    expect(await Promise.race([w.runner.written(FERRET, '/state/acp/none'), Bun.sleep(500).then(() => 'late')])).toBe(
      undefined,
    );
    const started = await w.runner.start(await w.spec({ prompts: [[]] }));
    if (!started.ok) throw new Error(w.logLines());
    handles.push([w, started.value.handle]);
    const file = w.state.pathOf(ACP_TRANSCRIPTS, w.transcripts.nameOf(FERRET, 'sess-1'));
    let done = false;
    void w.runner.written(FERRET, file).then(() => (done = true));
    await Bun.sleep(100);
    expect(done).toBe(false);
    await w.runner.stop(started.value.handle, 'now');
    await until(() => done);
  });
});
