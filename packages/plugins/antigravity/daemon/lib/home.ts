import type { FencedPath, FerretId, KernelPorts, RootHandle, SharedCredential } from '@ferretry/kernel/contract';
import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { ANTIGRAVITY_TOKEN_FILE, ANTIGRAVITY_UNIFIED_MARKER } from '../../contract/index.ts';
import { isolatedEnvironment } from './environment.ts';

/** Where agy reads each thing, below the ferret's private HOME (`<home>/home`): its documented global paths. */
const INSTRUCTIONS = '.gemini/GEMINI.md';
const MCP_PROFILE = '.gemini/config/mcp_config.json';
export const ANTIGRAVITY_FACTS = {
  displayName: 'Google Antigravity',
  // Plain names, as the contract wants: the folders above them are this file's own.
  instructionFile: 'GEMINI.md',
  skillsDir: 'skills',
  mcp: { format: 'json' as const, file: 'mcp_config.json' },
  // agy documents no transcript file, so no byte parser exists for this id (an ACP ferret's transcript is Ferretry's own `acp-v1` record, read through the ACP port).
  transcriptFormat: 'antigravity-none',
  catalogHalf: 'antigravity',
};
/** agy 1.5.24’s file, still valid on configured older copies. */
const TOKEN_FILE_1_5_24 = '.gemini/antigravity-cli/antigravity-oauth-token';
const SETTINGS_FILE = '.gemini/antigravity-cli/settings.json';

