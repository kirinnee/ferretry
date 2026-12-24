import { z } from 'zod';
import { CHANNEL_INSTRUCTIONS } from './channel.ts';
import type { HandOver } from './hand-over.ts';
import { AGENT_TOOL_MAX_TOTAL_WAIT_MS, MCP_TOOLS, type McpToolDefinition } from './tools.ts';

/**
 * THE FERRETRY TOOLS AS AN MCP SERVER — JSON-RPC 2.0 over stdio, written out by hand (ported from v4).
 *
 * The protocol surface a tools-only server needs is small — `initialize`, `ping`, `tools/list`,
 * `tools/call` and the notifications a client sends — so it is implemented here rather than pulled
 * in as a dependency: every byte this server reads is from the agent, and every call it makes goes to
 * the daemon as the agent, so a small surface that is all in view is the property worth having.
 *
 * WHO IT ACTS AS. It holds no authority of its own. Each tool call goes to the daemon's tool door with the session
 * credential the daemon delivered into this agent's environment, and the daemon derives the caller from that
 * credential alone. Nothing a model puts in a tool's arguments can name another session.
 *
 * WHAT A FAILURE LOOKS LIKE. A refused or failed tool call is a RESULT with `isError: true` and the
 * daemon's own plain sentence — "A person has taken over %terminal:dev; wait or ask them." — because
 * the model has to read it and act on it. Only a malformed request, an unknown method or an unknown
 * tool is a JSON-RPC error.
 */

/** Newest first; the first is what a client that asks for something else is offered. */
const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** A tool's answer, as the kernel's tool door gives it (`ToolResult`): text already masked for a model. */
export interface McpToolResult {
  readonly text: string;
  readonly isError?: boolean;
  readonly data?: unknown;
}

/** What the server needs from the daemon: one tool call, by name, with its arguments. */
export interface McpToolsPort {
  call(name: string, args: Readonly<Record<string, unknown>>): Promise<McpToolResult>;
  /** Approved added-plugin definitions, discovered through the daemon's governed Plugin Host bridge. */
  added?(): Promise<readonly McpToolDefinition[]>;
  callAdded?(name: string, args: Readonly<Record<string, unknown>>): Promise<McpToolResult>;
  /**
   * Whether package `plugin` is on, by the daemon's plugin inventory (the one owner of on/off, `config/plugins.yaml`).
   * Absent where a build cannot read it: every tool is then listed, as before.
   */
  isOn?(plugin: string): Promise<boolean>;
}

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
  /** What every agent is told about these tools when it connects (MCP `initialize` instructions): one line. */
  readonly instructions?: string;
  /** Whether the launch gave Claude the channel flag: declares the `claude/channel` capability and says whose the messages are. */
  readonly channel?: boolean;
  /**
   * The most `tools/list` waits for the plugin inventory (milliseconds), whatever the inventory's own transport allows
   * (a daemon restart is waited out there). Past it every tool is listed, as when the inventory cannot be read. Default
   * {@link TOOL_DISCOVERY_WAIT_MS}: a harness gives discovery a deadline (Codex 0.170.0: 10 s) and loses every tool at it.
   */
  readonly discoveryWaitMs?: number;
  /** The wait the bound is told by (`ServeContext.sleep`, the build's own clock). Absent, the inventory is waited for in full. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** How long `tools/list` waits for the plugin inventory by default: well inside a harness's discovery deadline. */
export const TOOL_DISCOVERY_WAIT_MS = 1500;

type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | { readonly jsonrpc: '2.0'; readonly id: JsonRpcId; readonly result: unknown }
  | {
      readonly jsonrpc: '2.0';
      readonly id: JsonRpcId;
      readonly error: { readonly code: number; readonly message: string };
    };

/** JSON-RPC's own error codes. */
export const JSON_RPC_ERRORS = {
  parse: -32_700,
  invalidRequest: -32_600,
  methodNotFound: -32_601,
  invalidParams: -32_602,
} as const;

const RequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

const CallParamsSchema = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const InitializeParamsSchema = z.object({ protocolVersion: z.string() }).partial();

const WaitArgumentsSchema = z
  .object({
    name: z.string(),
    text: z.string().min(1).optional(),
    exit: z.boolean().optional(),
    timeoutMs: z.number().int().min(100).max(AGENT_TOOL_MAX_TOTAL_WAIT_MS).optional(),
  })
  .strict()
  .refine(
    wait => (wait.text === undefined) !== (wait.exit !== true),
    'give "text" to wait for, or "exit": true — one of them',
  );

