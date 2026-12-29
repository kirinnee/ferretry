/**
 * A FAKE ACP AGENT for the runner's tests: a bun script that speaks ACP v1 over stdio the way a real agent does, driven by a
 * JSON script file (`script.json` in its working folder: its command is the runner's real launch shape, with no path in it). No network, no model, no real agent. Every frame it receives is logged by METHOD NAME only to
 * `script.log`; the `session/new` / `resume` / `load` params are written to `script.received` so a test can prove what the
 * runner SENT (and that it wrote nowhere else).
 *
 * The Ferretry extensions (`_meta["ferretry.dev"]`): a step's `seq` numbers its update and `meta` adds members (`app`, `compaction`); a
 * `session/resume` or `load` re-sends the script's `journal` entries numbered above the `lastSeq` it was given (all of them with
 * `resendAll`, an agent that ignores it); `_ferretry/echo` answers its params, `_ferretry/fail` answers an error, `_ferretry/hang`
 * never answers; `cgroup` is a file the agent writes its own `/proc/self/cgroup` to when it initializes.
 *
 * `{ permission, proceed: true }` asks and goes on WITHOUT waiting for the answer (an agent whose yes came from somewhere else);
 * `{ permissions: [p1, p2, ..] }` asks all at once and waits for every answer, each logged as `permissionAnswer` in the order asked.
 *
 * `resumePermission` is a permission request the agent asks DURING a `session/resume` / `load` and waits on before it answers the handshake
 * (the way dsh / OpenCode can); what it was answered is logged as `resumePermissionAnswer`.
 *
 * `lateReplay` is replay a `session/load` sends AFTER its answer, each `after` ms from the request (an agent that streams history
 * without waiting for it).
 *
 * Script: { log, received, session?, newError?, newErrorCode?, holdInitialize?, replay?: update[], lateReplay?: { after, update }[], journal?: { seq, update }[], resendAll?: boolean, cgroup?: string, stderr?: string, prompts: Step[][] }
 * Step:   { update, seq?, meta? } | { permission, proceed? } | { permissions: [..] } | { wait: ms } | { hang } | { crash: code } | { garbage } | { closeStdout } | { orphan } | { fail: code } | { end: stopReason }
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
  lateReplay?: { after: number; update: unknown }[];
  journal?: { seq: number; update: unknown }[];
  resendAll?: boolean;
  resumePermission?: Record<string, unknown>;
  cgroup?: string;
  stderr?: string;
  orphanPid?: string;
  /** What `session/new` and `resume` list as models (`models` of the answer). */
  models?: { currentModelId?: string; availableModels?: unknown[] };
  /** How `session/set_config_option` answers: `echo` the options now current, `empty` an empty result, `other` keep a different model, `error` an error (the default is an empty result). */
  setAnswer?: 'echo' | 'empty' | 'other' | 'error';
  /** Milliseconds the agent takes to answer `session/set_config_option`. */
  setDelayMs?: number;
  /**
   * How Ferretry's own agent closes: `session/close` first answers the running prompt `cancelled`, then lives on for this many ms (still
   * logging whatever it is sent, a prompt too) before it answers the close and exits. Absent: it answers the close and exits at once.
   */
  closeLiveMs?: number;
  prompts: Record<string, unknown>[][];
}
const script = JSON.parse(readFileSync(join(process.cwd(), 'script.json'), 'utf8')) as Script;
const SESSION = script.session ?? 'sess-1';
let promptIndex = 0;
/** The options the agent holds now, as `session/set_config_option` answered them. */
const current: Record<string, string> = {};
let nextId = 1000;
let cancel: () => void = () => undefined;
const waiting = new Map<string | number, (result: unknown) => void>();

