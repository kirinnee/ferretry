/**
 * The files a Claude launch writes into a ferret's home, for whoever starts it on this machine: the home is a checked root
 * handle and everything else comes in with the call. What only the daemon does to a home (history pooling, skills, a trusted
 * repository's content) stays with its harness.
 */
import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';
import { MAX_HOME_DOCUMENT_BYTES as MAX_CLAUDE_JSON_BYTES, mergeClaudeJson } from './claude-json.ts';
import { channelsOn, HOME_FILES, homeText } from './launch.ts';
import type { LaunchSettingsInputs } from './launch-settings.ts';
import { mergeKeybindings } from './send-now.ts';

export function fenced(resolved: ReturnType<RootHandle['resolve']>): FencedPath {
  if (!resolved.ok) throw new Error(`the home refused a file: ${String(resolved.error)}`);
  return resolved.value;
}

/**
 * Refuses the launch, with the kernel's sentence, when any folder from FY_HOME down to the ferret's home is a link, is
 * owned by someone else or is writable by its group or everyone. Nothing is changed or narrowed: a check, not a lock
 * (docs/secrets.md names what that leaves).
 */
export async function requirePrivateChain(home: RootHandle): Promise<void> {
  const verdict = await home.checkPrivateChain(fenced(home.resolve('.')));
  if (!verdict.ok) throw new LaunchRefusal(`the ferret was not started: ${verdict.error.reason}`);
}

/**
 * The `.claude.json` to write, or `undefined` to leave it as it is (already seeded, or a document that cannot be
 * merged — see `mergeClaudeJson`). Read through the ferret's own home, so a link or a file the root refuses fails
 * the launch exactly as the write would; one too large to read is left as it is, like one that is not JSON.
 */
async function claudeJsonText(
  home: RootHandle,
  fresh: string,
  version: string | undefined,
): Promise<string | undefined> {
  const path = fenced(home.resolve(HOME_FILES.claudeJson));
  const info = await home.stat(path);
  if (info === undefined || info.kind !== 'file') return mergeClaudeJson(undefined, fresh, version);
  if (info.size > MAX_CLAUDE_JSON_BYTES) return undefined;
  return mergeClaudeJson(await home.readText(path, MAX_CLAUDE_JSON_BYTES), fresh, version);
}

/**
 * The `keybindings.json` to write, or `undefined` to leave it as it is. No file (or no regular file), or one that is only
 * what Ferretry wrote, is the pinned document whole; a home's own file gets just the chord merged in (`mergeKeybindings`);
 * one too large to read, or not in the shape Claude reads, is left alone — like `.claude.json`.
 */
async function keybindingsText(home: RootHandle, pinned: string): Promise<string | undefined> {
  const path = fenced(home.resolve(HOME_FILES.keybindings));
  const info = await home.stat(path);
  if (info === undefined || info.kind !== 'file') return pinned;
  if (info.size > MAX_CLAUDE_JSON_BYTES) return undefined;
  const existing = await home.readText(path, MAX_CLAUDE_JSON_BYTES);
  return existing === pinned ? pinned : mergeKeybindings(existing);
}

interface HomeFilesInput {
  readonly spec: LaunchSpec;
  readonly inputs: LaunchSettingsInputs & { readonly channels?: boolean; readonly tokenLogin?: boolean };
  /** The installed Claude's version, when known. */
  readonly version: string | undefined;
  readonly fyCommand: string;
}

/** Writes the launch's documents and returns the ones written. */
export async function writeHomeFiles(home: RootHandle, input: HomeFilesInput): Promise<readonly FencedPath[]> {
  const { spec, inputs } = input;
  const text = homeText({
    folder: spec.folder,
    permissionMode: inputs.permissionMode,
    instructions: spec.instructions,
    parts: spec.parts,
    settings: inputs.settings as never,
    hooks: inputs.hooks as never,
    effort: spec.effort,
    fast: spec.options?.fast,
    channels: channelsOn(inputs.channels, spec.parts),
    tokenLogin: inputs.tokenLogin,
    loginAddress: inputs.loginAddress,
    fyCommand: input.fyCommand,
    login: spec.login,
    home: spec.home,
    version: input.version,
  });
  const files: FencedPath[] = [];
  const write = async (name: string, content: string): Promise<void> => {
    const path = fenced(home.resolve(name));
    await home.writeText(path, content);
    files.push(path);
  };
  await write(HOME_FILES.memory, text.memory);
  await write(HOME_FILES.settings, text.settings);
  await write(HOME_FILES.overlay, text.overlay);
  // MERGED into the document already there, never replaced: Claude keeps its own decisions in it (a project
  // server the person disabled among them), and a launch must not undo them (today's wrapper seed).
  const claudeJson = await claudeJsonText(home, text.claudeJson, input.version);
  if (claudeJson !== undefined) await write(HOME_FILES.claudeJson, claudeJson);
  await write(HOME_FILES.mcp, text.mcp);
  // Only the send-now chord is pinned: a home's own shortcuts stay (a file Ferretry owns is rewritten whole).
  const keybindings = await keybindingsText(home, text.keybindings);
  if (keybindings !== undefined) await write(HOME_FILES.keybindings, keybindings);
  return files;
}
