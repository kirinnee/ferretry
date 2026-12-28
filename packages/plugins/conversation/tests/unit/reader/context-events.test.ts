import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { type HarnessTranscriptBytes, HarnessTranscriptReplaced } from '@ferretry/core-ferrets/contract';
import { registerReader } from '../../../daemon/reader/index.ts';
import {
  CONTEXT_PAGE_BYTES,
  ContextEventReads,
  type ContextEventStream,
  type ContextStreamResult,
  targetOf,
} from '../../../daemon/reader/lib/context-events.ts';
import { MAX_EVENTS_WINDOW_BYTES, readTranscriptEventsFrom } from '../../../daemon/reader/lib/session/events-stream.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';

/**
 * The context read of a transcript: numbers and short masked names, read forward a bounded page at a time. Fixtures are
 * invented records shaped like Claude's and Codex's own; the vault is one fixture secret.
 */

const correlate = (value: string): string =>
  BigInt(`0x${createHmac('sha256', 'invented-test-key').update(value).digest('hex')}`).toString();
const SECRET = 'hunter2';
const mask = (text: string): string => text.replaceAll(SECRET, '[redacted]');
const stamp = (n: number): string => new Date(Date.UTC(2026, 1, 1) + n * 1_000).toISOString();

const user = (n: number, text: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `u-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: text },
  });

const assistant = (n: number, id: string, blocks: readonly object[], usage?: object): string =>
  JSON.stringify({
    type: 'assistant',
    uuid: `a-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { id, role: 'assistant', model: 'claude-sonnet-5-5', content: blocks, ...(usage ? { usage } : {}) },
  });

const toolResult = (n: number, callId: string, output: string): string =>
  JSON.stringify({
    type: 'user',
    uuid: `r-${String(n)}`,
    timestamp: stamp(n),
    sessionId: 's1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, content: output }] },
  });

const USAGE = {
  input_tokens: 12,
  output_tokens: 340,
  cache_read_input_tokens: 40_000,
  cache_creation_input_tokens: 5_000,
  cache_creation: { ephemeral_5m_input_tokens: 5_000, ephemeral_1h_input_tokens: 0 },
};

const conversation = (): string[] => [
  user(1, 'please run the deploy'),
  assistant(2, 'm-1', [{ type: 'text', text: 'running it' }]),
  assistant(
    3,
    'm-1',
    [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: `deploy --token ${SECRET}\nsecond line` } }],
    USAGE,
  ),
  toolResult(4, 'tool-1', `deployed using ${SECRET}`),
  assistant(
    5,
    'm-2',
    [{ type: 'tool_use', id: 'tool-2', name: 'Read', input: { file_path: '/work/app/handlers.ts' } }],
    USAGE,
  ),
  JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    timestamp: stamp(6),
    sessionId: 's1',
    compactMetadata: { trigger: 'auto', preTokens: 168_000, postTokens: 61_000 },
  }),
];

const encode = (lines: readonly string[]): Uint8Array => new TextEncoder().encode(`${lines.join('\n')}\n`);

class Disk {
  #current: { readonly token: string; readonly bytes: Uint8Array } | undefined;
  #opened = 0;
  offers = true;
  broken = false;
  put(lines: readonly string[]): void {
    this.#opened += 1;
    this.#current = { token: `file-${String(this.#opened)}`, bytes: encode(lines) };
  }
  readonly open = async (): Promise<HarnessTranscriptBytes | undefined | 'unsupported'> => {
    if (!this.offers) return 'unsupported';
    const opened = this.#current;
    if (opened === undefined) return undefined;
    const still = (): boolean => this.#current === opened;
    return {
      format: 'claude',
      file: opened.token,
      size: opened.bytes.byteLength,
      mtimeMs: 1,
      read: async (offset, length) => {
        if (this.broken) throw new Error('read failed');
        if (!still()) throw new HarnessTranscriptReplaced();
        return opened.bytes.slice(offset, offset + length);
      },
      stat: async () => (still() ? { size: opened.bytes.byteLength, mtimeMs: 1 } : undefined),
      close: async () => undefined,
    };
  };
}

const reader = (disk: Disk) =>
  registerReader({
    bytes: disk.open,
    transcripts: async () => undefined,
    exists: async () => true,
    codec: {
      tag: async input => new Uint8Array(createHmac('sha256', 'k').update(input).digest()),
      matches: async () => true,
    },
    redactor: {
      redact: async text => mask(text),
      batch: async work => work({ text: async value => mask(value), data: async value => value }),
    },
    now: () => 0,
  });

const refusal = async (promise: Promise<unknown>) =>
  await promise.then(
    () => undefined,
    (error: unknown) => error as { failure: string },
  );

