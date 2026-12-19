/** THE RIG'S FAKES: the Codex app-server core keeps the rules the S2 spike measured; the ACP agent answers its method list. */
import { describe, expect, test } from 'bun:test';
import { FakeAcpAgent } from '../../../realworld/bad-network/ferret-tail/fakes/acp-agent.ts';
import { FakeCodexCore, type Frame } from '../../../realworld/bad-network/ferret-tail/fakes/codex-app-server.ts';

const client = (core: FakeCodexCore, name: string): Frame[] => {
  const got: Frame[] = [];
  core.connect(name, frame => void got.push(frame));
  return got;
};
const call = (
  core: FakeCodexCore,
  name: string,
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): void => core.receive(name, JSON.stringify({ id, method, params }));
const methods = (frames: readonly Frame[]): (string | undefined)[] =>
  frames.filter(f => f.method !== undefined).map(f => f.method);
const answer = (frames: readonly Frame[], id: number): Frame | undefined =>
  frames.find(f => f.id === id && f.method === undefined);
const resultOf = <T>(frames: readonly Frame[], id: number): T => answer(frames, id)?.result as T;

describe('the fake Codex app-server', () => {
  const started = (): { core: FakeCodexCore; a: Frame[]; b: Frame[]; thread: string; turn: string } => {
    const core = new FakeCodexCore();
    const a = client(core, 'a');
    const b = client(core, 'b');
    call(core, 'a', 1, 'thread/start');
    const thread = resultOf<{ thread: { id: string } }>(a, 1).thread.id;
    call(core, 'a', 2, 'turn/start', { threadId: thread });
    const turn = resultOf<{ turn: { id: string } }>(a, 2).turn.id;
    call(core, 'b', 3, 'thread/resume', { threadId: thread });
    return { core, a, b, thread, turn };
  };

  test('answers initialize, ignores `initialized`, and refuses a method it does not know', () => {
    // Arrange
    const core = new FakeCodexCore();
    const a = client(core, 'a');
    // Act
    call(core, 'a', 1, 'initialize');
    call(core, 'a', 9, 'initialized');
    call(core, 'a', 2, 'no/such');
    core.receive('a', '{"bad": [}'.replace('[}', '1}'));
    core.receive('ghost', JSON.stringify({ id: 4, method: 'initialize' }));
    // Assert
    expect(resultOf<{ userAgent: string }>(a, 1).userAgent).toContain('fake-codex');
    expect(answer(a, 9)).toBeUndefined();
    expect(answer(a, 2)?.error?.code).toBe(-32601);
    expect(answer(a, 4)).toBeUndefined();
  });

  test('a second turn/start on a running thread returns the SAME turn id (no lock, no queue)', () => {
    // Arrange
    const { core, b, thread, turn } = started();
    // Act
    call(core, 'b', 5, 'turn/start', { threadId: thread });
    // Assert
    expect(resultOf<{ turn: { id: string } }>(b, 5).turn.id).toBe(turn);
  });

  test('resume of a thread that never ran is `no rollout found`; of an unknown one too', () => {
    // Arrange
    const core = new FakeCodexCore();
    const a = client(core, 'a');
    call(core, 'a', 1, 'thread/start');
    const thread = resultOf<{ thread: { id: string } }>(a, 1).thread.id;
    // Act
    call(core, 'a', 2, 'thread/resume', { threadId: thread });
    call(core, 'a', 3, 'thread/resume', { threadId: 'nope' });
    call(core, 'a', 4, 'turn/start', { threadId: 'nope' });
    call(core, 'a', 5, 'thread/read', { threadId: 'nope' });
    // Assert
    expect(answer(a, 2)?.error?.message).toContain('no rollout found');
    expect(answer(a, 3)?.error?.code).toBe(-32600);
    expect(answer(a, 4)?.error?.message).toBe('thread not found');
    expect(answer(a, 5)?.error?.message).toBe('thread not found');
  });

  test('steer and interrupt with the wrong turn id are -32600; the right id interrupts', () => {
    // Arrange
    const { core, a, thread, turn } = started();
    // Act
    call(core, 'a', 6, 'turn/steer', { threadId: thread, expectedTurnId: 'wrong' });
    call(core, 'a', 7, 'turn/interrupt', { threadId: thread, turnId: 'wrong' });
    call(core, 'a', 8, 'turn/interrupt', { threadId: thread, turnId: turn });
    call(core, 'a', 9, 'turn/steer', { threadId: thread, expectedTurnId: turn });
    // Assert
    expect(answer(a, 6)?.error?.code).toBe(-32600);
    expect(answer(a, 7)?.error?.message).toContain('expected active turn id wrong but found');
    expect(answer(a, 8)?.result).toEqual({});
    expect(methods(a)).toContain('turn/completed');
    expect(answer(a, 9)?.error?.message).toContain('but found none');
  });

  test('deltas reach every attached client, a late one gets state and only the deltas after it joined, then the turn completes', () => {
    // Arrange
    const { core, a, b, thread } = started();
    const late = client(core, 'late');
    // Act
    expect(core.advance(thread, ['one', 'two'])).toBe(true);
    call(core, 'late', 10, 'thread/resume', { threadId: thread });
    core.advance(thread, ['one', 'two']);
    core.advance(thread, ['one', 'two']);
    // Assert
    expect(methods(a).filter(m => m === 'item/agentMessage/delta')).toHaveLength(2);
    expect(methods(b)).toContain('item/started');
    expect(methods(late).filter(m => m === 'item/agentMessage/delta')).toHaveLength(1);
    expect(JSON.stringify(answer(late, 10)?.result)).toContain('active');
    expect(methods(a)).toEqual(expect.arrayContaining(['item/completed', 'turn/completed', 'thread/status/changed']));
    expect(core.advance(thread, [])).toBe(false);
    expect(core.advance('nope', [])).toBe(false);
  });

  test('a dropped client leaves the turn running; read, loaded list and unsubscribe answer', () => {
    // Arrange
    const { core, a, thread } = started();
    // Act
    core.disconnect('b');
    call(core, 'a', 11, 'thread/read', { threadId: thread });
    call(core, 'a', 12, 'thread/loaded/list');
    call(core, 'a', 13, 'thread/unsubscribe', { threadId: thread });
    // Assert
    expect(JSON.stringify(answer(a, 11)?.result)).toContain('inProgress');
    expect(answer(a, 12)?.result).toEqual({ data: [thread] });
    expect(answer(a, 13)?.result).toEqual({});
  });

  test('an approval goes to every client, the first answer wins, the second is ignored; a new client gets it again with the same id', () => {
    // Arrange
    const { core, a, b, thread } = started();
    const id = core.requestApproval(thread);
    // Act
    core.receive('a', JSON.stringify({ id, result: { decision: 'accept' } }));
    core.receive('b', JSON.stringify({ id, result: { decision: 'decline' } }));
    // Assert
    expect(a.filter(f => f.id === id && f.method !== undefined)).toHaveLength(1);
    expect(b.filter(f => f.id === id && f.method !== undefined)).toHaveLength(1);
    expect(methods(a).filter(m => m === 'serverRequest/resolved')).toHaveLength(1);
    // Arrange: a second approval, left open, then a client that attaches later
    const open = core.requestApproval(thread);
    const late = client(core, 'late');
    // Act
    call(core, 'late', 20, 'thread/resume', { threadId: thread });
    // Assert
    expect(late.filter(f => f.id === open && f.method === 'item/commandExecution/requestApproval')).toHaveLength(1);
    expect(JSON.stringify(answer(late, 20)?.result)).toContain('waitingOnApproval');
    core.receive('late', JSON.stringify({ id: 99999, result: {} }));
  });
});

