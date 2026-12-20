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
/** Copilot's own settings file in its home (`copilot help config`: `trustedFolders` is kept here, not in settings.json). */
const COPILOT_CONFIG_FILE = 'config.json';
const record = (value: JsonValue): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The CLI's config.json as it stands: its keys, or nothing when the file is missing, unreadable or not a JSON object. */
async function readConfig(home: RootHandle, at: FencedPath): Promise<Record<string, JsonValue>> {
  try {
    const parsed: JsonValue = JSON.parse(await home.readText(at));
    return record(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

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
        throw new LaunchRefusal('Copilot accepts a GitHub token login only; subscription sign-ins are not supported');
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
      // The work folder is trusted up front (measured, 1.0.121: without it the TUI opens on "Confirm folder trust" and the
      // start fails asking a person to answer it). This is the SAME rule the other harnesses follow: the folder is the one a
      // person chose by starting this ferret there, and Ferretry pre-trusts exactly that launch folder and nothing else —
      // Claude Code seeds `projects[<folder>].hasTrustDialogAccepted` (packages/plugins/claude-code/daemon/lib/runtimes-kit/
      // fixed-layer.ts, wrapper.ts) and Codex passes `projects={"<folder>"={trust_level="trusted"}}` (packages/plugins/codex/
      // daemon/lib/runtimes-kit/fixed-layer.ts, wrapper.ts). What stays a person's answer is a harness's own hook trust
      // (docs/harness-dialogs.md). `trustedFolders` lives in config.json in the Copilot home, this ferret's private home, so
      // the trust reaches nothing else.
      // config.json is the CLI's own file (it keeps plugin registrations and settings there), so it is read, the folder is
      // added to `trustedFolders` once, and every other key is written back as it was; a file that is missing, unreadable or
      // not a JSON object has nothing to keep and is made fresh.
      const settings = config(COPILOT_CONFIG_FILE);
      const existing = await readConfig(home, settings);
      const folders = Array.isArray(existing.trustedFolders) ? existing.trustedFolders : [];
      const next = folders.includes(spec.folder)
        ? existing
        : { ...existing, trustedFolders: [...folders, spec.folder] };
      await home.writeText(settings, `${JSON.stringify(next, null, 2)}\n`);
      return { files: [instruction, mcp, settings], args: [] };
    },
  };
}
