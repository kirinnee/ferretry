import type { AcpMcpServerSpec, McpContext, McpHost } from '../../contract/index.ts';
import { fsAppStore } from './adapters/app-store.ts';
import { connectServer, type ServerConnection } from './adapters/connection.ts';
import { Host, type ServerSlot } from './host.ts';
import { limitsOf } from './lib/limits.ts';
import { serverDigest } from './lib/server-digest.ts';
import type { McpLimits } from './lib/types.ts';

/** Knobs for tests and for Settings › MCP; production uses the defaults. */
export interface McpOptions {
  /** "Show interactive apps" (default on). Off: no `ui://` resource is fetched or stored. */
  readonly showApps?: boolean;
  readonly limits?: Partial<McpLimits>;
  readonly connect?: (spec: AcpMcpServerSpec, signal: AbortSignal) => Promise<ServerConnection>;
}

/**
 * Connects every MCP server a session was given (stdio or streamable HTTP; SSE is refused with a sentence), in parallel,
 * with the MCP Apps UI capability declared. One server failing never fails the others: it shows in `servers` as not connected
 * and a note says why.
 */
export async function connectMcp(
  servers: readonly AcpMcpServerSpec[],
  ctx: McpContext,
  options: McpOptions = {},
): Promise<McpHost> {
  const limits = limitsOf(options.limits);
  const connect =
    options.connect ??
    ((spec: AcpMcpServerSpec, signal: AbortSignal) =>
      connectServer(spec, { client: ctx.client, mask: ctx.mask, signal: AbortSignal.any([signal, ctx.signal]) }));
  const seen = new Set<string>();
  const slots = await Promise.all(
    servers.map(async (spec): Promise<ServerSlot> => {
      if (seen.has(spec.name)) return { name: spec.name, failure: 'a second server has the same name' };
      seen.add(spec.name);
      try {
        return {
          name: spec.name,
          connection: await connect(spec, AbortSignal.timeout(limits.connectTimeoutMs)),
          digest: serverDigest(spec),
        };
      } catch (failure) {
        const problem = ctx.mask(failure instanceof Error ? failure.message : String(failure)).slice(0, 300);
        ctx.note(`MCP server ${spec.name} did not connect: ${problem}`);
        return { name: spec.name, failure: problem };
      }
    }),
  );
  const host = new Host(slots, ctx, { limits, showApps: options.showApps ?? true }, fsAppStore(ctx.home));
  await host.start(AbortSignal.timeout(limits.connectTimeoutMs));
  return host;
}
