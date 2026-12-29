/**
 * The ACP agent: `initialize`, `session/new`, `session/resume`, `session/prompt`, `session/cancel`, `session/close` and
 * `session/set_config_option`, answered over one `RpcPeer`. It owns the sessions (a journal and a model view each) and hands every
 * prompt to the turn loop; what the model, the tools and the mode ARE comes in through `AgentDeps`.
 */
import { join } from 'node:path';
import { z } from 'zod';
import type { AutoLook } from '../auto/index.ts';
import { summarizeWith } from './summarize.ts';
import { handleAppCall } from './app-call.ts';
import { openHandoff, withNote } from './handoff.ts';
import { Conversation } from './conversation.ts';
import { JournalWriter, readJournal } from './journal.ts';
import type { JournalEvent } from './events.ts';
import { lastSeqOf } from './meta.ts';
import { PERMISSION_OPTIONS, titleOf } from './permission.ts';
import {
  BUSY,
  INTERNAL,
  INVALID_PARAMS,
  METHOD_NOT_FOUND,
  NOT_FOUND,
  type RpcHandlers,
  RpcError,
  type RpcPeer,
} from './rpc.ts';
import { SessionLog } from './session-log.ts';
import {
  type AgentMode,
  APP_CALL_METHOD,
  type InstructionFile,
  type McpHost,
  type ModeDeps,
  type ModeDriver,
  type ModelLimits,
  type ProviderAdapter,
  type SessionEnv,
  type ToolHost,
} from '../../contract/index.ts';
import { runTurn, type TurnLimits } from './turn.ts';

const ACP_PROTOCOL = 1;

export interface ToolSession {
  /** The tools the model of this session may use, before its mode shapes them. */
  readonly host: ToolHost;
  /** An MCP App's request to its own server (the MCP host's `callFromApp`); absent when the session has no MCP host. */
  readonly callFromApp?: McpHost['callFromApp'];
  /** One line saying which MCP servers are reachable, when any. */
  readonly mcpNote?: string;
  dispose(): Promise<void>;
}

/** What a work folder is, as the system prompt wants to say it (everything but the model and the clock). */
export interface WorkFacts {
  readonly git?: SessionEnv['git'];
  readonly skills: SessionEnv['skills'];
  readonly readableRoots: SessionEnv['readableRoots'];
}

export interface AgentDeps {
  readonly home: string;
  readonly mode: AgentMode;
  readonly version: string;
  /** One mode driver per session (and per model): the mode's own state is a session's. */
  readonly createDriver: (deps: ModeDeps) => ModeDriver;
  readonly provider: ProviderAdapter;
  /** The model a session runs until the person picks another (the login's default). */
  readonly defaultModel: string;
  /** What the catalog knows of a model; the provider the login speaks, and its token limits. */
  readonly modelInfo: (model: string) => { readonly providerId: string; readonly limit: ModelLimits };
  /** What a tool's shell may see, and the NAMES of the variables whose values are masked: handed to every mode (`ModeDeps`). */
  readonly shellEnv: Readonly<Record<string, string>>;
  readonly secretVars: readonly string[];
  /** A live record of values to mask (`ModeDeps.maskEnv`). */
  readonly maskEnv?: Readonly<Record<string, string>>;
  readonly compactAt?: number;
  /** The ferret's own hand-off folders: where the file a prompt points at is opened from (`openHandoff`). */
  readonly handoffs?: readonly string[];
  /** The facts about a work folder. */
  readonly facts: (cwd: string) => Promise<WorkFacts>;
  /** The user's and the project's instruction files for a work folder. */
  readonly instructions: (cwd: string) => Promise<readonly InstructionFile[]>;
  /** Builds a session's tools from what `session/new` / `resume` handed over (the folder, the MCP servers). */
  readonly openTools: (init: {
    readonly cwd: string;
    readonly mcpServers: readonly unknown[];
    readonly readableRoots: readonly string[];
    /** Aborted when the session is released: whatever a tool or a server started stops. */
    readonly signal: AbortSignal;
    /** A short note for the journal; never a secret. */
    readonly note: (text: string) => void;
  }) => Promise<ToolSession>;
  /** Auto's look at the calls of one session, for its folder. */
  readonly autoFor?: (session: { readonly id: string; readonly cwd: string }) => AutoLook;
  readonly limits: TurnLimits;
  readonly now: () => Date;
  readonly newId: () => string;
  /** A diagnostic line: never content, never a value. */
  readonly log: (line: string) => void;
  readonly flushMs?: number;
}

