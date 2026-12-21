import type { BusResult, HostedHandler, HostedMethod, TailService } from '@ferretry/kernel/contract/bus';
import type { z } from 'zod';
import {
  MCP_TAIL_MAX_WRAPPERS,
  MCP_TAIL_QUEUE_BYTES,
  MCP_TAIL_QUEUE_MAX,
  McpTailKillSchema,
  McpTailResetSchema,
  type McpTailEventBody,
  type McpTailExitBody,
  McpTailSendSchema,
  McpTailStartSchema,
  type McpWrapperCommand,
  type McpWrapperEvent,
} from '../../contract/index.ts';

/** One wrapper process as the host holds it. */
export interface HostedWrapper {
  /** Writes one line to the wrapper's stdin. `false`: the pipe is full, wait for {@link HostedWrapper.drained}. */
  write(line: string): boolean;
  /** Resolves when a full pipe can take more (or the wrapper is gone). */
  drained(): Promise<void>;
  /** Ends the wrapper. `false`: the signal was not delivered, so the wrapper may still be alive. */
  kill(): boolean;
  /** Resolves once the process is gone, with its exit code (`null` when a signal ended it). */
  readonly exited: Promise<number | null>;
}

/** Starts a wrapper program as a child of this host. Throws when none can be started. */
export interface WrapperSpawner {
  start(onEvent: (event: McpWrapperEvent) => void): HostedWrapper;
}

export interface WrapperHostDeps {
  readonly spawner: WrapperSpawner;
  /** Says an event of this service's own name to the daemon (`mcp.wrapper.event`, `mcp.wrapper.exit`). */
  readonly announce: {
    (topic: 'mcp.wrapper.event', body: McpTailEventBody): void;
    (topic: 'mcp.wrapper.exit', body: McpTailExitBody): void;
  };
  /** A line for this host's operator. Never carries a command. */
  readonly say: (line: string) => void;
  /** `true` when this host runs on its own machine, linked to a daemon elsewhere. */
  readonly linked: boolean;
}

const refused = (reason: string, sentence: string): BusResult<never> => ({
  ok: false,
  error: { code: 'refused', reason, sentence },
});

export const NOT_THE_DAEMON = 'Only this machine’s daemon may run wrappers in the Tail host.';
export const TOKEN_NOT_HERE =
  'This Tail host runs on another machine than the daemon and is never sent a sign-in token.';
export const TOO_MANY = 'The Tail host already runs the most wrappers it will.';
const BAD_REQUEST = 'The Tail host could not read this wrapper request.';
const NO_WRAPPER = 'The Tail host runs no wrapper by that name.';
const BUSY = 'The wrapper is not reading its commands fast enough.';
const NOT_ENDED = 'The Tail host could not end the wrapper yet.';
const COULD_NOT_START = 'The Tail host could not start the wrapper.';

interface Held {
  readonly child: HostedWrapper;
  /** Commands in order. A `token` sits here only until it is written to the wrapper, and is dropped with it. */
  readonly queue: Array<{ readonly command: McpWrapperCommand; readonly size: number }>;
  /** The bytes waiting in the queue. */
  queued: number;
  writing: boolean;
}

/**
 * THE MCP WRAPPERS RUN IN THE TAIL HOST (FT-22), as children of the host and never in its own loop: the host starts a wrapper
 * the daemon names, writes the daemon's commands to its stdin in order, announces what the wrapper says, and ends it when the
 * daemon says so, when it exits, or when the host stops. A wrapper also ends when the host does, however the host ends: its
 * stdin closes with the host's own, and the wrapper leaves when stdin closes.
 *
 * Bounded: {@link MCP_TAIL_MAX_WRAPPERS} wrappers, {@link MCP_TAIL_QUEUE_MAX} waiting commands (and {@link MCP_TAIL_QUEUE_BYTES} bytes) each. Every handler answers once
 * the work is queued, so a tool call served in another lane never waits behind a wrapper's control.
 *
 * TOKENS: only the daemon of this machine speaks here (`from: 'host'` and the plugin's own id), and a host that runs LINKED
 * from another machine refuses a `token` command outright. A token lives in memory only, in its queue until it is written,
 * and is dropped when the wrapper is killed or exits and when the host stops; no answer, event or line names a command.
 */
