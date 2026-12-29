import {
  type AppCallRequest,
  AppCallRequestSchema,
  type AppRef,
  type McpContext,
  type McpHost,
  type McpToolInfo,
  Sha256Schema,
  type ToolHost,
  type ToolOutcome,
  type ToolSpec,
} from '../../contract/index.ts';
import type { AppStore } from './adapters/app-store.ts';
import type { CallOptions, RawTool, ServerConnection } from './adapters/connection.ts';
import { readResult, toolResult } from './lib/app-call.ts';
import { MAX_DESCRIPTION_CHARS } from './lib/limits.ts';
import { qualifiedName } from './lib/naming.ts';
import { renderResult } from './lib/render.ts';
import { appDocument } from './lib/resource.ts';
import type { McpLimits } from './lib/types.ts';
import { appCsp, prefersBorder, toolUi, type ToolUi } from './lib/ui-meta.ts';

/** A server the host was asked to connect: connected, or the one sentence why not. */
export type ServerSlot =
  | { readonly name: string; readonly connection: ServerConnection; readonly digest: string }
  | { readonly name: string; readonly failure: string };

interface Entry {
  readonly server: string;
  readonly tool: string;
  /** What the model calls it. Assigned to EVERY tool (so names never collide) but listed to the model only if `ui.visibility.model`. */
  readonly qualified: string;
  readonly ui: ToolUi;
  /** The tool's raw `_meta`, kept only so a `ui.csp` declared on the tool can be folded in (never loosening). */
  readonly meta: unknown;
  readonly spec: ToolSpec;
}

interface Live {
  readonly connection: ServerConnection;
  /** `serverDigest` of the config this server was started from: put on every app it serves. */
  readonly digest: string;
  state: 'up' | 'down';
  reason?: string;
  /** EVERY tool the server listed, by its own name: the only table an app request is resolved in. */
  tools: Map<string, Entry>;
}

export interface HostOptions {
  readonly limits: McpLimits;
  /** Settings › MCP › "Show interactive apps". Off: no `ui://` resource is fetched or stored. */
  readonly showApps: boolean;
}

const sentence = (failure: unknown, mask: (text: string) => string): string =>
  mask(failure instanceof Error ? failure.message : String(failure))
    .replace(/\s+/gu, ' ')
    .slice(0, 300);

/** Whether the server says of a tool that it only reads. Anything else, silence included, is a tool that may change something. */
const onlyReads = (annotations: unknown): boolean =>
  typeof annotations === 'object' &&
  annotations !== null &&
  (annotations as { readOnlyHint?: unknown }).readOnlyHint === true;

const timedOut = (failure: unknown, timer: AbortSignal): boolean =>
  timer.aborted || (typeof failure === 'object' && failure !== null && (failure as { code?: unknown }).code === -32001);

type AppAnswer = Awaited<ReturnType<McpHost['callFromApp']>>;
const refuse = (message: string): AppAnswer => ({ ok: false, message });

/**
 * The tools of every connected MCP server: one `ToolHost` for the model plus the one door an app uses.
 *
 * Two audiences, two tables. The MODEL sees `<server>__<tool>` for each tool whose `_meta.ui.visibility` includes "model"
 * (spec: a host MUST NOT list the rest). An APP is answered only by `callFromApp`, which takes the server from the app's
 * OWN recorded origin (never from the caller), resolves the tool in that server's table, and refuses unless its visibility
 * includes "app" — the SDK's AppBridge does neither check, so this class is where they live.
 */
export class Host implements McpHost {
  private readonly live = new Map<string, Live>();
  private readonly failed: { name: string; problem: string }[] = [];
  private byQualified = new Map<string, Entry>();
  private closed = false;

  readonly tools: ToolHost = {
    list: () => this.modelEntries().map(entry => entry.spec),
    call: (name, input, signal) => this.callTool(name, input, signal),
  };

  constructor(
    slots: readonly ServerSlot[],
    private readonly context: McpContext,
    private readonly options: HostOptions,
    private readonly store: AppStore,
  ) {
    for (const slot of slots) {
      if ('failure' in slot) {
        this.failed.push({ name: slot.name, problem: slot.failure });
        continue;
      }
      const live: Live = { connection: slot.connection, digest: slot.digest, state: 'up', tools: new Map() };
      this.live.set(slot.name, live);
      slot.connection.onClose(() => {
        if (this.closed) return;
        live.state = 'down';
        live.reason = 'the server stopped';
        this.rebuild();
      });
      slot.connection.onToolsChanged(() => {
        void this.refresh(slot.name, new AbortController().signal);
      });
    }
  }

  /** Lists every server's tools once, after construction. A server that cannot list is marked down, not fatal. */
  async start(signal: AbortSignal): Promise<void> {
    await Promise.all([...this.live.keys()].map(name => this.refresh(name, signal)));
  }

