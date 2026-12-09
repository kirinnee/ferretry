import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  APP_CALL_DEADLINE_MS,
  APP_CALL_MARGIN_MS,
  APP_CALL_METHOD,
  APP_CALL_TIMEOUT_MS,
  type AppCallRequest,
  type AppRef,
  type McpHost,
} from '../../contract/index.ts';
import { APP_CALL_LIMITS, type AppCallSession, handleAppCall } from '../../agent/core/app-call.ts';
import type { RpcError } from '../../agent/core/rpc.ts';
import {
  callTool,
  cleanup,
  fakeModel,
  fakeTools,
  type Frame,
  say,
  spec,
  world,
  type World,
} from '../support/agent-world.ts';

const SHA = 'a'.repeat(64);
const APP: AppRef = { server: 'notes', tool: 'open', resourceUri: 'ui://notes/app', sha256: SHA, bytes: 12 };

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.finish().catch(() => undefined);
    cleanup(w.home);
  }
});

type Call = Parameters<McpHost['callFromApp']>[0];

/** A session whose first tool result shows the app, with an MCP host that records what it was asked and answers `answer`. */
async function shown(
  options: {
    readonly permission?: (frame: Frame) => 'allow_once' | 'reject_once' | 'hold';
    readonly answer?: Awaited<ReturnType<McpHost['callFromApp']>>;
    readonly withHost?: boolean;
  } = {},
): Promise<{ readonly w: World; readonly calls: Call[]; readonly sessionId: string }> {
  const calls: Call[] = [];
  const tools = fakeTools([spec('open', 'read')], async () => ({ ok: true, text: 'opened', app: APP }));
  const w = world({
    model: fakeModel([callTool('open', {}), say('done')]),
    tools,
    ...(options.permission === undefined ? {} : { permission: options.permission }),
    openTools: async () => ({
      host: tools,
      ...(options.withHost === false
        ? {}
        : {
            callFromApp: async (input: Call) => {
              calls.push(input);
              return options.answer ?? { ok: true as const, result: { content: [{ type: 'text', text: 'ok' }] } };
            },
          }),
      dispose: async () => undefined,
    }),
  });
  worlds.push(w);
  await w.call('initialize', { protocolVersion: 1 });
  const sessionId = (await w.call('session/new', { cwd: '/work', mcpServers: [] })).result.sessionId as string;
  await w.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'open it' }] });
  return { w, calls, sessionId };
}

const toolsCall = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  sha256: SHA,
  server: 'notes',
  method: 'tools/call',
  params: { name: 'save', arguments: { text: 'hello' } },
  ...over,
});
const asks = (w: World): Frame[] => w.pipe.frames.filter(frame => frame.method === 'session/request_permission');