/** `browser_wait_for`'s arguments: the wire call, but with a budget that may span several requests. */
const BrowserWaitArgumentsSchema = z.looseObject({
  timeoutMs: z.number().int().min(100).max(AGENT_TOOL_MAX_TOTAL_WAIT_MS).optional(),
});

const failure = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

/** The first thing a schema refused, said with where it was. */
function refusal(error: z.ZodError): string {
  // A failed parse always carries at least one issue.
  const [issue] = error.issues as [z.core.$ZodIssue];
  return issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ConfigAnswerSchema = z.looseObject({
  summary: z.string(),
  text: z.string().optional(),
  etag: z.string().optional(),
  issues: z
    .array(
      z.looseObject({
        path: z.string(),
        line: z.number().optional(),
        column: z.number().optional(),
        severity: z.string(),
        message: z.string(),
        fix: z.string(),
      }),
    )
    .optional(),
  files: z.array(z.looseObject({ path: z.string(), state: z.string() })).optional(),
});

/** A config tool's answer as text: the sentence, the file, then each located problem (v4's `configContent`). */
function configText(result: McpToolResult): string {
  const answer = ConfigAnswerSchema.safeParse(result.data);
  if (!answer.success) return result.text;
  const config = answer.data;
  return [
    config.summary,
    ...(config.etag === undefined ? [] : [`etag: ${config.etag}`]),
    ...(config.files ?? []).map(file => `${file.path} (${file.state})`),
    ...(config.issues ?? []).map(
      issue =>
        `${issue.path}${issue.line === undefined ? '' : `:${String(issue.line)}:${String(issue.column ?? 0)}`} ${issue.severity}: ${issue.message} — fix: ${issue.fix}`,
    ),
    ...(config.text === undefined ? [] : [config.text]),
  ].join('\n');
}

const PictureSchema = z.object({ mime: z.string(), base64: z.string() });

/** One page of a browser listing, as the Browsers tool door puts it in `data.surfaces`. Loose: a later field is not refused. */
const SurfaceRowsSchema = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string().optional(),
    title: z.string(),
    url: z.string().optional(),
    openerId: z.string().optional(),
    available: z.boolean().optional(),
  }),
);

/**
 * The listing rows of `browser_list` and `browser_tabs` as lines (v4's `renderToolResult`): the page's name, its title,
 * its address, the page it is a popup of, and `[not yours]` for one this agent may not act on. The Browsers tool puts the
 * rows in `data.surfaces` and only the sentence in `text`, so without this the model never sees them. Terminals renders
 * its own rows into `text`, so it is left alone here.
 */
function surfaceLines(name: string, result: McpToolResult): readonly string[] {
  if (!name.startsWith('browser_') || !isRecord(result.data)) return [];
  const rows = SurfaceRowsSchema.safeParse(result.data.surfaces);
  if (!rows.success) return [];
  return rows.data.map(
    surface =>
      `  ${surface.name ?? surface.id}  ${surface.title}${surface.url === undefined ? '' : `  ${surface.url}`}${surface.openerId === undefined ? '' : `  (popup of ${surface.openerId})`}${surface.available === false ? '  [not yours]' : ''}`,
  );
}

/** What a tool said, with the page rows (if any) placed straight after its first sentence. */
function textOf(name: string, result: McpToolResult): string {
  if (name.startsWith('config_')) return configText(result);
  const rows = surfaceLines(name, result);
  if (rows.length === 0) return result.text;
  const [sentence = '', ...rest] = result.text.split('\n');
  return [sentence, ...rows, ...rest].join('\n');
}

/** A tool's answer as MCP content: the words, then the picture when there is one; `isError` carried. */
function content(name: string, result: McpToolResult) {
  const picture = isRecord(result.data) ? PictureSchema.safeParse(result.data.picture) : undefined;
  return {
    content: [
      { type: 'text', text: textOf(name, result) },
      ...(picture?.success === true ? [{ type: 'image', data: picture.data.base64, mimeType: picture.data.mime }] : []),
    ],
    ...(result.isError === true ? { isError: true } : {}),
  };
}

/**
 * The flags the wire takes only as `true` — present means on. A model fills a boolean the tools list
 * declares with `false` as readily as it leaves it out, and both mean "off", so `false` is dropped
 * here rather than refused there.
 */