describe('a request turned away before a model ran', () => {
  const ZERO = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  /** Claude Code's own error record; the words are the same in every row, so only its fields can tell. */
  const own = (
    over: object,
    model = '<synthetic>',
    content: unknown = [{ type: 'text', text: 'Login failed' }],
  ): string =>
    JSON.stringify({
      type: 'assistant',
      uuid: 'a-2',
      timestamp: stamp(2),
      sessionId: 's1',
      isApiErrorMessage: true,
      message: { id: 'm-2', role: 'assistant', model, content, usage: ZERO },
      ...over,
    });
  const answers = async (line: string) => {
    const disk = new Disk();
    disk.put([user(1, 'please go on'), line]);
    return (await reader(disk).contextEvents.page('lead')).events.slice(1);
  };

  test('is known by the reason Claude Code wrote, never by its words, and only for the login, billing and a usage limit', async () => {
    for (const error of ['authentication_failed', 'billing_error', 'rate_limit']) {
      const [answer, ...rest] = await answers(own({ error }));
      expect([answer, rest.length]).toEqual([
        expect.objectContaining({ kind: 'message', role: 'assistant', harness: true, turnedAway: true }),
        0,
      ]);
    }
    expect((await answers(own({ error: 'rate_limit' }, '<synthetic>', 'as one text')))[0]).toHaveProperty('turnedAway');
    const others = [
      own({ error: 'server_error' }),
      own({ error: 'a_new_word' }),
      own({}),
      own({ error: 'authentication_failed', isApiErrorMessage: undefined }),
      // A model that writes the same words, and a record that names a model.
      own({ error: 'authentication_failed' }, 'claude-sonnet-5-5'),
    ];
    for (const line of others) expect((await answers(line))[0]).not.toHaveProperty('turnedAway');
  });

  test('passes on that a model thought, or that a try failed, with no text', async () => {
    const thought = own({ isApiErrorMessage: undefined }, 'claude-sonnet-5-5', [
      { type: 'thinking', thinking: SECRET },
    ]);
    const tried = JSON.stringify({
      type: 'system',
      subtype: 'api_error',
      timestamp: stamp(2),
      sessionId: 's1',
      error: { message: SECRET, status: 529 },
    });
    for (const line of [thought, tried]) {
      const events = await answers(line);
      expect(events.map(event => event.kind)).toEqual(['other']);
      expect(JSON.stringify(events)).not.toContain(SECRET);
    }
  });
});

