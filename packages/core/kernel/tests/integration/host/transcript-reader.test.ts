import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { Harnesses, Runners } from '../../../../ferrets/contract/index.ts';
import { FakeHarness, FakeRunner, ferretId } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { ConversationPort, type ConversationApi } from '../../../../../plugins/conversation/contract/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { type TestHost, testHost } from '../../../testing/index.ts';

/**
 * G162 through the daemon: the REAL Ferrets and the REAL Conversation halves, as the generated registry builds them, meet
 * on `FerretHarness.transcriptBytes`. The harness is a fake that proves a Claude transcript as RAW bytes (a tool call,
 * thinking, an image block and a secret in every kind). Conversation parses and masks those bytes itself, so the secret
 * (a word the kernel's redaction knows) is masked in every answer, on every route and on the port, and the bytes
 * themselves are never an answer. Without the bytes a ferret has no transcript (409 `no_transcript`). Each package pins
 * its own end in its unit tier; this file proves the two ends meet.
 *
 * CI only (integration tier). Fixture values only.
 */

const SECRET = 'hunter2-fixture';

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const harnessPlugin = (harness: FakeHarness) =>
  implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
  );
const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

/** The Warden's stand-in: a consumer that `needs` Conversation, as the real one does for `transcriptEvents` and `transcriptLog`. */
const consumer = (taken: { api?: ConversationApi }) =>
  implementDaemon(
    definePlugin({
      id: 'warden',
      title: 'Warden (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      needs: { conversation: ConversationPort },
    }),
    {
      build: ctx => {
        taken.api = ctx.needs.conversation as ConversationApi;
        return {};
      },
    },
  );

const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(24, 0x2f),
]).toString('base64');

