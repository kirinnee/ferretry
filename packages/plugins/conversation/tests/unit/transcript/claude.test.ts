import { describe, it } from 'bun:test';
import should from 'should';
import { portableConversationRows } from '../../../daemon/reader/lib/session/digest.ts';
import { ClaudeTranscriptParser } from '../../../daemon/reader/lib/transcript/claude.ts';
import { transcriptTurnPhase } from '../../../daemon/turns/lib/policy.ts';
import fixture from '../../fixtures/transcript/claude.jsonl' with { type: 'text' };
import compactionFixture from '../../fixtures/transcript/claude-compaction.jsonl' with { type: 'text' };
(await import('@ferretry/plugin-claude-code/contract/testing')).forkInputs(new ClaudeTranscriptParser());

describe('ClaudeTranscriptParser', () => {
  it('should normalize the synthetic fixture into the common event model', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();

    // Act
    const actual = subject.parse({ text: fixture, source: 'claude.jsonl', observedAt: '2026-01-02T03:04:12.000Z' });

    // Assert
    should(actual.issues).have.length(0);
    should(actual.events).have.length(13);
    should(actual.observedInputs.map(input => input.text)).deepEqual([
      'Please inspect the synthetic fixture.',
      'The fixture includes an image.',
      'Continue with the synthetic case.',
    ]);
    should(actual.events.map(event => event.kind)).deepEqual([
      'message',
      'message',
      'attachment',
      'reasoning',
      'message',
      'tool-call',
      'usage',
      'tool-result',
      'message',
      'turn',
      'message',
      'attachment',
      'error',
    ]);
    should(actual.events[0]).containDeep({
      harness: 'claude',
      role: 'user',
      text: 'Please inspect the synthetic fixture.',
    });
    should(actual.events[2]).containDeep({ kind: 'attachment', attachment: { kind: 'image', name: 'fixture.png' } });
    should(actual.events[3]).containDeep({ kind: 'reasoning', stopReason: 'tool_use' });
    should(actual.events[5]).containDeep({
      kind: 'tool-call',
      call: { id: 'tool-question', name: 'AskUserQuestion', questions: [{ question: 'Which synthetic option?' }] },
    });
    should(actual.events[6]).containDeep({
      kind: 'usage',
      usage: { inputTokens: 12, outputTokens: 4, contextTokens: 17, model: 'claude-synthetic' },
    });
    should(actual.events[7]).containDeep({
      kind: 'tool-result',
      role: 'tool',
      result: { callId: 'tool-question', text: 'Alpha selected.', isError: false },
    });
    should(actual.events[10]).containDeep({ kind: 'message', role: 'user', inputSource: 'native-queue' });
    should(actual.events[12]).containDeep({ error: { code: 'fixture_error', recoverable: true } });
  });

  it('should keep valid blocks while reporting malformed and unsupported blocks', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const input = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'still valid' },
          { type: 'tool_use', name: 'Bash' },
          { type: 'future_block', value: true },
        ],
      },
    };

    // Act
    const actual = subject.parseRecord(input, { line: 4 });

    // Assert
    should(actual.events).have.length(1);
    should(actual.events[0]).containDeep({ kind: 'message', text: 'still valid' });
    should(actual.issues.map(issue => issue.code)).deepEqual(['invalid-record', 'unsupported-record']);
    should(actual.issues.every(issue => issue.line === 4)).be.true();
    should(actual.issues).containDeep([
      { recordType: 'assistant', blockType: 'tool_use' },
      { recordType: 'assistant', blockType: 'future_block' },
    ]);
  });

  it('should model document, file, and in-band error blocks explicitly', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const input = {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'document', name: 'notes.txt', text: 'synthetic notes', media_type: 'text/plain' },
          { type: 'attachment', name: 'archive.bin', uri: 'fixture://archive' },
          { type: 'error', message: 'Synthetic block error.', code: 'block_error' },
        ],
      },
    };

    // Act
    const actual = subject.parseRecord(input);

    // Assert
    should(actual.issues).have.length(0);
    should(actual.events).containDeep([
      { kind: 'attachment', attachment: { kind: 'document', text: 'synthetic notes' } },
      { kind: 'attachment', attachment: { kind: 'file', uri: 'fixture://archive' } },
      { kind: 'error', error: { message: 'Synthetic block error.', code: 'block_error' } },
    ]);
  });

  it('should reject malformed typed records without inventing chat messages', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const cases = [
      {},
      { type: 'system', subtype: 'error', error: {} },
      { type: 'user', message: { role: 'user', content: [null] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: ' ', name: 'Bash' }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ' ' }] } },
    ];

    // Act
    const actual = cases.map(input => subject.parseRecord(input));

    // Assert
    should(actual.every(result => result.events.length === 0)).be.true();
    should(actual.every(result => result.issues[0]?.code === 'invalid-record')).be.true();
  });

  it('should retain the cache-write split a 5-minute and 1-hour write are billed at', () => {
    // Arrange: the retention split is the only evidence that separates two differently priced cache
    // writes, and nothing downstream can recover it from the total.
    const subject = new ClaudeTranscriptParser();
    const input = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [],
        usage: {
          input_tokens: 12,
          output_tokens: 4,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 5,
          cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 1 },
        },
      },
    };

    // Act
    const actual = subject.parseRecord(input);

    // Assert
    should(actual.events[0]).containDeep({
      kind: 'usage',
      usage: { cacheCreationInputTokens: 5, cacheWrite5mInputTokens: 4, cacheWrite1hInputTokens: 1 },
    });
  });

  it('should carry a real Claude call as it is: input 148 uncached, cache read 12,992, context the sum', () => {
    // Anthropic's input_tokens EXCLUDES the cache, so it is already the one meaning (uncached input).
    const subject = new ClaudeTranscriptParser();

    const actual = subject.parseRecord({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [],
        usage: {
          input_tokens: 148,
          output_tokens: 30,
          cache_read_input_tokens: 12_992,
          cache_creation_input_tokens: 0,
        },
      },
    });

    should(actual.events[0]).containDeep({
      kind: 'usage',
      usage: { inputTokens: 148, cachedInputTokens: 12_992, outputTokens: 30, contextTokens: 13_140 },
    });
  });

  it('should leave the cache-write split absent when the harness records no retention detail', () => {
    // Absent is not zero: a consumer must be able to see that it cannot price this write.
    const subject = new ClaudeTranscriptParser();

    const actual = subject.parseRecord({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [],
        usage: { input_tokens: 12, output_tokens: 4, cache_creation_input_tokens: 5 },
      },
    });

    const event = actual.events[0];
    should(event).containDeep({ kind: 'usage', usage: { cacheCreationInputTokens: 5 } });
    should(event?.kind).equal('usage');
    if (event?.kind === 'usage') {
      should(event.usage.cacheWrite5mInputTokens).be.undefined();
      should(event.usage.cacheWrite1hInputTokens).be.undefined();
    }
  });

  it('should suppress an all-zero usage block', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const input = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [],
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    };

    // Act
    const actual = subject.parseRecord(input);

    // Assert
    should(actual.events).be.empty();
    should(actual.issues).be.empty();
  });

  it('should accept only provenance-marked human queue prompts and trusted remote-control URLs', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const queued = (overrides: Record<string, unknown>) => ({
      type: 'attachment',
      attachment: {
        type: 'queued_command',
        prompt: 'Synthetic queued prompt.',
        commandMode: 'prompt',
        origin: { kind: 'human' },
        ...overrides,
      },
    });
    const bridge = (url: unknown) => ({
      type: 'system',
      subtype: 'bridge_status',
      content: 'Remote control prose must not become chat.',
      url,
    });

    // Act
    const rejectedQueues = [
      queued({ commandMode: 'task-notification' }),
      queued({ origin: undefined }),
      queued({ origin: { kind: 'task' } }),
      queued({ prompt: '   ' }),
    ].map(record => subject.parseRecord(record));
    const rejectedBridges = [bridge(undefined), bridge('https://example.invalid/code/session')].map(record =>
      subject.parseRecord(record),
    );
    const accepted = subject.parseRecord(queued({}));
    const remote = subject.parseRecord(bridge('https://claude.ai/code/session_synthetic'));

    // Assert
    should(rejectedQueues.every(result => result.events.length === 0)).be.true();
    should(rejectedBridges.every(result => result.events.length === 0)).be.true();
    should(accepted.events).containDeep([
      { role: 'user', kind: 'message', text: 'Synthetic queued prompt.', inputSource: 'native-queue' },
    ]);
    should(remote.events).containDeep([{ role: 'system', kind: 'attachment', attachment: { kind: 'remote-control' } }]);
  });

  it('should reject empty attachments and diagnose partially malformed questions', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const question = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'tool-question',
            name: 'AskUserQuestion',
            input: {
              questions: [
                { question: 'Keep this?', options: [{ label: 'Yes' }, { description: 'missing label' }] },
                { options: [] },
              ],
            },
          },
          { type: 'image', name: 'empty.png' },
        ],
      },
    };

    // Act
    const actual = subject.parseRecord(question);

    // Assert
    should(actual.events).containDeep([
      { kind: 'tool-call', call: { questions: [{ question: 'Keep this?', options: [{ label: 'Yes' }] }] } },
    ]);
    should(actual.issues).containDeep([
      { code: 'invalid-tool-input', recordType: 'assistant', blockType: 'tool_use' },
      { code: 'invalid-record', recordType: 'assistant', blockType: 'image' },
    ]);
  });

  it('should say a question tool call with no usable question at all has no valid questions', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const call = (input: unknown) =>
      subject.parseRecord({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tool-question', name: 'AskUserQuestion', input }],
        },
      });

    // Act
    const actual = [call({}), call({ questions: [{ options: [] }] })];

    // Assert
    for (const result of actual) {
      should(result.issues).containDeep([
        {
          code: 'invalid-tool-input',
          message: 'Claude question tool input has no valid questions',
          recordType: 'assistant',
          blockType: 'tool_use',
        },
      ]);
    }
  });

  it('should report an error block that carries no message, and keep its siblings', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const input = {
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'error', code: 'only_a_code' },
          { type: 'text', text: 'still here' },
        ],
      },
    };

    // Act
    const actual = subject.parseRecord(input, { line: 9 });

    // Assert
    should(actual.events).have.length(1);
    should(actual.events[0]).containDeep({ kind: 'message', text: 'still here' });
    should(actual.issues).containDeep([
      {
        code: 'invalid-record',
        message: 'Claude error block has no message',
        line: 9,
        recordType: 'user',
        blockType: 'error',
      },
    ]);
  });

  it('should extract tool-result text only from strings and typed text blocks', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const result = (content: unknown) =>
      subject.parseRecord({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content }] },
      });

    // Act
    const plain = result('plain output');
    const mixed = result([
      { type: 'image', text: 'image metadata is not tool output' },
      { type: 'text', text: 'typed output' },
    ]);
    const object = result({ type: 'text', text: 'object-shaped content is not a text block list' });

    // Assert
    should(plain.events).containDeep([{ kind: 'tool-result', result: { text: 'plain output' } }]);
    should(mixed.events).containDeep([{ kind: 'tool-result', result: { text: 'typed output' } }]);
    should(object.events).containDeep([{ kind: 'tool-result', result: { text: undefined } }]);
  });

  it('should mark a user record Claude Code wrote itself as harness input, and nothing the person typed', () => {
    // Arrange — the shapes Claude Code writes: a background task finishing (`origin.kind`), a
    // subagent's message, a meta record, the person (`origin.kind: human`), and a record with no
    // origin at all, which every older transcript is.
    const subject = new ClaudeTranscriptParser();
    const user = (extra: Record<string, unknown>, content: unknown) =>
      subject.parseRecord({ type: 'user', message: { role: 'user', content }, ...extra }).events;
    const notification =
      '<task-notification>\n<task-id>bdwjs9ydf</task-id>\n<status>completed</status>\n<summary>Background command "bun test" completed (exit code 0)</summary>\n</task-notification>';

    // Act
    const task = user({ origin: { kind: 'task-notification' } }, notification);
    const peer = user({ origin: { kind: 'peer', from: 'a82fcaa67939ed5ce', name: 'general-purpose' } }, [
      {
        type: 'text',
        text: 'Another Claude session sent a message:\n<agent-message from="a82f">\nDone.\n</agent-message>',
      },
    ]);
    const meta = user({ isMeta: true }, [{ type: 'text', text: '[Image: original 1080x2400]' }]);
    const human = user({ origin: { kind: 'human' } }, 'ship it');
    const plain = user({}, 'ship it too');
    const blankOrigin = user({ origin: { kind: '' } }, 'still mine');
    const result = user({ origin: { kind: 'task-notification' } }, [
      { type: 'tool_result', tool_use_id: 'tool-1', content: 'out' },
    ]);

    // Assert
    should(task).containDeep([{ kind: 'message', role: 'user', inputSource: 'harness', text: notification }]);
    should(peer).containDeep([{ kind: 'message', inputSource: 'harness' }]);
    should(meta).containDeep([{ kind: 'message', inputSource: 'harness' }]);
    for (const events of [human, plain, blankOrigin, result]) should(events[0]).not.have.property('inputSource');
  });
});

