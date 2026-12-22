import { describe, expect, test } from 'bun:test';
import type { BusRequestContext, HostedHandler } from '@ferretry/kernel/contract/bus';
import {
  MCP_TAIL_MAX_WRAPPERS,
  type McpTailEventBody,
  type McpTailExitBody,
  type McpWrapperEvent,
} from '../../contract/index.ts';
import { MCP_TAIL_QUEUE_BYTES, MCP_TAIL_QUEUE_MAX } from '../../contract/tail-wrapper.ts';
import {
  createWrapperHost,
  type HostedWrapper,
  NOT_THE_DAEMON,
  TOKEN_NOT_HERE,
  TOO_MANY,
} from '../../tail/lib/wrapper-host.ts';

const TOKEN = 'invented-token-0123456789';

const daemon = { from: 'host', caller: 'mcp' } as unknown as BusRequestContext;

interface Child extends HostedWrapper {
  readonly lines: string[];
  readonly onEvent: (event: McpWrapperEvent) => void;
  killed: number;
  drain(): void;
  exit(code: number | null): void;
}

function rig(options: { linked?: boolean; pipeFull?: boolean; failToStart?: boolean; killFails?: boolean } = {}) {
  const children: Child[] = [];
  const announced: Array<{ topic: string; body: McpTailEventBody | McpTailExitBody }> = [];
  const said: string[] = [];
  const service = createWrapperHost({
    spawner: {
      start: onEvent => {
        if (options.failToStart === true) throw new Error('no such program /secret/path');
        let exit: (code: number | null) => void = () => undefined;
        const exited = new Promise<number | null>(resolve => (exit = resolve));
        let release: () => void = () => undefined;
        const child: Child = {
          lines: [],
          onEvent,
          killed: 0,
          drain: () => release(),
          exited,
          write: line => {
            child.lines.push(line);
            return options.pipeFull !== true || child.lines.length > 1;
          },
          drained: () => new Promise<void>(resolve => (release = resolve)),
          kill: () => {
            child.killed += 1;
            return options.killFails !== true;
          },
          exit: code => {
            release();
            exit(code);
          },
        };
        children.push(child);
        return child;
      },
    },
    announce: ((topic: string, body: McpTailEventBody | McpTailExitBody) => announced.push({ topic, body })) as never,
    say: line => said.push(line),
    linked: options.linked === true,
  });
  const call = (method: string, body: unknown, context: BusRequestContext = daemon) =>
    (service.handlers[method] as HostedHandler)(body as never, context);
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  return { service, children, announced, said, call, settle };
}

const configure = { type: 'configure', upstream: 'https://example.invalid/mcp', host: '127.0.0.1', port: 0 };