const record = (value: JsonValue): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Launch parts use the shared MCP shape; agy's profile names a remote server `serverUrl` and a local one `command`. */
function mcpServer(name: string, value: JsonValue): JsonValue {
  if (!record(value)) throw new LaunchRefusal('Antigravity received an unsupported MCP server');
  // Antigravity reads no Vault reference and expands no launch variable, so a `${secret:…}` must never be copied into its file: the launch is refused.
  if (/\$\{secret\??:/u.test(JSON.stringify(value)))
    throw new LaunchRefusal(
      `An Antigravity MCP server "${name}" names a Vault secret in a place Antigravity cannot read it from. In this ferret’s Info › Context › MCP, turn "This ferret" off for "${name}", then try again.`,
    );
  const env = record(value.env ?? null) ? { env: value.env } : {};
  if (typeof value.url === 'string')
    return {
      serverUrl: value.url,
      ...(record(value.headers ?? null) ? { headers: value.headers } : {}),
      ...env,
    } as JsonValue;
  if (typeof value.command !== 'string') throw new LaunchRefusal('Antigravity received an unsupported MCP command');
  const args = Array.isArray(value.args) ? value.args : [];
  if (!args.every(arg => typeof arg === 'string'))
    throw new LaunchRefusal('Antigravity received an unsupported MCP command');
  return { command: value.command, args, ...env } as JsonValue;
}

/**
 * What a person reads when the kernel would not move a renewed Antigravity file aside (the kernel names a case, never a path):
 * what happened, that nothing was changed, and what to do. `detail` is `agent_running:<program>:<number>` or `not_proved` for a program of this
 * ferret that may still run, `not_plain` for anything but a plain file of ours. The program is plain characters and the number a process number.
 */
export function renewedFileWords(error: unknown, consent: boolean): string | undefined {
  if (typeof error !== 'object' || error === null || !('refusal' in error)) return undefined;
  const detail = 'detail' in error && typeof error.detail === 'string' ? error.detail : '';
  const what = consent ? 'consent record' : 'sign-in';
  if (error.refusal === 'sign_in_not_plain')
    return `Antigravity's ${what} in this ferret's home is not what Ferretry expects, so the ferret was not started. Nothing was changed. Start a new Antigravity ferret; this one's chat stays.`;
  if (error.refusal !== 'agent_may_run') return undefined;
  const running = /^agent_running:([A-Za-z0-9._?-]{1,32}):([0-9]{1,10})$/u.exec(detail);
  const who =
    running === null
      ? 'Ferretry could not prove that no Antigravity of this ferret still runs'
      : `an Antigravity of this ferret (${running[1]}, number ${running[2]}) may still be running`;
  return `Antigravity renewed its ${what} in this ferret's home, and ${who}. Stop it, then start the ferret again. Nothing was changed.`;
}

export function antigravityHomes(kernel: Pick<KernelPorts, 'roots'>) {
  const root = (ferret: FerretId): RootHandle => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(ferret))
      throw new LaunchRefusal('Antigravity needs a plain ferret ID');
    return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
  };
  const resolve = (home: RootHandle, relative: string): FencedPath => {
    const at = home.resolve(relative);
    if (!at.ok) throw new LaunchRefusal('The private Antigravity home could not be placed');
    return at.value;
  };
  const linkCredential = async (home: RootHandle, credential: SharedCredential, at: FencedPath): Promise<void> => {
    try {
      await home.linkCredential(credential, at);
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && 'refusal' in error && error.refusal === 'no_descriptor_reach')
        throw new LaunchRefusal(
          'Antigravity sign-in sharing requires descriptor paths; this host is unsupported, including macOS without them',
        );
      const words = renewedFileWords(error, at.endsWith('/onboarding.json'));
      if (words !== undefined) throw new LaunchRefusal(words);
      throw error;
    }
  };
  const homeFor = async (ferret: FerretId) => resolve(root(ferret), '');
  return {
    homeFor,
    /**
     * Whether either agy sign-in token file (legacy or 1.5.32's `-unified`) is in the ferret's private HOME. Names a file only, never its
     * contents. A host whose sign-in lives in the OS keyring (macOS) has no file, so this is `false` there (README: Known gaps).
     */
    async hasToken(ferret: FerretId): Promise<boolean> {
      const home = root(ferret);
      for (const file of [ANTIGRAVITY_TOKEN_FILE, TOKEN_FILE_1_5_24]) {
        const found = await home.lstat(resolve(home, `home/${file}`));
        if (found?.kind === 'file' || found?.kind === 'symlink') return true;
      }
      return false;
    },
    async prepareHome(spec: LaunchSpec) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ferret’s Antigravity home');
      if (spec.login !== undefined)
        throw new LaunchRefusal(
          'Antigravity signs in once on this machine through agy; no Ferretry login or sign-in file is used',
        );
      const home = root(spec.ferret);
      const all = kernel.roots.root('agent-homes');
      await all.ensurePrivateDirectory(resolve(all, spec.ferret));
      for (const directory of Object.values(isolatedEnvironment(spec.home)))
        await home.makeDirectory(resolve(home, directory.slice(spec.home.length + 1)), { mode: 0o700 });
      for (const folder of ['.gemini', '.gemini/config', '.gemini/antigravity-cli'])
        await home.makeDirectory(resolve(home, `home/${folder}`), { mode: 0o700 });
      const onboarding = spec.credentialFiles?.['onboarding.json'];
      const onboardingPath = resolve(home, 'home/.gemini/antigravity-cli/cache/onboarding.json');
      // A removed host record must not leave a writable dangling route to the owner's consent location. Refuse,
      // preserving the link: across daemon restarts we cannot prove it was ours, so the owner removes it explicitly.
      if (onboarding === undefined && (await home.lstat(onboardingPath))?.kind === 'symlink')
        throw new LaunchRefusal(
          'Antigravity onboarding was removed; remove the stale onboarding link from this ferret’s private HOME before retrying',
        );
      const signInFiles: FencedPath[] = [];
      if (spec.credential !== undefined) {
        const token = resolve(home, `home/${ANTIGRAVITY_TOKEN_FILE}`);
        await linkCredential(home, spec.credential, token);
        const marker = resolve(home, `home/${ANTIGRAVITY_UNIFIED_MARKER}`);
        const made = await home.publish(marker, new Uint8Array(), { exclusive: true });
        if (made.outcome === 'exists' && (await home.lstat(marker))?.kind !== 'file')
          throw new LaunchRefusal('Antigravity needs a regular unified-session marker in its private HOME');
        signInFiles.push(token, marker);
        // These booleans record the owner's consent. Only their existing host file is shared; none are invented here.
        if (onboarding !== undefined) {
          await home.makeDirectory(resolve(home, 'home/.gemini/antigravity-cli/cache'), { mode: 0o700 });
          await linkCredential(home, onboarding, onboardingPath);
          signInFiles.push(onboardingPath);
        }
      }
      const instruction = resolve(home, `home/${INSTRUCTIONS}`);
      const text = [
        ...spec.instructions.map(item => item.text),
        ...spec.parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])),
      ].join('\n\n');
      await home.writeText(instruction, `${text}\n`);
      const servers = Object.fromEntries(
        spec.parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, mcpServer(part.name, part.config)]] : [])),
      );
      const mcp = resolve(home, `home/${MCP_PROFILE}`);
      await home.writeText(mcp, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
      // Quiet and predictable for a pane no person is watching: no tips or survey, and this work folder already trusted.
      const settings = resolve(home, `home/${SETTINGS_FILE}`);
      await home.writeText(
        settings,
        `${JSON.stringify({ showTips: false, showFeedbackSurvey: false, notifications: false, trustedWorkspaces: [spec.folder] }, null, 2)}\n`,
      );
      return { files: [instruction, mcp, settings, ...signInFiles], args: [] };
    },
  };
}
