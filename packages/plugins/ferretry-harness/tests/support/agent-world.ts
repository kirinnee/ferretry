/**
 * An in-memory ACP "runner" for the agent core's tests: it drives an `AcpAgent` over a fake pipe, answers `session/request_permission`
 * as a test says, and records every frame the agent wrote. The model is a scripted fake and the tools are plain functions.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAgent, type AgentDeps } from '../../agent/core/agent.ts';
import { type AgentIo, RpcPeer } from '../../agent/core/rpc.ts';
import type {
  ModeDriver,
  ModelEvent,
  ModelRequest,
  ProviderAdapter,
  ToolHost,
  ToolOutcome,
  ToolSpec,
} from '../../contract/index.ts';

export type Frame = Record<string, any>;

class Pipe implements AgentIo {
  readonly frames: Frame[] = [];
  readonly stderr: string[] = [];
  #queue: string[] = [];
  #wake: (() => void) | undefined;
  #closed = false;
  /** Called with every frame the agent writes: how a test answers a permission ask. */
  onFrame: (frame: Frame) => void = () => undefined;

  readonly lines: AsyncIterable<string> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<string>> => {
        for (;;) {
          const next = this.#queue.shift();
          if (next !== undefined) return { value: next, done: false };
          if (this.#closed) return { value: undefined, done: true };
          await new Promise<void>(resolve => {
            this.#wake = resolve;
          });
        }
      },
    }),
  };

  write(line: string): void {
    const frame = JSON.parse(line) as Frame;
    this.frames.push(frame);
    this.onFrame(frame);
  }
  log(text: string): void {
    this.stderr.push(text);
  }
  feed(frame: Frame): void {
    this.#queue.push(JSON.stringify({ jsonrpc: '2.0', ...frame }));
    this.#wake?.();
  }
  close(): void {
    this.#closed = true;
    this.#wake?.();
  }
}

export interface FakeModel {
  readonly provider: ProviderAdapter;
  readonly requests: ModelRequest[];
}

/** A provider that answers call N with `responses[N]` (the last repeats when `loop`), recording every request. */
export function fakeModel(
  responses: readonly (readonly ModelEvent[] | ((signal: AbortSignal) => AsyncIterable<ModelEvent>))[],
  loop = false,
): FakeModel {
  const requests: ModelRequest[] = [];
  let index = 0;
  return {
    requests,
    provider: {
      stream(request, signal) {
        requests.push(request);
        const pick = responses[Math.min(index, responses.length - 1)];
        if (index < responses.length || loop) index += 1;
        if (pick === undefined) throw new Error('the fake model has no response');
        if (typeof pick === 'function') return pick(signal);
        return (async function* () {
          for (const event of pick) yield event;
        })();
      },
    },
  };
}

const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.01 } as const;
export const say = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'usage', usage },
  { type: 'stop', reason: 'end', message: [{ type: 'text', text }] },
];
export const callTool = (name: string, input: unknown, text = '', id = 'p1'): ModelEvent[] => [
  ...(text === '' ? [] : [{ type: 'text', delta: text } as ModelEvent]),
  { type: 'tool-call', id, name, input },
  { type: 'usage', usage },
  {
    type: 'stop',
    reason: 'tool-use',
    message: [...(text === '' ? [] : [{ type: 'text' as const, text }]), { type: 'tool-call', id, name, input }],
  },
];

export function fakeTools(
  specs: readonly ToolSpec[],
  run: (name: string, input: unknown, signal: AbortSignal) => Promise<ToolOutcome>,
): ToolHost & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    list: () => specs,
    call: async (name, input, signal) => {
      calls.push(name);
      return await run(name, input, signal);
    },
  };
}

export const spec = (name: string, kind: ToolSpec['kind']): ToolSpec => ({ name, description: name, input: {}, kind });

export const plainDriver: ModeDriver = {
  system: async () => 'system',
  tools: host => host,
  prepareCall: async ({ messages }) => ({ messages }),
  afterTurn: async () => undefined,
  compactNow: async () => undefined,
};

export interface World {
  readonly home: string;
  readonly pipe: Pipe;
  readonly agent: AcpAgent;
  readonly done: Promise<void>;
  /** Sends a request and resolves with its response frame. */
  call(method: string, params: unknown): Promise<Frame>;
  notify(method: string, params: unknown): void;
  updates(): Frame[];
  finish(): Promise<void>;
}

export function world(options: {
  readonly home?: string;
  readonly model: FakeModel;
  readonly tools: ToolHost;
  readonly driver?: ModeDriver;
  readonly limits?: AgentDeps['limits'];
  /** Auto's look at the calls. */
  readonly autoFor?: AgentDeps['autoFor'];
  /** The ferret's own hand-off folders. */
  readonly handoffs?: readonly string[];
  /** Replaces the default tool opening (a test that needs the `note` it is handed). */
  readonly openTools?: AgentDeps['openTools'];
  /** Which option to pick when the agent asks; default allow. */
  readonly permission?: (frame: Frame) => 'allow_once' | 'reject_once' | 'hold';
  /** The `_meta` the runner's answer to an ask carries (a rule refused it, or why it could only be denied). */
  readonly answerMeta?: unknown;
}): World {
  const home = options.home ?? mkdtempSync(join(tmpdir(), 'fyh-core-'));
  const pipe = new Pipe();
  const peer = new RpcPeer(pipe);
  let n = 0;
  const agent = new AcpAgent(
    {
      home,
      mode: 'strict',
      version: 'test',
      createDriver: () => options.driver ?? plainDriver,
      shellEnv: {},
      secretVars: [],
      provider: options.model.provider,
      defaultModel: 'test-model',
      modelInfo: () => ({ providerId: 'test', limit: { context: 1000 } }),
      ...(options.handoffs === undefined ? {} : { handoffs: options.handoffs }),
      facts: async () => ({ skills: [], readableRoots: [home] }),
      instructions: async () => [],
      openTools: options.openTools ?? (async () => ({ host: options.tools, dispose: async () => undefined })),
      ...(options.autoFor === undefined ? {} : { autoFor: options.autoFor }),
      limits: options.limits ?? { maxSteps: 20 },
      now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, n++)),
      newId: () => 'sess-1',
      log: line => pipe.log(line),
      flushMs: 1,
    },
    peer,
  );
  const waiting = new Map<number, (frame: Frame) => void>();
  pipe.onFrame = frame => {
    if (frame.method === 'session/request_permission') {
      const choice = options.permission?.(frame) ?? 'allow_once';
      if (choice !== 'hold')
        queueMicrotask(() =>
          pipe.feed({
            id: frame.id,
            result: {
              outcome: { outcome: 'selected', optionId: choice },
              ...(options.answerMeta === undefined ? {} : { _meta: options.answerMeta }),
            },
          }),
        );
    } else if (frame.id !== undefined && frame.method === undefined) waiting.get(frame.id)?.(frame);
  };
  const done = peer.run(agent);
  let next = 1;
  return {
    home,
    pipe,
    agent,
    done,
    call(method, params) {
      const id = next++;
      return new Promise<Frame>(resolve => {
        waiting.set(id, resolve);
        pipe.feed({ id, method, params });
      });
    },
    notify: (method, params) => pipe.feed({ method, params }),
    updates: () =>
      pipe.frames.filter(frame => frame.method === 'session/update').map(frame => frame.params.update as Frame),
    async finish() {
      pipe.close();
      await done;
      await agent.shutdown();
    },
  };
}

export function cleanup(home: string): void {
  rmSync(home, { recursive: true, force: true });
}

export const seqOf = (update: Frame): number => update._meta['ferretry.dev'].seq as number;
