import type { AcpMcpServer } from '@ferretry/core-ferrets/contract';
import { err, ok, type Result } from '@ferretry/std';
import { SECRET_REFERENCE_SOURCE } from '@ferretry/std/secret-reference';

/** One MCP server as ACP's `session/new` spells it: the env and headers are lists of `{ name, value }`. */
export type WireMcpServer =
  | {
      readonly name: string;
      readonly command: string;
      readonly args: readonly string[];
      readonly env: readonly { readonly name: string; readonly value: string }[];
    }
  | {
      readonly type: 'http' | 'sse';
      readonly name: string;
      readonly url: string;
      readonly headers: readonly { readonly name: string; readonly value: string }[];
    };

const pairs = (record: Readonly<Record<string, string>>) =>
  Object.entries(record).map(([name, value]) => ({ name, value }));

/** The wire form of resolved servers. */
export const wireServers = (servers: readonly AcpMcpServer[]): readonly WireMcpServer[] =>
  servers.map(server =>
    'command' in server
      ? { name: server.name, command: server.command, args: server.args, env: pairs(server.env) }
      : { type: server.type, name: server.name, url: server.url, headers: pairs(server.headers) },
  );

/**
 * What the agent is trusted to run: an stdio server's command must be absolute, and an http server's address http(s) —
 * the agent treats a controller's MCP entries as its own to run (their commands and env), so only a launch's own parts may
 * fill them and nothing relative or foreign passes.
 */
export function mcpRefusal(servers: readonly AcpMcpServer[]): string | undefined {
  for (const server of servers) {
    if ('command' in server) {
      if (!server.command.startsWith('/')) return 'an MCP server command must be an absolute path';
    } else if (!/^https?:\/\//u.test(server.url)) return 'an MCP server address must be http or https';
  }
  return undefined;
}

/** Whether any value in the servers still names a `${secret:NAME}`: it was not opened for this agent. */
const namesSecret = (servers: readonly AcpMcpServer[]): boolean => {
  const reference = new RegExp(SECRET_REFERENCE_SOURCE, 'u');
  return servers.some(server =>
    Object.values('command' in server ? server.env : server.headers).some(value => reference.test(value)),
  );
};

/**
 * The default way MCP servers reach the agent: exactly as given, and REFUSED when any env or header value still names a
 * secret. A secret is used and never read, so this runner has no way to open one: a value that names one does not travel in
 * a JSON-RPC frame to an agent that may log it. A composition that can open them (`AcpDeps.mcp`) replaces this.
 */
export function plainServers(servers: readonly AcpMcpServer[]): Result<readonly AcpMcpServer[], string> {
  const bad = mcpRefusal(servers);
  if (bad !== undefined) return err(bad);
  if (namesSecret(servers)) return err('an MCP server names a secret this runner cannot open for an agent');
  return ok(servers);
}