  private async refresh(name: string, signal: AbortSignal): Promise<void> {
    const live = this.live.get(name);
    if (live === undefined || live.state === 'down') return;
    try {
      const listed = await live.connection.listTools({ signal, timeoutMs: this.options.limits.connectTimeoutMs });
      live.tools = this.entriesOf(name, listed.slice(0, this.options.limits.maxToolsPerServer));
    } catch (failure) {
      if (live.tools.size === 0) {
        live.state = 'down';
        live.reason = `its tools could not be listed: ${sentence(failure, this.context.mask)}`;
        this.context.note(`MCP server ${name}: ${live.reason}`);
      }
    }
    this.rebuild();
  }

  /** Builds the entries of one server (model-facing names are assigned later, in `rebuild`, in one deterministic pass). */
  private entriesOf(server: string, listed: readonly RawTool[]): Map<string, Entry> {
    const entries = new Map<string, Entry>();
    for (const raw of listed) {
      if (typeof raw.name !== 'string' || raw.name === '' || entries.has(raw.name)) continue;
      const description = this.context.mask(`${raw.description ?? raw.title ?? ''}`).slice(0, MAX_DESCRIPTION_CHARS);
      entries.set(raw.name, {
        server,
        tool: raw.name,
        qualified: '',
        ui: toolUi(raw._meta),
        meta: raw._meta,
        spec: {
          name: '',
          description,
          input: raw.inputSchema ?? { type: 'object' },
          kind: 'other',
          ...(onlyReads(raw.annotations) ? {} : { asks: true as const }),
        },
      });
    }
    return entries;
  }

  /** Assigns every model-facing name once per change, so names are stable between calls and never collide. */
  private rebuild(): void {
    const taken = new Set<string>();
    const table = new Map<string, Entry>();
    for (const [server, live] of this.live) {
      const named = new Map<string, Entry>();
      for (const entry of live.tools.values()) {
        const qualified =
          entry.qualified !== '' && !taken.has(entry.qualified)
            ? entry.qualified
            : qualifiedName(server, entry.tool, taken);
        taken.add(qualified);
        const withName: Entry = { ...entry, qualified, spec: { ...entry.spec, name: qualified } };
        named.set(entry.tool, withName);
        if (live.state === 'up' && withName.ui.visibility.model) table.set(qualified, withName);
      }
      live.tools = named;
    }
    this.byQualified = table;
  }

  private modelEntries(): readonly Entry[] {
    return [...this.byQualified.values()];
  }

  get servers(): McpHost['servers'] {
    return [
      ...[...this.live].map(([name, live]) =>
        live.state === 'up'
          ? { name, connected: true }
          : { name, connected: false, problem: live.reason ?? 'the server stopped' },
      ),
      ...this.failed.map(({ name, problem }) => ({ name, connected: false, problem })),
    ];
  }

  list(): readonly McpToolInfo[] {
    return [...this.live.values()].flatMap(live =>
      [...live.tools.values()].map(
        (entry): McpToolInfo => ({
          server: entry.server,
          tool: entry.tool,
          exposedAs: entry.qualified,
          spec: entry.spec,
          visibility: [
            ...(entry.ui.visibility.model ? (['model'] as const) : []),
            ...(entry.ui.visibility.app ? (['app'] as const) : []),
          ],
          ...(entry.ui.resourceUri === undefined ? {} : { resourceUri: entry.ui.resourceUri }),
        }),
      ),
    );
  }

