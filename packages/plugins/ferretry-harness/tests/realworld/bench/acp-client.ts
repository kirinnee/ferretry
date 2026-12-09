// A minimal ACP v1 client over a child's stdio: just enough to run ONE prompt and count what happened.
// The benchmark drives a real `fy acp` child this way (PLAN §1.2); the fake path drives bench/fake-agent.ts the same way.
import { NO_USAGE, addUsage, readUsage, type Usage } from './metrics.ts';

/** The namespaced `_meta` key every Ferretry ACP extension travels under (contract META_NS, PLAN §1.2). */
const META_KEY = 'ferretry.dev';

export interface AcpRun {
  readonly stopReason: string;
  readonly usage: Usage;
  readonly toolCalls: number;
  readonly compactions: number;
  readonly stderr: string;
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

export async function runPrompt(options: AcpOptions): Promise<AcpRun> {
  const child = Bun.spawn([...options.argv], {
    cwd: options.cwd,
    env: { ...options.env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stderr = new Response(child.stderr).text();
  const pending = new Map<number, (message: Message) => void>();
  let toolCalls = 0;
  let compactions = 0;
  let streamed: Usage = NO_USAGE;
  let nextId = 1;
  const send = (message: Record<string, unknown>): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const request = (method: string, params: unknown): Promise<Message> =>
    new Promise(resolve => {
      const id = nextId++;
      pending.set(id, resolve);
      send({ id, method, params });
    });

  const onMessage = (message: Message): void => {
    if (message.method === undefined) {
      if (typeof message.id === 'number') pending.get(message.id)?.(message);
      return;
    }
    if (message.method === 'session/update') {
      const update = (message.params?.update ?? {}) as Record<string, unknown>;
      const kind = update.sessionUpdate;
      if (kind === 'tool_call') toolCalls += 1;
      if (kind === 'compaction') compactions += 1;
      const meta = (update._meta as Record<string, unknown> | undefined)?.[META_KEY] as
        | Record<string, unknown>
        | undefined;
      if (meta?.usage !== undefined) streamed = addUsage(streamed, readUsage(meta.usage));
    } else if (message.method === 'session/request_permission' && message.id !== undefined) {
      const options_ = (message.params?.options ?? []) as { optionId?: string; kind?: string }[];
      const allow = options_.find(option => option.kind === 'allow_once') ?? options_[0];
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

  const timer = setTimeout(() => child.kill(), options.timeoutMs);
  try {
    const init = await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (init.error !== undefined) throw new Error(`initialize failed: ${init.error.message ?? 'unknown'}`);
    const created = await request('session/new', { cwd: options.cwd, mcpServers: [] });
    const sessionId = (created.result as { sessionId?: string } | undefined)?.sessionId;
    if (sessionId === undefined) throw new Error(`session/new failed: ${created.error?.message ?? 'no session id'}`);
    const answer = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: options.prompt }] });
    if (answer.error !== undefined) throw new Error(`prompt failed: ${answer.error.message ?? 'unknown'}`);
    const result = (answer.result ?? {}) as { stopReason?: string; usage?: unknown };
    const final = result.usage === undefined ? NO_USAGE : readUsage(result.usage);
    // A prompt result's usage is the turn's total; per-update usage is only used when the result carries none.
    const usage = result.usage === undefined ? streamed : final;
    send({ id: nextId++, method: 'session/close', params: { sessionId } });
    return { stopReason: result.stopReason ?? 'unknown', usage, toolCalls, compactions, stderr: '' };
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill();
    await Promise.allSettled([reading, child.exited]);
    void stderr;
  }
}
