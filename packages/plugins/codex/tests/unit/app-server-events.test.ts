import { describe, expect, test } from 'bun:test';
import { homedir, hostname, userInfo } from 'node:os';
import {
  type CodexEvent,
  type CodexMessage,
  parseServerMessage,
  parseQueueAddReply,
  parseThreadReply,
  parseTurnStartReply,
} from '../../daemon/lib/app-server/events.ts';
import { fixtureLines } from '../support/app-server-fixtures.ts';

const parse = (value: unknown): CodexMessage => parseServerMessage(JSON.stringify(value));
const THREAD = '01a28372-0000-7000-8000-000000000001';
const TURN = '01a28372-0000-7000-8000-000000000002';

/** Narrow a parse to an event, failing loudly with what it really was. */
const event = (message: CodexMessage): CodexEvent => {
  if (
    message.type === 'ignored' ||
    message.type === 'wire-error' ||
    message.type === 'reply' ||
    message.type === 'rpc-error'
  )
    throw new Error(`expected an event, got ${JSON.stringify(message)}`);
  return message;
};

describe('every line the pinned 0.174.0 server wrote parses to what it is', () => {
  const kinds = (name: 'stream' | 'interrupt' | 'approval-decline') =>
    fixtureLines(name).map(line => {
      const message = parseServerMessage(line);
      return message.type === 'ignored' ? `ignored:${message.method}` : message.type;
    });

  test('a streamed reply: ids, order and nothing unexplained', () => {
    expect(kinds('stream')).toEqual([
      'reply',
      'ignored:configWarning',
      'ignored:remoteControl/status/changed',
      'reply',
      'thread-started',
      'ignored:warning',
      'reply',
      'thread-status',
      'turn-started',
      'item-started',
      'item-completed',
      'item-started',
      ...Array<string>(9).fill('agent-delta'),
      'item-completed',
      'token-usage',
      'rate-limits',
      'ignored:thread/readState/changed',
      'thread-status',
      'turn-completed',
    ]);
  });

  test('no line of any recording is a wire error', () => {
    for (const name of ['stream', 'interrupt', 'approval-decline'] as const)
      for (const line of fixtureLines(name)) expect(parseServerMessage(line).type).not.toBe('wire-error');
  });

  test('the deltas carry the thread, turn and item they belong to, and join to the whole sentence', () => {
    const parsed = fixtureLines('stream').map(parseServerMessage);
    const deltas = parsed.filter(message => message.type === 'agent-delta');
    expect(deltas.length).toBe(9);
    for (const delta of deltas) {
      expect(delta.threadId).toMatch(/^[0-9a-f-]{36}$/u);
      expect(delta.turnId).toMatch(/^[0-9a-f-]{36}$/u);
      expect(delta.itemId).toBe('msg_fix1');
      expect(delta.at).toBeGreaterThan(1_700_000_000_000);
    }
    expect(deltas.map(delta => delta.delta).join('')).toBe('The quick brown fox jumps over the lazy dog');
    const done = parsed.filter(message => message.type === 'item-completed' && message.itemType === 'agentMessage');
    expect(done.map(item => (item as { text?: string }).text)).toEqual(['The quick brown fox jumps over the lazy dog']);
  });

  test('a thread status says active, then idle, with its flags', () => {
    const statuses = fixtureLines('approval-decline')
      .map(parseServerMessage)
      .filter(message => message.type === 'thread-status')
      .map(message => `${message.status}:${message.flags.join('+')}`);
    expect(statuses).toEqual(['active:', 'active:waitingOnApproval', 'active:', 'idle:']);
  });

  test('the approval request is a server request with its JSON-RPC id, and its resolution names the same id', () => {
    const parsed = fixtureLines('approval-decline').map(parseServerMessage);
    const asked = parsed.find(message => message.type === 'approval-requested');
    const resolved = parsed.find(message => message.type === 'request-resolved');
    expect(asked).toMatchObject({
      type: 'approval-requested',
      approval: 'command',
      rpcId: 0,
      itemId: 'call_msg_fix3',
      summary: "/usr/bin/zsh -lc 'echo fixture-approval'",
      decisions: ['accept', 'acceptWithExecpolicyAmendment', 'cancel'],
    });
    expect(resolved).toMatchObject({ type: 'request-resolved', rpcId: 0 });
    expect((asked as { threadId: string }).threadId).toBe((resolved as { threadId: string }).threadId);
  });

  test('token usage and the (empty) rate limits', () => {
    const parsed = fixtureLines('approval-decline').map(parseServerMessage);
    expect(parsed.find(message => message.type === 'token-usage')).toMatchObject({
      total: { total: 25, input: 20, cachedInput: 0, output: 5, reasoningOutput: 0 },
      last: { total: 25 },
      contextWindow: 258_400,
    });
    expect(parsed.find(message => message.type === 'rate-limits')).toMatchObject({
      threadId: null,
      rateLimits: { limitId: 'codex' },
    });
  });

  test('an interrupted turn ends as interrupted', () => {
    const done = fixtureLines('interrupt')
      .map(parseServerMessage)
      .find(message => message.type === 'turn-completed');
    expect(done).toMatchObject({ type: 'turn-completed', status: 'interrupted' });
  });

  test('the replies to our own requests are replies, with their ids', () => {
    const replies = fixtureLines('stream')
      .map(parseServerMessage)
      .filter(message => message.type === 'reply');
    expect(replies.map(reply => reply.rpcId)).toEqual([1, 2, 3]);
  });

  test('the reply to thread/start is a snapshot of an idle thread, and turn/start names the turn', () => {
    const reply = (id: number) =>
      fixtureLines('stream')
        .map(line => JSON.parse(line) as { id?: number; result?: unknown })
        .find(line => line.id === id && line.result !== undefined)?.result;
    const [started, turn] = [reply(2), reply(3)];
    expect(parseThreadReply(started)).toMatchObject({ type: 'thread-snapshot', status: 'idle', flags: [] });
    expect(parseTurnStartReply(turn)).toMatchObject({ type: 'turn-accepted', status: 'inProgress' });
  });
});

