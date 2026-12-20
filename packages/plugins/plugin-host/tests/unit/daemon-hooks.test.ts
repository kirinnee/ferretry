import { describe, expect, test } from 'bun:test';
import { hookAnswer, HookCallSchema, hookRequest, readDaemonHooks } from '../../daemon/lib/daemon-hooks.ts';
import { LiveDaemonHooks } from '../../daemon/lib/live-hooks.ts';
import type { AddedDaemonHooks } from '../../daemon/lib/daemon-hooks.ts';
import type { ProxyRequest } from '../../daemon/lib/running.ts';

const declarations = () => ({
  actions: {
    cli: [{ verb: 'x-standup today', summary: 'Read today' }],
    agentTools: [{ name: 'standup_read', summary: 'Read' }],
  },
  jobs: [{ id: 'poll', everyMs: 1000 }],
});
const hooks = (): AddedDaemonHooks => readDaemonHooks('standup', declarations());
const response = (value: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(value) });

describe('approved daemon hook declarations', () => {
  test('keeps commands, tools and jobs as bounded data, with empty defaults', () => {
    // Arrange / Act
    const actual = hooks();
    // Assert
    expect(actual.commands[0]).toMatchObject({ verb: 'x-standup today', args: [], options: [] });
    expect(actual.tools[0]?.inputSchema).toEqual({ type: 'object', properties: {} });
    expect(actual.jobs).toEqual([{ id: 'poll', everyMs: 1000 }]);
    expect(readDaemonHooks('standup', {})).toEqual({ commands: [], tools: [], jobs: [] });
    expect(readDaemonHooks('standup', { actions: {} })).toEqual({ commands: [], tools: [], jobs: [] });
    expect(
      readDaemonHooks('my-plugin', {
        actions: { agentTools: [{ name: 'my_plugin_read', summary: 'Read', inputSchema: { type: 'object' } }] },
      }).tools,
    ).toHaveLength(1);
  });

  test('refuses foreign or malformed command/tool names, aliases and duplicates', () => {
    for (const verb of ['plugin rm', 'x-other read', 'x-standup ', 'x-standup bad/name'])
      expect(() => readDaemonHooks('standup', { actions: { cli: [{ verb, summary: 'Read' }] } })).toThrow(
        'commands must start',
      );
    expect(() =>
      readDaemonHooks('standup', { actions: { cli: [{ verb: 'x-standup', summary: 'Read', alias: 'plugin rm' }] } }),
    ).toThrow('cannot alias');
    expect(() =>
      readDaemonHooks('standup', { actions: { agentTools: [{ name: 'terminal_read', summary: 'Read' }] } }),
    ).toThrow('tools must start');
    for (const kind of ['commands', 'tools', 'jobs'] as const) {
      const raw = declarations();
      if (kind === 'commands') raw.actions.cli.push({ ...raw.actions.cli[0]! });
      else if (kind === 'tools') raw.actions.agentTools.push({ ...raw.actions.agentTools[0]! });
      else raw.jobs.push({ ...raw.jobs[0]! });
      expect(() => readDaemonHooks('standup', raw)).toThrow('declared twice');
    }
  });

  test('refuses malformed declarations and transports only parsed calls', () => {
    expect(() => readDaemonHooks('standup', { jobs: [{ id: 'poll', everyMs: 1 }] })).toThrow();
    expect(() => readDaemonHooks('standup', { actions: { cli: 'oops' } })).toThrow();
    const input = {
      kind: 'command',
      name: 'x-standup today',
      args: ['hi'],
      options: { json: true, file: 'one', values: ['two'] },
    } as const;
    const actual = hookRequest(input as never);
    expect(actual).toMatchObject({ method: 'HOOK', path: '/__hooks', headers: {}, query: '' });
    expect(JSON.parse(actual.body!)).toEqual(input);
    expect(HookCallSchema.safeParse({ kind: 'job', name: 'poll', unexpected: true }).success).toBe(false);
    expect(hookAnswer(response({ text: 'hello' }))).toEqual({ text: 'hello' });
    expect(() => hookAnswer({ status: 500, headers: {}, body: 'private detail' })).toThrow('failed (500)');
    expect(() => hookAnswer({ status: 200, headers: {}, body: 'bad json' })).toThrow();
    expect(() => hookRequest({ kind: 'tool', name: 'standup_read', input: 'x'.repeat(4 * 1024 * 1024) })).toThrow(
      'input is too large',
    );
  });
});

