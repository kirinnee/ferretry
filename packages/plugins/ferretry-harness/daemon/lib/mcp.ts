import { LaunchRefusal, type AcpMcpServer, type LaunchPart } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { SECRET_REFERENCE_SOURCE } from '@ferretry/std/secret-reference';

const record = (value: JsonValue | undefined): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const strings = (value: JsonValue | undefined, what: string): Record<string, string> => {
  if (value === undefined) return {};
  if (!record(value))
    throw new LaunchRefusal(`Ferretry received an MCP server whose ${what} is not a list of names and values`);
  const out: Record<string, string> = {};
  for (const [name, item] of Object.entries(value)) {
    if (typeof item !== 'string')
      throw new LaunchRefusal(`Ferretry received an MCP server whose ${what} has a value that is not text`);
    out[name] = item;
  }
  return out;
};

/**
 * The agent takes its MCP servers on `session/new` and `session/resume` (a command or HTTP, never SSE), so the launch parts
 * become the runner's `AcpLaunch.mcpServers` and are written nowhere. Every value passes through the runner's masking. A value
 * that still names a `${secret:NAME}` cannot be opened for an agent over this protocol, so the launch says so in one plain
 * sentence instead of starting with a server that would silently be left out.
 */
export function mcpServers(parts: readonly LaunchPart[]): readonly AcpMcpServer[] {
  const reference = new RegExp(SECRET_REFERENCE_SOURCE, 'u');
  return parts.flatMap((part): AcpMcpServer[] => {
    if (part.kind !== 'mcp') return [];
    const config = part.config;
    if (!record(config)) throw new LaunchRefusal('Ferretry received an unsupported MCP server');
    const named = (values: Record<string, string>) => Object.values(values).some(value => reference.test(value));
    if (typeof config.url === 'string') {
      if (config.type === 'sse')
        throw new LaunchRefusal('Ferretry takes MCP servers over HTTP or as a command, not SSE');
      const headers = strings(config.headers, 'headers');
      if (named(headers))
        throw new LaunchRefusal('Ferretry cannot be given an MCP server that needs a stored secret yet');
      return [{ name: part.name, type: 'http', url: config.url, headers }];
    }
    if (typeof config.command !== 'string') throw new LaunchRefusal('Ferretry received an unsupported MCP command');
    const args = config.args === undefined ? [] : config.args;
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string'))
      throw new LaunchRefusal('Ferretry received an unsupported MCP command');
    const env = strings(config.env, 'env');
    if (named(env)) throw new LaunchRefusal('Ferretry cannot be given an MCP server that needs a stored secret yet');
    return [{ name: part.name, command: config.command, args: args as string[], env }];
  });
}
