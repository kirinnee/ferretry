/**
 * EXERCISES THE TWO NETWORK FAKES for real: the Codex app-server on a unix socket (a WebSocket client runs a whole turn), and
 * the ACP agent as a child process on stdio pipes. The base cannot launch either as a ferret yet, so this is what the BEFORE
 * report can say about them: each answers the method list its spike measured, end to end, with no model.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeCodexCore, type Frame, serveFakeCodex } from './codex-app-server.ts';

const never = (what: string, ms: number): Promise<never> =>
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} did not arrive in ${ms} ms`)), ms));

/** A Codex turn over the socket: initialize, thread/start, turn/start, two deltas, the finish. */
export const exerciseCodex = async (dir: string): Promise<string> => {
  const core = new FakeCodexCore();
  const path = join(dir, 'codex.sock');
  const server = serveFakeCodex(path, core);
  const started = performance.now();
  try {
    const seen: Frame[] = [];
    const socket = new (WebSocket as unknown as new (url: string) => WebSocket)(`ws+unix://${path}`);
    socket.onmessage = event => void seen.push(JSON.parse(String(event.data)) as Frame);
    await Promise.race([new Promise(done => (socket.onopen = done)), never('the socket', 5000)]);
    const call = async (id: number, method: string, params: Record<string, unknown> = {}): Promise<Frame> => {
      socket.send(JSON.stringify({ id, method, params }));
      const answered = async (): Promise<Frame> => {
        for (;;) {
          const hit = seen.find(frame => frame.id === id && frame.method === undefined);
          if (hit !== undefined) return hit;
          await Bun.sleep(5);
        }
      };
      return await Promise.race([answered(), never(method, 5000)]);
    };
    await call(1, 'initialize');
    const thread = ((await call(2, 'thread/start')).result as { thread: { id: string } }).thread.id;
    await call(3, 'turn/start', { threadId: thread });
    core.advance(thread, ['hel', 'lo']);
    core.advance(thread, ['hel', 'lo']);
    core.advance(thread, ['hel', 'lo']);
    await Bun.sleep(50);
    const methods = seen.filter(frame => frame.method !== undefined).map(frame => frame.method);
    socket.close();
    const want = [
      'thread/started',
      'turn/started',
      'item/started',
      'item/agentMessage/delta',
      'item/agentMessage/delta',
      'item/completed',
      'turn/completed',
    ];
    return want.every(method => methods.includes(method))
      ? `answered a whole turn over a unix socket (initialize, thread/start, turn/start, 2 deltas, completed) in ${Math.round(performance.now() - started)} ms (M)`
      : `failed (the turn's notifications were ${methods.join(', ')})`;
  } catch (error) {
    return `failed (${String(error instanceof Error ? error.message : error).slice(0, 120)})`;
  } finally {
    server.stop();
  }
};

/** An ACP agent on stdio: initialize, session/new, session/prompt streams chunks and ends `end_turn`. */
export const exerciseAcp = async (): Promise<string> => {
  const started = performance.now();
  const child = Bun.spawn(
    [process.execPath, fileURLToPath(new URL('./acp-agent-bin.ts', import.meta.url)), 'the build is green'],
    {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
    },
  );
  try {
    for (const [id, method, params] of [
      [1, 'initialize', {}],
      [2, 'session/new', {}],
      [3, 'session/prompt', { sessionId: 'sess-1' }],
    ] as const)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    child.stdin.end();
    const lines = (await Promise.race([new Response(child.stdout).text(), never('the agent', 10_000)]))
      .trim()
      .split('\n');
    const chunks = lines.filter(line => line.includes('agent_message_chunk')).length;
    return lines.some(line => line.includes('end_turn')) && chunks === 4
      ? `answered initialize, session/new and a prompt of ${chunks} chunks ending end_turn, as a child on stdio pipes, in ${Math.round(performance.now() - started)} ms (M)`
      : `failed (${lines.length} lines, ${chunks} chunks)`;
  } catch (error) {
    return `failed (${String(error instanceof Error ? error.message : error).slice(0, 120)})`;
  } finally {
    child.kill();
  }
};