describe('the MCP wrapper host', () => {
  test('answers four methods, each in the mcp lane', () => {
    const { service } = rig();
    expect(service.methods).toEqual({
      'mcp.wrapper.start': { effect: 'none', lane: 'mcp' },
      'mcp.wrapper.send': { effect: 'none', lane: 'mcp' },
      'mcp.wrapper.reset': { effect: 'none', lane: 'mcp' },
      'mcp.wrapper.kill': { effect: 'none', lane: 'mcp' },
    });
  });

  test('starts a wrapper, feeds it in order, announces its events and its exit', async () => {
    const t = rig();
    expect(await t.call('mcp.wrapper.start', { wrapper: 'w1' })).toEqual({ ok: true, value: null });
    expect(await t.call('mcp.wrapper.start', { wrapper: 'w1' })).toEqual({ ok: true, value: null });
    expect(t.children).toHaveLength(1);
    expect(await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure })).toEqual({ ok: true, value: null });
    expect(await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } })).toEqual({
      ok: true,
      value: null,
    });
    await t.settle();
    expect(t.children[0]?.lines).toEqual([
      `${JSON.stringify(configure)}\n`,
      `${JSON.stringify({ type: 'token', token: TOKEN })}\n`,
    ]);
    t.children[0]?.onEvent({ type: 'ready', port: 4100 });
    t.children[0]?.exit(0);
    await t.settle();
    expect(t.announced).toEqual([
      { topic: 'mcp.wrapper.event', body: { wrapper: 'w1', event: { type: 'ready', port: 4100 } } },
      { topic: 'mcp.wrapper.exit', body: { wrapper: 'w1', code: 0 } },
    ]);
    expect((await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure })).ok).toBe(false);
    expect(await t.call('mcp.wrapper.start', { wrapper: 'w1' })).toEqual({ ok: true, value: null });
    expect(t.children).toHaveLength(2);
  });

  test('waits for a full pipe, then goes on in order', async () => {
    const t = rig({ pipeFull: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'unavailable', reason: 'signed out' } });
    await t.settle();
    expect(t.children[0]?.lines).toHaveLength(1);
    t.children[0]?.exit(null);
    await t.settle();
    expect(t.children[0]?.lines).toHaveLength(2);
  });

  test('reset ends every wrapper the host runs, drops what waits, and answers once they are gone', async () => {
    const t = rig();
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    await t.call('mcp.wrapper.start', { wrapper: 'w2' });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } });
    let answered = false;
    const reset = t.call('mcp.wrapper.reset', {}).then(answer => {
      answered = true;
      return answer;
    });
    await t.settle();
    expect(t.children.map(child => child.killed)).toEqual([1, 1]);
    // Not answered while a wrapper may still be alive.
    expect(answered).toBe(false);
    for (const child of t.children) child.exit(null);
    expect(await reset).toEqual({ ok: true, value: null });
    expect(t.announced.map(event => event.topic)).toEqual(['mcp.wrapper.exit', 'mcp.wrapper.exit']);
    // Nothing is left to send to.
    expect((await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } })).ok).toBe(
      false,
    );
    expect(await t.call('mcp.wrapper.reset', {})).toEqual({ ok: true, value: null });
  });

  test('reset that cannot end a wrapper says so and ends nothing it was not sure of; only the daemon may ask', async () => {
    const t = rig({ killFails: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    const refused = await t.call('mcp.wrapper.reset', {});
    expect(refused.ok).toBe(false);
    expect(
      (await t.call('mcp.wrapper.reset', {}, { from: 'peer', caller: 'x' } as unknown as BusRequestContext)).ok,
    ).toBe(false);
    expect((await t.call('mcp.wrapper.reset', { extra: 1 })).ok).toBe(false);
  });

  test('kill ends the wrapper and drops what waits; an unknown name is harmless', async () => {
    const t = rig({ pipeFull: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } });
    expect(await t.call('mcp.wrapper.kill', { wrapper: 'w1' })).toEqual({ ok: true, value: null });
    expect(await t.call('mcp.wrapper.kill', { wrapper: 'nobody' })).toEqual({ ok: true, value: null });
    expect(t.children[0]?.killed).toBe(1);
    t.children[0]?.exit(null);
    await t.settle();
    expect(t.children[0]?.lines).toHaveLength(1);
    expect(t.announced.at(-1)).toEqual({ topic: 'mcp.wrapper.exit', body: { wrapper: 'w1', code: null } });
  });

  test('is bounded: so many wrappers, so many waiting commands', async () => {
    const t = rig({ pipeFull: true });
    for (let at = 0; at < MCP_TAIL_MAX_WRAPPERS; at += 1)
      expect((await t.call('mcp.wrapper.start', { wrapper: `w${String(at)}` })).ok).toBe(true);
    const full = await t.call('mcp.wrapper.start', { wrapper: 'extra' });
    expect(full).toEqual({ ok: false, error: { code: 'refused', reason: 'too-many', sentence: TOO_MANY } });
    expect(await t.call('mcp.wrapper.start', { wrapper: 'w0' })).toEqual({ ok: true, value: null });
    for (let at = 0; at < MCP_TAIL_QUEUE_MAX + 1; at += 1)
      await t.call('mcp.wrapper.send', { wrapper: 'w0', command: configure });
    const over = await t.call('mcp.wrapper.send', { wrapper: 'w0', command: configure });
    expect(over.ok === false && over.error.code === 'refused' && over.error.reason).toBe('busy');
  });

  test('says in words, never with the cause, when a wrapper cannot be started', async () => {
    const t = rig({ failToStart: true });
    const answer = await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    expect(answer.ok === false && answer.error.code === 'refused' && answer.error.reason).toBe('cannot-start');
    expect(JSON.stringify(answer)).not.toContain('/secret/path');
    expect(t.said).toEqual(['the Tail host could not start an MCP wrapper']);
  });

  test('answers only the daemon of this host, asking as the mcp plugin', async () => {
    const t = rig();
    for (const context of [
      { from: { kind: 'tails' }, caller: 'mcp' },
      { from: 'host', caller: 'ferrets' },
    ])
      expect(await t.call('mcp.wrapper.start', { wrapper: 'w1' }, context as unknown as BusRequestContext)).toEqual({
        ok: false,
        error: { code: 'refused', reason: 'not-the-daemon', sentence: NOT_THE_DAEMON },
      });
    expect(t.children).toHaveLength(0);
  });

  test('refuses a body it cannot read, without echoing it', async () => {
    const t = rig();
    const answer = await t.call('mcp.wrapper.send', {
      wrapper: 'w1',
      command: { type: 'token', token: TOKEN, extra: 1 },
    });
    expect(answer.ok === false && answer.error.code === 'refused' && answer.error.reason).toBe('bad-request');
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });

  describe('a token', () => {
    test('is refused outright by a host that runs linked, whatever else is true, and never named', async () => {
      const t = rig({ linked: true });
      await t.call('mcp.wrapper.start', { wrapper: 'w1' });
      const answer = await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } });
      expect(answer).toEqual({
        ok: false,
        error: { code: 'refused', reason: 'token-not-here', sentence: TOKEN_NOT_HERE },
      });
      expect(JSON.stringify([answer, t.announced, t.said])).not.toContain(TOKEN);
      await t.settle();
      expect(t.children[0]?.lines).toEqual([]);
      expect((await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure })).ok).toBe(true);
    });

    test('is in memory only until it is written, and never in an event, an exit or a line the host says', async () => {
      const t = rig({ pipeFull: true });
      await t.call('mcp.wrapper.start', { wrapper: 'w1' });
      await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure });
      await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } });
      await t.settle();
      t.children[0]?.onEvent({ type: 'renew', reason: 'ahead' });
      t.children[0]?.exit(1);
      await t.settle();
      expect(JSON.stringify([t.announced, t.said])).not.toContain(TOKEN);
      // It reached the wrapper (the one place it belongs) and nowhere else.
      expect(t.children[0]?.lines.join('')).toContain(TOKEN);
    });
  });

  test('stop ends every wrapper, drops every queue, and waits for them to be gone', async () => {
    const t = rig({ pipeFull: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    await t.call('mcp.wrapper.start', { wrapper: 'w2' });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'token', token: TOKEN } });
    let done = false;
    const stopping = t.service.stop().then(() => (done = true));
    await t.settle();
    expect(t.children.map(child => child.killed)).toEqual([1, 1]);
    expect(done).toBe(false);
    for (const child of t.children) child.exit(null);
    await stopping;
    expect(done).toBe(true);
    expect(t.announced).toEqual([]);
    expect((await t.call('mcp.wrapper.send', { wrapper: 'w1', command: configure })).ok).toBe(false);
  });
});