describe('a recording carries nothing of the machine that made it', () => {
  test('no hostname, installation id, home folder or user name is left in any fixture', () => {
    const own = [hostname(), userInfo().username, homedir()];
    for (const name of ['stream', 'interrupt', 'approval-decline'] as const) {
      const text = fixtureLines(name).join('\n');
      for (const secret of own) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/\bip-\d+-\d+-\d+-\d+\b/u);
      for (const line of fixtureLines(name)) {
        const message = JSON.parse(line) as {
          method?: string;
          params?: { serverName?: string; installationId?: string };
        };
        if (message.method === 'remoteControl/status/changed')
          expect(message.params).toMatchObject({
            serverName: 'fixture-host',
            installationId: '00000000-0000-4000-8000-000000000000',
          });
      }
    }
  });
});

describe('a resumed thread says where it stands', () => {
  const turn = (id: string, status: string) => ({ id, status });
  test('the newest turn still in progress is the active one, and the flags travel with the status', () => {
    expect(
      parseThreadReply({
        thread: {
          id: THREAD,
          status: { type: 'active', activeFlags: ['waitingOnApproval'] },
          turns: [turn('t1', 'completed'), turn('t2', 'inProgress'), turn('t3', 'inProgress')],
        },
      }),
    ).toEqual({
      type: 'thread-snapshot',
      threadId: THREAD,
      status: 'active',
      flags: ['waitingOnApproval'],
      activeTurnId: 't3',
    });
  });

  test('with no turn in progress there is no active turn', () => {
    expect(
      parseThreadReply({ thread: { id: THREAD, status: { type: 'notLoaded' }, turns: [turn('t1', 'interrupted')] } }),
    ).toEqual({
      type: 'thread-snapshot',
      threadId: THREAD,
      status: 'notLoaded',
      flags: [],
    });
  });
});

