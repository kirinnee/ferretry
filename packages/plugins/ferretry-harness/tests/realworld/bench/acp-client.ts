// A minimal ACP v1 client over a child's stdio: just enough to run ONE prompt and count what happened.
// The benchmark drives a real `fy acp` child this way (PLAN §1.2), for the fake-provider path and the real matrix alike.
import { COMPACTION_UPDATE, META_NS } from '../../../contract/index.ts';
import { maskValues } from './mask.ts';
import { NO_USAGE, addUsage, readUsage, type Usage } from './metrics.ts';

export interface AcpRun {
  readonly stopReason: string;
  readonly usage: Usage;
  readonly toolCalls: number;
  readonly compactions: number;
}

export interface AcpOptions {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly prompt: string;
  readonly timeoutMs: number;
}

type Message = {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string };
};

const STDERR_TAIL = 300;

export async function runPrompt(options: AcpOptions): Promise<AcpRun> {
  const child = Bun.spawn([...options.argv], {
    cwd: options.cwd,
    env: { ...options.env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const secrets = Object.values(options.env);
  const stderr = new Response(child.stderr).text();
  const pending = new Map<number, { resolve: (message: Message) => void; reject: (error: Error) => void }>();
  let toolCalls = 0;
  let compactions = 0;
  let streamed: Usage = NO_USAGE;
  let nextId = 1;
  let timedOut = false;
  let gone: Error | undefined;
  const send = (message: Record<string, unknown>): void => {
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    } catch {
      /* the child is gone: its exit rejects whatever is waiting */
    }
  };
  const request = (method: string, params: unknown): Promise<Message> =>
    new Promise((resolve, reject) => {
      if (gone !== undefined) return reject(gone);
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  // A child that ends (or is killed by the timeout) before it answers must fail the waiting request, never leave it hanging.
  const exited = child.exited.then(async code => {
    const tail = maskValues((await stderr).trim().slice(-STDERR_TAIL), secrets);
    const why = timedOut ? `timed out after ${options.timeoutMs} ms` : `exited with code ${code}`;
    gone = new Error(`the agent ${why} before it answered${tail === '' ? '' : `: ${tail}`}`);
    for (const waiting of pending.values()) waiting.reject(gone);
    pending.clear();
  });

  const onMessage = (message: Message): void => {
    if (message.method === undefined) {
      if (typeof message.id === 'number') {
        pending.get(message.id)?.resolve(message);
        pending.delete(message.id);
      }
      return;
    }
    if (message.method === 'session/update') {
      const update = (message.params?.update ?? {}) as Record<string, unknown>;
      const kind = update.sessionUpdate;
      if (kind === 'tool_call') toolCalls += 1;
      if (kind === COMPACTION_UPDATE) compactions += 1;
      const meta = (update._meta as Record<string, unknown> | undefined)?.[META_NS] as
        | Record<string, unknown>
        | undefined;
      if (meta?.usage !== undefined) streamed = addUsage(streamed, readUsage(meta.usage));
    } else if (message.method === 'session/request_permission' && message.id !== undefined) {
      const choices = (message.params?.options ?? []) as { optionId?: string; kind?: string }[];
      const allow = choices.find(option => option.kind === 'allow_once') ?? choices[0];
      send({
        id: message.id,
        result: {
          outcome: allow === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: allow.optionId },
        },
      });
    } else if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'method not found' } });
  };

  const reading = (async () => {
    let held = '';
    for await (const chunk of child.stdout) {
      held += new TextDecoder().decode(chunk);
      for (let feed = held.indexOf('\n'); feed >= 0; feed = held.indexOf('\n')) {
        const line = held.slice(0, feed).trim();
        held = held.slice(feed + 1);
        if (line === '') continue;
        try {
          onMessage(JSON.parse(line) as Message);
        } catch {
          /* a non-JSON line on stdout is not ours to interpret */
        }
      }
    }
  })();

  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, options.timeoutMs);
  try {
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (init.error !== undefined) throw new Error(`initialize failed: ${init.error.message ?? 'unknown'}`);
    const created = await request('session/new', { cwd: options.cwd, mcpServers: [] });
    const sessionId = (created.result as { sessionId?: string } | undefined)?.sessionId;
    if (sessionId === undefined) throw new Error(`session/new failed: ${created.error?.message ?? 'no session id'}`);
    const answer = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: options.prompt }] });
    if (answer.error !== undefined) throw new Error(`prompt failed: ${answer.error.message ?? 'unknown'}`);
    const result = (answer.result ?? {}) as { stopReason?: string; usage?: unknown };
    // A prompt result's usage is the turn's total; per-update usage is only used when the result carries none.
    const usage = result.usage === undefined ? streamed : readUsage(result.usage);
    send({ id: nextId++, method: 'session/close', params: { sessionId } });
    return {
      stopReason: result.stopReason ?? 'unknown',
      usage,
      toolCalls,
      compactions,
    };
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill();
    await Promise.allSettled([reading, exited]);
  }
}
