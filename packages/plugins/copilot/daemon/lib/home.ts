import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { LaunchRefusal, materializeSkills, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { isolatedEnvironment } from './environment.ts';
import { COPILOT_PROTOCOL } from './acp.ts';

export const COPILOT_FACTS = {
  displayName: 'GitHub Copilot',
  instructionFile: 'copilot-instructions.md',
  skillsDir: 'skills',
  mcp: { format: 'json' as const, file: 'mcp-config.json' },
  transcriptFormat: 'copilot-events',
  catalogHalf: 'copilot',
  protocol: COPILOT_PROTOCOL,
};
const record = (value: JsonValue): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Launch parts use the shared MCP shape; Copilot's `mcp-config.json` names `local` and `http` servers and the tools each exposes. */
function mcpServer(name: string, value: JsonValue): JsonValue {
  if (!record(value)) throw new LaunchRefusal('Copilot received an unsupported MCP server');
  // Copilot reads no Vault reference and expands no launch variable, so a `${secret:…}` must never be copied into its file: the launch is refused.
  if (/\$\{secret\??:/u.test(JSON.stringify(value)))
    throw new LaunchRefusal(
      `A Copilot MCP server "${name}" names a Vault secret in a place Copilot cannot read it from. In this ferret’s Info › Context › MCP, turn "This ferret" off for "${name}", then try again.`,
    );
  if (typeof value.url === 'string')
    return {
      type: 'http',
      url: value.url,
      tools: ['*'],
      ...(record(value.headers ?? null) ? { headers: value.headers } : {}),
    } as JsonValue;
  if (typeof value.command !== 'string' || (value.args !== undefined && !Array.isArray(value.args)))
    throw new LaunchRefusal('Copilot received an unsupported MCP command');
  return {
    type: 'local',
    command: value.command,
    args: value.args ?? [],
    tools: ['*'],
    ...(record(value.env ?? null) ? { env: value.env } : {}),
  } as JsonValue;
}

export function copilotHomes(kernel: Pick<KernelPorts, 'roots'>) {
  const root = (ferret: FerretId): RootHandle => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(ferret)) throw new LaunchRefusal('Copilot needs a plain ferret ID');
    return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
  };
  const resolve = (home: RootHandle, relative: string): FencedPath => {
    const at = home.resolve(relative);
    if (!at.ok) throw new LaunchRefusal('The private Copilot home could not be placed');
    return at.value;
  };
  const homeFor = async (ferret: FerretId) => resolve(root(ferret), '');
  return {
    root,
    resolve,
    homeFor,
    async prepareHome(spec: LaunchSpec) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ferret’s Copilot home');
      if (spec.credential !== undefined)
        throw new LaunchRefusal(
          'Copilot accepts a GitHub token or provider-key login only; subscription sign-ins are not supported',
        );
      const home = root(spec.ferret);
      const all = kernel.roots.root('agent-homes');
      await all.ensurePrivateDirectory(resolve(all, spec.ferret));
      for (const directory of Object.values(isolatedEnvironment(spec.home)).filter(path => path !== spec.home)) {
        await home.makeDirectory(resolve(home, directory.slice(spec.home.length + 1)), { mode: 0o700 });
      }
      await home.makeDirectory(resolve(home, 'session-state'), { mode: 0o700 });
      const config = (name: string) => resolve(home, name);
      await materializeSkills(home, spec.parts, []);
      const instruction = config(COPILOT_FACTS.instructionFile);
      const text = [
        ...spec.instructions.map(item => item.text),
        ...spec.parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])),
      ].join('\n\n');
      await home.writeText(instruction, `${text}\n`);
      const servers = Object.fromEntries(
        spec.parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, mcpServer(part.name, part.config)]] : [])),
      );
      const mcp = config(COPILOT_FACTS.mcp.file);
      await home.writeText(mcp, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
      return { files: [instruction, mcp], args: [] };
    },
  };
}
