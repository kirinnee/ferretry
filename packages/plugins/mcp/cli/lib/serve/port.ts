import type { PluginClient } from '@ferretry/kernel/manifest';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { z } from 'zod';
import { type ChannelPort, ChannelRefusal, parseChannelMessages } from './channel.ts';
import type { McpToolResult, McpToolsPort } from './server.ts';
import type { McpToolDefinition } from './tools.ts';
import { AGENT_TOOL_DEFAULT_WAIT_MS, AGENT_TOOL_MAX_TOTAL_WAIT_MS, AGENT_TOOL_MAX_WAIT_MS } from './tools.ts';

/** The kernel's `ToolResult`, as the tool door answers it. Loose: a field the door adds later is not this port's to refuse. */
const ToolResultSchema = z.looseObject({
  text: z.string(),
  isError: z.boolean().optional(),
  data: z.unknown().optional(),
});

/** Plugin Host's bridge is a fixed, generated tool-door fact; added names never bypass that door. */
const AddedToolsSchema = z.strictObject({
  tools: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(100),
        description: z.string().min(1).max(500),
        inputSchema: z.record(z.string(), z.json()),
      }),
    )
    .max(10_000),
});

const ClaimSchema = z.looseObject({ claimed: z.boolean(), writeBudgetMs: z.number().positive() });

const matchedOf = (result: McpToolResult): boolean | undefined => {
  const data = result.data;
  if (typeof data !== 'object' || data === null || !('matched' in data)) return undefined;
  return typeof data.matched === 'boolean' ? data.matched : undefined;
};

/**
 * `search_work.kind` as the public schema words it (`task` | `topic` | `agenda`) and as Conversation's tool reads it (wire-search.ts: `task`
 * is `card`'s other name; `topic` and `agenda` read the ask row's own kind and pass untouched). Any other value is passed on untouched,
 * so the tool's own refusal still names it.
 */
const WORK_KINDS: Readonly<Record<string, string>> = { task: 'card' };

function withWorkKind(args: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const { kind } = args;
  const translated = typeof kind === 'string' ? WORK_KINDS[kind] : undefined;
  return translated === undefined ? args : { ...args, kind: translated };
}

/**
 * The tools server's one way to the daemon: `ctx.client.tool` over the kernel tool door (`POST /v1/agent/tools`).
 *
 * WAITS. The daemon holds one wait open for at most {@link AGENT_TOOL_MAX_WAIT_MS} (so no request outlives the
 * transport's timeout), while a model may ask for up to {@link AGENT_TOOL_MAX_TOTAL_WAIT_MS}. `terminal_wait` and
 * `browser_wait_for` are therefore asked in slices until the thing happened or the budget is spent (v4's
 * `agent-tools/client.ts` loops, unchanged in behaviour).
 */
export function clientToolsPort(client: PluginClient): McpToolsPort {
  const once = async (name: string, args: Readonly<Record<string, unknown>>): Promise<McpToolResult> => {
    if (client.tool === undefined) throw new Error('this build cannot reach the daemon’s tool door');
    const answer = ToolResultSchema.safeParse(await client.tool(name, args));
    if (!answer.success) throw new Error(`the daemon answered ${name} in a shape this build does not read`);
    return answer.data;
  };

  const sliced = async (
    name: string,
    args: Readonly<Record<string, unknown>>,
    done: (result: McpToolResult) => boolean,
  ): Promise<McpToolResult> => {
    const { timeoutMs, ...rest } = args;
    let remaining = Math.min(
      Math.max(typeof timeoutMs === 'number' ? timeoutMs : AGENT_TOOL_DEFAULT_WAIT_MS, 100),
      AGENT_TOOL_MAX_TOTAL_WAIT_MS,
    );
    for (;;) {
      const slice = Math.min(remaining, AGENT_TOOL_MAX_WAIT_MS);
      remaining -= slice;
      const result = await once(name, { ...rest, timeoutMs: Math.max(slice, 100) });
      if (result.isError === true || remaining <= 0 || done(result)) return result;
    }
  };

  return {
    async added(): Promise<readonly McpToolDefinition[]> {
      const answer = await once('plugin_tools_list', {});
      if (answer.isError === true) return [];
      return AddedToolsSchema.parse(answer.data).tools;
    },
    async callAdded(name, input) {
      return await once('plugin_tool_call', { name, input });
    },
    async call(name, args) {
      if (name === 'terminal_wait') return await sliced(name, args, result => matchedOf(result) === true);
      if (name === 'browser_wait_for') {
        if (args.time === undefined) return await sliced(name, args, result => matchedOf(result) !== false);
        // A `time` wait is a plain sleep: asked once, and WITHOUT the MCP budget — that budget (up to
        // AGENT_TOOL_MAX_TOTAL_WAIT_MS) is a bound on slicing, and the wire call refuses one past its own cap.
        const { timeoutMs: _budget, ...sleep } = args;
        return await once(name, sleep);
      }
      if (name === 'search_work') return await once(name, withWorkKind(args));
      // One tool for a ferret without a shell: the same ask `fy project link` makes, named by words and turned into the settings ask here.
      if (name === 'project_link') return await linkAsk(client, args, once);
      return await once(name, args);
    },
  };
}

const ProjectRowSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  handle: z.string().optional(),
  path: z.string(),
  accounts: z.array(z.string()).optional(),
  archivedAt: z.string().optional(),
});
const ProjectLinkArgsSchema = z.looseObject({
  project: z.string().min(1),
  runtime: z.string().min(1).optional(),
  git: z.array(z.string().min(1)).max(32).optional(),
  why: z.string().min(1),
});
const refused = (text: string): McpToolResult => ({ text, isError: true });

/**
 * `project_link`: a project named by its +handle, name or id, a runtime that exists, and Git accounts by name become ONE `config_ask`
 * (the project's settings file and the list of accounts it links); Git accounts says each name, and refuses one nobody has. An unknown
 * project, an unknown runtime and nothing to change are each one sentence.
 */
async function linkAsk(
  client: PluginClient,
  args: Readonly<Record<string, unknown>>,
  ask: (name: string, args: Readonly<Record<string, unknown>>) => Promise<McpToolResult>,
): Promise<McpToolResult> {
  const parsed = ProjectLinkArgsSchema.safeParse(args);
  if (!parsed.success)
    return refused('project_link needs a project and a reason; a runtime and/or Git accounts to link.');
  const { project: typed, runtime, git = [], why } = parsed.data;
  if (runtime === undefined && git.length === 0)
    return refused('nothing to change: name a runtime and/or Git accounts to link.');
  const wanted = typed.trim().toLowerCase().replace(/^\+/u, '');
  const projects = z.array(ProjectRowSchema).parse(await client.call<unknown>('GET /v1/projects'));
  const found = projects.filter(
    row => row.id === typed.trim() || row.name.toLowerCase() === wanted || row.handle?.toLowerCase() === wanted,
  );
  if (found.length > 1) return refused(`more than one project is called "${typed}"; say which by its id`);
  const [one] = found;
  if (one === undefined) return refused(`no project "${typed}"`);
  if (runtime !== undefined) {
    const names = RuntimeCatalogSchema.parse(await client.call<unknown>('GET /v1/runtimes')).runtimes.map(
      each => each.name,
    );
    if (!names.includes(runtime))
      return refused(`no runtime "${runtime}"; the runtimes are: ${names.join(', ') || 'none'}`);
  }
  const file = `projects/${one.id}.yaml`;
  return await ask('config_ask', {
    changes: [
      ...(runtime === undefined ? [] : [{ path: file, key: ['defaults', 'runtime'], value: runtime }]),
      ...(git.length === 0 ? [] : [{ path: file, key: ['accounts'], value: git }]),
    ],
    why,
  });
}

/** A refusal the daemon gave (an error carrying its HTTP `status`) as a {@link ChannelRefusal}; anything else as it was. */
function refusalOf(error: unknown): unknown {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  if (!(error instanceof Error) || typeof status !== 'number') return error;
  return new ChannelRefusal(error.message, status, typeof code === 'string' ? code : undefined);
}

/**
 * The channel pump's one way to the daemon: the same tool door, two tools only this server calls (`channel_poll`,
 * `channel_claim`; Conversation serves them as the session). A call the daemon refuses, or answers in a shape this build
 * does not read, throws: the pump backs off (a poll) or writes nothing (a claim).
 */
export function clientChannelPort(client: PluginClient): ChannelPort {
  const once = async (name: string, args: Readonly<Record<string, unknown>>): Promise<unknown> => {
    if (client.tool === undefined) throw new Error('this build cannot reach the daemon’s tool door');
    const reply = await client.tool(name, args).catch((error: unknown) => {
      throw refusalOf(error);
    });
    const answer = ToolResultSchema.safeParse(reply);
    if (!answer.success) throw new Error(`the daemon answered ${name} in a shape this build does not read`);
    if (answer.data.isError === true) throw new Error(answer.data.text);
    return answer.data.data;
  };
  return {
    async poll(generation, waitMs) {
      const messages = parseChannelMessages(await once('channel_poll', { generation, waitMs }));
      if (messages === undefined)
        throw new Error('the daemon answered channel_poll in a shape this build does not read');
      return messages;
    },
    async claim(generation, sendId) {
      const answer = ClaimSchema.safeParse(await once('channel_claim', { generation, sendId }));
      if (!answer.success) throw new Error('the daemon answered channel_claim in a shape this build does not read');
      return { claimed: answer.data.claimed, writeBudgetMs: answer.data.writeBudgetMs };
    },
  };
}
