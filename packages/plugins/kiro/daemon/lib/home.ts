import type { FencedPath, FerretId, KernelPorts, RootHandle, SharedCredential } from '@ferretry/kernel/contract';
import { LaunchRefusal, materializeSkills, type HarnessFacts, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { isolatedEnvironment, KIRO_ACCOUNT_DATA, KIRO_CONFIG_FOLDER } from './environment.ts';
import { linkSignIn, releaseSignIn } from './sign-in-link.ts';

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
 * The ferret's private Kiro home. **Declared GAP:** a ferret made before `KIRO_HOME` became the `kiro` folder keeps its saved
 * sessions under `<home>/home/.kiro/sessions` or `<home>/sessions`; they are NOT carried to `<home>/kiro/sessions`, so such a
 * ferret starts a fresh Kiro session, its earlier chat is not shown in the transcript either and Kiro cannot resume it (the old
 * folders are left where they are, never read or removed). A plugin cannot confine
 * its own copy (the held-parent create/rename/unlink a safe one needs is not in the `RootHandle` contract), and the one sanctioned
 * copier, Runtimes' provisioning, holds the `fleet` and `harness-home` roots, not `agent-homes`.
 */
export function kiroHomes(kernel: Pick<KernelPorts, 'roots'>) {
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
  /** The links of one ferret are made and taken away one after the other: an end that is still being tidied never meets the next start. */
  const turns = new Map<FerretId, Promise<unknown>>();
  const inTurn = async <T>(ferret: FerretId, work: () => Promise<T>): Promise<T> => {
    const mine = (turns.get(ferret) ?? Promise.resolve()).then(work, work);
    turns.set(ferret, mine);
    try {
      return await mine;
    } finally {
      if (turns.get(ferret) === mine) turns.delete(ferret);
    }
  };
  /** A launch writes its home twice (once for the route it takes), and the kernel lends a sign-in for ONE link: the second time it stands. */
  const placed = new WeakSet<SharedCredential>();
  return {
    homeFor,
    /** The ferret ended, as `ended` still says when its turn comes: nothing in its folder leads to an own account any more. */
    release: async (ferret: FerretId, ended: () => Promise<boolean>) =>
      await inTurn(ferret, async () => {
        if (await ended()) await releaseSignIn(kernel, ferret);
      }),
    /** `acp`: the ferret runs `kiro-cli acp`, which reads its engine from the `acp.agentEngine` setting (the docs' alternative to `--agent-engine`). */
    async prepareHome(spec: LaunchSpec, options: { readonly acp?: boolean } = {}) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ferret’s Kiro home');
      const home = root(spec.ferret);
      const all = kernel.roots.root('agent-homes');
      await all.ensurePrivateDirectory(resolve(all, spec.ferret));
      for (const directory of Object.values(isolatedEnvironment(spec.home)))
        await home.makeDirectory(resolve(home, directory.slice(spec.home.length + 1)), { mode: 0o700 });
      // An own account: its sign-in, linked by the kernel into a data folder this ferret alone has.
      const { credential } = spec;
      if (credential !== undefined && !placed.has(credential))
        await inTurn(spec.ferret, async () => {
          await linkSignIn(
            kernel,
            { folder: `${spec.ferret}/${KIRO_ACCOUNT_DATA}`, ferret: spec.ferret },
            { credential, files: spec.credentialFiles ?? {} },
          );
          placed.add(credential);
        }).catch(() => {
          throw new LaunchRefusal(
            'The sign-in of this Kiro account could not be linked for the ferret; start it again',
          );
        });
      for (const folder of ['steering', 'settings'])
        await home.makeDirectory(resolve(home, `${KIRO_CONFIG_FOLDER}/${folder}`), { mode: 0o700 });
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