const ON_ONLY_FLAGS: ReadonlySet<string> = new Set([
  'incognito',
  'double',
  'submit',
  'slowly',
  'boxes',
  'fullPage',
  'reset',
  'overwrite',
  'clear',
]);
/** The same flags one level down, inside an emulation's `media` and `network`. */
const ON_ONLY_NESTED: Readonly<Record<string, readonly string[]>> = { media: ['print'], network: ['offline'] };

function withoutUnsetFlags(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args)
      .filter(([key, value]) => !(ON_ONLY_FLAGS.has(key) && value === false))
      .map(([key, value]) => {
        const nested = ON_ONLY_NESTED[key];
        if (nested === undefined || !isRecord(value)) return [key, value];
        return [
          key,
          Object.fromEntries(Object.entries(value).filter(([k, v]) => !(nested.includes(k) && v === false))),
        ];
      }),
  );
}

const toolError = (message: string) => ({ content: [{ type: 'text', text: message }], isError: true });

/** `work`'s answer, or `fallback` once `sleep(ms)` has passed. */
const withinMs = async <T>(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  work: Promise<T>,
  fallback: T,
): Promise<T> => await Promise.race([work, sleep(ms).then(() => fallback)]);

export class McpServer {
  constructor(
    private readonly tools: McpToolsPort,
    private readonly info: McpServerInfo,
    /** Called once when the client says it is initialized: the channel pump starts there, never before. */
    private readonly onInitialized: () => void = () => {},
    /** What to do when the daemon is another build than this process: pass the refused request to a fresh server. */
    private readonly handOver?: HandOver,
  ) {}

  /**
   * Answers one JSON-RPC message, or nothing for a notification. Never throws: whatever goes wrong is
   * an answer the client can read.
   */
  async handle(message: unknown): Promise<JsonRpcResponse | undefined> {
    const parsed = RequestSchema.safeParse(message);
    if (!parsed.success) {
      const id = typeof message === 'object' && message !== null && 'id' in message ? (message.id as JsonRpcId) : null;
      return failure(
        typeof id === 'string' || typeof id === 'number' ? id : null,
        JSON_RPC_ERRORS.invalidRequest,
        'not a JSON-RPC 2.0 request',
      );
    }
    const { id, method, params } = parsed.data;
    // A message with no id is a notification, and a notification is never answered — `initialized`
    // and `cancelled` included. A long call is bounded by its own timeout rather than cancelled.
    if (id === undefined) {
      if (method === 'notifications/initialized') {
        this.handOver?.noted(message);
        this.onInitialized();
      }
      return undefined;
    }
    switch (method) {
      case 'initialize':
        this.handOver?.noted(message);
        return { jsonrpc: '2.0', id, result: this.initialize(params) };
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return await this.list(id, message);
      case 'tools/call':
        return await this.call(id, params, message);
      default:
        return failure(id, JSON_RPC_ERRORS.methodNotFound, `this server has no method ${method}`);
    }
  }

  /** `tools/list`: a refusal that means another build is passed to a fresh server, which then lists its own tools. */
  private async list(id: string | number, message: unknown): Promise<JsonRpcResponse | undefined> {
    const answer = (tools: readonly McpToolDefinition[]): JsonRpcResponse => ({
      jsonrpc: '2.0',
      id,
      result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
    });
    try {
      return answer(await this.listed(this.handOver));
    } catch (error) {
      // Only a refusal that means another build is thrown by `listed` when it was given a hand-over.
      if ((await this.handOver?.pass(error, message)) === true) return undefined;
      return answer(await this.listed());
    }
  }

  /**
   * The tools to list: every one, less those whose owning package is off (an agent is never offered a tool the daemon
   * has no half for). An inventory that cannot be read lists everything: the daemon still refuses a tool it lacks.
   */
  private async listed(handOver?: HandOver): Promise<readonly McpToolDefinition[]> {
    const [builtIn, added] = await Promise.all([this.staticListed(handOver), this.addedListed(handOver)]);
    return [...builtIn, ...added];
  }