describe('the context events of a transcript', () => {
  test('carry numbers and short masked names, never message text or result content', async () => {
    const disk = new Disk();
    disk.put(conversation());
    const page = await reader(disk).contextEvents.page('lead');

    expect(page.file).toBe('file-1');
    expect(page.from).toBe(0);
    expect(page.end).toBe(page.size);
    const raw = JSON.stringify(page);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('please run the deploy');
    expect(raw).not.toContain('deployed using');

    const kinds = page.events.map(event => event.kind);
    expect(kinds).toContain('message');
    expect(kinds).toContain('tool-call');
    expect(kinds).toContain('tool-result');
    expect(kinds).toContain('usage');
    expect(kinds).toContain('compaction');

    const call = page.events.find(event => event.kind === 'tool-call' && event.tool === 'Bash');
    const callId = (call as { callId: string }).callId;
    expect(call).toMatchObject({ target: 'deploy', callId: expect.any(String) });
    const read = page.events.find(event => event.kind === 'tool-call' && event.tool === 'Read');
    expect(read).toMatchObject({ target: 'handlers.ts' });
    const result = page.events.find(event => event.kind === 'tool-result');
    expect(result).toMatchObject({ callId, isError: false });
    expect(raw).not.toContain('tool-1');
    expect(raw).not.toContain('m-1');
    expect((result as { bytes: number }).bytes).toBeGreaterThan(0);
    const usage = page.events.find(event => event.kind === 'usage');
    expect(usage).toMatchObject({
      input: 12,
      output: 340,
      cacheRead: 40_000,
      cacheWrite: 5_000,
      cacheWrite5m: 5_000,
      cacheWrite1h: 0,
      contextTokens: 45_012,
      model: 'claude-sonnet-5-5',
      messageId: expect.any(String),
    });
    const compaction = page.events.find(event => event.kind === 'compaction');
    expect(compaction).toMatchObject({ trigger: 'auto', tokensBefore: 168_000, tokensAfter: 61_000 });
    const message = page.events.find(event => event.kind === 'message' && event.role === 'user');
    expect(message).toMatchObject({ harness: false });
  });

  test('read on from a page’s end, in pages the byte bound cuts, and miss no record', async () => {
    const disk = new Disk();
    disk.put(conversation());
    const { contextEvents } = reader(disk);
    const whole = await contextEvents.page('lead');

    const seen: number[] = [];
    let from = 0;
    let file: string | undefined;
    for (let pages = 0; pages < 20 && from < whole.size; pages += 1) {
      const page = await contextEvents.page('lead', { from, maxBytes: 300, ...(file === undefined ? {} : { file }) });
      expect(page.end).toBeGreaterThan(from);
      seen.push(...page.events.map(event => event.offset));
      from = page.end;
      file = page.file;
    }
    expect(from).toBe(whole.size);
    expect(seen).toEqual(whole.events.map(event => event.offset));
  });

  test('refuse a file that is not the one the offsets came from, and an offset past its end', async () => {
    const disk = new Disk();
    disk.put(conversation());
    const { contextEvents } = reader(disk);
    const first = await contextEvents.page('lead');
    disk.put(conversation());

    expect(await refusal(contextEvents.page('lead', { from: first.end, file: first.file }))).toMatchObject({
      failure: 'log_cursor_stale',
    });
    expect(await refusal(contextEvents.page('lead', { from: first.size + 10 }))).toMatchObject({
      failure: 'log_cursor_stale',
    });
  });

  test('say when there is no transcript, when the harness offers no bytes and when a read fails', async () => {
    const disk = new Disk();
    const { contextEvents } = reader(disk);
    expect(await refusal(contextEvents.page('lead'))).toMatchObject({ failure: 'no_transcript' });

    disk.put(conversation());
    disk.broken = true;
    expect(await refusal(contextEvents.page('lead'))).toMatchObject({ failure: 'transcript_unreadable' });

    const entriesOnly = new Disk();
    entriesOnly.offers = false;
    expect(await refusal(reader(entriesOnly).contextEvents.page('lead'))).toMatchObject({ failure: 'unsupported' });
  });

  test('a file replaced under the read is refused as stale, never read as a short page', async () => {
    const replaced = {
      window: () => ({
        next: async () => ({
          batch: { reset: true, events: [], cursor: { byteOffset: 0, pendingBytes: 0 } },
          more: false,
        }),
      }),
    };
    expect(await readTranscriptEventsFrom(replaced as never, 'f', 's', 0, 100)).toBeUndefined();
  });

  test('a record wider than the bound is retried once with the widest window, then reported as stuck', async () => {
    const asked: number[] = [];
    const stuck = {
      window: (_file: string, options: { end?: number }) => {
        asked.push(options.end ?? 0);
        return { next: async () => ({ batch: undefined, more: false }) };
      },
    };
    const read = await readTranscriptEventsFrom(stuck as never, 'f', 's', 10, 100);
    expect(read).toEqual({ events: [], end: 10 });
    expect(asked).toEqual([110, 10 + MAX_EVENTS_WINDOW_BYTES]);

    asked.length = 0;
    await readTranscriptEventsFrom(stuck as never, 'f', 's', 10, MAX_EVENTS_WINDOW_BYTES);
    expect(asked).toEqual([10 + MAX_EVENTS_WINDOW_BYTES]);
  });
});

const at = (extra: object): TranscriptEvent =>
  ({ harness: 'codex', role: 'assistant', byteOffset: 7, byteLength: 9, timestamp: stamp(1), ...extra }) as never;

const projecting = async (events: readonly TranscriptEvent[], maxBytes?: number) => {
  const asked: { from: number; maxBytes: number; file?: string }[] = [];
  const stream: ContextEventStream = {
    events: async (_ferret, query): Promise<ContextStreamResult> => {
      asked.push(query);
      return { kind: 'read', events, from: 0, end: 50, size: 50, file: 'f' };
    },
  };
  const reads = new ContextEventReads(
    stream,
    {
      redact: async text => mask(text),
      batch: async work => work({ text: async value => mask(value), data: async value => value }),
    },
    correlate,
  );
  return { page: await reads.page('lead', maxBytes === undefined ? {} : { maxBytes }), asked };
};

