/**
 * A TEST-ONLY FAKE OF CODEX'S APP-SERVER, enough for the ferret-tail's Codex channel and no more. Method list and rules are
 * what the S2 spike measured on codex-cli 0.170.0 (no model call):
 *   client → server: initialize, initialized (notification), thread/start, thread/resume, thread/read, turn/start, turn/steer,
 *     turn/interrupt, thread/loaded/list, thread/unsubscribe;
 *   server → client: thread/started, thread/status/changed, turn/started, item/started, item/completed, item/agentMessage/delta,
 *     turn/completed, serverRequest/resolved, and the request item/commandExecution/requestApproval.
 * Rules it keeps: no lock and no queue between clients (a second `turn/start` on a running thread returns the SAME turn id);
 * a wrong turn id on steer/interrupt is `-32600`; `thread/resume` of a thread that never ran a turn is `no rollout found`;
 * resume returns state, never missed deltas; an approval goes to every attached client, the first answer wins and the second
 * is silently ignored; a client that attaches later gets a pending approval again with the same id.
 * It cannot stand in for the real TUI (that sends ~20 more methods).
 *
 * `FakeCodexCore` is pure and deterministic (a client is a function; a turn moves only when `advance` is called).
 * `serveFakeCodex` puts it on a unix socket as a WebSocket carrying JSON-RPC text frames with no `"jsonrpc"` field.
 */
import { z } from 'zod';

/** One JSON-RPC frame as Codex writes it (no `jsonrpc` member). */
const FrameSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
export type Frame = z.infer<typeof FrameSchema>;
export type Send = (frame: Frame) => void;

interface Turn {
  readonly id: string;
  deltas: string[];
  sent: number;
  status: 'inProgress' | 'completed' | 'interrupted';
}
interface Thread {
  readonly id: string;
  ran: boolean;
  turns: Turn[];
  readonly attached: Set<string>;
}
interface Approval {
  readonly id: number;
  readonly thread: string;
  open: boolean;
}

const refuse = (id: Frame['id'], code: number, message: string): Frame => ({ id: id ?? 0, error: { code, message } });
const text = (params: Frame['params'], key: string): string => {
  const value = params?.[key];
  return typeof value === 'string' ? value : '';
};

export class FakeCodexCore {
  readonly #clients = new Map<string, Send>();
  readonly #threads = new Map<string, Thread>();
  readonly #approvals: Approval[] = [];
  #serial = 0;