  /** A refusal that means another build is thrown when `handOver` is given: it is not a missing answer, it is the end of this process's tools. */
  private async addedListed(handOver?: HandOver): Promise<readonly McpToolDefinition[]> {
    if (this.tools.added === undefined) return [];
    const asked = this.tools.added().catch(error => {
      if (handOver?.wants(error) === true) throw error;
      return [];
    });
    const found =
      this.info.sleep === undefined
        ? await asked
        : await withinMs(this.info.sleep, this.info.discoveryWaitMs ?? TOOL_DISCOVERY_WAIT_MS, asked, []);
    const names = new Set(MCP_TOOLS.map(tool => tool.name));
    return found.filter(tool => {
      if (names.has(tool.name)) return false;
      names.add(tool.name);
      return true;
    });
  }

  private async staticListed(handOver?: HandOver): Promise<readonly McpToolDefinition[]> {
    const isOn = this.tools.isOn?.bind(this.tools);
    if (isOn === undefined) return MCP_TOOLS;
    const owners = [...new Set(MCP_TOOLS.flatMap(tool => (tool.plugin === undefined ? [] : [tool.plugin])))];
    // ONE deadline for all owners, asked together: a slow inventory costs at most the bound, then every tool is listed
    // (the daemon still refuses a tool it lacks). A late answer is dropped; the next list asks again.
    const asked = Promise.all(
      owners.map(
        async owner =>
          await isOn(owner).catch((error: unknown) => {
            if (handOver?.wants(error) === true) throw error;
            return true;
          }),
      ),
    );
    const { sleep } = this.info;
    const verdicts =
      sleep === undefined
        ? await asked
        : await withinMs(
            sleep,
            this.info.discoveryWaitMs ?? TOOL_DISCOVERY_WAIT_MS,
            asked,
            owners.map(() => true),
          );
    const off = new Set(owners.filter((_, index) => !verdicts[index]));
    return MCP_TOOLS.filter(tool => tool.plugin === undefined || !off.has(tool.plugin));
  }

  private initialize(params: unknown) {
    const asked = InitializeParamsSchema.safeParse(params ?? {});
    const requested = asked.success ? asked.data.protocolVersion : undefined;
    const protocolVersion = MCP_PROTOCOL_VERSIONS.find(version => version === requested) ?? MCP_PROTOCOL_VERSIONS[0];
    const instructions = [this.info.instructions, this.info.channel === true ? CHANNEL_INSTRUCTIONS : undefined]
      .filter(part => part !== undefined)
      .join(' ');
    return {
      protocolVersion,
      // The channel is declared only when the launch gave Claude the channel flag (see `ServeContext.channel`).
      capabilities: {
        tools: { listChanged: false },
        ...(this.info.channel === true ? { experimental: { 'claude/channel': {} } } : {}),
      },
      serverInfo: { name: this.info.name, version: this.info.version },
      ...(instructions === '' ? {} : { instructions }),
    };
  }

  private async call(id: string | number, params: unknown, message: unknown): Promise<JsonRpcResponse | undefined> {
    const parsed = CallParamsSchema.safeParse(params);
    if (!parsed.success)
      return failure(id, JSON_RPC_ERRORS.invalidParams, 'tools/call needs a tool name and its arguments');
    const { name } = parsed.data;
    const args = parsed.data.arguments ?? {};
    const added = !MCP_TOOLS.some(candidate => candidate.name === name);
    const answer = (result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
    try {
      if (
        added &&
        (this.tools.callAdded === undefined ||
          !(await this.addedListed(this.handOver)).some(candidate => candidate.name === name))
      )
        return failure(id, JSON_RPC_ERRORS.invalidParams, `there is no tool ${name}`);
      if (added && this.tools.callAdded !== undefined)
        return answer(content(name, await this.tools.callAdded(name, args)));
      if (name === 'terminal_wait') {
        const wait = WaitArgumentsSchema.safeParse(args);
        if (!wait.success) return answer(toolError(refusal(wait.error)));
        return answer(content(name, await this.tools.call(name, wait.data)));
      }
      if (name === 'browser_wait_for') {
        const budget = BrowserWaitArgumentsSchema.safeParse(args);
        if (!budget.success) return answer(toolError(refusal(budget.error)));
        return answer(content(name, await this.tools.call(name, withoutUnsetFlags(args))));
      }
      return answer(content(name, await this.tools.call(name, withoutUnsetFlags(args))));
    } catch (error) {
      // The daemon is another build than this process: the refused request never left it, so a fresh server may take it.
      if (this.handOver?.wants(error) === true) {
        const taken = await this.handOver.pass(error, message);
        return taken === true ? undefined : answer(toolError(taken));
      }
      return answer(toolError(error instanceof Error ? error.message : String(error)));
    }
  }
}