describe('the fake ACP agent', () => {
  const agent = new FakeAcpAgent({ reply: 'the build is green' });
  const talk = (method: string, params: Record<string, unknown> = {}, id = 1): string[] => [
    ...agent.receive(JSON.stringify({ jsonrpc: '2.0', id, method, params })),
  ];

  test('initializes, authenticates and starts a session', () => {
    expect(talk('initialize')[0]).toContain('"loadSession":true');
    expect(talk('authenticate')[0]).toContain('"result":{}');
    expect(talk('session/new')[0]).toContain('sess-1');
  });

  test('streams one chunk per word, then ends the turn; load replays them and resume does not', () => {
    // Act
    const prompt = talk('session/prompt', { sessionId: 'sess-1' }, 3);
    const load = talk('session/load', { sessionId: 'sess-1' }, 4);
    const resume = talk('session/resume', { sessionId: 'sess-1' }, 5);
    // Assert
    expect(prompt.filter(line => line.includes('agent_message_chunk'))).toHaveLength(4);
    expect(prompt.at(-1)).toContain('end_turn');
    expect(load.filter(line => line.includes('agent_message_chunk'))).toHaveLength(4);
    expect(resume).toHaveLength(1);
    expect(talk('session/load', { sessionId: 'unknown' }, 6)).toHaveLength(1);
  });

  test('asks permission as an agent → client request, takes a cancel notification, and refuses the unknown', () => {
    expect(talk('session/request_permission', { sessionId: 'sess-1' })[0]).toContain('"id":"perm-1"');
    expect(talk('session/cancel')).toEqual([]);
    expect(talk('nope')[0]).toContain('-32601');
    expect(agent.receive('')).toEqual([]);
    expect(agent.receive('{"x":1}')).toEqual([]);
  });
});