describe('what each kind of transcript event is reduced to', () => {
  test('names what a call acted on, from a path, a URL, a pattern, a command or an argv', () => {
    expect(targetOf({ file_path: '/a/b.ts' })).toBe('b.ts');
    expect(targetOf({ url: 'https://example.test/x\nrest' })).toBeUndefined();
    expect(targetOf({ pattern: 'TODO' })).toBeUndefined();
    expect(targetOf({ command: '  ls -la\nnext' })).toBe('ls');
    expect(targetOf({ cmd: 'bun test' })).toBe('bun');
    expect(targetOf({ command: ['bun', 'test'] })).toBe('bun');
    expect(targetOf({ command: [1, 2] })).toBeUndefined();
    expect(targetOf({ command: 5 })).toBeUndefined();
    expect(targetOf({ other: 'x' })).toBeUndefined();
    expect(targetOf('text')).toBeUndefined();
    expect(targetOf(['a'])).toBeUndefined();
    expect(targetOf(null)).toBeUndefined();
    expect(targetOf({ file_path: '   ' })).toBeUndefined();
  });

  test('keeps every figure a usage record states, a Codex one with no cache write split', async () => {
    const { page } = await projecting([
      at({
        kind: 'usage',
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 900,
          reasoningTokens: 5,
          contextTokens: 1_000,
          contextWindow: 200_000,
          model: 'gpt-6.2-sol',
          sessionTotalTokens: 1_020,
        },
      }),
      at({ kind: 'usage', usage: {} }),
    ]);
    expect(page.events[0]).toMatchObject({
      kind: 'usage',
      harness: 'codex',
      input: 100,
      cacheRead: 900,
      reasoning: 5,
      contextWindow: 200_000,
      sessionTotal: 1_020,
      offset: 7,
      length: 9,
    });
    expect(page.events[0]).not.toHaveProperty('cacheWrite');
    expect(page.events[1]).not.toHaveProperty('model');
  });

  test('sizes a call’s input, a result’s text or content, and a message, and flags harness text', async () => {
    const { page } = await projecting([
      at({ kind: 'tool-call', call: { id: 'c1', name: 'exec_command', input: { cmd: `echo ${SECRET}` } } }),
      at({ kind: 'tool-call', call: { id: 'c2', name: 'mcp__srv__tool', input: { n: 1 } } }),
      at({ kind: 'tool-result', result: { callId: 'c1', content: 'ignored', text: 'abcd', isError: true } }),
      at({ kind: 'tool-result', result: { callId: 'c2', content: { a: 1 }, isError: false } }),
      at({ kind: 'message', role: 'user', text: 'héllo', inputSource: 'harness' }),
      at({ kind: 'reasoning', text: 'thinking', format: 'thinking' }),
    ]);
    expect(page.events).toHaveLength(6);
    expect(page.events[0]).toMatchObject({ tool: 'exec_command', target: 'echo' });
    expect(page.events[1]).not.toHaveProperty('target');
    expect(page.events[2]).toMatchObject({ bytes: 4, isError: true });
    expect(page.events[3]).toMatchObject({ bytes: 7, isError: false });
    expect(page.events[4]).toMatchObject({ role: 'user', bytes: 6, harness: true });
    // Thinking is told as a thing that happened (work was done), never what it says.
    expect(page.events[5]).toMatchObject({ kind: 'other' });
    expect(JSON.stringify(page.events[5])).not.toContain('thinking');
  });

  test('an attachment is no event of its own: it leaves nothing between the two around it', async () => {
    const { page } = await projecting([
      at({ kind: 'turn', state: 'started' }),
      at({ kind: 'attachment', attachment: { name: SECRET } }),
      at({ kind: 'turn', state: 'completed' }),
    ]);
    expect(page.events.map(event => event.kind)).toEqual(['turn', 'turn']);
    expect(JSON.stringify(page.events)).not.toContain(SECRET);
  });

  test('keeps compaction, settings and turn markers, and a record with no timestamp or offset', async () => {
    const { page } = await projecting([
      { harness: 'claude', role: 'system', kind: 'compaction' } as never,
      at({ kind: 'compaction', trigger: 'manual', tokensBefore: 9, tokensAfter: 3 }),
      at({ kind: 'settings', settings: { model: 'm', reasoningEffort: 'high', serviceTier: 'priority' } }),
      at({ kind: 'settings', settings: {} }),
      at({ kind: 'turn', state: 'started', turnId: 'x' }),
      at({ kind: 'turn', state: 'completed' }),
    ]);
    expect(page.events[0]).toMatchObject({ kind: 'compaction', offset: 0, length: 0 });
    expect(page.events[0]).not.toHaveProperty('at');
    expect(page.events[1]).toMatchObject({ trigger: 'manual', tokensBefore: 9, tokensAfter: 3 });
    expect(page.events[2]).toMatchObject({ harness: 'codex', model: 'm', effort: 'high', tier: 'priority' });
    expect(page.events[3]).toMatchObject({ kind: 'settings' });
    expect(page.events[4]).toMatchObject({ state: 'started' });
    expect(page.events[5]).not.toHaveProperty('turnId');
  });

  test('cuts a name to 80 characters after masking and never reads more than a page may', async () => {
    const long = 'x'.repeat(300);
    const { page, asked } = await projecting(
      [at({ kind: 'tool-call', call: { id: 'c', name: 'Read', input: { file_path: long } } })],
      CONTEXT_PAGE_BYTES * 4,
    );
    expect((page.events[0] as { target: string }).target).toHaveLength(80);
    expect(asked[0]?.maxBytes).toBe(CONTEXT_PAGE_BYTES);
  });

  test('masks entire source strings and tool names before any basename, first word or length cut', async () => {
    // Arrange: the secret straddles the old pre-redaction cut; shortening it first would leak its prefix.
    const crossing = `${'a'.repeat(156)}${SECRET}`;
    const { page } = await projecting([
      at({
        kind: 'tool-call',
        call: { id: 'one', name: `Read_${SECRET}`, input: { file_path: `/private/${crossing}` } },
      }),
      at({ kind: 'tool-call', call: { id: 'two', name: 'Bash', input: { command: `${crossing} --token ${SECRET}` } } }),
      at({
        kind: 'tool-call',
        call: { id: 'three', name: 'Fetch', input: { url: `https://example.test/?token=${SECRET}` } },
      }),
      at({ kind: 'tool-call', call: { id: 'four', name: 'Read', input: { file_path: '/private/project/safe.ts' } } }),
    ]);
    // Assert: raw arguments, containing directories, full secrets and truncated secret prefixes never leave.
    const actual = JSON.stringify(page);
    expect(actual).not.toContain(SECRET);
    expect(actual).not.toContain('hunt');
    expect(actual).not.toContain('/private');
    expect(actual).not.toContain('--token');
    expect(actual).not.toContain('https://');
    expect(page.events[0]).toMatchObject({ tool: 'tool' });
    for (const event of page.events.slice(0, 3)) expect(event).not.toHaveProperty('target');
    expect(page.events[3]).toMatchObject({ tool: 'Read', target: 'safe.ts' });
  });
});