describe('the mcp tail half', () => {
  test('carries a service and no translator, built from the host’s context, and says whether the host is linked', async () => {
    const { mcpTailImplementation } = await import('../../tail/index.ts');
    expect(mcpTailImplementation.plugin).toBe('mcp');
    expect(mcpTailImplementation.translator).toBeUndefined();
    const said: string[] = [];
    const make = (linked: true | undefined) =>
      mcpTailImplementation.service?.({
        say: (line: string) => said.push(line),
        announce: () => undefined,
        ...(linked === undefined ? {} : { linked }),
      } as never);
    for (const linked of [undefined, true as const]) {
      const service = make(linked);
      expect(Object.keys(service?.methods ?? {}).sort()).toEqual([
        'mcp.wrapper.kill',
        'mcp.wrapper.reset',
        'mcp.wrapper.send',
        'mcp.wrapper.start',
      ]);
      await service?.stop();
    }
  });
});

describe('the host holds what a daemon sends in a burst while the wrapper’s pipe is full', () => {
  test('300 grants into a pipe that is full the whole time are all written, in order, and never refused busy', async () => {
    const t = rig({ pipeFull: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    const answers = [];
    for (let at = 0; at < 300; at += 1)
      answers.push(
        await t.call('mcp.wrapper.send', {
          wrapper: 'w1',
          command: { type: 'grant', digest: `a${String(at).padStart(63, '0')}` },
        }),
      );
    expect(answers.every(answer => answer.ok)).toBe(true);
    const [child] = t.children;
    // The pipe took the first line and then said "full": the rest wait, then drain together.
    expect(child?.lines).toHaveLength(1);
    child?.drain();
    await t.settle();
    await t.settle();
    expect(child?.lines).toHaveLength(300);
    expect(child?.lines.map(line => (JSON.parse(line) as { digest: string }).digest)).toEqual(
      Array.from({ length: 300 }, (_, at) => `a${String(at).padStart(63, '0')}`),
    );
  });

  test('refuses busy past the same bounds the daemon holds, by count and by bytes', async () => {
    const t = rig({ pipeFull: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    const big = {
      type: 'configure',
      upstream: `https://example.invalid/${'p'.repeat(60_000)}`,
      host: '127.0.0.1',
      port: 0,
    };
    const sent = [];
    for (let at = 0; at < 40; at += 1) sent.push(await t.call('mcp.wrapper.send', { wrapper: 'w1', command: big }));
    const refused = sent.filter(answer => !answer.ok);
    expect(refused.length).toBeGreaterThan(0);
    expect(sent.filter(answer => answer.ok).length * 60_000).toBeLessThanOrEqual(MCP_TAIL_QUEUE_BYTES + 120_000);
  });
});

describe('the host says a wrapper is ended only when it is', () => {
  test('a kill the child did not take is said once and answered not-ok, so the daemon asks again; the next one that takes is ok', async () => {
    const t = rig({ killFails: true });
    await t.call('mcp.wrapper.start', { wrapper: 'w1' });
    await t.call('mcp.wrapper.send', { wrapper: 'w1', command: { type: 'grant', digest: 'a'.repeat(64) } });
    const first = await t.call('mcp.wrapper.kill', { wrapper: 'w1' });
    expect(first.ok === false && first.error.code === 'refused' && first.error.reason).toBe('not-ended');
    const second = await t.call('mcp.wrapper.kill', { wrapper: 'w1' });
    expect(second.ok).toBe(false);
    expect(t.said).toEqual(['the Tail host could not end an MCP wrapper at once; the daemon asks again']);
    // It exits at last: asking again finds nothing to end, and that is the end.
    t.children[0]?.exit(null);
    await t.settle();
    expect(await t.call('mcp.wrapper.kill', { wrapper: 'w1' })).toEqual({ ok: true, value: null });
    expect(t.announced.some(entry => entry.topic === 'mcp.wrapper.exit')).toBe(true);
  });
});