  private async callTool(name: string, input: unknown, signal: AbortSignal): Promise<ToolOutcome> {
    const entry = this.byQualified.get(name);
    const live = entry === undefined ? undefined : this.live.get(entry.server);
    if (entry === undefined || live === undefined) return { ok: false, text: `There is no MCP tool named ${name}.` };
    if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input)))
      return { ok: false, text: `${name} takes an object of arguments.` };
    const { limits } = this.options;
    const timer = AbortSignal.timeout(limits.modelCallTimeoutMs);
    let raw: unknown;
    try {
      raw = await live.connection.callTool(entry.tool, (input ?? {}) as Record<string, unknown>, {
        signal: AbortSignal.any([signal, timer]),
        timeoutMs: limits.modelCallTimeoutMs,
      });
    } catch (failure) {
      if (signal.aborted) return { ok: false, text: `${name} was cancelled.` };
      const why = timedOut(failure, timer) ? 'took too long' : `failed: ${sentence(failure, this.context.mask)}`;
      return { ok: false, text: `The MCP server "${entry.server}" ${why}.` };
    }
    const rendered = renderResult(raw, this.context.mask, limits.maxModelResultChars);
    if (rendered.isError) return { ok: false, text: rendered.text };
    const app = entry.ui.resourceUri === undefined ? undefined : await this.capture(entry, live, signal);
    return app === undefined ? { ok: true, text: rendered.text } : { ok: true, text: rendered.text, app };
  }

  /**
   * Fetches the tool's `ui://` resource, stores it by its hash and returns the reference. The HTML goes nowhere but the
   * file: not into the result, not into a note. A failure is a missing app (and a masked note), never a failed tool.
   */
  private async capture(entry: Entry, live: Live, signal: AbortSignal): Promise<AppRef | undefined> {
    const uri = entry.ui.resourceUri;
    if (uri === undefined || !this.options.showApps) return undefined;
    const { limits } = this.options;
    const options: CallOptions = {
      signal: AbortSignal.any([signal, AbortSignal.timeout(limits.resourceTimeoutMs)]),
      timeoutMs: limits.resourceTimeoutMs,
    };
    try {
      const document = appDocument(await live.connection.readResource(uri, options), uri, limits.maxAppBytes);
      if (!document.ok) {
        this.note(`app ${entry.server}/${entry.tool} not shown: ${document.error}`);
        return undefined;
      }
      const stored = await this.store.put(document.value.html);
      await this.store.addOrigin(stored.sha256, { server: entry.server, tool: entry.tool, resourceUri: uri });
      const csp = appCsp(document.value.meta, entry.meta);
      const border = prefersBorder(document.value.meta);
      return {
        server: entry.server,
        tool: entry.tool,
        resourceUri: uri,
        sha256: stored.sha256,
        serverDigest: live.digest,
        bytes: stored.bytes,
        ...(csp === undefined ? {} : { csp }),
        ...(border === undefined ? {} : { prefersBorder: border }),
      };
    } catch (failure) {
      this.note(`app ${entry.server}/${entry.tool} not shown: ${sentence(failure, this.context.mask)}`);
      return undefined;
    }
  }

  async callFromApp(input: {
    readonly sha256: string;
    readonly server?: string;
    readonly request: AppCallRequest;
    readonly signal: AbortSignal;
  }): Promise<AppAnswer> {
    const sha = Sha256Schema.safeParse(input.sha256);
    const request = AppCallRequestSchema.safeParse(input.request);
    if (!sha.success || !request.success)
      return refuse('the app request is not a tools/call or a ui:// resources/read');
    if (!(await this.store.has(sha.data))) return refuse('this agent has not shown that app');
    // The server is the one this app was served by (recorded when it was captured), never anything the caller says.
    const servers = new Set((await this.store.origins(sha.data)).map(origin => origin.server));
    if (servers.size === 0) return refuse('there is no record of which MCP server served that app');
    if (servers.size > 1)
      return refuse('that app was served by more than one MCP server, so its calls cannot be tied to one');
    const [server = ''] = servers;
    // The caller (the daemon, from the app record) names the server the sheet showed; it must be the server that served the app.
    if (input.server === undefined) return refuse('the app call does not say which MCP server it is for');
    if (input.server !== server)
      return refuse('the app call is for another MCP server than the one that served the app');
    const live = this.live.get(server);
    if (live === undefined) return refuse(`the MCP server ${server} is not connected`);
    if (live.state !== 'up') return refuse(`the MCP server ${server} is not running`);

    const { limits } = this.options;
    const timer = AbortSignal.timeout(limits.appCallTimeoutMs);
    const options: CallOptions = { signal: AbortSignal.any([input.signal, timer]), timeoutMs: limits.appCallTimeoutMs };
    const call = request.data;
    if (call.method === 'tools/call') {
      const entry = live.tools.get(call.params.name);
      if (entry === undefined) return refuse(`${server} has no tool named ${call.params.name}`);
      if (!entry.ui.visibility.app) return refuse(`${call.params.name} is not offered to apps`);
    }
    let raw: unknown;
    try {
      raw =
        call.method === 'tools/call'
          ? await live.connection.callTool(call.params.name, call.params.arguments ?? {}, options)
          : await live.connection.readResource(call.params.uri, options);
    } catch (failure) {
      return refuse(
        timedOut(failure, timer)
          ? `the MCP server took longer than ${Math.round(limits.appCallTimeoutMs / 1000)} seconds`
          : sentence(failure, this.context.mask),
      );
    }
    const shaped =
      call.method === 'tools/call'
        ? toolResult(raw, this.context.mask, limits.appCallMaxResultBytes)
        : readResult(raw, this.context.mask, limits.appCallMaxResultBytes);
    return shaped.ok ? { ok: true, result: shaped.value } : refuse(shaped.error);
  }

  private note(line: string): void {
    this.context.note(this.context.mask(line));
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.live.values()].map(live => live.connection.close().catch(() => undefined)));
    this.live.clear();
    this.byQualified = new Map();
  }
}