test('the projection warns when a parser note replaced an exact request identity', async () => {
  const { page } = await projecting([
    at({
      kind: 'usage',
      messageId: '[base64 data: 600000 bytes at byte 100 of the transcript]',
      usage: { inputTokens: 1 },
    }),
    at({ kind: 'usage', messageId: 'ordinary-request', usage: { inputTokens: 1 } }),
  ]);
  expect(page.events[0]).toMatchObject({ requestIdentityUnavailable: true });
  expect(page.events[1]).not.toHaveProperty('requestIdentityUnavailable');
});

test('an argv command is scrubbed as a whole before exposing its executable', async () => {
  const { page } = await projecting([
    at({ kind: 'tool-call', call: { id: 'argv', name: 'Bash', input: { command: ['bun', '--token', SECRET] } } }),
  ]);
  expect(page.events[0]).toMatchObject({ tool: 'Bash', target: 'bun' });
  expect(JSON.stringify(page)).not.toContain(SECRET);
  expect(JSON.stringify(page)).not.toContain('--token');
});

test('all settings and models are scrubbed before bounding; ids and malformed timestamps never leave', async () => {
  // Arrange
  const input = [
    at({
      kind: 'usage',
      messageId: SECRET,
      turnId: SECRET,
      timestamp: SECRET,
      usage: { model: `${SECRET}${'m'.repeat(300)}`, inputTokens: 1 },
    }),
    at({
      kind: 'settings',
      settings: { model: SECRET, reasoningEffort: `${SECRET}${'e'.repeat(300)}`, serviceTier: SECRET },
    }),
    at({ kind: 'tool-call', call: { id: SECRET, name: 'Read', input: {} } }),
    at({ kind: 'tool-result', result: { callId: SECRET, content: '', isError: false } }),
  ];
  // Act
  const { page } = await projecting(input);
  // Assert
  expect(JSON.stringify(page)).not.toContain(SECRET);
  const usage = page.events[0];
  const settings = page.events[1];
  expect(usage).not.toHaveProperty('turnId');
  expect(usage).not.toHaveProperty('at');
  if (usage?.kind === 'usage') expect(usage.model?.length).toBe(80);
  expect(usage).toMatchObject({
    model: expect.stringMatching(/^\[redacted\]/),
    messageId: expect.stringMatching(/^\d+$/),
  });
  if (settings?.kind === 'settings') expect(settings.effort?.length).toBe(80);
  expect(page.events[2]).toMatchObject({ callId: (page.events[3] as { callId: string }).callId });
});

test('a known secret that happens to be a valid timestamp is masked before projection too', async () => {
  // Arrange
  const secret = stamp(1);
  const subject = new ContextEventReads(
    {
      events: async () => ({
        kind: 'read',
        events: [at({ kind: 'usage', usage: { inputTokens: 1 } })],
        from: 0,
        end: 1,
        size: 1,
        file: 'f',
      }),
    },
    {
      redact: async value => value.replaceAll(secret, '[redacted]'),
      batch: async work =>
        await work({ text: async value => value.replaceAll(secret, '[redacted]'), data: async value => value }),
    },
    correlate,
  );
  // Act
  const actual = await subject.page('lead');
  // Assert
  expect(JSON.stringify(actual)).not.toContain(secret);
  expect(actual.events[0]).not.toHaveProperty('at');
});

