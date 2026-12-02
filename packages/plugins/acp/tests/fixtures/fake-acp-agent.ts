/**
 * A FAKE ACP AGENT for the runner's tests: a bun script that speaks ACP v1 over stdio the way a real agent does, driven by a
 * JSON script file (`script.json` in its working folder: its command is the runner's real launch shape, with no path in it). No network, no model, no real agent. Every frame it receives is logged by METHOD NAME only to
 * `script.log`; the `session/new` / `resume` / `load` params are written to `script.received` so a test can prove what the
 * runner SENT (and that it wrote nowhere else).
 *
 * Script: { log, received, session?, newError?, newErrorCode?, holdInitialize?, replay?: update[], stderr?: string, prompts: Step[][] }
 * Step:   { update } | { permission } | { wait: ms } | { hang } | { crash: code } | { garbage } | { closeStdout } | { orphan } | { fail: code } | { end: stopReason }
 */
import { appendFileSync, closeSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

interface Script {
  log: string;
  received: string;
  session?: string;
  newError?: boolean;
  newErrorCode?: number;
  holdInitialize?: boolean;
  replay?: unknown[];
  stderr?: string;
  orphanPid?: string;
  prompts: Record<string, unknown>[][];
}
const script = JSON.parse(readFileSync(join(process.cwd(), 'script.json'), 'utf8')) as Script;
const SESSION = script.session ?? 'sess-1';
let promptIndex = 0;
let nextId = 1000;
let cancel: () => void = () => undefined;
const waiting = new Map<string | number, (result: unknown) => void>();

/** Writes straight to fd 1 (no stream wrapper), so the `closeStdout` step really closes the pipe. */
const out = (text: string): void => void writeSync(1, text);
const send = (message: Record<string, unknown>): void => {
  out(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
};
const log = (entry: Record<string, unknown>): void => appendFileSync(script.log, `${JSON.stringify(entry)}\n`);
if (script.stderr !== undefined) process.stderr.write(script.stderr);

async function runPrompt(id: string | number): Promise<void> {
  const steps = script.prompts[promptIndex++] ?? [{ end: 'end_turn' }];
  const cancelled = new Promise<'cancelled'>(resolve => {
    cancel = () => resolve('cancelled');
  });
  for (const step of steps) {
    if ('update' in step) send({ method: 'session/update', params: { sessionId: SESSION, update: step.update } });
    else if ('permission' in step) {
      const requestId = nextId++;
      const answered = new Promise<unknown>(resolve => waiting.set(requestId, resolve));
      send({
        id: requestId,
        method: 'session/request_permission',
        params: { sessionId: SESSION, ...(step.permission as object) },
      });
      const result = await Promise.race([answered, cancelled]);
      log({ permissionAnswer: result });
      if (result === 'cancelled') return send({ id, result: { stopReason: 'cancelled' } });
    } else if ('wait' in step) await Bun.sleep(step.wait as number);
    else if ('hang' in step) {
      await cancelled;
      return send({ id, result: { stopReason: 'cancelled' } });
    } else if ('crash' in step) process.exit(step.crash as number);
    else if ('closeStdout' in step) {
      // Closes its end of the pipe and stays alive: it can never answer again.
      closeSync(1);
      await new Promise(() => undefined);
    } else if ('orphan' in step) {
      // A descendant in the agent's own process group that outlives the agent and holds the pipes.
      const orphan = Bun.spawn(['sleep', '60'], { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
      writeFileSync(script.orphanPid as string, String(orphan.pid));
    } else if ('fail' in step) return send({ id, error: { code: step.fail as number, message: 'failed' } });
    else if ('garbage' in step) out('this is not json\n');
    else if ('end' in step)
      return send({ id, result: { stopReason: step.end, usage: step.usage ?? { inputTokens: 11, outputTokens: 7 } } });
  }
  send({ id, result: { stopReason: 'end_turn' } });
}

function handle(message: {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}): void {
  const { id, method, params } = message;
  if (method === undefined) {
    if (id !== undefined) waiting.get(id)?.(message.result);
    return;
  }
  log({ method });
  switch (method) {
    case 'initialize':
      // Never answered: a start stays in its handshake for as long as the test wants it to.
      if (script.holdInitialize === true) break;
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      break;
    case 'session/new':
      writeFileSync(script.received, JSON.stringify(params));
      if (script.newError === true)
        send({
          id,
          error: { code: script.newErrorCode ?? -32000, message: `cannot start: ${JSON.stringify(params)}` },
        });
      else send({ id, result: { sessionId: SESSION } });
      break;
    case 'session/resume':
    case 'session/load':
      writeFileSync(script.received, JSON.stringify(params));
      if (method === 'session/load')
        for (const update of script.replay ?? [])
          send({ method: 'session/update', params: { sessionId: SESSION, update } });
      send({ id, result: {} });
      break;
    case 'session/set_config_option':
      send({ id, result: {} });
      break;
    case 'session/prompt':
      void runPrompt(id as string | number);
      break;
    case 'session/cancel':
      cancel();
      break;
    case 'session/close':
      send({ id, result: {} });
      process.exit(0);
      break;
    default:
      send({ id, error: { code: -32601, message: 'method not found' } });
  }
}

let held = '';
for await (const chunk of Bun.stdin.stream()) {
  held += new TextDecoder().decode(chunk);
  for (;;) {
    const feed = held.indexOf('\n');
    if (feed < 0) break;
    const line = held.slice(0, feed);
    held = held.slice(feed + 1);
    if (line.trim() !== '') handle(JSON.parse(line));
  }
}
