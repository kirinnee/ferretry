import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { ACP_TRANSCRIPTS, type AcpRecord, RESTART_CUT_OFF } from '../../contract/index.ts';
import { FERRET, until, type Script, type World, world } from '../support/world.ts';

/**
 * Numbered events (`_meta["ferretry.dev"].seq`) against a fake agent that numbers its updates: every record an update commits carries
 * its position, a resume tells the agent where to pick up (`lastSeq`), and whatever it re-sends at or below that is dropped, so each
 * numbered event reaches the transcript exactly once. An agent that numbers nothing (dsh) is read as it always was.
 */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});
const open = async (): Promise<World> => {
  const made = await world();
  worlds.push(made);
  return made;
};

const text = (message: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: message } });
const tool = { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Run ls', kind: 'execute', status: 'pending' };
const done = { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', rawOutput: 'a.txt' };
const APP = {
  server: 'charts',
  tool: 'plot',
  resourceUri: 'ui://charts/plot.html',
  sha256: 'b'.repeat(64),
  bytes: 900,
};

async function resumed(w: World, runner: World['runner'], script: Script) {
  const result = await runner.resume(await w.spec({ session: 'sess-1', ...script }), 'sess-1');
  if (!result.ok) throw new Error(`resume refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return result.value.handle;
}

describe('every record an update commits carries its seq', () => {
  test('chunks merge under their LAST seq; tool, tool-update and usage records carry their own; runner records carry none', async () => {
    const w = await open();
    const start = await w.runner.start(
      await w.spec({
        prompts: [
          [
            { update: text('hel'), seq: 1 },
            { update: text('lo'), seq: 2 },
            { update: tool, seq: 3 },
            { update: done, seq: 4 },
            { update: { sessionUpdate: 'usage_update', used: 10, size: 100 }, seq: 5 },
            { end: 'end_turn' },
          ],
        ],
      }),
    );
    if (!start.ok) throw new Error('start refused');
    handles.push([w, start.value.handle]);
    await w.runner.deliver(start.value.handle, { text: 'go' });
    await until(async () => (await w.runner.look(start.value.handle))?.atPrompt === true);
    const records = await w.records();
    expect(records.map(record => [record.kind, record.seq])).toEqual([
      ['user', undefined],
      ['turn', undefined],
      ['assistant', 2],
      ['tool', 3],
      ['tool-update', 4],
      ['usage', 5],
      ['usage', undefined],
      ['turn', undefined],
    ]);
    expect(records[2]).toMatchObject({ text: 'hello' });
  });

  test('an agent that sends no seq writes records with none, exactly as before', async () => {
    const w = await open();
    const start = await w.runner.start(await w.spec({ prompts: [[{ update: text('plain') }, { end: 'end_turn' }]] }));
    if (!start.ok) throw new Error('start refused');
    handles.push([w, start.value.handle]);
    await w.runner.deliver(start.value.handle, { text: 'go' });
    await until(async () => (await w.runner.look(start.value.handle))?.atPrompt === true);
    for (const record of await w.records()) expect('seq' in record).toBe(false);
  });

  test("an app and a compaction named in _meta become their own records, under the update's seq", async () => {
    const w = await open();
    const start = await w.runner.start(
      await w.spec({
        prompts: [
          [
            { update: tool, seq: 1 },
            { update: done, seq: 2, meta: { app: APP } },
            // Not a standard update kind: it is the `_meta` that says what it is.
            {
              update: { sessionUpdate: 'ferretry_compaction' },
              seq: 3,
              meta: { compaction: { trigger: 'auto', tokensBefore: 90_000, tokensAfter: 8_000 } },
            },
            { end: 'end_turn' },
          ],
        ],
      }),
    );
    if (!start.ok) throw new Error('start refused');
    handles.push([w, start.value.handle]);
    await w.runner.deliver(start.value.handle, { text: 'go' });
    await until(async () => (await w.runner.look(start.value.handle))?.atPrompt === true);
    const records = await w.records();
    const called = records.find(record => record.kind === 'tool');
    expect(called?.id).toMatch(/^[0-9a-f]{32}$/u);
    expect(records.find(record => record.kind === 'app')).toMatchObject({ id: called?.id, seq: 2, app: APP });
    expect(records.find(record => record.kind === 'compaction')).toEqual({
      v: 1,
      at: expect.any(String),
      kind: 'compaction',
      seq: 3,
      trigger: 'auto',
      tokensBefore: 90_000,
      tokensAfter: 8_000,
    });
  });

  test('a compaction with no token counts is recorded with only what the agent said', async () => {
    const w = await open();
    const start = await w.runner.start(
      await w.spec({
        prompts: [
          [
            { update: { sessionUpdate: 'ferretry_compaction' }, seq: 1, meta: { compaction: { trigger: 'overflow' } } },
            { end: 'end_turn' },
          ],
        ],
      }),
    );
    if (!start.ok) throw new Error('start refused');
    handles.push([w, start.value.handle]);
    await w.runner.deliver(start.value.handle, { text: 'go' });
    await until(async () => (await w.runner.look(start.value.handle))?.atPrompt === true);
    expect((await w.records()).find(record => record.kind === 'compaction')).toEqual({
      v: 1,
      at: expect.any(String),
      kind: 'compaction',
      seq: 1,
      trigger: 'overflow',
    });
  });

  test('a repeated seq inside one live session is dropped: the same event is never written twice', async () => {
    const w = await open();
    const start = await w.runner.start(
      await w.spec({
        prompts: [
          [
            { update: tool, seq: 1 },
            { update: tool, seq: 1 },
            { update: done, seq: 2 },
            { update: done, seq: 2 },
            { end: 'end_turn' },
          ],
        ],
      }),
    );
    if (!start.ok) throw new Error('start refused');
    handles.push([w, start.value.handle]);
    await w.runner.deliver(start.value.handle, { text: 'go' });
    await until(async () => (await w.runner.look(start.value.handle))?.atPrompt === true);
    expect((await w.records()).filter(record => record.kind === 'tool' || record.kind === 'tool-update')).toHaveLength(
      2,
    );
  });
});

describe('a resume picks up where the transcript stops', () => {
  const JOURNAL = [
    { seq: 1, update: tool },
    { seq: 2, update: done },
    { seq: 3, update: text('after the cut') },
  ];

  test('it names the highest recorded seq as lastSeq, and drops every re-sent update at or below it', async () => {
    const w = await open();
    const first = await w.runner.start(
      await w.spec({ prompts: [[{ update: tool, seq: 1 }, { update: done, seq: 2 }, { end: 'end_turn' }]] }),
    );
    if (!first.ok) throw new Error('start refused');
    await w.runner.deliver(first.value.handle, { text: 'one' });
    await until(async () => (await w.runner.look(first.value.handle))?.atPrompt === true);
    await w.runner.stop(first.value.handle, 'now');
    const before = (await w.records()).length;

    // An agent that ignores lastSeq and re-sends everything: only seq 3 is new.
    const handle = await resumed(w, w.restarted(), { journal: JOURNAL, resendAll: true });
    await Bun.sleep(150);
    expect(JSON.parse(await w.received())._meta).toEqual({ 'ferretry.dev': { lastSeq: 2 } });
    const records = await w.records();
    expect(records.filter(record => record.kind === 'tool')).toHaveLength(1);
    expect(records.filter(record => record.kind === 'tool-update')).toHaveLength(1);
    // seq 3 is a message chunk: it is merged and written when the message ends, so nothing new is committed yet.
    expect(records).toHaveLength(before);
    await w.runner.stop(handle, 'now');
  });

  test('an agent that honours lastSeq re-sends only what follows it, and it lands once', async () => {
    const w = await open();
    const first = await w.runner.start(
      await w.spec({ prompts: [[{ update: tool, seq: 1 }, { update: done, seq: 2 }, { end: 'end_turn' }]] }),
    );
    if (!first.ok) throw new Error('start refused');
    await w.runner.deliver(first.value.handle, { text: 'one' });
    await until(async () => (await w.runner.look(first.value.handle))?.atPrompt === true);
    await w.runner.stop(first.value.handle, 'now');

    const journal = [...JOURNAL, { seq: 4, update: { ...tool, toolCallId: 'tc-2' } }];
    const after = w.restarted();
    const handle = await resumed(w, after, { journal });
    await until(async () => (await w.records()).some(record => record.kind === 'tool' && record.seq === 4));
    const records = await w.records();
    const calls = records.filter(record => record.kind === 'tool');
    expect(calls.map(record => record.seq)).toEqual([1, 4]);
    expect(new Set(calls.map(record => record.id)).size).toBe(2);
    for (const call of calls) expect(call.id).toMatch(/^[0-9a-f]{32}$/u);
    expect(records.find(record => record.kind === 'assistant')).toMatchObject({ text: 'after the cut', seq: 3 });
    await after.stop(handle, 'now');
  });

  test('a session that numbered nothing is resumed with no _meta at all', async () => {
    const w = await open();
    const handle = await resumed(w, w.runner, {});
    expect(JSON.parse(await w.received())).not.toHaveProperty('_meta');
    await w.runner.stop(handle, 'now');
  });

  test('a restart that cut a turn off is still said, and the numbered records around it are neither lost nor doubled', async () => {
    const w = await open();
    const first = await w.runner.start(
      await w.spec({ prompts: [[{ update: tool, seq: 1 }, { update: done, seq: 2 }, { hang: true }]] }),
    );
    if (!first.ok) throw new Error('start refused');
    handles.push([w, first.value.handle]);
    await w.runner.deliver(first.value.handle, { text: 'long job' });
    await until(async () => (await w.records()).some(record => record.kind === 'tool-update'));
    // The daemon dies mid-turn: a new runner holds no agent, and the pending marker proves the cut.
    const after = w.restarted();
    expect(await after.interruption(FERRET)).toBe(RESTART_CUT_OFF);
    const handle = await resumed(w, after, { journal: JOURNAL, resendAll: true });
    await Bun.sleep(150);
    const records = await w.records();
    expect(records.filter(record => record.kind === 'turn' && record.state === 'aborted')).toHaveLength(1);
    expect(records.find(record => record.kind === 'turn' && record.state === 'aborted')).toMatchObject({
      cause: 'daemon-restart',
    });
    expect(records.filter(record => record.kind === 'error' && record.message === RESTART_CUT_OFF)).toHaveLength(1);
    expect(records.filter(record => record.kind === 'tool')).toHaveLength(1);
    expect(records.filter(record => record.kind === 'tool-update')).toHaveLength(1);
    expect(JSON.parse(await w.received())._meta).toEqual({ 'ferretry.dev': { lastSeq: 2 } });
    await after.stop(handle, 'now');
  });
});

const RESENT = [
  { seq: 1, update: tool },
  { seq: 2, update: done },
  { seq: 3, update: text('after the cut') },
];

describe('a resume after a transcript tail with no numbered record', () => {
  test('a prompt over 1 MiB pushes the numbered records out of the tail read, and lastSeq is still the highest seq', async () => {
    const w = await open();
    const first = await w.runner.start(
      await w.spec({
        prompts: [[{ update: tool, seq: 1 }, { update: done, seq: 2 }, { end: 'end_turn' }], [{ end: 'end_turn' }]],
      }),
    );
    if (!first.ok) throw new Error('start refused');
    await w.runner.deliver(first.value.handle, { text: 'one' });
    await until(async () => (await w.runner.look(first.value.handle))?.atPrompt === true);
    await w.runner.deliver(first.value.handle, { text: 'y'.repeat(1_300_000) });
    await until(async () => (await w.runner.look(first.value.handle))?.atPrompt === true);
    await w.runner.stop(first.value.handle, 'now');

    const handle = await resumed(w, w.restarted(), { journal: RESENT, resendAll: true });
    await Bun.sleep(150);
    expect(JSON.parse(await w.received())._meta).toEqual({ 'ferretry.dev': { lastSeq: 2 } });
    // The re-sent tool and tool-update (seq 1, 2) are dropped, not doubled. The whole file is read: its tail holds no numbered record.
    const records = (await w.state.records(ACP_TRANSCRIPTS, w.transcripts.nameOf(FERRET, 'sess-1')))
      .records as AcpRecord[];
    expect(records.some(record => record.kind === 'user' && record.text.length > 1_000_000)).toBe(true);
    expect((await w.records()).every(record => record.seq === undefined)).toBe(true);
    expect(records.filter(record => record.kind === 'tool')).toHaveLength(1);
    expect(records.filter(record => record.kind === 'tool-update')).toHaveLength(1);
    await w.runner.stop(handle, 'now');
  });
});

describe('a permission request during the resume handshake', () => {
  const ASK = {
    toolCall: { toolCallId: 'tc-9', title: 'Run ls', kind: 'execute', rawInput: { command: 'ls' } },
    options: [
      { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
    ],
  };

  test('is refused, as before, so the handshake is not stalled (the test timeout bounds it); no dialog is held', async () => {
    const w = await open();
    const handle = await resumed(w, w.runner, { resumePermission: ASK, journal: RESENT });
    const log = await Bun.file(w.logPath).text();
    expect(log).toContain('"resumePermissionAnswer":{"error":');
    expect((await w.runner.look(handle))?.permission).toBeFalsy();
    await w.runner.stop(handle, 'now');
  });

  test('seq dedupe still works in the same resume', async () => {
    const w = await open();
    const first = await w.runner.start(
      await w.spec({ prompts: [[{ update: tool, seq: 1 }, { update: done, seq: 2 }, { end: 'end_turn' }]] }),
    );
    if (!first.ok) throw new Error('start refused');
    await w.runner.deliver(first.value.handle, { text: 'one' });
    await until(async () => (await w.runner.look(first.value.handle))?.atPrompt === true);
    await w.runner.stop(first.value.handle, 'now');
    const handle = await resumed(w, w.restarted(), { resumePermission: ASK, journal: RESENT, resendAll: true });
    expect((await w.records()).filter(record => record.kind === 'tool')).toHaveLength(1);
    await w.runner.stop(handle, 'now');
  });
});

describe('a seq that goes backwards once the agent is up', () => {
  test('is dropped and said once, in fixed words', async () => {
    const w = await open();
    const start = await w.runner.start(
      await w.spec({
        prompts: [[{ update: tool, seq: 5 }, { update: done, seq: 3 }, { update: done, seq: 2 }, { end: 'end_turn' }]],
      }),
    );
    if (!start.ok) throw new Error('start refused');
    handles.push([w, start.value.handle]);
    await w.runner.deliver(start.value.handle, { text: 'go' });
    await until(async () => (await w.runner.look(start.value.handle))?.atPrompt === true);
    expect((await w.records()).filter(record => record.kind === 'tool-update')).toHaveLength(0);
    const said = w
      .logLines()
      .split('\n')
      .filter(line => line.includes('numbered an update below'));
    expect(said).toHaveLength(1);
    expect(said[0]).not.toMatch(/[0-9]{1}\b.*seq/);
  });
});