describe('what a call acted on, as a key', () => {
  test('equal inputs share a key, different ones do not, and the key names no text', async () => {
    const { page } = await projecting([
      at({ kind: 'tool-call', call: { id: 'a', name: 'Read', input: { file_path: '/p/one/same.ts' } } }),
      at({ kind: 'tool-call', call: { id: 'b', name: 'Edit', input: { file_path: '/p/one/same.ts' } } }),
      at({ kind: 'tool-call', call: { id: 'c', name: 'Read', input: { file_path: '/p/two/same.ts' } } }),
      at({ kind: 'tool-call', call: { id: 'd', name: 'Fetch', input: { url: 'https://example.test/x' } } }),
      at({ kind: 'tool-call', call: { id: 'e', name: 'Bash', input: { command: 'git status --short' } } }),
      at({ kind: 'tool-call', call: { id: 'f', name: 'Bash', input: { command: 'git log' } } }),
      at({ kind: 'tool-call', call: { id: 'g', name: 'Glob', input: { pattern: '*.ts' } } }),
    ]);
    const keys = page.events.map(event => (event as { key?: string }).key);
    expect(keys[0]).toBeDefined();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).toBeDefined();
    expect(keys[4]).not.toBe(keys[5]);
    expect(keys[6]).toBeUndefined();
    const raw = JSON.stringify(page);
    expect(raw).not.toContain('/p/one');
    expect(raw).not.toContain('git status');
    expect(keys[0]).toMatch(/^\d{1,20}$/u);
  });

  test('a Skill call names the skill it loaded', async () => {
    const { page } = await projecting([
      at({ kind: 'tool-call', call: { id: 's', name: 'Skill', input: { skill: 'demo-skill' } } }),
      at({ kind: 'tool-call', call: { id: 't', name: 'Skill', input: { skill: 'not a name!' } } }),
    ]);
    expect(page.events[0]).toMatchObject({ tool: 'Skill', target: 'demo-skill' });
    expect(page.events[1]).not.toHaveProperty('target');
  });
});