  #next(): number {
    this.#serial += 1;
    return this.#serial;
  }

  connect(client: string, send: Send): void {
    this.#clients.set(client, send);
  }

  /** A client went away: its subscriptions end; a running turn keeps going (S2: 10 of 10). */
  disconnect(client: string): void {
    this.#clients.delete(client);
    for (const thread of this.#threads.values()) thread.attached.delete(client);
  }

  #emit(thread: Thread, method: string, params: Frame['params']): void {
    for (const client of thread.attached) this.#clients.get(client)?.({ method, params });
  }

  /** One client frame in. Answers go back to that client; notifications to everyone attached to the thread. */
  receive(client: string, raw: string): void {
    const parsed = FrameSchema.safeParse(JSON.parse(raw));
    const reply = this.#clients.get(client);
    if (!parsed.success || reply === undefined) return;
    const frame = parsed.data;
    if (frame.method === undefined) {
      this.#answered(frame);
      return;
    }
    const params = frame.params;
    const thread = this.#threads.get(text(params, 'threadId'));
    const answer = (result: unknown): void => reply({ id: frame.id ?? 0, result });
    switch (frame.method) {
      case 'initialize':
        answer({ userAgent: 'fake-codex/0.170.0' });
        return;
      case 'initialized':
        return;
      case 'thread/start': {
        const id = `thr-${this.#next()}`;
        const created: Thread = { id, ran: false, turns: [], attached: new Set([client]) };
        this.#threads.set(id, created);
        answer({ thread: { id } });
        this.#emit(created, 'thread/started', { threadId: id });
        return;
      }
      case 'thread/resume': {
        if (thread === undefined || !thread.ran) {
          reply(refuse(frame.id, -32600, `no rollout found for thread ${text(params, 'threadId')}`));
          return;
        }
        thread.attached.add(client);
        answer({ thread: this.#view(thread) });
        // A pending approval is sent again to the client that just attached, with the same id.
        for (const approval of this.#approvals.filter(item => item.open && item.thread === thread.id))
          reply({ id: approval.id, method: 'item/commandExecution/requestApproval', params: { threadId: thread.id } });
        return;
      }
      case 'thread/read':
        if (thread === undefined) reply(refuse(frame.id, -32600, 'thread not found'));
        else answer({ thread: this.#view(thread) });
        return;
      case 'thread/loaded/list':
        answer({ data: [...this.#threads.keys()] });
        return;
      case 'thread/unsubscribe':
        thread?.attached.delete(client);
        answer({});
        return;
      case 'turn/start': {
        if (thread === undefined) {
          reply(refuse(frame.id, -32600, 'thread not found'));
          return;
        }
        const running = thread.turns.find(turn => turn.status === 'inProgress');
        if (running !== undefined) {
          answer({ turn: { id: running.id } });
          return;
        }
        thread.ran = true;
        const turn: Turn = { id: `turn-${this.#next()}`, deltas: [], sent: 0, status: 'inProgress' };
        thread.turns.push(turn);
        answer({ turn: { id: turn.id } });
        this.#emit(thread, 'turn/started', { threadId: thread.id, turn: { id: turn.id } });
        return;
      }
      case 'turn/steer':
      case 'turn/interrupt': {
        const running = thread?.turns.find(turn => turn.status === 'inProgress');
        const wanted = text(params, 'expectedTurnId') || text(params, 'turnId');
        if (thread === undefined || running === undefined || running.id !== wanted) {
          reply(refuse(frame.id, -32600, `expected active turn id ${wanted} but found ${running?.id ?? 'none'}`));
          return;
        }
        answer({});
        if (frame.method === 'turn/interrupt') this.#finish(thread, running, 'interrupted');
        return;
      }
      default:
        reply(refuse(frame.id, -32601, `method not found: ${frame.method}`));
        return;
    }
  }

  /** A client's answer to an approval: the first wins; the rest are ignored without a word. */
  #answered(frame: Frame): void {
    const approval = this.#approvals.find(item => item.id === frame.id && item.open);
    if (approval === undefined) return;
    approval.open = false;
    const thread = this.#threads.get(approval.thread);
    if (thread !== undefined)
      this.#emit(thread, 'serverRequest/resolved', { threadId: thread.id, requestId: approval.id });
  }

  #view(thread: Thread): unknown {
    const running = thread.turns.some(turn => turn.status === 'inProgress');
    return {
      id: thread.id,
      status: running
        ? {
            type: 'active',
            activeFlags: this.#approvals.some(a => a.open && a.thread === thread.id) ? ['waitingOnApproval'] : [],
          }
        : { type: 'idle' },
      turns: thread.turns.map(turn => ({ id: turn.id, status: turn.status, items: [] })),
    };
  }

  #finish(thread: Thread, turn: Turn, status: 'completed' | 'interrupted'): void {
    turn.status = status;
    this.#emit(thread, 'item/completed', {
      threadId: thread.id,
      item: { type: 'agentMessage', text: turn.deltas.join('') },
    });
    this.#emit(thread, 'turn/completed', { threadId: thread.id, turn: { id: turn.id, status } });
    this.#emit(thread, 'thread/status/changed', { threadId: thread.id, status: { type: 'idle' } });
  }

  /** Plays one step of the running turn on `threadId`: the next delta, or (when `deltas` ran out) the finish. False when no turn runs. */
  advance(threadId: string, deltas: readonly string[]): boolean {
    const thread = this.#threads.get(threadId);
    const turn = thread?.turns.find(item => item.status === 'inProgress');
    if (thread === undefined || turn === undefined) return false;
    const next = deltas[turn.sent];
    if (next === undefined) this.#finish(thread, turn, 'completed');
    else {
      turn.sent += 1;
      turn.deltas.push(next);
      if (turn.sent === 1) this.#emit(thread, 'item/started', { threadId, item: { type: 'agentMessage' } });
      this.#emit(thread, 'item/agentMessage/delta', { threadId, delta: next });
    }
    return true;
  }

  /** Asks every attached client to approve a command; returns the request id. */
  requestApproval(threadId: string): number {
    const thread = this.#threads.get(threadId);
    const id = 1000 + this.#next();
    this.#approvals.push({ id, thread: threadId, open: true });
    for (const client of thread?.attached ?? [])
      this.#clients.get(client)?.({ id, method: 'item/commandExecution/requestApproval', params: { threadId } });
    return id;
  }
}

/** The app-server on a unix socket: WebSocket upgrade, then JSON-RPC text frames. Returns what stops it. */
export const serveFakeCodex = (path: string, core: FakeCodexCore): { readonly stop: () => void } => {
  let serial = 0;
  const nextClient = (): number => {
    serial += 1;
    return serial;
  };
  const server = Bun.serve<{ readonly client: string }>({
    unix: path,
    fetch: (request, self) =>
      self.upgrade(request, { data: { client: `c${nextClient()}` } })
        ? undefined
        : new Response('upgrade required', { status: 426 }),
    websocket: {
      open: socket => core.connect(socket.data.client, frame => socket.send(JSON.stringify(frame))),
      message: (socket, message) => core.receive(socket.data.client, String(message)),
      close: socket => core.disconnect(socket.data.client),
    },
  });
  return { stop: () => void server.stop(true) };
};