describe('a queued message', () => {
  test('the reply to thread/queue/add names the submission and echoes our message id', () => {
    expect(
      parseQueueAddReply({
        queuedSubmission: { id: 'q-1', clientUserMessageId: 'c-1', input: [], responsesapiClientMetadata: null },
      }),
    ).toEqual({ type: 'queued', submissionId: 'q-1', clientUserMessageId: 'c-1' });
  });

  test('a reply that does not name one is a wire error', () => {
    expect(parseQueueAddReply({ queuedSubmission: {} })).toEqual({
      type: 'wire-error',
      reason: 'queuedSubmission.id, queuedSubmission.clientUserMessageId',
    });
  });
});

describe('what is not understood is said, never thrown', () => {
  test('a method this client does not read is ignored, with its name', () => {
    expect(parse({ method: 'mcpServer/startupStatus/updated', params: { anything: 1 } })).toEqual({
      type: 'ignored',
      method: 'mcpServer/startupStatus/updated',
      request: false,
    });
  });

  test('a server REQUEST this client does not read is ignored but flagged, with its id (it still wants an answer)', () => {
    expect(parse({ method: 'account/chatgptAuthTokens/refresh', id: 'abc', params: {} })).toEqual({
      type: 'ignored',
      method: 'account/chatgptAuthTokens/refresh',
      request: true,
      rpcId: 'abc',
    });
  });

  test('a used field of the wrong type is a wire error naming the method and the field, never the value', () => {
    const result = parse({
      method: 'item/agentMessage/delta',
      params: { threadId: THREAD, turnId: 7, itemId: 'i', delta: 'SECRET-WORDS' },
    });
    expect(result).toMatchObject({ type: 'wire-error', method: 'item/agentMessage/delta', reason: 'turnId' });
    expect(JSON.stringify(result)).not.toContain('SECRET-WORDS');
  });

  test('a request with a bad field is a wire error that keeps its id', () => {
    expect(
      parse({ method: 'item/commandExecution/requestApproval', id: 5, params: { threadId: THREAD } }),
    ).toMatchObject({
      type: 'wire-error',
      method: 'item/commandExecution/requestApproval',
      rpcId: 5,
      reason: 'turnId, itemId',
    });
  });

  test('missing params is a wire error at the root of params, not a crash', () => {
    expect(parse({ method: 'turn/started' })).toMatchObject({
      type: 'wire-error',
      method: 'turn/started',
      reason: '(root)',
    });
  });

  test('not JSON, not an object, and neither a method nor an id are wire errors', () => {
    expect(parseServerMessage('{oops')).toEqual({ type: 'wire-error', reason: 'not JSON' });
    expect(parseServerMessage('42')).toMatchObject({ type: 'wire-error', reason: '(root)' });
    expect(parse({ params: {} })).toEqual({ type: 'wire-error', reason: 'neither a method nor an id' });
  });

  test('a reply with neither result nor error is a wire error with its id', () => {
    expect(parse({ id: 9 })).toEqual({ type: 'wire-error', reason: 'a reply with neither result nor error', rpcId: 9 });
  });

  test('an error reply is an rpc-error, with or without a code or message', () => {
    expect(parse({ id: 3, error: { code: -32600, message: 'bad' } })).toEqual({
      type: 'rpc-error',
      rpcId: 3,
      code: -32600,
      message: 'bad',
    });
    expect(parse({ id: 3, error: {} })).toEqual({
      type: 'rpc-error',
      rpcId: 3,
      message: 'the server refused the request',
    });
  });

  test('a null result is still a reply (interrupt answers with an empty result)', () => {
    expect(parse({ id: 4, result: null })).toEqual({ type: 'reply', rpcId: 4, result: null });
  });

  test('a bad thread reply or turn reply is a wire error, never a half snapshot', () => {
    expect(parseThreadReply({ thread: { id: 1 } })).toMatchObject({ type: 'wire-error' });
    expect(parseThreadReply(null)).toMatchObject({ type: 'wire-error', reason: '(root)' });
    expect(parseTurnStartReply({})).toEqual({ type: 'wire-error', reason: 'turn' });
  });
});