describe('which part of a place a call read, and whether a repeat is a repeated read', () => {
  test('two sections of one file are two keys sharing one file hash; a whole-file read has no file hash', async () => {
    const { page } = await projecting([
      at({
        kind: 'tool-call',
        call: { id: 'a', name: 'Read', input: { file_path: '/p/big.ts', offset: 0, limit: 200 } },
      }),
      at({
        kind: 'tool-call',
        call: { id: 'b', name: 'Read', input: { file_path: '/p/big.ts', offset: 200, limit: 200 } },
      }),
      at({
        kind: 'tool-call',
        call: { id: 'c', name: 'Read', input: { file_path: '/p/big.ts', offset: 0, limit: 200 } },
      }),
      at({ kind: 'tool-call', call: { id: 'd', name: 'Read', input: { file_path: '/p/big.ts' } } }),
      at({ kind: 'tool-call', call: { id: 'e', name: 'View', input: { path: '/p/big.ts', view_range: [1, 40] } } }),
      at({ kind: 'tool-call', call: { id: 'f', name: 'View', input: { path: '/p/big.ts', range: 'a-b' } } }),
    ]);
    const calls = page.events as readonly { key?: string; file?: string }[];
    expect(calls[0]?.key).not.toBe(calls[1]?.key);
    expect(calls[2]?.key).toBe(calls[0]?.key);
    expect(calls[0]?.file).toBe(calls[1]?.file);
    expect(calls[3]?.file).toBeUndefined();
    expect(calls[0]?.file).toBe(calls[3]?.key);
    expect(calls[4]?.key).not.toBe(calls[3]?.key);
    expect(calls[5]?.key).not.toBe(calls[4]?.key);
    expect(JSON.stringify(page)).not.toContain('/p/big.ts');
  });

  test('a URL fetch and a provably read-only command are repeatable reads; a state-changing or doubtful command is not', async () => {
    const { page } = await projecting([
      at({ kind: 'tool-call', call: { id: 'a', name: 'WebFetch', input: { url: 'https://example.test/x' } } }),
      at({ kind: 'tool-call', call: { id: 'b', name: 'Bash', input: { command: 'grep -rn needle /p/src' } } }),
      at({ kind: 'tool-call', call: { id: 'c', name: 'Bash', input: { command: 'rm -rf build' } } }),
      at({ kind: 'tool-call', call: { id: 'd', name: 'Bash', input: { command: 'cat a.txt > b.txt' } } }),
      at({
        kind: 'tool-call',
        call: { id: 'e', name: 'exec_command', input: { cmd: 'ls /p/src', workdir: '/p' } },
      }),
      at({ kind: 'tool-call', call: { id: 'f', name: 'Read', input: { file_path: '/p/a.ts' } } }),
      at({ kind: 'tool-call', call: { id: 'g', name: 'mcp__srv__run', input: { command: 'cat a.txt' } } }),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual(['url', 'command', undefined, undefined, 'command', undefined, undefined]);
  });

  test('a process-relative path is not an absolute one', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      // /proc/self/cwd is the caller's folder: never a stable place, with or without a recorded folder.
      run('a', { command: 'cat /proc/self/cwd/README.md' }, 'Bash'),
      run('b', { cmd: 'cat /proc/self/cwd/README.md', workdir: '/p/one' }),
      run('c', { command: 'cat /dev/stdin' }, 'Bash'),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual([undefined, undefined, undefined]);
  });

  test('a command is the same read only in the same folder: a relative one with no known folder is not counted at all', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      run('a', { cmd: 'cat README.md', workdir: '/p/one' }),
      run('b', { cmd: 'cat README.md', workdir: '/p/two' }),
      run('c', { cmd: 'cat README.md', workdir: '/p/one' }),
      run('d', { cmd: 'cat README.md' }),
      run('e', { cmd: 'cat README.md', workdir: 'relative/dir' }),
      run('f', { command: 'ls' }, 'Bash'),
      run('g', { command: 'ls /p/one' }, 'Bash'),
      run('h', { command: 'ls /p/one' }, 'Bash'),
      run('i', { command: 'cat /p/one/README.md' }, 'Bash'),
      run('j', { cmd: 'tree -o listing.txt', workdir: '/p/one' }),
      run('k', { cmd: 'uniq in.txt out.txt', workdir: '/p/one' }),
    ]);
    const calls = page.events as readonly { key?: string; access?: string }[];
    // The same text in two folders is two reads; the same folder again is the same read.
    expect(calls[0]?.key).not.toBe(calls[1]?.key);
    expect(calls[2]?.key).toBe(calls[0]?.key);
    expect(calls.slice(0, 3).map(call => call.access)).toEqual(['command', 'command', 'command']);
    // No folder named, or a relative one: the folder is unknown, so it is no repeatable read.
    expect(calls[3]?.access).toBeUndefined();
    expect(calls[4]?.access).toBeUndefined();
    expect(calls[5]?.access).toBeUndefined();
    // A command that names its place outright reads the same wherever it runs.
    expect(calls[6]?.access).toBe('command');
    expect(calls[7]?.key).toBe(calls[6]?.key);
    expect(calls[8]?.access).toBe('command');
    // A reader's write mode is never a repeatable read, whatever the folder.
    expect(calls[9]?.access).toBeUndefined();
    expect(calls[10]?.access).toBeUndefined();
    expect(JSON.stringify(page)).not.toContain('/p/one');
  });

  test('argv calls keep their argument boundaries and are never a repeatable read; the recorded folder is kept exactly', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      run('a', { cmd: ['grep', 'needle /tmp/a.txt', '/tmp/b.txt'], workdir: '/tmp' }),
      run('b', { cmd: ['grep', 'needle', '/tmp/a.txt', '/tmp/b.txt'], workdir: '/tmp' }),
      run('c', { command: ['grep', 'needle /tmp/a.txt', '/tmp/b.txt'] }, 'Bash'),
      run('d', { command: ['grep', 'needle', '/tmp/a.txt', '/tmp/b.txt'] }, 'Bash'),
      run('e', { cmd: 'cat README.md', workdir: '/tmp/project' }),
      run('f', { cmd: 'cat README.md', workdir: '/tmp/project ' }),
      run('g', { cmd: 'cat README.md', workdir: '/tmp/project' }),
    ]);
    const calls = page.events as readonly { key?: string; access?: string }[];
    expect(calls.slice(0, 4).map(call => call.access)).toEqual([undefined, undefined, undefined, undefined]);
    expect(calls[0]?.key).not.toBe(calls[1]?.key);
    expect(calls[2]?.key).not.toBe(calls[3]?.key);
    expect(calls[4]?.key).not.toBe(calls[5]?.key);
    expect(calls[6]?.key).toBe(calls[4]?.key);
  });

  test('no git form is ever a repeatable read, even with the folder recorded', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      run('a', { cmd: 'git --no-optional-locks diff --stat', workdir: '/p' }),
      run('b', { cmd: 'git log --oneline -5', workdir: '/p' }),
      run('c', { cmd: 'git show HEAD', workdir: '/p' }),
      run('d', { command: 'git --no-optional-locks -C /p diff --cached' }, 'Bash'),
      run('e', { command: 'git -C /p log -p' }, 'Bash'),
      run('f', { command: 'git -C /p blame README.md' }, 'Bash'),
      run('g', { cmd: 'git --no-optional-locks status --short', workdir: '/p' }),
      run('h', { command: 'git -C /p ls-files' }, 'Bash'),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual(access.map(() => undefined));
    expect(access).toHaveLength(8);
  });

  test('no git command is a repeatable read, and a process-relative recorded folder is no known folder', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      run('a', { cmd: 'git --no-optional-locks status --short', workdir: '/p' }),
      run('b', { command: 'git --no-optional-locks -C /p status' }, 'Bash'),
      run('c', { cmd: 'git -C /p ls-files', workdir: '/p' }),
      run('d', { cmd: 'git --no-lazy-fetch --no-pager cat-file -p HEAD', workdir: '/p' }),
      // The recorded folder must itself be a stable absolute path.
      run('e', { cmd: 'cat README.md', workdir: '/proc/self/cwd' }),
      run('f', { cmd: 'cat README.md', workdir: '/proc/1234/cwd' }),
      run('g', { cmd: 'cat README.md', workdir: '/dev/fd/3' }),
      run('h', { cmd: 'cat README.md', workdir: '/p/../proc/self/cwd' }),
      run('i', { cmd: 'cat README.md', workdir: '/p//one' }),
      run('j', { cmd: 'cat README.md', workdir: '/p/./one' }),
      run('k', { cmd: 'cat README.md', workdir: '/p/one' }),
      run('l', { cmd: 'cat README.md', workdir: '/p/one/' }),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'command',
      'command',
    ]);
  });

  test('no sort, no rg, and a process path is never a repeatable read, even from a stable folder', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      run('a', { cmd: 'cat /proc/self/stat', workdir: '/p/one' }),
      run('b', { cmd: 'cat /dev/stdin', workdir: '/p/one' }),
      run('c', { cmd: 'cat /p/../README.md', workdir: '/p/one' }),
      run('d', { cmd: 'sort -rn counts.txt', workdir: '/p/one' }),
      run('e', { command: 'rg needle /p/src' }, 'Bash'),
      run('f', { cmd: 'rg needle /p/src', workdir: '/p/one' }),
      run('g', { cmd: 'cat README.md', workdir: '/p/one' }),
      run('h', { command: 'grep -rn needle /p/src' }, 'Bash'),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, 'command', 'command']);
  });

  test('a relative operand is resolved against the recorded folder before the process-path check', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      run('a', { cmd: 'cat proc/self/stat', workdir: '/' }),
      run('b', { cmd: 'cat fd/3', workdir: '/dev' }),
      run('c', { cmd: 'cat ../proc/self/stat', workdir: '/p' }),
      run('d', { cmd: 'cat proc/self/stat', workdir: '/p' }),
      run('e', { cmd: 'cat ../README.md', workdir: '/p/one' }),
      run('f', { cmd: 'uniq /p/a.txt', workdir: '/p' }),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual([undefined, undefined, undefined, 'command', 'command', undefined]);
  });

  test('a write spelled so the shell hides it, or a search that reaches outside its named places, is no repeatable read', async () => {
    const run = (id: string, input: object, name = 'exec_command') =>
      at({ kind: 'tool-call', call: { id, name, input } });
    const { page } = await projecting([
      // With a recorded folder: ANSI-C quoted writer options and a quoted option are never counted.
      run('a', { cmd: "sort $'-o' out.txt in.txt", workdir: '/p/one' }),
      run('b', { cmd: "sort $'--output=out.txt' in.txt", workdir: '/p/one' }),
      run('c', { cmd: "sort '-o' out.txt in.txt", workdir: '/p/one' }),
      run('d', { cmd: 'grep --fil=123 /p/a /p/b', workdir: '/p/one' }),
      run('e', { cmd: 'rg --ignore-file=ignore.txt needle /p/src', workdir: '/p/one' }),
      // With no folder: an option that reads a file, or a search with no path, is not independent of the folder.
      run('f', { command: 'rg -f /tmp/p.txt' }, 'Bash'),
      run('g', { command: 'grep -f 123 /tmp/in.txt' }, 'Bash'),
      run('h', { command: 'rg --ignore-file=ignore.txt needle /p/src' }, 'Bash'),
      run('i', { command: "sort $'-o' out.txt /p/in.txt" }, 'Bash'),
      // And the plain reads still count.
      run('j', { command: 'grep -rn needle /p/src' }, 'Bash'),
      run('k', { cmd: 'head -n 5 counts.txt', workdir: '/p/one' }),
      // A shell wrapper is never classified: its quoting belongs to the outer shell.
      run('l', { cmd: ['bash', '-lc', 'cat /p/a.txt'], workdir: '/p/one' }),
      run('m', { command: `bash -c "cat '/tmp/$PWD/x'"` }, 'Bash'),
      run('n', { command: 'rg --files src /tmp/shared' }, 'Bash'),
    ]);
    const access = page.events.map(event => (event as { access?: string }).access);
    expect(access).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'command',
      'command',
      undefined,
      undefined,
      undefined,
    ]);
  });
});