describe('ClaudeTranscriptParser compaction summary (&B188)', () => {
  const summaryText = 'This session is being continued from a previous conversation that ran out of context.';

  it('B188 marks every block of a raw isCompactSummary record, and only that record', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const user = (extra: Record<string, unknown>, content: unknown) =>
      subject.parseRecord({ type: 'user', message: { role: 'user', content }, ...extra }).events;

    // Act
    const split = user({ isCompactSummary: true, isVisibleInTranscriptOnly: true }, [
      { type: 'text', text: summaryText },
      { type: 'text', text: 'The messages after this summary are kept verbatim.' },
    ]);
    const plain = user({ isCompactSummary: true }, summaryText);
    const meta = user({ isMeta: true }, [{ type: 'text', text: 'meta' }]);
    const notification = user({ origin: { kind: 'task-notification' } }, 'done');
    const human = user({}, 'ship it');

    // Assert
    should(split.map(event => event.kind)).deepEqual(['message', 'message']);
    for (const event of split) should(event).containDeep({ inputSource: 'harness', compactSummary: true });
    should(plain).containDeep([{ inputSource: 'harness', compactSummary: true }]);
    for (const events of [meta, notification, human]) should(events[0]).not.have.property('compactSummary');
  });

  it('B188 a raw transcript of boundary, split summary and quiet idle reads as an ended turn', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const records: Record<string, unknown>[] = [
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' },
      },
      {
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: { trigger: 'auto', preTokens: 100, durationMs: 1000 },
      },
      {
        type: 'user',
        isCompactSummary: true,
        message: {
          role: 'user',
          content: [
            { type: 'text', text: summaryText },
            { type: 'text', text: 'Continue.' },
          ],
        },
      },
    ];

    // Act
    const events = records.flatMap(record => subject.parseRecord(record).events);

    // Assert
    should(transcriptTurnPhase(events)).equal('ended');
  });
});