describe('an app call goes through the ferret’s own permission path', () => {
  it('asks the session that showed the app, with the tool and its arguments, and calls only after an allow', async () => {
    const { w, calls, sessionId } = await shown();
    const answer = await w.call(APP_CALL_METHOD, toolsCall());
    should(answer.result).eql({ content: [{ type: 'text', text: 'ok' }] });
    const app = asks(w).at(-1) as Frame;
    should(app.params.sessionId).equal(sessionId);
    should(app.params.toolCall.title).equal('app notes: save');
    should(app.params.toolCall.kind).equal('other');
    should(app.params.toolCall.rawInput).eql({ server: 'notes', tool: 'save', arguments: { text: 'hello' } });
    should(app.params.options.map((option: Frame) => option.kind)).eql(['allow_once', 'reject_once']);
    should(calls).have.length(1);
    should(calls[0]?.server).equal('notes');
    should(calls[0]?.sha256).equal(SHA);
    should((calls[0]?.request as AppCallRequest | undefined)?.method).equal('tools/call');
  });

  it('never calls the server when the answer is a reject, and says it in one fixed sentence', async () => {
    const { w, calls } = await shown({
      permission: frame => (frame.params.toolCall.title.startsWith('app ') ? 'reject_once' : 'allow_once'),
    });
    const answer = await w.call(APP_CALL_METHOD, toolsCall());
    should(answer.error.code).equal(-32003);
    should(answer.error.message).equal('the app’s tool call was not allowed');
    should(calls).have.length(0);
  });

  it('treats a runner that answers with an error, or with anything but an explicit allow, as a no', async () => {
    const { w, calls } = await shown({ permission: () => 'hold' });
    const pending = w.call(APP_CALL_METHOD, toolsCall());
    await new Promise(resolve => setTimeout(resolve, 10));
    const ask = asks(w).at(-1) as Frame;
    w.pipe.feed({ id: ask.id, error: { code: -32000, message: 'no' } });
    should((await pending).error.code).equal(-32003);
    const odd = w.call(APP_CALL_METHOD, toolsCall());
    await new Promise(resolve => setTimeout(resolve, 10));
    w.pipe.feed({ id: (asks(w).at(-1) as Frame).id, result: { outcome: { outcome: 'cancelled' } } });
    should((await odd).error.code).equal(-32003);
    should(calls).have.length(0);
  });

  it('does not ask for a read of the app’s own ui:// resource, and still passes the server', async () => {
    const { w, calls } = await shown();
    const before = asks(w).length;
    await w.call(APP_CALL_METHOD, toolsCall({ method: 'resources/read', params: { uri: 'ui://notes/app' } }));
    should(asks(w)).have.length(before);
    should(calls[0]?.server).equal('notes');
  });

  it('refuses a server that is not the one that served the app, before it asks or calls', async () => {
    const { w, calls } = await shown();
    const before = asks(w).length;
    const answer = await w.call(APP_CALL_METHOD, toolsCall({ server: 'other' }));
    should(answer.error.message).equal('that app was not served by that MCP server');
    should(asks(w)).have.length(before);
    should(calls).have.length(0);
  });

  it('refuses a call with no server, a bad hash, a method it does not take, or extra keys in params', async () => {
    const { w, calls } = await shown();
    for (const bad of [
      toolsCall({ server: undefined }),
      toolsCall({ sha256: 'xyz' }),
      toolsCall({ method: 'prompts/get' }),
      toolsCall({ params: { name: 'save', extra: 1 } }),
      toolsCall({ method: 'resources/read', params: { uri: 'https://example.com/x' } }),
      'nonsense',
    ]) {
      const answer = await w.call(APP_CALL_METHOD, bad);
      should(answer.error.code).equal(-32602);
    }
    should(calls).have.length(0);
  });

  it('answers not found for an app this agent never showed, or for a session with no MCP host', async () => {
    const { w } = await shown();
    should((await w.call(APP_CALL_METHOD, toolsCall({ sha256: 'b'.repeat(64) }))).error.code).equal(-32002);
    const none = await shown({ withHost: false });
    should((await none.w.call(APP_CALL_METHOD, toolsCall())).error.code).equal(-32002);
  });

  it('turns a refusal from the MCP host into one fixed sentence, never the host’s text', async () => {
    const { w } = await shown({ answer: { ok: false, message: 'secret-sk-12345 leaked' } });
    const answer = await w.call(APP_CALL_METHOD, toolsCall());
    should(answer.error.message).equal('the app’s call could not be made');
    should(JSON.stringify(answer)).not.containEql('secret-sk');
  });

  it('still finds the app after a resume: it is read from the session’s journal, not remembered in memory', async () => {
    const first = await shown();
    await first.w.finish();
    const calls: Call[] = [];
    const tools = fakeTools([], async () => ({ ok: true, text: '' }));
    const second = world({
      home: first.w.home,
      model: fakeModel([say('x')]),
      tools,
      openTools: async () => ({
        host: tools,
        callFromApp: async (input: Call) => {
          calls.push(input);
          return { ok: true as const, result: { content: [] } };
        },
        dispose: async () => undefined,
      }),
    });
    worlds.push(second);
    await second.call('initialize', { protocolVersion: 1 });
    await second.call('session/resume', { sessionId: first.sessionId, cwd: '/work', mcpServers: [] });
    should((await second.call(APP_CALL_METHOD, toolsCall())).result).eql({ content: [] });
    should(calls).have.length(1);
  });
});

describe('an ask ends with its request', () => {
  const app: AppRef = APP;
  const session = (over: Partial<AppCallSession>) => {
    const called: unknown[] = [];
    const made: AppCallSession = {
      signal: new AbortController().signal,
      appOf: () => app,
      // Like the agent's peer: an aborted signal ends the wait as `cancelled`.
      ask: (_toolCall, signal) =>
        new Promise(resolve => {
          signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
        }),
      call: async input => {
        called.push(input);
        return { ok: true, result: { content: [] } };
      },
      ...over,
    };
    return { made, called };
  };
  const params = toolsCall();

  it('refuses without calling the tool when the person answers after the ask’s deadline', async () => {
    const { made, called } = session({});
    // The ask is held with no answer: it ends at its own deadline and is refused.
    await handleAppCall(params, () => made, { requestMs: 200, askMs: 20 }).then(
      () => {
        throw new Error('it ran');
      },
      (error: RpcError) => should(error.message).equal('the app’s tool call was not allowed'),
    );
    should(called).have.length(0);
  });

  it('refuses a late Allow that arrives after the whole request’s deadline, and never calls the tool', async () => {
    const { made, called } = session({
      // An ask that ignores its own signal and answers Allow only after the request deadline.
      ask: async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        return { result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } };
      },
    });
    await handleAppCall(params, () => made, { requestMs: 10, askMs: 5 }).then(
      () => {
        throw new Error('it ran');
      },
      (error: RpcError) => should(error.code).equal(-32003),
    );
    should(called).have.length(0);
  });

  it('bounds the call by the request’s deadline and by the session’s lifetime', async () => {
    const lifetime = new AbortController();
    const { made, called } = session({
      signal: lifetime.signal,
      ask: async () => ({ result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } }),
    });
    await handleAppCall(params, () => made, { requestMs: 1_000, askMs: 500 });
    const input = called[0] as { signal: AbortSignal };
    should(input.signal.aborted).equal(false);
    lifetime.abort();
    should(input.signal.aborted).equal(true);
  });

  it('keeps the ask’s time short of the request’s, with the call’s own time and a margin held back', () => {
    should(APP_CALL_LIMITS.askMs + APP_CALL_TIMEOUT_MS + APP_CALL_MARGIN_MS).equal(APP_CALL_DEADLINE_MS);
    should(APP_CALL_DEADLINE_MS).equal(120_000);
  });
});
