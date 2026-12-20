import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { LaunchRefusal, materializeSkills, type HarnessFacts, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { isolatedEnvironment, KIRO_CONFIG_FOLDER } from './environment.ts';

/** Where Kiro reads each thing below `KIRO_HOME` (the `kiro` folder of the ferret's private home): its documented global paths. */
const INSTRUCTIONS = `${KIRO_CONFIG_FOLDER}/steering/AGENTS.md`;
const MCP_FILE = `${KIRO_CONFIG_FOLDER}/settings/mcp.json`;
const SETTINGS_FILE = `${KIRO_CONFIG_FOLDER}/settings/cli.json`;
export const KIRO_FACTS: HarnessFacts = {
  displayName: 'Kiro',
  instructionFile: 'AGENTS.md',
  skillsDir: 'skills',
  // Kiro expands `${VARIABLE}` in a server's env from its own environment, so a vault reference reaches it as a variable.
  mcp: { format: 'json' as const, file: 'mcp.json', envVariables: true as const },
  // Kiro's conversation is read by the harness's own `transcript` (daemon/adapters/session-store.ts: `messages.jsonl` in the
  // ferret's KIRO_HOME), not by a raw-byte parser, so no byte format is named.
  transcriptFormat: 'kiro-none',
  catalogHalf: 'kiro',
  // MEASURED, not assumed: `kiro-cli acp` delivered a 1047-character reply as 9 chunks over time (kiro-cli 3.11.1, 2026-12-17, the host's
  // login, one prompt). Kiro keeps its pane, so a person can always choose to use it normally.
  protocol: {
    kind: 'acp',
    streams: true,
    typedRoute: true,
    evidence:
      'kiro-cli 3.11.1, 2026-12-17: 9 message chunks about 0.25 s apart over 1.9 s, the first 1.46 s after the prompt',
  },
};

const record = (value: JsonValue): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Launch parts use the shared MCP shape; Kiro's `settings/mcp.json` names a local server `command` and a remote one `url`. */
function mcpServer(value: JsonValue): JsonValue {
  if (!record(value)) throw new LaunchRefusal('Kiro received an unsupported MCP server');
  // Kiro cannot open a Vault reference, so one must already be a launch variable: never copy a `${secret:…}` into its file.
  if (/\$\{secret\??:/u.test(JSON.stringify(value)))
    throw new LaunchRefusal('A Kiro MCP server names a Vault secret in a place Kiro cannot read it from');
  const env = record(value.env ?? null) ? { env: value.env } : {};
  if (typeof value.url === 'string')
    return {
      url: value.url,
      ...(record(value.headers ?? null) ? { headers: value.headers } : {}),
    } as JsonValue;
  if (typeof value.command !== 'string') throw new LaunchRefusal('Kiro received an unsupported MCP command');
  const args = Array.isArray(value.args) ? value.args : [];
  if (!args.every(arg => typeof arg === 'string')) throw new LaunchRefusal('Kiro received an unsupported MCP command');
  return { command: value.command, args, ...env } as JsonValue;
}

/**
 * Where a ferret's saved conversations were kept before `KIRO_HOME` became the `kiro` folder: Kiro ignored the old
 * `KIRO_HOME=<ferret>` (it contains HOME) and fell back to `$HOME/.kiro`, i.e. `<ferret>/home/.kiro`; a Kiro that did honour it
 * wrote `<ferret>/sessions`. Both are read ONLY to carry those sessions across.
 */
const EARLIER_SESSION_FOLDERS = ['home/.kiro/sessions', 'sessions'] as const;
const SESSIONS = `${KIRO_CONFIG_FOLDER}/sessions`;
/** Where a session is copied to before it is published: beside `sessions`, never inside it, so Kiro never lists a half copy. */
const STAGING = `${KIRO_CONFIG_FOLDER}/session-copies`;
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
/** The most names one carried session may hold, and the longest file it may carry: past either the carry stops and throws. */
const SESSION_MAX_ENTRIES = 10_000;
const SESSION_MAX_FILE_BYTES = 256 * 1024 * 1024;

export function kiroHomes(kernel: Pick<KernelPorts, 'roots'>, limits: { readonly maxSessionEntries?: number } = {}) {
  const root = (ferret: FerretId): RootHandle => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(ferret)) throw new LaunchRefusal('Kiro needs a plain ferret ID');
    return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
  };
  const resolve = (home: RootHandle, relative: string): FencedPath => {
    const at = home.resolve(relative);
    if (!at.ok) throw new LaunchRefusal('The private Kiro home could not be placed');
    return at.value;
  };
  const homeFor = async (ferret: FerretId) => resolve(root(ferret), '');
  const kind = async (home: RootHandle, relative: string) => (await home.lstat(resolve(home, relative)))?.kind;
  /**
   * Copies ONE session folder inside the ferret's own private home: regular files and folders only, each file written fresh (`0600`)
   * and each folder `0700`. It is deliberately not the kernel's generic `copyTree`: it can only walk down from the folder it is given
   * on this one handle, a link or any other leaf is skipped (never followed, never recreated), and a file with more than one hard link
   * (maybe a file from anywhere) is never read, so nothing outside the session can enter the copy.
   */
  const copySession = async (home: RootHandle, from: string, to: string): Promise<void> => {
    let walked = 0;
    const walk = async (source: string, target: string): Promise<void> => {
      await home.makeDirectory(resolve(home, target), { mode: 0o700 });
      for (const entry of await home.entries(resolve(home, source))) {
        if (++walked > (limits.maxSessionEntries ?? SESSION_MAX_ENTRIES))
          throw new LaunchRefusal('A saved Kiro session holds too many files to carry');
        if (entry.kind === 'directory') await walk(`${source}/${entry.name}`, `${target}/${entry.name}`);
        else if (entry.kind === 'file' && entry.links === 1) {
          if (entry.size > SESSION_MAX_FILE_BYTES)
            throw new LaunchRefusal('A saved Kiro session file is too large to carry');
          const bytes = await home.readBytes(resolve(home, `${source}/${entry.name}`), Math.max(entry.size, 1));
          await home.writeBytes(resolve(home, `${target}/${entry.name}`), bytes, { mode: 0o600 });
        }
      }
    };
    await walk(from, to);
  };
  /**
   * Carries the sessions a ferret saved under the OLD layout into the `kiro` home, so a recorded session still resumes (no fresh
   * replacement chat) after the layout moved. A COPY, never a move: the old folder stays until a person removes it, and a session
   * already at its new place is never touched, so it is safe on every launch and after a launch that died half way (the next one
   * copies only what is still missing).
   */
  const carryEarlierSessions = async (home: RootHandle): Promise<void> => {
    for (const earlier of EARLIER_SESSION_FOLDERS) {
      if ((await kind(home, earlier)) !== 'directory') continue;
      for (const workspace of await home.list(resolve(home, earlier))) {
        if (!PLAIN_NAME.test(workspace) || (await kind(home, `${earlier}/${workspace}`)) !== 'directory') continue;
        for (const session of await home.list(resolve(home, `${earlier}/${workspace}`))) {
          const from = `${earlier}/${workspace}/${session}`;
          const to = `${SESSIONS}/${workspace}/${session}`;
          if (!PLAIN_NAME.test(session) || (await kind(home, from)) !== 'directory') continue;
          if ((await kind(home, to)) !== undefined) continue;
          // Copied whole into a staging folder and only then renamed into place, so a name at `to` always means a COMPLETE session:
          // a copy that died half way leaves its staging folder, which the next launch discards and copies again.
          const stage = `${STAGING}/${workspace}.${session}`;
          if ((await kind(home, stage)) !== undefined) await home.remove(resolve(home, stage));
          await home.makeDirectory(resolve(home, STAGING), { mode: 0o700 });
          await copySession(home, from, stage);
          await home.makeDirectory(resolve(home, `${SESSIONS}/${workspace}`), { mode: 0o700 });
          await home.rename(resolve(home, stage), resolve(home, to));
        }
      }
    }
  };
  return {
    homeFor,
    carryEarlierSessions,
    /** `acp`: the ferret runs `kiro-cli acp`, which reads its engine from the `acp.agentEngine` setting (the docs' alternative to `--agent-engine`). */
    async prepareHome(spec: LaunchSpec, options: { readonly acp?: boolean } = {}) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ferret’s Kiro home');
      if (spec.credential !== undefined)
        throw new LaunchRefusal('Kiro takes no sign-in file; sign it in with a Kiro API key login');
      const home = root(spec.ferret);
      const all = kernel.roots.root('agent-homes');
      await all.ensurePrivateDirectory(resolve(all, spec.ferret));
      for (const directory of Object.values(isolatedEnvironment(spec.home)))
        await home.makeDirectory(resolve(home, directory.slice(spec.home.length + 1)), { mode: 0o700 });
      for (const folder of ['steering', 'settings'])
        await home.makeDirectory(resolve(home, `${KIRO_CONFIG_FOLDER}/${folder}`), { mode: 0o700 });
      await carryEarlierSessions(home);
      // Skills go where Kiro reads them: `<KIRO_HOME>/skills`, so the handle is scoped to the `kiro` folder.
      await materializeSkills(
        kernel.roots.root('agent-homes', { ferret: spec.ferret, subfolder: `${spec.ferret}/${KIRO_CONFIG_FOLDER}` }),
        spec.parts,
        [],
      );
      const instruction = resolve(home, INSTRUCTIONS);
      const text = [
        ...spec.instructions.map(item => item.text),
        ...spec.parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])),
      ].join('\n\n');
      await home.writeText(instruction, `${text}\n`);
      const servers = Object.fromEntries(
        spec.parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, mcpServer(part.config)]] : [])),
      );
      const mcp = resolve(home, MCP_FILE);
      await home.writeText(mcp, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
      // Quiet for a pane no person is watching. Names are settings the 3.8.1 binary defines; values are plain booleans.
      // `chat.disableTrustAllConfirmation` is the "don't ask again" of the warning `--trust-all-tools` raises: Ferretry
      // passes that flag only when the owner chose `permissionMode: skip`, and a start cannot answer a dialog.
      const settings = resolve(home, SETTINGS_FILE);
      await home.writeText(
        settings,
        `${JSON.stringify(
          {
            'app.disableAutoupdates': true,
            'chat.greeting.enabled': false,
            'chat.enableNotifications': false,
            'chat.disableTrustAllConfirmation': true,
            ...(options.acp === true ? { 'acp.agentEngine': 'v3' } : {}),
          },
          null,
          2,
        )}\n`,
      );
      return { files: [instruction, mcp, settings], args: [] };
    },
  };
}
