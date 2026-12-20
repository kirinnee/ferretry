import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { AcpLaunchSchema } from '../../contract/index.ts';

/** Launch parts become ACP session data, never a file or a shell line. The runner retains the secret-reference check. */
export function registryAcpMcp(spec: LaunchSpec) {
  const mcpServers = spec.parts.flatMap(part => {
    if (part.kind !== 'mcp') return [];
    const config = part.config;
    if (config === null || typeof config !== 'object' || Array.isArray(config))
      throw new LaunchRefusal('The ACP harness received an invalid MCP server');
    return [
      {
        ...config,
        name: part.name,
        ...('url' in config
          ? { type: config.type ?? 'http', headers: config.headers ?? {} }
          : { args: config.args ?? [], env: config.env ?? {} }),
      },
    ];
  });
  const parsed = AcpLaunchSchema.safeParse({
    mcpServers,
    resume: 'session/resume',
    permissions: 'ask',
  });
  if (!parsed.success) throw new LaunchRefusal('The ACP harness received an invalid MCP server');
  return parsed.data.mcpServers;
}