export function createWrapperHost(deps: WrapperHostDeps): TailService {
  const held = new Map<string, Held>();
  /** The wrappers a failed kill was already said for. */
  const unended = new Set<string>();

  const guarded =
    <S extends z.ZodType>(
      schema: S,
      run: (body: z.infer<S>) => BusResult<null> | Promise<BusResult<null>>,
    ): HostedHandler =>
    async (body, context) => {
      if (context.from !== 'host' || context.caller !== 'mcp') return refused('not-the-daemon', NOT_THE_DAEMON);
      const parsed = schema.safeParse(body);
      return parsed.success ? await run(parsed.data) : refused('bad-request', BAD_REQUEST);
    };

  const end = (wrapper: string, entry: Held, code: number | null): void => {
    if (held.get(wrapper) !== entry) return;
    held.delete(wrapper);
    unended.delete(wrapper);
    entry.queue.length = 0;
    entry.queued = 0;
    deps.announce('mcp.wrapper.exit', { wrapper, code });
  };

  /** Writes the waiting commands one at a time, in order, waiting for the pipe whenever it is full. */
  const flush = async (entry: Held): Promise<void> => {
    if (entry.writing) return;
    entry.writing = true;
    try {
      for (let next = entry.queue.shift(); next !== undefined; next = entry.queue.shift()) {
        entry.queued -= next.size;
        if (!entry.child.write(`${JSON.stringify(next.command)}\n`)) await entry.child.drained();
      }
    } finally {
      entry.writing = false;
    }
  };

  const handlers: Record<string, HostedHandler> = {
    'mcp.wrapper.start': guarded(McpTailStartSchema, ({ wrapper }) => {
      if (held.has(wrapper)) return { ok: true, value: null };
      if (held.size >= MCP_TAIL_MAX_WRAPPERS) return refused('too-many', TOO_MANY);
      let child: HostedWrapper;
      try {
        child = deps.spawner.start(event => deps.announce('mcp.wrapper.event', { wrapper, event }));
      } catch {
        deps.say('the Tail host could not start an MCP wrapper');
        return refused('cannot-start', COULD_NOT_START);
      }
      const entry: Held = { child, queue: [], queued: 0, writing: false };
      held.set(wrapper, entry);
      void child.exited.then(code => end(wrapper, entry, code));
      return { ok: true, value: null };
    }),
    'mcp.wrapper.send': guarded(McpTailSendSchema, ({ wrapper, command }) => {
      const entry = held.get(wrapper);
      if (entry === undefined) return refused('no-wrapper', NO_WRAPPER);
      if (command.type === 'token' && deps.linked) return refused('token-not-here', TOKEN_NOT_HERE);
      const size = JSON.stringify(command).length;
      if (entry.queue.length >= MCP_TAIL_QUEUE_MAX || entry.queued + size > MCP_TAIL_QUEUE_BYTES)
        return refused('busy', BUSY);
      entry.queue.push({ command, size });
      entry.queued += size;
      void flush(entry);
      return { ok: true, value: null };
    }),
    // A daemon that restarted holds none of the wrappers this host still runs for the one it replaced: all end, and the answer waits for it.
    'mcp.wrapper.reset': guarded(McpTailResetSchema, async () => {
      const ending = [...held.values()];
      for (const entry of ending) {
        entry.queue.length = 0;
        entry.queued = 0;
        if (!entry.child.kill()) return refused('not-ended', NOT_ENDED);
      }
      await Promise.all(ending.map(entry => entry.child.exited));
      return { ok: true, value: null };
    }),
    'mcp.wrapper.kill': guarded(McpTailKillSchema, ({ wrapper }) => {
      const entry = held.get(wrapper);
      if (entry === undefined) return { ok: true, value: null };
      entry.queue.length = 0;
      entry.queued = 0;
      // A signal that was not delivered is no proof the wrapper is gone: it is said once and answered not-ok, so the daemon asks again.
      if (entry.child.kill()) return { ok: true, value: null };
      if (!unended.has(wrapper)) {
        unended.add(wrapper);
        deps.say('the Tail host could not end an MCP wrapper at once; the daemon asks again');
      }
      return refused('not-ended', NOT_ENDED);
    }),
  };
  const methods: Record<string, HostedMethod> = Object.fromEntries(
    Object.keys(handlers).map(name => [name, { effect: 'none', lane: 'mcp' } satisfies HostedMethod]),
  );

  return {
    methods,
    handlers,
    stop: async () => {
      const ending = [...held.values()];
      for (const entry of ending) {
        entry.queue.length = 0;
        entry.queued = 0;
        entry.child.kill();
      }
      held.clear();
      await Promise.allSettled(ending.map(entry => entry.child.exited));
    },
  };
}