describe('the notifications, one by one', () => {
  test('thread/started and thread/status/changed', () => {
    expect(parse({ method: 'thread/started', params: { thread: { id: THREAD } } })).toEqual({
      type: 'thread-started',
      threadId: THREAD,
    });
    expect(
      parse({ method: 'thread/status/changed', params: { threadId: THREAD, status: { type: 'systemError' } } }),
    ).toEqual({
      type: 'thread-status',
      threadId: THREAD,
      status: 'systemError',
      flags: [],
    });
    expect(
      parse({
        method: 'thread/status/changed',
        params: { threadId: THREAD, status: { type: 'active', activeFlags: ['waitingOnUserInput'] } },
      }),
    ).toMatchObject({ status: 'active', flags: ['waitingOnUserInput'] });
  });

  test('a status the client does not know is a wire error (the channel degrades, it does not guess)', () => {
    expect(
      parse({ method: 'thread/status/changed', params: { threadId: THREAD, status: { type: 'hibernating' } } }),
    ).toMatchObject({
      type: 'wire-error',
      method: 'thread/status/changed',
    });
  });

  test('turn/started and turn/completed, with and without an error', () => {
    expect(
      parse({ method: 'turn/started', params: { threadId: THREAD, turn: { id: TURN, status: 'inProgress' } } }),
    ).toEqual({
      type: 'turn-started',
      threadId: THREAD,
      turnId: TURN,
    });
    expect(
      parse({
        method: 'turn/completed',
        params: { threadId: THREAD, turn: { id: TURN, status: 'completed', error: null } },
      }),
    ).toEqual({
      type: 'turn-completed',
      threadId: THREAD,
      turnId: TURN,
      status: 'completed',
    });
    expect(
      parse({
        method: 'turn/completed',
        params: { threadId: THREAD, turn: { id: TURN, status: 'failed', error: { message: 'boom' } } },
      }),
    ).toMatchObject({ status: 'failed', error: 'boom' });
  });

  test('item events carry the item tag; only an agent message carries text; phase is passed when present', () => {
    expect(
      parse({
        method: 'item/started',
        params: { threadId: THREAD, turnId: TURN, item: { type: 'commandExecution', id: 'c1', text: 'ignored' } },
      }),
    ).toEqual({ type: 'item-started', threadId: THREAD, turnId: TURN, itemId: 'c1', itemType: 'commandExecution' });
    expect(
      parse({
        method: 'item/completed',
        params: {
          threadId: THREAD,
          turnId: TURN,
          item: { type: 'agentMessage', id: 'm1', text: 'hi', phase: 'final_answer' },
        },
      }),
    ).toEqual({
      type: 'item-completed',
      threadId: THREAD,
      turnId: TURN,
      itemId: 'm1',
      itemType: 'agentMessage',
      text: 'hi',
      phase: 'final_answer',
    });
    expect(
      parse({
        method: 'item/started',
        params: { threadId: THREAD, turnId: TURN, item: { type: 'agentMessage', id: 'm1', phase: null } },
      }),
    ).toEqual({ type: 'item-started', threadId: THREAD, turnId: TURN, itemId: 'm1', itemType: 'agentMessage' });
  });

  test('rate limits keep only what the server said, and carry no thread', () => {
    const window = { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_800_000_000 };
    expect(
      parse({
        method: 'account/rateLimits/updated',
        params: {
          rateLimits: {
            limitId: 'codex',
            primary: window,
            secondary: { ...window, windowDurationMins: null, resetsAt: null },
            planType: 'plus',
            rateLimitReachedType: 'rate_limit_reached',
          },
        },
      }),
    ).toEqual({
      type: 'rate-limits',
      threadId: null,
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 12.5, windowMinutes: 300, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 12.5, windowMinutes: null, resetsAt: null },
        planType: 'plus',
        reachedType: 'rate_limit_reached',
      },
    });
    expect(
      parse({
        method: 'account/rateLimits/updated',
        params: {
          rateLimits: { limitId: null, primary: null, secondary: null, planType: null, rateLimitReachedType: null },
        },
      }),
    ).toEqual({ type: 'rate-limits', threadId: null, rateLimits: {} });
  });

  test('a turn error names its thread, turn and whether the server will retry', () => {
    expect(
      parse({
        method: 'error',
        params: { threadId: THREAD, turnId: TURN, willRetry: true, error: { message: 'overloaded' } },
      }),
    ).toEqual({ type: 'turn-error', threadId: THREAD, turnId: TURN, message: 'overloaded', willRetry: true });
  });

  test('thread/queue/changed names only the thread', () => {
    expect(parse({ method: 'thread/queue/changed', params: { threadId: THREAD } })).toEqual({
      type: 'queue-changed',
      threadId: THREAD,
    });
  });

  test('serverRequest/resolved takes a string or a number id', () => {
    expect(parse({ method: 'serverRequest/resolved', params: { threadId: THREAD, requestId: 'r-1' } })).toEqual({
      type: 'request-resolved',
      threadId: THREAD,
      rpcId: 'r-1',
    });
  });

  test("the server's own timestamp is kept as `at`", () => {
    expect(
      parse({ method: 'thread/started', params: { thread: { id: THREAD } }, emittedAtMs: 1_800_000_000_123 }),
    ).toMatchObject({ at: 1_800_000_000_123 });
  });
});