interface Live {
  readonly id: string;
  readonly cwd: string;
  readonly log: SessionLog;
  readonly tools: ToolSession;
  readonly facts: WorkFacts;
  readonly lifetime: AbortController;
  /** One look for as long as the session is open: it keeps what this ferret made, and where its folder lay at the start. */
  readonly auto?: AutoLook;
  model: string;
  effort: string | undefined;
  /** The driver and the env it was made for; made again when the model or the effort changes. */
  driver: { readonly driver: ModeDriver; readonly env: SessionEnv; readonly tools: ToolHost } | undefined;
  running: { readonly abort: AbortController; readonly done: Promise<unknown> } | undefined;
  /** Resolves when a resume's replay has gone out: a prompt waits for it so seq order is the order on the wire. */
  ready: Promise<void>;
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NewParams = z.looseObject({ cwd: z.string().min(1), mcpServers: z.array(z.unknown()).default([]) });
const ResumeParams = z.looseObject({
  sessionId: z.string().regex(SESSION_ID),
  cwd: z.string().min(1),
  mcpServers: z.array(z.unknown()).default([]),
});
const PromptParams = z.looseObject({
  sessionId: z.string().regex(SESSION_ID),
  prompt: z.array(z.looseObject({ type: z.string() })),
});
const IdParams = z.looseObject({ sessionId: z.string().regex(SESSION_ID) });
const ConfigParams = z.looseObject({
  sessionId: z.string().regex(SESSION_ID),
  configId: z.string(),
  value: z.unknown(),
});

type PromptBlock = z.infer<typeof PromptParams>['prompt'][number];

/** A block the runner puts beside a person's words for the model alone (ACP's `annotations.audience`): never part of what they said. */
const isForAgentOnly = ({ annotations }: PromptBlock): boolean => {
  const audience = (annotations as { readonly audience?: unknown } | null | undefined)?.audience;
  return Array.isArray(audience) && audience.length === 1 && audience[0] === 'assistant';
};
const textOf = (blocks: readonly PromptBlock[]): string =>
  blocks
    .map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(part => part !== '')
    .join('\n\n');

export class AcpAgent implements RpcHandlers {
  readonly #sessions = new Map<string, Live>();

  constructor(
    private readonly deps: AgentDeps,
    private readonly peer: RpcPeer,
  ) {}