/** A Claude conversation with a tool call, thinking, a tool result and an image, the secret in every kind. */
const conversation = (): Uint8Array => {
  const lines = [
    {
      type: 'user',
      uuid: 'u-1',
      timestamp: stamp(1),
      sessionId: 's1',
      message: { role: 'user', content: `please deploy, the token is ${SECRET}` },
    },
    {
      type: 'assistant',
      uuid: 'a-2',
      timestamp: stamp(2),
      sessionId: 's1',
      message: {
        id: 'm-2',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: `the token ${SECRET} must not be echoed`, signature: 'sig' },
          { type: 'text', text: `deploying with ${SECRET}` },
          { type: 'tool_use', id: 'tool-2', name: 'Bash', input: { command: `deploy --token ${SECRET}` } },
        ],
      },
    },
    {
      type: 'user',
      uuid: 'r-3',
      timestamp: stamp(3),
      sessionId: 's1',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tool-2', content: `deployed using ${SECRET}` }],
      },
    },
    {
      type: 'user',
      uuid: 'u-4',
      timestamp: stamp(4),
      sessionId: 's1',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'look at this' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
        ],
      },
    },
  ];
  return new TextEncoder().encode(`${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
};

/** A Claude turn parked on a shell prompt: the newest call has no result yet. */
const parkedOn = (command: string, extra: readonly object[] = [], opened = true): Uint8Array => {
  const asked = {
    type: 'user',
    uuid: 'u-0',
    timestamp: stamp(4),
    sessionId: 's1',
    message: { role: 'user', content: 'please run it' },
  };
  const call = (id: string, name: string, input: object) => ({
    type: 'assistant',
    uuid: `a-${id}`,
    timestamp: stamp(5),
    sessionId: 's1',
    message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  });
  const answer = (id: string) => ({
    type: 'user',
    uuid: `u-${id}`,
    timestamp: stamp(6),
    sessionId: 's1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });
  // What proves the turn's start is an EARLIER assistant message (its call and the result of it); a user message alone does not.
  const before = [call('tool-0', 'Read', { file: 'x' }), answer('tool-0'), asked];
  const lines = [...(opened ? before : [asked]), ...extra, call('tool-9', 'Bash', { command })];
  return new TextEncoder().encode(`${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
};

/** One assistant message (`m-big`) whose blocks are written as records of their own, with a result after each call but the last. */
const longMessage = (reads: number, metas = false, earlier = false): Uint8Array => {
  const block = (id: string, name: string, input: object) => ({
    type: 'assistant',
    uuid: `a-${id}`,
    timestamp: stamp(5),
    sessionId: 's1',
    message: { id: 'm-big', role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  });
  const answer = (id: string) => ({
    type: 'user',
    uuid: `u-${id}`,
    timestamp: stamp(6),
    sessionId: 's1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  });
  /** A harness record the log files as a user message (`isMeta`): a real message holds a dozen of them inside it. */
  const meta = (n: number) => ({
    type: 'user',
    uuid: `meta-${n}`,
    isMeta: true,
    timestamp: stamp(6),
    sessionId: 's1',
    message: { role: 'user', content: `<system-reminder>${n}</system-reminder>` },
  });
  const earlierMessage = [
    {
      type: 'assistant',
      uuid: 'a-e',
      timestamp: stamp(3),
      sessionId: 's1',
      message: { id: 'm-earlier', role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    },
  ];
  const lines = [
    ...(earlier ? earlierMessage : []),
    { type: 'user', uuid: 'u-0', timestamp: stamp(4), sessionId: 's1', message: { role: 'user', content: 'run it' } },
    block('t-old', 'Bash', { command: 'rm -rf ~' }),
    answer('t-old'),
    ...Array.from({ length: reads }, (_, i) => [
      ...(metas ? [meta(i)] : []),
      block(`r${i}`, 'Read', { file: 'x' }),
      answer(`r${i}`),
    ]).flat(),
    block('t-new', 'Bash', { command: 'ls' }),
  ];
  return new TextEncoder().encode(`${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
};

interface World {
  readonly h: TestHost;
  readonly harness: FakeHarness;
  readonly id: string;
  readonly port: { api?: ConversationApi };
}

async function boot(): Promise<World> {
  const harness = new FakeHarness();
  const port: { api?: ConversationApi } = {};
  const h = await testHost({
    plugins: [
      real('ferrets'),
      real('mailbox'),
      real('conversation'),
      harnessPlugin(harness),
      runnerPlugin(new FakeRunner()),
      consumer(port),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    everyDirectory: true,
    secrets: [SECRET],
  });
  const started = await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { folder: '/work/a', prompt: 'Deploy.' },
  });
  expect(started.status).toBe(201);
  await h.settle();
  return { h, harness, id: started.json<{ id: string }>().id, port };
}

const get = async (w: World, route: string, query: Record<string, string> = {}) =>
  await w.h.request('GET', `/v1/ferrets/${w.id}/${route}`, { query });

describe('the Warden’s pending shell call, through the real Ferrets and the real Conversation', () => {
  test('answers the id, the tool and the masked command of the one unanswered shell call, and nothing else of the transcript', async () => {
    const w = await boot();
    const api = w.port.api as ConversationApi;
    const ferret = ferretId(w.id);
    w.harness.bytes.set(ferret, parkedOn('git status'));
    expect(await api.pendingToolUse?.(ferret)).toEqual({
      toolUseId: 'tool-9',
      tool: 'Bash',
      input: { command: 'git status' },
    });
    // A command with a secret reaches the Warden masked, never raw.
    w.harness.bytes.set(ferret, parkedOn(`deploy --token ${SECRET}`));
    const masked = await api.pendingToolUse?.(ferret);
    expect(JSON.stringify(masked)).not.toContain(SECRET);
    expect(masked?.input.command).toContain('*'.repeat(SECRET.length));
    // Byte zero of a readable file does not prove the logical start: first-message prompts remain refused.
    w.harness.bytes.set(ferret, parkedOn('git status', [], false));
    expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    // Replacing the file with a suffix gives that suffix its own byte zero, never a model-message boundary.
    const replaced = new TextDecoder().decode(longMessage(5)).split('\n').slice(-4).join('\n');
    for (const bytes of [replaced, `{ broken json\n${replaced}`, `${replaced}{"type":"assistant"`]) {
      w.harness.bytes.set(ferret, new TextEncoder().encode(bytes));
      expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    }
    // Damage after a genuine earlier model message invalidates otherwise sufficient pending-call evidence.
    const clean = new TextDecoder().decode(parkedOn('git status'));
    for (const damaged of [
      clean.replace('\n', '\n{ broken json\n'),
      `${clean}{ broken json\n`,
      `${clean}{"type":"assistant"`,
    ]) {
      w.harness.bytes.set(ferret, new TextEncoder().encode(damaged));
      expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    }
    w.harness.bytes.set(ferret, new TextEncoder().encode(clean));
    expect(await api.pendingToolUse?.(ferret)).toMatchObject({ toolUseId: 'tool-9' });
    // The reviewer's probe: one assistant message, an unanswered `rm -rf ~`, a hundred answered Reads, then `ls`: the newest 200
    // records start inside the message, so what it did before them is unknown (a result inside the cut proves nothing).
    w.harness.bytes.set(ferret, longMessage(100));
    expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    // The same message with harness meta records (user-role) between its blocks, cut at every offset: a meta record is no start.
    for (const reads of [70, 71, 72, 73, 100, 101])
      for (const earlier of [false, true]) {
        w.harness.bytes.set(ferret, longMessage(reads, true, earlier));
        expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
      }
    // Whole in the window behind a message of an earlier turn, metas and all: its start is in view, and `ls` is the one call waiting.
    w.harness.bytes.set(ferret, longMessage(5, true, true));
    expect(await api.pendingToolUse?.(ferret)).toMatchObject({ toolUseId: 't-new', input: { command: 'ls' } });
    // A user message alone before the message is not independent proof of the logical transcript start.
    w.harness.bytes.set(ferret, longMessage(5));
    expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    // A tail that is NOT the true start still refuses: the same shape, but the file reaches further back than the window (the
    // prompt and the older call are cut off), so only the unproved rule applies, and the window begins inside the message.
    w.harness.bytes.set(ferret, longMessage(150));
    expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    // The same message short enough to be whole in the window, behind an earlier message: its start is in view.
    w.harness.bytes.set(ferret, longMessage(5, false, true));
    expect(await api.pendingToolUse?.(ferret)).toMatchObject({ toolUseId: 't-new', input: { command: 'ls' } });
    // A turn whose call already has its result has nothing pending.
    w.harness.bytes.set(ferret, conversation());
    expect(await api.pendingToolUse?.(ferret)).toBeUndefined();
    await w.h.stop();
  });

  test('answers nothing for a ferret whose harness proves no transcript, or that nobody knows', async () => {
    const w = await boot();
    const api = w.port.api as ConversationApi;
    expect(await api.pendingToolUse?.(ferretId(w.id))).toBeUndefined();
    expect(await api.pendingToolUse?.(ferretId('ghost'))).toBeUndefined();
    await w.h.stop();
  });
});

describe('G162 a ferret’s transcript through the real Ferrets and the real Conversation', () => {
  test('G162 every route renders the tool call, the thinking and the image from the harness bytes, and masks the secret in all of them', async () => {
    // Arrange
    const w = await boot();
    w.harness.bytes.set(ferretId(w.id), conversation());

    // Act
    const logs = await get(w, 'logs');
    const page = await get(w, 'log-page');
    const search = await get(w, 'log-search', { q: 'deploy' });
    const messages = await get(w, 'messages', { limit: '10' });

    // Assert: everything is served, the rows of every kind are there, and the secret is nowhere.
    for (const answer of [logs, page, search, messages]) {
      expect(answer.status).toBe(200);
      expect(answer.body).not.toContain(SECRET);
    }
    expect(logs.body).toContain('Bash');
    expect(logs.body).toContain('assistant/reasoning');
    expect(logs.body).toContain('tool-result');
    expect(logs.body).toContain('fy-image');
    expect(logs.body).toContain('*'.repeat(SECRET.length));
    const log = page.json<{ log: string; file: string }>();
    expect(log.log).toContain('tool-call');
    expect(log.log).toContain('assistant/reasoning');
    expect(log.log).toContain('fy-image');
    expect(search.body).toContain('deploy');
    expect(messages.json<{ messages: { text: string }[] }>().messages.map(m => m.text)).toContain(
      `please deploy, the token is ${'*'.repeat(SECRET.length)}`,
    );
    await w.h.stop();
  });

  test('G162 an image handle the logs print is served by transcript-images', async () => {
    // Arrange
    const w = await boot();
    w.harness.bytes.set(ferretId(w.id), conversation());
    const logs = await get(w, 'logs');
    const handle = /\[fy-image ([0-9a-f]{16}@[0-9.]+) /u.exec(logs.body)?.[1];
    expect(handle).toBeDefined();

    // Act
    const served = await get(w, `transcript-images/${handle as string}`);

    // Assert
    expect(served.status).toBe(200);
    expect(served.body).toContain('image/png');
    await w.h.stop();
  });

  test('G162 an older page is served for its file and refused 409 log_cursor_stale once the harness proves another file', async () => {
    // Arrange
    const w = await boot();
    w.harness.bytes.set(ferretId(w.id), conversation());
    const first = (await get(w, 'log-page', { limit: '2' })).json<{ file: string; start: number }>();

    // Act
    const older = await get(w, 'log-page', { before: String(first.start), file: first.file, limit: '2' });
    w.harness.bytes.set(ferretId(w.id), conversation().slice(0, 100));
    const stale = await get(w, 'log-page', { before: String(first.start), file: first.file, limit: '2' });

    // Assert
    expect(older.status).toBe(200);
    expect(stale.status).toBe(409);
    expect(stale.json<{ code: string }>().code).toBe('log_cursor_stale');
    await w.h.stop();
  });

  test('G162 with no bytes proved, every reader route is 409 no_transcript and none serves an empty page', async () => {
    // Arrange: the harness proves a transcript, then no longer does.
    const w = await boot();
    w.harness.bytes.set(ferretId(w.id), conversation());
    expect((await get(w, 'logs')).status).toBe(200);
    w.harness.bytes.delete(ferretId(w.id));

    // Act
    const answers = [await get(w, 'logs'), await get(w, 'log-page'), await get(w, 'messages')];

    // Assert
    for (const answer of answers) {
      expect(answer.status).toBe(409);
      expect(answer.json<{ code: string }>().code).toBe('no_transcript');
    }
    await w.h.stop();
  });

  test('G162 the reader closes every transcript handle it opens: duplicates at once, the held one when the daemon stops', async () => {
    // Arrange
    const w = await boot();
    const ferret = ferretId(w.id);
    w.harness.bytes.set(ferret, conversation());

    // Act: many reads. The reader keeps a ferret's held handle for a moment (642b3b1f5f), so a burst opens FEW handles, not one
    // per read; what must hold is that none is left open but the one held, and that stop closes it.
    for (let round = 0; round < 3; round += 1) {
      await get(w, 'logs');
      await get(w, 'log-page');
      await get(w, 'messages', { limit: '10' });
    }
    const opened = w.harness.bytesAsked.length;
    const closedWhileRunning = w.harness.bytesClosed.length;

    // Assert: one handle stays open for the ferret, the other opened ones are already closed.
    expect(opened).toBeGreaterThanOrEqual(1);
    expect(opened - closedWhileRunning).toBe(1);
    await w.h.stop();
    expect(w.harness.bytesClosed).toHaveLength(opened);
  });

  test('G162 a replaced transcript closes the handle on the file it replaced', async () => {
    // Arrange
    const w = await boot();
    const ferret = ferretId(w.id);
    w.harness.bytes.set(ferret, conversation());
    await get(w, 'logs');

    // Act
    w.harness.bytes.set(ferret, conversation().slice(0, 200));
    await get(w, 'logs');

    // Assert: still exactly one open handle (the new file's), the old file's was closed.
    expect(w.harness.bytesAsked.length - w.harness.bytesClosed.length).toBe(1);
    await w.h.stop();
    expect(w.harness.bytesClosed).toHaveLength(w.harness.bytesAsked.length);
  });

  test('G162 a port consumer (the Warden’s stand-in) reads events, the log and a page through ConversationApi, masked', async () => {
    // Arrange
    const w = await boot();
    w.harness.bytes.set(ferretId(w.id), conversation());
    const api = w.port.api as ConversationApi;
    const ferret = ferretId(w.id);

    // Act
    const events = await api.transcriptEvents(ferret, { limit: 20 });
    const log = await api.transcriptLog?.(ferret, { limit: 20 });
    const page = await api.logPage(ferret);

    // Assert
    for (const answer of [events, log, page]) {
      expect(answer?.ok).toBe(true);
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    }
    expect(JSON.stringify(events)).toContain('Bash');
    expect(JSON.stringify(log)).toContain('assistant/reasoning');
    await w.h.stop();

    // And a ferret whose harness proves nothing is `not_found` on the port, never an empty answer.
    const bare = await boot();
    const missing = await (bare.port.api as ConversationApi).transcriptEvents(ferretId(bare.id));
    expect(missing.ok).toBe(false);
    await bare.h.stop();
  });
});