describe('ClaudeTranscriptParser compaction boundaries', () => {
  it('should turn a compact_boundary record into a compaction event with the counts it states', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();

    // Act
    const actual = subject.parse({
      text: compactionFixture,
      source: 'claude-compaction.jsonl',
      observedAt: '2026-01-02T03:14:00.000Z',
    });

    // Assert — a count that is not a number, and a record with no metadata, say nothing rather than guess.
    should(actual.issues).have.length(0);
    should(actual.events.map(event => event.kind)).deepEqual([
      'message',
      'usage',
      'compaction',
      'compaction',
      'compaction',
    ]);
    should(actual.events[2]).containDeep({
      role: 'system',
      trigger: 'auto',
      tokensBefore: 150_510,
      tokensAfter: 9_000,
      timestamp: '2026-01-02T03:11:00.000Z',
    });
    should(actual.events[3]).containDeep({ trigger: 'manual' });
    should(actual.events[3]).not.have.property('tokensBefore', 'many');
    should((actual.events[3] as { tokensBefore?: number }).tokensBefore).be.undefined();
    should((actual.events[4] as { trigger?: string }).trigger).be.undefined();
  });
});

describe('ClaudeTranscriptParser: the request snapshots Claude Code writes (&B157)', () => {
  // The shape Claude Code 2.1.317 writes after a tool run: no time, no uuid, only the message it will send again.
  const blob = (message: unknown) => ({ type: 'api-request-blob', hash: 'f'.repeat(64), sessionId: 's1', message });

  it('should draw nothing for a snapshot that repeats a tool call, a result, words or a system reminder', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const call = {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'fy send zoe "Done."' } }],
    };
    const lines = [
      {
        type: 'assistant',
        timestamp: '2026-11-04T10:37:00.000Z',
        uuid: 'u1',
        message: { ...call, id: 'msg_1', model: 'claude', stop_reason: 'tool_use' },
      },
      {
        type: 'user',
        timestamp: '2026-11-04T10:37:01.000Z',
        uuid: 'u2',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'held as an FYI' }],
        },
      },
      blob(call),
      blob({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'held as an FYI' }] }),
      blob({
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder> Today is Tuesday. </system-reminder>' }],
      }),
      blob({ role: 'assistant', content: 'Sent.' }),
    ];

    // Act
    const actual = subject.parse({
      text: lines.map(line => JSON.stringify(line)).join('\n'),
      source: 'claude.jsonl',
      observedAt: '2026-11-04T10:38:00.000Z',
    });

    // Assert — one call and one result, both timed; no untimed copy, no reminder, no input observed twice.
    should(actual.issues).have.length(0);
    const calls = actual.events.flatMap(event => (event.kind === 'tool-call' ? [event] : []));
    const results = actual.events.flatMap(event => (event.kind === 'tool-result' ? [event] : []));
    should(calls).have.length(1);
    should(results).have.length(1);
    // The one result answers the one call: the real one, at its real time.
    should(results[0]?.result.callId).equal(calls[0]?.call.id);
    should(calls[0]?.timestamp).equal('2026-11-04T10:37:00.000Z');
    should(actual.events.filter(event => event.kind === 'message')).have.length(0);
    should(actual.events.every(event => event.timestamp !== undefined)).be.true();
    should(actual.observedInputs).have.length(0);
  });

  it('should draw a queued prompt with a pasted image once, from the drain, when its snapshot repeats it', () => {
    // Arrange — a prompt queued while Claude was busy, drained as content blocks (the shape Claude 2.1.281 writes),
    // then the request snapshot that sends it again.
    const subject = new ClaudeTranscriptParser();
    const prompt = [
      { type: 'text', text: '[Image #5]' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'text', text: 'Bug B23 fix is up.' },
    ];
    const lines = [
      {
        type: 'attachment',
        uuid: 'q1',
        timestamp: '2026-11-04T10:37:05.000Z',
        attachment: {
          type: 'queued_command',
          prompt,
          commandMode: 'prompt',
          origin: { kind: 'human' },
          imagePasteIds: [5],
          timestamp: '2026-11-04T10:37:04.000Z',
        },
      },
      blob({ role: 'user', content: prompt }),
    ];

    // Act
    const actual = subject.parse({
      text: lines.map(line => JSON.stringify(line)).join('\n'),
      source: 'claude.jsonl',
      observedAt: '2026-11-04T10:38:00.000Z',
    });

    // Assert — the words once, the picture once, both from the timed drain; the input observed once.
    should(actual.issues).have.length(0);
    should(actual.events.map(event => event.kind)).deepEqual(['message', 'attachment']);
    should(actual.events).containDeep([
      {
        role: 'user',
        kind: 'message',
        text: '[Image #5]\nBug B23 fix is up.',
        inputSource: 'native-queue',
        timestamp: '2026-11-04T10:37:05.000Z',
      },
      { role: 'user', kind: 'attachment', blockIndex: 1, attachment: { kind: 'image' } },
    ]);
    should(actual.observedInputs.map(input => input.text)).deepEqual(['[Image #5]\nBug B23 fix is up.']);
  });

  it('should give a picture pasted before the words a point of its own, so the conversation still reads', () => {
    // Arrange — image first, then the words: the shape that put both at block 0.
    const subject = new ClaudeTranscriptParser();
    const line = JSON.stringify({
      type: 'attachment',
      uuid: 'q1',
      timestamp: '2026-11-04T10:37:05.000Z',
      attachment: {
        type: 'queued_command',
        prompt: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          { type: 'text', text: 'What is this?' },
        ],
        commandMode: 'prompt',
        origin: { kind: 'human' },
      },
    });
    const bytes = new TextEncoder().encode(`${line}\n`);

    // Act
    const parsed = subject.parse({ bytes, source: 'claude.jsonl', observedAt: '2026-11-04T10:38:00.000Z' });
    const rows = portableConversationRows('s1', {
      file: '/fixture/claude.jsonl',
      reset: false,
      cursor: { byteOffset: bytes.byteLength, pendingBytes: 0, nextLine: 2 },
      ...parsed,
    });

    // Assert — the picture at block 0, the words at block 1, and the conversation reads them both.
    should(parsed.events.map(event => [event.kind, event.blockIndex])).deepEqual([
      ['message', 1],
      ['attachment', 0],
    ]);
    should(rows.length).be.above(0);
  });

  it('should draw a queued prompt that is only a picture, and nothing for blocks it does not know', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();
    const queued = (prompt: unknown) => ({
      type: 'attachment',
      attachment: { type: 'queued_command', prompt, commandMode: 'prompt', origin: { kind: 'human' } },
    });

    // Act
    const picture = subject.parseRecord(
      queued([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]),
    );
    const unknown = subject.parseRecord(queued([{ type: 'text', text: '  ' }, 'Go on.', null, { type: 'mystery' }]));

    // Assert
    should(picture.events.map(event => event.kind)).deepEqual(['attachment']);
    should(unknown.events).containDeep([{ kind: 'message', text: 'Go on.' }]);
    should(unknown.events).have.length(1);
  });

  it('should recognise a snapshot alone and say nothing about it', () => {
    // Arrange
    const subject = new ClaudeTranscriptParser();

    // Act
    const actual = subject.parseRecord(blob({ role: 'user', content: 'Please go on.' }));

    // Assert
    should(actual).deepEqual({ events: [], issues: [], recognized: true });
  });
});