/** Writes straight to fd 1 (no stream wrapper), so the `closeStdout` step really closes the pipe. */
const out = (text: string): void => void writeSync(1, text);
const NS = 'ferretry.dev';
/** An update with its `_meta["ferretry.dev"]`: absent when there is nothing to say, so a plain agent's frames are as they were. */
const numbered = (update: unknown, seq?: unknown, meta?: unknown): unknown =>
  seq === undefined && meta === undefined
    ? update
    : {
        ...(update as object),
        _meta: { [NS]: { ...(seq === undefined ? {} : { seq }), ...(meta as object | undefined) } },
      };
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
    if ('update' in step)
      send({
        method: 'session/update',
        params: { sessionId: SESSION, update: numbered(step.update, step.seq, step.meta) },
      });
    else if ('permissions' in step) {
      const asked = (step.permissions as object[]).map(permission => {
        const requestId = nextId++;
        const answered = new Promise<unknown>(resolve => waiting.set(requestId, resolve));
        send({ id: requestId, method: 'session/request_permission', params: { sessionId: SESSION, ...permission } });
        return answered;
      });
      // Every answer is logged as it comes, in the order it arrives: Stop answers them all, a refusal comes at once.
      for (const answered of asked) void answered.then(result => log({ permissionAnswer: result }));
      const all = await Promise.race([Promise.all(asked), cancelled]);
      if (all === 'cancelled') return send({ id, result: { stopReason: 'cancelled' } });
    } else if ('permission' in step && step.proceed === true) {
      send({
        id: nextId++,
        method: 'session/request_permission',
        params: { sessionId: SESSION, ...(step.permission as object) },
      });
    } else if ('permission' in step) {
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
  error?: unknown;
}): void {
  const { id, method, params } = message;
  if (method === undefined) {
    if (id !== undefined) waiting.get(id)?.(message.error === undefined ? message.result : { error: message.error });
    return;
  }
  log({ method });
  switch (method) {
    case 'initialize':
      // Never answered: a start stays in its handshake for as long as the test wants it to.
      if (script.holdInitialize === true) break;
      if (script.cgroup !== undefined) writeFileSync(script.cgroup, readFileSync('/proc/self/cgroup', 'utf8'));
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      break;
    case 'session/new':
      writeFileSync(script.received, JSON.stringify(params));
      if (script.newError === true)
        send({
          id,
          error: { code: script.newErrorCode ?? -32000, message: `cannot start: ${JSON.stringify(params)}` },
        });
      else
        send({ id, result: { sessionId: SESSION, ...(script.models === undefined ? {} : { models: script.models }) } });
      break;
    case 'session/resume':
    case 'session/load':
      writeFileSync(script.received, JSON.stringify(params));
      if (method === 'session/load')
        for (const update of script.replay ?? [])
          send({ method: 'session/update', params: { sessionId: SESSION, update } });
      {
        const last = ((params?._meta as Record<string, { lastSeq?: number }> | undefined)?.[NS]?.lastSeq ??
          0) as number;
        for (const entry of script.journal ?? [])
          if (script.resendAll === true || entry.seq > last)
            send({
              method: 'session/update',
              params: { sessionId: SESSION, update: numbered(entry.update, entry.seq) },
            });
      }
      if (method === 'session/load')
        for (const late of script.lateReplay ?? [])
          setTimeout(
            () => send({ method: 'session/update', params: { sessionId: SESSION, update: late.update } }),
            late.after,
          );
      if (script.resumePermission === undefined)
        send({ id, result: script.models === undefined ? {} : { models: script.models } });
      else {
        const requestId = nextId++;
        const answered = new Promise<unknown>(resolve => waiting.set(requestId, resolve));
        send({
          id: requestId,
          method: 'session/request_permission',
          params: { sessionId: SESSION, ...script.resumePermission },
        });
        // The handshake is answered only once the person's answer (or a refusal) comes back: a held request stalls it.
        void answered.then(result => {
          log({ resumePermissionAnswer: result });
          send({ id, result: {} });
        });
      }
      break;
    case 'session/set_config_option': {
      const configId = params?.configId as string;
      const value = params?.value as string;
      const answer = (): void => {
        if (script.setAnswer === 'error') send({ id, error: { code: -32601, message: 'method not found' } });
        else if (script.setAnswer === 'echo' || script.setAnswer === 'other') {
          current[configId] = script.setAnswer === 'other' && configId === 'model' ? 'kept-model' : value;
          send({
            id,
            result: {
              configOptions: Object.entries(current).map(([name, held]) => ({ id: name, currentValue: held })),
            },
          });
        } else send({ id, result: {} });
      };
      if (script.setDelayMs === undefined) answer();
      else setTimeout(answer, script.setDelayMs);
      break;
    }
    case 'session/prompt':
      log({ prompt: (params as { prompt?: unknown }).prompt });
      void runPrompt(id as string | number);
      break;
    case 'session/cancel':
      cancel();
      break;
    case 'session/close':
      if (script.closeLiveMs === undefined) {
        send({ id, result: {} });
        process.exit(0);
      }
      cancel();
      setTimeout(() => {
        send({ id, result: {} });
        process.exit(0);
      }, script.closeLiveMs);
      break;
    case '_ferretry/echo':
      send({ id, result: { echo: params } });
      break;
    case '_ferretry/fail':
      send({ id, error: { code: -32000, message: `secret detail ${JSON.stringify(params)}` } });
      break;
    case '_ferretry/big':
      send({ id, result: { blob: 'x'.repeat(5 * 1024 * 1024) } });
      break;
    case '_ferretry/hang':
      break;
    case '_ferretry/ask':
    case '_ferretry/ask-after': {
      // The way the harness's app call asks the person: a permission request whose tool call id carries the extension prefix. `ask` then
      // never answers the request; `ask-after` answers it first and only then asks (an ask that arrives after its request ended).
      const requestId = nextId++;
      const answered = new Promise<unknown>(resolve => waiting.set(requestId, resolve));
      const ask = (): void =>
        send({
          id: requestId,
          method: 'session/request_permission',
          params: {
            sessionId: SESSION,
            toolCall: { toolCallId: 'app_call_1', title: 'app notes: save', kind: 'other', rawInput: { tool: 'save' } },
            options: [
              { optionId: 'yo', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'no', name: 'Reject once', kind: 'reject_once' },
            ],
          },
        });
      if (method === '_ferretry/ask') ask();
      else {
        send({ id, result: {} });
        setTimeout(ask, 50);
      }
      void answered.then(result => log({ extensionAskAnswer: result }));
      break;
    }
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