function fixture() {
  const pending = new Set<() => void>();
  const calls: ProxyRequest[] = [];
  const warnings: unknown[] = [];
  let answer: unknown = { code: 0, out: 'today', err: '' };
  let rejected = false;
  const subject = new LiveDaemonHooks(
    {
      after: (_delay, run) => {
        pending.add(run);
        return () => {
          pending.delete(run);
        };
      },
    },
    {
      warn: (...args) => {
        warnings.push(args);
      },
    },
  );
  const invoke = async (request: ProxyRequest) => {
    calls.push(request);
    if (rejected) throw new Error('fake failed job');
    return response(answer);
  };
  return {
    subject,
    pending,
    calls,
    warnings,
    invoke,
    setAnswer(value: unknown) {
      answer = value;
    },
    reject() {
      rejected = true;
    },
  };
}
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe('hooks of the live approved version', () => {
  test('a replacement removed before the prior child ends never schedules jobs', async () => {
    const f = fixture();
    let ended!: () => void;
    const previousEnded = new Promise<void>(resolve => {
      ended = resolve;
    });
    f.subject.replace('standup', hooks(), f.invoke, previousEnded);
    expect(f.pending.size).toBe(0);
    f.subject.remove('standup');
    ended();
    await settle();
    expect(f.pending.size).toBe(0);
    expect(f.calls).toEqual([]);
  });

  test('dispatches only the running version’s declared hooks, with checked answers', async () => {
    // Arrange
    const f = fixture();
    f.subject.replace('standup', hooks(), f.invoke);
    // Act / Assert
    expect(f.subject.declarations()).toEqual([{ id: 'standup', hooks: hooks() }]);
    expect(
      await f.subject.command('standup', { kind: 'command', name: 'x-standup today', args: [], options: {} }),
    ).toEqual({ code: 0, out: 'today', err: '' });
    f.setAnswer({ text: 'result', data: { count: 3 } });
    expect(await f.subject.tool('standup', { kind: 'tool', name: 'standup_read', input: {} })).toEqual({
      text: 'result',
      data: { count: 3 },
    });
    expect(f.calls.map(call => JSON.parse(call.body!).kind)).toEqual(['command', 'tool']);
    await expect(f.subject.tool('absent', { kind: 'tool', name: 'standup_read', input: null })).rejects.toThrow(
      'no running tool',
    );
    await expect(
      f.subject.command('standup', { kind: 'command', name: 'x-other', args: [], options: {} }),
    ).rejects.toThrow('no running command');
    await expect(f.subject.tool('standup', { kind: 'tool', name: 'foreign', input: null })).rejects.toThrow(
      'no running tool',
    );
    f.setAnswer({ code: -1 });
    await expect(
      f.subject.command('standup', { kind: 'command', name: 'x-standup today', args: [], options: {} }),
    ).rejects.toThrow();
  });

  test('runs non-overlapping jobs, reports failure and cancels old timers on replace/remove', async () => {
    // Arrange
    const f = fixture();
    f.subject.replace('standup', hooks(), f.invoke);
    const first = [...f.pending][0]!;
    f.pending.delete(first);
    // Act
    first();
    expect(f.pending.size).toBe(0);
    await settle();
    // Assert
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({ kind: 'job', name: 'poll' });
    expect(f.pending.size).toBe(1);
    f.reject();
    const second = [...f.pending][0]!;
    f.pending.delete(second);
    second();
    await settle();
    expect(f.warnings).toHaveLength(1);
    expect(f.pending.size).toBe(1);
    const stale = [...f.pending][0]!;
    f.subject.replace('standup', { commands: [], tools: [], jobs: [] }, f.invoke);
    expect(f.pending.size).toBe(0);
    stale();
    await settle();
    expect(f.calls).toHaveLength(2);
    f.subject.remove('standup');
    f.subject.remove('missing');
    expect(f.subject.declarations()).toEqual([]);
  });

  test('a job completing after removal cannot schedule another timer', async () => {
    const f = fixture();
    let finish!: (value: ReturnType<typeof response>) => void;
    f.subject.replace(
      'standup',
      hooks(),
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const run = [...f.pending][0]!;
    f.pending.delete(run);
    run();
    f.subject.remove('standup');
    finish(response(null));
    await settle();
    expect(f.pending.size).toBe(0);
  });
});