describe('the four kinds of question', () => {
  const base = { threadId: THREAD, turnId: TURN, itemId: 'call-1' };

  test('a command approval: the command, else the reason, else a fixed words; one line; bounded; decisions by name', () => {
    const ask = (params: object) =>
      event(parse({ method: 'item/commandExecution/requestApproval', id: 1, params: { ...base, ...params } }));
    expect(ask({ command: 'ls\n  -la', reason: 'r' })).toMatchObject({
      approval: 'command',
      summary: 'ls -la',
      rpcId: 1,
    });
    expect(ask({ command: null, reason: 'needs network' })).toMatchObject({ summary: 'needs network' });
    expect(ask({ command: '   ', reason: null })).toMatchObject({ summary: 'Run a command' });
    expect((ask({ command: 'x'.repeat(5000) }) as { summary: string }).summary).toHaveLength(1000);
    expect(
      ask({ command: 'x', availableDecisions: ['accept', {}, { applyNetworkPolicyAmendment: {} }] }),
    ).toMatchObject({
      decisions: ['accept', '', 'applyNetworkPolicyAmendment'],
    });
    expect(ask({ command: 'x' })).not.toHaveProperty('decisions');
  });

  test('a file-change approval: the reason, else the grant root, else fixed words', () => {
    const ask = (params: object) =>
      event(parse({ method: 'item/fileChange/requestApproval', id: 'f', params: { ...base, ...params } }));
    expect(ask({ reason: 'write config' })).toMatchObject({
      approval: 'file-change',
      summary: 'write config',
      rpcId: 'f',
    });
    expect(ask({ grantRoot: '/work' })).toMatchObject({ summary: 'Write under /work' });
    expect(ask({})).toMatchObject({ summary: 'Change files' });
  });

  test('a permissions approval: the reason, else fixed words', () => {
    const ask = (reason: string | null) =>
      event(parse({ method: 'item/permissions/requestApproval', id: 2, params: { ...base, reason } }));
    expect(ask('network please')).toMatchObject({ approval: 'permission', summary: 'network please' });
    expect(ask(null)).toMatchObject({ summary: 'Extra permissions' });
  });

  test('a user-input request: the first question, else its header, else fixed words', () => {
    const ask = (questions: object[]) =>
      event(parse({ method: 'item/tool/requestUserInput', id: 3, params: { ...base, questions } }));
    expect(ask([{ header: 'H', question: 'Which branch?' }])).toMatchObject({
      approval: 'user-input',
      summary: 'Which branch?',
    });
    expect(ask([{ header: 'Branch', question: '' }])).toMatchObject({ summary: 'Branch' });
    expect(ask([])).toMatchObject({ summary: 'A question' });
  });
});
