import { afterEach, describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { AUTO_RULES } from '../../contract/index.ts';
import type { AutoMeta, ModelMessage, ToolHost } from '../../contract/index.ts';
import type { Call } from '../../agent/auto/lib/call.ts';
import {
  callTool,
  cleanup,
  fakeModel,
  fakeTools,
  type Frame,
  plainDriver,
  say,
  seqOf,
  spec,
  world,
  type World,
} from '../support/agent-world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.finish().catch(() => undefined);
    cleanup(w.home);
  }
});
const open = (w: World): World => {
  worlds.push(w);
  return w;
};
const start = async (w: World): Promise<string> => {
  await w.call('initialize', { protocolVersion: 1 });
  const created = await w.call('session/new', { cwd: '/work', mcpServers: [] });
  return created.result.sessionId as string;
};
const prompt = (w: World, sessionId: string, text: string): Promise<Frame> =>
  w.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });

describe('the ACP surface', () => {
  it('answers initialize with the protocol version and the resume capability', async () => {
    const w = open(world({ model: fakeModel([say('x')]), tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const answer = await w.call('initialize', { protocolVersion: 1 });
    should(answer.result.protocolVersion).equal(1);
    should(answer.result.agentCapabilities.sessionCapabilities.resume).eql({});
  });

  it('refuses an unknown method, an unsafe session id and an unknown session', async () => {
    const w = open(world({ model: fakeModel([say('x')]), tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    should((await w.call('session/teleport', {})).error.code).equal(-32601);
    should((await w.call('session/resume', { sessionId: '../etc', cwd: '/w' })).error.code).equal(-32602);
    should((await w.call('session/resume', { sessionId: 'nope', cwd: '/w' })).error.code).equal(-32002);
    should((await w.call('session/prompt', { sessionId: 'nope', prompt: [] })).error.code).equal(-32002);
  });
});

const kindsOf = (w: World): string[] =>
  w.updates().map(update => `${update.sessionUpdate}${update.status === undefined ? '' : `:${update.status}`}`);

describe('prompt → tool → answer', () => {
  it('runs a tool call and answers, with a seq on every update and no seq twice', async () => {
    const model = fakeModel([callTool('read_file', { path: 'a.txt' }, 'Looking. '), say('It says hi.')]);
    const tools = fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'hi' }));
    const w = open(world({ model, tools }));
    const sid = await start(w);
    const answer = await prompt(w, sid, 'what is in a.txt?');
    should(answer.result.stopReason).equal('end_turn');
    should(answer.result.usage).eql({ inputTokens: 20, outputTokens: 10 });
    should(kindsOf(w)).eql([
      'user_message_chunk',
      'agent_message_chunk',
      'usage_update',
      'tool_call:pending',
      'tool_call_update:in_progress',
      'tool_call_update:completed',
      'agent_message_chunk',
      'usage_update',
    ]);
    const seqs = w.updates().map(seqOf);
    should(new Set(seqs).size).equal(seqs.length);
    should([...seqs].sort((a, b) => a - b)).eql(seqs);
    // The second model call saw the whole conversation, including the tool's result.
    const second = model.requests[1]?.messages.map(message => message.role);
    should(second).eql(['user', 'assistant', 'tool']);
    should(model.requests[0]?.system).equal('system');
    should(w.pipe.frames.some(frame => frame.method === 'session/request_permission')).equal(false);
  });

  it('asks before a tool that can change something, runs it when allowed and never runs it when rejected', async () => {
    for (const choice of ['allow_once', 'reject_once'] as const) {
      const tools = fakeTools([spec('bash', 'execute')], async () => ({ ok: true, text: 'done' }));
      const w = open(
        world({ model: fakeModel([callTool('bash', { command: 'ls' }), say('ok')]), tools, permission: () => choice }),
      );
      const sid = await start(w);
      await prompt(w, sid, 'list');
      const ask = w.pipe.frames.find(frame => frame.method === 'session/request_permission');
      should(ask?.params.toolCall.kind).equal('execute');
      should(ask?.params.toolCall.title).equal('bash: ls');
      should(ask?.params.options.map((option: Frame) => option.kind)).eql(['allow_once', 'reject_once']);
      should(tools.calls).eql(choice === 'allow_once' ? ['bash'] : []);
      const last = w
        .updates()
        .filter(update => update.sessionUpdate === 'tool_call_update')
        .at(-1);
      should(last?.status).equal(choice === 'allow_once' ? 'completed' : 'failed');
    }
  });

  it('asks before a tool that says of itself it asks, whatever its kind', async () => {
    const tools = fakeTools(
      [{ ...spec('notes__add', 'other'), asks: true }, spec('notes__list', 'other')],
      async () => ({
        ok: true,
        text: 'done',
      }),
    );
    const w = open(
      world({
        model: fakeModel([callTool('notes__list', {}), callTool('notes__add', { text: 'milk' }), say('ok')]),
        tools,
        permission: () => 'reject_once',
      }),
    );
    await prompt(w, await start(w), 'note it');
    const asked = w.pipe.frames.filter(frame => frame.method === 'session/request_permission');
    should(asked.map(frame => frame.params.toolCall)).match([{ kind: 'other', rawInput: { text: 'milk' } }]);
    should(tools.calls).eql(['notes__list']);
  });

  it('says beside its question what Auto found, asks for a call Auto would ask for, and reads the reason after a no', async () => {
    const looked: unknown[] = [];
    const tools = fakeTools([spec('bash', 'execute'), spec('read', 'read')], async () => ({ ok: true, text: 'done' }));
    const w = open(
      world({
        model: fakeModel([
          callTool('bash', { command: 'ls' }),
          callTool('read', { filePath: 'a' }),
          callTool('read', { filePath: '.env' }),
          callTool('bash', { command: 'fail' }),
          say('ok'),
        ]),
        tools,
        permission: frame => (frame.params.toolCall.kind === 'read' ? 'reject_once' : 'allow_once'),
        autoFor: session => async call => {
          looked.push([session.id, session.cwd, call.name, call.kind]);
          const { command, filePath } = call.input as Record<string, string>;
          if (command === 'fail') throw new Error('no disk');
          return filePath === '.env' ? { asks: 'keys' } : { goes: true, folders: ['/work-2'] };
        },
      }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'go');
    const said = w.pipe.frames
      .filter(frame => frame.method === 'session/request_permission')
      .map(frame => frame.params.toolCall._meta['ferretry.dev'].auto);
    should(said).eql([{ goes: true, folders: ['/work-2'] }, { asks: 'keys' }, { asks: 'unread' }]);
    should(looked[0]).eql([sid, '/work', 'bash', 'execute']);
    should(tools.calls).eql(['bash', 'read', 'bash']);
    should(w.updates().find(update => update.status === 'failed')?.rawOutput).containEql(
      'did not allow this tool call. It may show a key or a sign-in.',
    );
  });

  it('tells the look of a yes to a call it asked for, before that runs, and when it has ended', async () => {
    const told: string[] = [];
    const tools = fakeTools([spec('bash', 'execute')], async (_, input) => {
      told.push(`runs ${(input as { command: string }).command}`);
      return { ok: true, text: 'done' };
    });
    const w = open(
      world({
        model: fakeModel([
          callTool('bash', { command: 'free' }),
          callTool('bash', { command: 'yes' }),
          callTool('bash', { command: 'no' }),
          say('ok'),
        ]),
        tools,
        permission: frame => (frame.params.toolCall.rawInput.command === 'no' ? 'reject_once' : 'allow_once'),
        autoFor: () =>
          Object.assign(
            async (call: Call): Promise<AutoMeta['auto']> =>
              (call.input as { command: string }).command === 'free'
                ? { goes: true, folders: [] }
                : { asks: 'write-outside' },
            {
              allowed: async (call: Call): Promise<void> =>
                void told.push(`yes to ${(call.input as { command: string }).command}`),
              // What it remembers is a help: a failure stops nothing.
              ended: async (): Promise<void> => {
                told.push('ended');
                throw new Error('no disk');
              },
            },
          ),
      }),
    );
    await prompt(w, await start(w), 'go');
    should(told).eql(['runs free', 'ended', 'yes to yes', 'runs yes', 'ended']);
    should(w.updates().filter(update => update.status === 'completed').length).equal(2);
  });

  it('keeps one look for all turns of a session, from the moment it opens', async () => {
    const opened: string[] = [];
    const w = open(
      world({
        model: fakeModel([
          callTool('read', { filePath: 'a' }),
          say('one'),
          callTool('read', { filePath: 'b' }),
          say('two'),
        ]),
        tools: fakeTools([spec('read', 'read')], async () => ({ ok: true, text: 'done' })),
        autoFor: session => {
          opened.push(session.cwd);
          return async () => ({ goes: true, folders: [] });
        },
      }),
    );
    const sid = await start(w);
    should(opened).eql(['/work']);
    await prompt(w, sid, 'one');
    await prompt(w, sid, 'two');
    should(opened).eql(['/work']);
  });

  it('tells the model why, where the request could only be denied, and only the no otherwise', async () => {
    const no = 'the person did not allow this tool call';
    const cases: readonly (readonly [unknown, string])[] = [
      [undefined, no],
      [{ 'ferretry.dev': { refused: 'It is too long to show.' } }, `${no}. It is too long to show.`],
      [{ 'ferretry.dev': { refused: 7 } }, no],
      // Sent back by Auto: no person said no.
      [{ 'ferretry.dev': { refused: AUTO_RULES.steps } }, `not run. ${AUTO_RULES.steps}`],
    ];
    for (const [answerMeta, told] of cases) {
      const w = open(
        world({
          model: fakeModel([callTool('bash', { command: 'ls' }), say('ok')]),
          tools: fakeTools([spec('bash', 'execute')], async () => ({ ok: true, text: 'done' })),
          permission: () => 'reject_once',
          answerMeta,
        }),
      );
      const sid = await start(w);
      await prompt(w, sid, 'list');
      should(w.updates().find(update => update.status === 'failed')?.rawOutput).equal(told);
    }
  });

  it('answers a call to a tool it was not offered with a failed result and carries on', async () => {
    const w = open(
      world({
        model: fakeModel([callTool('nope', {}), say('sorry')]),
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
      }),
    );
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).result.stopReason).equal('end_turn');
    should(w.updates().find(update => update.status === 'failed')?.rawOutput).containEql('no tool called "nope"');
  });

  it('turns a tool that throws into a failed result, never a crash', async () => {
    const tools = fakeTools([spec('read_file', 'read')], async () => {
      throw new Error('disk on fire\n    at stack');
    });
    const w = open(world({ model: fakeModel([callTool('read_file', {}), say('ok')]), tools }));
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).result.stopReason).equal('end_turn');
    const failed = w.updates().find(update => update.status === 'failed');
    should(failed?.rawOutput).equal('the tool failed: disk on fire');
  });

  it('gives each call a core-minted id, whatever ids the provider used', async () => {
    const model = fakeModel([
      [
        { type: 'tool-call', id: 'same', name: 'read_file', input: {} },
        { type: 'tool-call', id: 'same', name: 'read_file', input: {} },
        {
          type: 'stop',
          reason: 'tool-use',
          message: [
            { type: 'tool-call', id: 'same', name: 'read_file', input: {} },
            { type: 'tool-call', id: 'same', name: 'read_file', input: {} },
          ],
        },
      ],
      say('ok'),
    ]);
    const w = open(
      world({ model, tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' })) }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'x');
    const ids = w
      .updates()
      .filter(update => update.sessionUpdate === 'tool_call')
      .map(update => update.toolCallId);
    should(new Set(ids).size).equal(2);
    // The message the provider is sent back names the same ids as the results, so the two never part.
    const sent = model.requests[1]?.messages ?? [];
    const named = sent.flatMap(message =>
      message.role === 'assistant' ? message.parts.flatMap(part => (part.type === 'tool-call' ? [part.id] : [])) : [],
    );
    const answered = sent.flatMap(message => (message.role === 'tool' ? [message.callId] : []));
    should(named).eql(ids);
    should(answered).eql(ids);
  });

  it('never hands out a made-up id a provider already spelled: two calls never share an id', async () => {
    // The first call of this turn is at seq 3 (`call_3_<n>`): a provider that spells the id the core would make next is renamed again.
    const model = fakeModel([
      [
        { type: 'tool-call', id: 'call_3_1', name: 'read_file', input: {} },
        { type: 'tool-call', id: 'call_3_1', name: 'read_file', input: {} },
        {
          type: 'stop',
          reason: 'tool-use',
          message: [
            { type: 'tool-call', id: 'call_3_1', name: 'read_file', input: {} },
            { type: 'tool-call', id: 'call_3_1', name: 'read_file', input: {} },
          ],
        },
      ],
      say('ok'),
    ]);
    const w = open(
      world({ model, tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' })) }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'x');
    const ids = w
      .updates()
      .filter(update => update.sessionUpdate === 'tool_call')
      .map(update => update.toolCallId);
    should(ids).eql(['call_3_1', 'call_3_2']);
  });

  it('does not run a call the provider says is invalid, and says why', async () => {
    const model = fakeModel([
      [
        { type: 'tool-call', id: 'bad', name: 'read_file', input: {}, invalid: 'its arguments were not JSON' },
        {
          type: 'stop',
          reason: 'tool-use',
          message: [{ type: 'tool-call', id: 'bad', name: 'read_file', input: {} }],
        },
      ],
      say('ok'),
    ]);
    const tools = fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' }));
    const w = open(world({ model, tools }));
    const sid = await start(w);
    await prompt(w, sid, 'x');
    should(tools.calls).eql([]);
    should(w.updates().find(update => update.status === 'failed')?.rawOutput).containEql('its arguments were not JSON');
  });
});

describe('limits, cancel and failure', () => {
  it('stops at max_turn_requests when the model keeps calling tools', async () => {
    const model = fakeModel([callTool('read_file', {})], true);
    const w = open(
      world({
        model,
        tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' })),
        limits: { maxSteps: 3 },
      }),
    );
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).result.stopReason).equal('max_turn_requests');
    should(model.requests.length).equal(3);
  });

  it('stops at the cost limit after the calls of that response have their results', async () => {
    const model = fakeModel([callTool('read_file', {})], true);
    const tools = fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' }));
    const w = open(world({ model, tools, limits: { maxSteps: 50, maxCostUsd: 0.025 } }));
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).result.stopReason).equal('max_tokens');
    should(model.requests.length).equal(3);
    should(tools.calls.length).equal(3);
  });

  it('cancels a running tool: the tool gets the signal, the call gets a result, the turn says cancelled', async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>(resolve => {
      started = resolve;
    });
    const tools = fakeTools([spec('read_file', 'read')], async (_name, _input, signal) => {
      started();
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
      throw new Error('aborted');
    });
    const w = open(world({ model: fakeModel([callTool('read_file', {}), say('never')]), tools }));
    const sid = await start(w);
    const pending = prompt(w, sid, 'x');
    await running;
    w.notify('session/cancel', { sessionId: sid });
    should((await pending).result.stopReason).equal('cancelled');
    should(
      w
        .updates()
        .filter(update => update.sessionUpdate === 'tool_call_update')
        .at(-1)?.status,
    ).equal('failed');
  });

  it('cancels a held permission ask without running the tool', async () => {
    const tools = fakeTools([spec('bash', 'execute')], async () => ({ ok: true, text: 'x' }));
    const w = open(
      world({ model: fakeModel([callTool('bash', { command: 'rm x' })]), tools, permission: () => 'hold' }),
    );
    const sid = await start(w);
    const pending = prompt(w, sid, 'x');
    while (!w.pipe.frames.some(frame => frame.method === 'session/request_permission')) await Bun.sleep(5);
    w.notify('session/cancel', { sessionId: sid });
    should((await pending).result.stopReason).equal('cancelled');
    should(tools.calls).eql([]);
  });

  it('cancels a model stream and keeps what was said', async () => {
    const model = fakeModel([
      async function* (signal) {
        yield { type: 'text', delta: 'partial ' } as const;
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
      },
    ]);
    const w = open(world({ model, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    const pending = prompt(w, sid, 'x');
    while (!w.updates().some(update => update.sessionUpdate === 'agent_message_chunk')) await Bun.sleep(5);
    w.notify('session/cancel', { sessionId: sid });
    should((await pending).result.stopReason).equal('cancelled');
  });

  it('reports a provider failure as one sentence, in the chat and as an error, and the next prompt works', async () => {
    const model = fakeModel([
      () => {
        throw new Error('the provider said no (429)\n at secret-stack');
      },
      say('back'),
    ]);
    const w = open(world({ model, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    const failed = await prompt(w, sid, 'x');
    should(failed.error.message).equal('the provider said no (429)');
    should(
      w.updates().some(update => String(update.content?.text).includes('[error] the provider said no (429)')),
    ).equal(true);
    should((await prompt(w, sid, 'again')).result.stopReason).equal('end_turn');
  });

  it('uses the sentence a provider error carries', async () => {
    const model = fakeModel([
      () => {
        throw Object.assign(new Error('raw body: {...}'), {
          sentence: 'The provider is busy; try again shortly.',
          kind: 'rate-limit',
        });
      },
    ]);
    const w = open(world({ model, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).error.message).equal('The provider is busy; try again shortly.');
  });

  it('refuses a second prompt while one is running', async () => {
    const model = fakeModel([
      async function* (signal) {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()));
      },
    ]);
    const w = open(world({ model, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    const first = prompt(w, sid, 'one');
    while (model.requests.length === 0) await Bun.sleep(5);
    should((await prompt(w, sid, 'two')).error.code).equal(-32000);
    w.notify('session/cancel', { sessionId: sid });
    await first;
  });
});

const providerFailure = (kind: string, sentence: string): Error => Object.assign(new Error('raw'), { kind, sentence });

describe('the mode seam', () => {
  it('tells the mode the loop’s step limit, and sends the tool choice it asks for on that call only', async () => {
    const seen: { step: number; maxSteps: number }[] = [];
    const driver = {
      ...plainDriver,
      prepareCall: async ({
        messages,
        step,
        maxSteps,
      }: {
        messages: readonly ModelMessage[];
        step: number;
        maxSteps: number;
      }) => {
        seen.push({ step, maxSteps });
        return step === 2 ? { messages, toolChoice: 'none' as const } : { messages };
      },
    };
    const model = fakeModel([callTool('read_file', {}), say('summary')]);
    const w = open(
      world({
        model,
        driver,
        limits: { maxSteps: 2 },
        tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' })),
      }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'x');
    should(seen).eql([
      { step: 1, maxSteps: 2 },
      { step: 2, maxSteps: 2 },
    ]);
    should(model.requests[0]).not.have.property('toolChoice');
    should(model.requests[1]?.toolChoice).equal('none');
  });

  it('replaces its history with what prepareCall returns, journals it, and shows a compaction divider', async () => {
    const driver = {
      ...plainDriver,
      prepareCall: async ({ messages, step }: { messages: readonly ModelMessage[]; step: number }) =>
        step === 2
          ? {
              messages: [{ role: 'user', content: 'SUMMARY' }] as const,
              compaction: { trigger: 'auto' as const, tokensBefore: 900, tokensAfter: 100 },
            }
          : { messages },
    };
    const model = fakeModel([callTool('read_file', {}), say('ok')]);
    const w = open(
      world({ model, driver, tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' })) }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'x');
    should(model.requests[1]?.messages).eql([{ role: 'user', content: 'SUMMARY' }]);
    should(readFileSync(join(w.home, 'sessions', sid, 'journal.jsonl'), 'utf8')).containEql('"kind":"history"');
    const info = w.updates().find(update => update.sessionUpdate === 'ferretry_compaction');
    should(info?._meta['ferretry.dev'].compaction).eql({ trigger: 'auto', tokensBefore: 900, tokensAfter: 100 });
  });

  it('tells the mode the counts the provider reported: session totals, the last context size, the turn and the elapsed time', async () => {
    const seen: Record<string, any>[] = [];
    const ended: Record<string, any>[] = [];
    const driver = {
      ...plainDriver,
      prepareCall: async (input: Record<string, any>) => {
        seen.push({ turn: input.turn, contextTokens: input.contextTokens, totals: { ...input.totals } });
        return { messages: input.messages };
      },
      afterTurn: async (input: Record<string, any>) => {
        ended.push(input);
      },
    };
    const model = fakeModel([callTool('read_file', {}), say('a'), say('b')]);
    const w = open(
      world({ model, driver, tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x' })) }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'one');
    await prompt(w, sid, 'two');
    // Nothing is estimated: the first call of the first turn has no count at all.
    should(seen[0]).eql({
      turn: 1,
      contextTokens: undefined,
      totals: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0 },
    });
    should(seen[1]?.contextTokens).equal(10);
    should(seen[1]?.totals).eql({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, costUsd: 0.01 });
    should(seen[2]?.turn).equal(2);
    should(ended.map(input => input.turn)).eql([1, 2]);
    should(ended[1]?.totals.inputTokens).equal(30);
    should(ended[1]?.lastUsage.output).equal(5);
    should(typeof ended[1]?.elapsedMs).equal('number');
  });

  it('shapes the tools once, before the first call, and closes the mode when the session closes', async () => {
    const order: string[] = [];
    const driver = {
      ...plainDriver,
      tools: (host: ToolHost) => {
        order.push('tools');
        return host;
      },
      prepareCall: async ({ messages }: { messages: readonly ModelMessage[] }) => {
        order.push('prepare');
        return { messages };
      },
      close: async () => {
        order.push('close');
      },
    };
    const w = open(
      world({
        model: fakeModel([say('a'), say('b')]),
        driver,
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
      }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'one');
    await prompt(w, sid, 'two');
    await w.call('session/close', { sessionId: sid });
    should(order).eql(['tools', 'prepare', 'prepare', 'close']);
  });

  it('calls afterTurn once the turn has ended, whatever way it ended', async () => {
    let after = 0;
    const driver = {
      ...plainDriver,
      afterTurn: async () => {
        after += 1;
      },
    };
    const w = open(
      world({
        model: fakeModel([say('a'), say('b')]),
        driver,
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
      }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'one');
    await prompt(w, sid, 'two');
    should(after).equal(2);
  });

  it('offers an invalid_request to the mode once and runs the call again when it says retry', async () => {
    const seen: string[] = [];
    const driver = {
      ...plainDriver,
      onProviderError: async (error: { kind: string }) => {
        seen.push(error.kind);
        return 'retry' as const;
      },
    };
    const model = fakeModel([
      () => {
        throw providerFailure('bad-request', 'The provider rejected the request.');
      },
      say('fixed'),
    ]);
    const w = open(world({ model, driver, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).result.stopReason).equal('end_turn');
    should(seen).eql(['bad-request']);
    should(model.requests.length).equal(2);
  });

  it('does not offer a second invalid_request, nor retry one that already said something', async () => {
    let offered = 0;
    const driver = {
      ...plainDriver,
      onProviderError: async () => {
        offered += 1;
        return 'retry' as const;
      },
    };
    const twice = fakeModel(
      [
        () => {
          throw providerFailure('bad-request', 'No.');
        },
      ],
      true,
    );
    const w = open(world({ model: twice, driver, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).error.message).equal('No.');
    should(offered).equal(1);
    should(twice.requests.length).equal(2);

    const said = fakeModel([
      async function* () {
        yield { type: 'text', delta: 'partial' } as const;
        throw providerFailure('bad-request', 'Midway.');
      },
    ]);
    offered = 0;
    const w2 = open(world({ model: said, driver, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid2 = await start(w2);
    should((await prompt(w2, sid2, 'x')).error.message).equal('Midway.');
    should(offered).equal(0);
  });

  it('runs the emergency compaction once on a context overflow and retries with its history', async () => {
    let compactions = 0;
    const driver = {
      ...plainDriver,
      compactNow: async () => {
        compactions += 1;
        return {
          messages: [{ role: 'user' as const, content: 'COMPACT' }],
          compaction: { trigger: 'overflow' as const, tokensBefore: 5000, tokensAfter: 50 },
        };
      },
    };
    const model = fakeModel([
      () => {
        throw providerFailure('context-length', 'Too long.');
      },
      say('ok'),
    ]);
    const w = open(world({ model, driver, tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    should((await prompt(w, sid, 'x')).result.stopReason).equal('end_turn');
    should(compactions).equal(1);
    should(model.requests[1]?.messages).eql([{ role: 'user', content: 'COMPACT' }]);
    should(
      w.updates().find(update => update.sessionUpdate === 'ferretry_compaction')?._meta['ferretry.dev'].compaction,
    ).containEql({
      trigger: 'overflow',
    });
  });
});