  async request(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: ACP_PROTOCOL,
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: {},
            mcpCapabilities: { http: true, sse: true },
            sessionCapabilities: { resume: {}, close: {} },
          },
          agentInfo: { name: 'ferretry-harness', version: this.deps.version },
          authMethods: [],
        };
      case 'session/new':
        return await this.#new(parse(NewParams, params));
      case 'session/resume':
        return await this.#resume(parse(ResumeParams, params), lastSeqOf(params));
      case 'session/prompt':
        return await this.#prompt(parse(PromptParams, params));
      case 'session/close':
        await this.#close(parse(IdParams, params).sessionId);
        return {};
      case 'session/set_config_option': {
        const set = parse(ConfigParams, params);
        const live = this.#live(set.sessionId);
        if (typeof set.value === 'string') {
          if (set.configId === 'model') live.model = set.value;
          else if (set.configId === 'reasoning_effort') live.effort = set.value;
        }
        // What this session runs now, as the protocol's answer to a set: the caller counts only what is reported here.
        return {
          configOptions: [
            ...(live.model === undefined ? [] : [{ id: 'model', currentValue: live.model }]),
            ...(live.effort === undefined ? [] : [{ id: 'reasoning_effort', currentValue: live.effort }]),
          ],
        };
      }
      case APP_CALL_METHOD:
        return await this.#appCall(params);
      default:
        throw new RpcError(METHOD_NOT_FOUND, 'method not found');
    }
  }

  notification(method: string, params: unknown): void {
    if (method !== 'session/cancel') return;
    const parsed = IdParams.safeParse(params);
    if (parsed.success) this.#sessions.get(parsed.data.sessionId)?.running?.abort.abort();
  }

  /** Input closed: every running turn is told to stop at once, so none keeps calling the model while the others wind down. */
  inputClosed(): void {
    for (const session of this.#sessions.values()) session.running?.abort.abort();
  }

  /** The runner closed our input (or the process is ending): stop every turn and release every session. */
  async shutdown(): Promise<void> {
    const live = [...this.#sessions.values()];
    for (const session of live) session.running?.abort.abort();
    await Promise.allSettled(live.map(session => session.running?.done));
    await Promise.allSettled(live.map(session => this.#release(session)));
  }

  // ── sessions ──────────────────────────────────────────────────────────────────────────────────────────────────────

  async #new(params: z.infer<typeof NewParams>): Promise<unknown> {
    const id = this.deps.newId();
    const read = readJournal(this.#journalPath(id));
    const opened = await this.#open(id, params.cwd, params.mcpServers, read, [], 0);
    const { live } = opened;
    this.#sessions.set(id, live);
    // Anything a tool said while opening goes out AFTER this reply: the runner learns the session id from it.
    live.ready = new Promise<void>(resolve => {
      setTimeout(() => {
        for (const event of opened.early) live.log.send(event);
        resolve();
      }, 0);
    });
    return { sessionId: id };
  }

  async #resume(params: z.infer<typeof ResumeParams>, lastSeq: number | undefined): Promise<unknown> {
    const { sessionId } = params;
    const existing = this.#sessions.get(sessionId);
    const read = readJournal(this.#journalPath(sessionId));
    if (existing === undefined && read.events.length === 0 && read.dropped === 0)
      throw new RpcError(NOT_FOUND, 'there is no such session');
    if (read.dropped > 0) this.deps.log(`journal ${sessionId}: ${read.dropped} damaged or torn line(s) dropped`);
    if (existing !== undefined) {
      // Already running in this process: only what the runner has not recorded is re-sent.
      this.#replay(existing, lastSeq ?? existing.log.conversation.lastSeq, read.events);
      return {};
    }
    const { live } = await this.#open(sessionId, params.cwd, params.mcpServers, read, read.events, lastSeq ?? 0);
    this.#sessions.set(sessionId, live);
    // The runner only learns the session id from THIS response, so the replay goes out after it, before any prompt.
    const from = lastSeq ?? read.events.at(-1)?.seq ?? 0;
    live.ready = new Promise<void>(resolve => {
      setTimeout(() => {
        this.#replay(live, from, readJournal(this.#journalPath(sessionId)).events);
        resolve();
      }, 0);
    });
    return {};
  }

  /** Opens the journal, rebuilds the model's view from `events`, closes whatever a crash left open (never by running it). */
  async #open(
    id: string,
    cwd: string,
    mcpServers: readonly unknown[],
    read: ReturnType<typeof readJournal>,
    events: readonly JournalEvent[],
    seqFloor: number,
  ): Promise<{ readonly live: Live; readonly early: readonly JournalEvent[] }> {
    const conversation = new Conversation();
    for (const event of events) conversation.apply(event);
    const writer = JournalWriter.open(this.#journalPath(id), read, this.deps.now, seqFloor);
    const log = new SessionLog(id, writer, conversation, update =>
      this.peer.notify('session/update', { sessionId: id, update }),
    );
    for (const body of conversation.closing(call => titleOf(call.name, call.input))) log.record(body);
    const facts = await this.deps.facts(cwd).catch(() => ({ skills: [], readableRoots: [this.deps.home] }));
    const lifetime = new AbortController();
    // Notes written while the tools open are journaled now and sent later (`early`): nothing may reach the runner before the reply.
    const early: JournalEvent[] = [];
    let opening = true;
    let tools: ToolSession;
    try {
      tools = await this.deps.openTools({
        cwd,
        mcpServers,
        readableRoots: facts.readableRoots,
        signal: lifetime.signal,
        note: text => {
          const body = { kind: 'note' as const, text: text.slice(0, 500) };
          if (opening) early.push(log.record(body, false));
          else log.emit(body);
        },
      });
    } catch {
      log.close();
      throw new RpcError(INTERNAL, 'the tools could not be started');
    }
    opening = false;
    const live: Live = {
      id,
      cwd,
      log,
      tools,
      facts,
      lifetime,
      ...(this.deps.autoFor === undefined ? {} : { auto: this.deps.autoFor({ id, cwd }) }),
      model: this.deps.defaultModel,
      effort: undefined,
      driver: undefined,
      running: undefined,
      ready: Promise.resolve(),
    };
    return { live, early };
  }

  #replay(live: Live, after: number, events: readonly JournalEvent[]): void {
    for (const event of events) if (event.seq > after) live.log.send(event);
  }

  async #prompt(params: z.infer<typeof PromptParams>): Promise<unknown> {
    const live = this.#live(params.sessionId);
    if (live.running !== undefined) throw new RpcError(BUSY, 'a turn is already running in this session');
    const text = textOf(params.prompt.filter(block => !isForAgentOnly(block)));
    const note = textOf(params.prompt.filter(isForAgentOnly));
    if (text === '') throw new RpcError(INVALID_PARAMS, 'the prompt has no text');
    const abort = new AbortController();
    const done = (async () => {
      await live.ready;
      const { driver, env, tools } = this.#driverOf(live);
      return await runTurn(
        {
          log: live.log,
          env,
          driver,
          provider: this.deps.provider,
          tools,
          limits: this.deps.limits,
          ...(live.auto === undefined ? {} : { auto: live.auto }),
          ...(this.deps.flushMs === undefined ? {} : { flushMs: this.deps.flushMs }),
          now: () => this.deps.now().getTime(),
          ask: (toolCall, signal) =>
            this.peer.request(
              'session/request_permission',
              { sessionId: live.id, toolCall, options: PERMISSION_OPTIONS },
              signal,
            ),
        },
        text,
        abort.signal,
        withNote(text, openHandoff(text, this.deps.handoffs ?? []), note),
      );
    })();
    live.running = { abort, done };
    try {
      return await done;
    } finally {
      live.running = undefined;
    }
  }

  /** The driver for this session's model and effort: made once, and again when either changes. */
  #driverOf(live: Live): { readonly driver: ModeDriver; readonly env: SessionEnv; readonly tools: ToolHost } {
    if (live.driver !== undefined && live.driver.env.model === live.model && live.driver.env.effort === live.effort)
      return live.driver;
    void closeDriver(live.driver?.driver);
    const now = this.deps.now();
    const env: SessionEnv = {
      sessionId: live.id,
      mode: this.deps.mode,
      cwd: live.cwd,
      home: this.deps.home,
      model: live.model,
      ...(live.effort === undefined ? {} : { effort: live.effort }),
      platform: process.platform,
      date: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
      ...(live.facts.git === undefined ? {} : { git: live.facts.git }),
      ...(this.deps.modelInfo(live.model).limit.context > 0
        ? { windowTokens: this.deps.modelInfo(live.model).limit.context }
        : {}),
      skills: live.facts.skills,
      ...(live.tools.mcpNote === undefined ? {} : { mcpNote: live.tools.mcpNote }),
      readableRoots: live.facts.readableRoots,
    };
    const info = this.deps.modelInfo(live.model);
    const driver = this.deps.createDriver({
      env,
      model: { apiId: live.model, providerId: info.providerId, limit: info.limit },
      summarize: (request, signal) => summarizeWith(this.deps.provider, request, signal),
      ...(this.deps.compactAt === undefined ? {} : { compactAt: this.deps.compactAt }),
      readInstructions: () => this.deps.instructions(live.cwd),
      now: () => this.deps.now().getTime(),
      shellEnv: this.deps.shellEnv,
      secretVars: this.deps.secretVars,
      ...(this.deps.maskEnv === undefined ? {} : { maskEnv: this.deps.maskEnv }),
    });
    // A mode shapes its tools once, before its first `prepareCall` (free mode builds its bash tool and shim from this).
    live.driver = { driver, env, tools: driver.tools(live.tools.host) };
    return live.driver;
  }

  /** An app's request: found by the hash in a session's own journal, asked under THAT session's permission mode, then made. */
  async #appCall(params: unknown): Promise<unknown> {
    return await handleAppCall(params, sha256 => {
      for (const live of this.#sessions.values()) {
        const call = live.tools.callFromApp;
        if (call === undefined || live.log.conversation.appOf(sha256) === undefined) continue;
        return {
          signal: live.lifetime.signal,
          appOf: hash => live.log.conversation.appOf(hash),
          ask: (toolCall, signal) =>
            this.peer.request(
              'session/request_permission',
              { sessionId: live.id, toolCall, options: PERMISSION_OPTIONS },
              signal,
            ),
          call,
        };
      }
      return undefined;
    });
  }

  async #close(id: string): Promise<void> {
    const live = this.#sessions.get(id);
    if (live === undefined) return;
    live.running?.abort.abort();
    await live.running?.done.catch(() => undefined);
    this.#sessions.delete(id);
    await this.#release(live);
  }

  async #release(live: Live): Promise<void> {
    live.lifetime.abort();
    await closeDriver(live.driver?.driver);
    live.log.close();
    await live.tools.dispose().catch(() => undefined);
  }

  #live(id: string): Live {
    const live = this.#sessions.get(id);
    if (live === undefined) throw new RpcError(NOT_FOUND, 'there is no such session');
    return live;
  }

  #journalPath(id: string): string {
    return join(this.deps.home, 'sessions', id, 'journal.jsonl');
  }
}

/** A mode that holds something open (free mode's MCP shim) says so with a `close()`; the contract's driver has none, so it is read by name. */
async function closeDriver(driver: ModeDriver | undefined): Promise<void> {
  const close = (driver as { close?: () => Promise<void> | void } | undefined)?.close;
  if (typeof close === 'function') await Promise.resolve(close.call(driver)).catch(() => undefined);
}

function parse<T extends z.ZodType>(schema: T, params: unknown): z.infer<T> {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new RpcError(INVALID_PARAMS, 'invalid params');
  return parsed.data;
}
