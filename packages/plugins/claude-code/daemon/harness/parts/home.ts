import type { FencedPath, FerretId, RootHandle } from '@ferretry/kernel/contract';
import type { HomePlan, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { LaunchRefusal, materializeSkills, poolHomeHistory } from '@ferretry/core-ferrets/contract';
import { CLAUDE_CODE_HISTORY_ENTRIES } from '../../../contract/index.ts';
import { MAX_HOME_DOCUMENT_BYTES as MAX_CLAUDE_JSON_BYTES, mergeClaudeJson } from '../../lib/harness/claude-json.ts';
import {
  channelsOn,
  HOME_FILES,
  homeText,
  projectPinOf,
  REPO_CONTENT_FOLDER,
  REPO_CONTENT_KINDS,
  REPO_CONTENT_MANIFEST,
  REPO_CONTENT_PLUGIN,
} from '../../lib/harness/launch.ts';
import type { LaunchSettingsInputs } from '../../lib/harness/launch-settings.ts';
import { type ClaudeCore, claudeHome, fenced, type Serves } from './core.ts';
import { launchInputs } from './launch-settings.ts';

/** Links the home's history entries to the pool (idempotent), logs what was kept aside and the one sentence if any stayed unpooled. */
export async function poolHistory(core: ClaudeCore, ferret: FerretId): Promise<void> {
  const pooled = await poolHomeHistory({
    roots: core.deps.roots,
    ferret,
    entries: CLAUDE_CODE_HISTORY_ENTRIES,
  });
  if (pooled.conflicts.length > 0)
    core.deps.warn?.(
      `Ferret ${ferret}: ${pooled.conflicts.length} file(s) it already had were kept in the pool's .conflicts folder because the shared pool already held a file of that name.`,
    );
  if (pooled.sentence !== undefined) core.deps.warn?.(pooled.sentence);
}

/**
 * The ferret's home, made before anything is written through it (today's `directory` operation, 0700): created or
 * narrowed by the kernel through the checked `agent-homes` folder, refused when a link or a file is at its name. The
 * scoped handle then re-proves on every read and write that no link from FY_HOME down rebases it (S42).
 */
export async function ensureHome(core: ClaudeCore, spec: LaunchSpec): Promise<RootHandle> {
  const home = claudeHome(core, spec.ferret);
  if (fenced(home.resolve('')) !== spec.home)
    throw new Error('the launch home does not match the ferret agent-homes subfolder');
  const homes = core.deps.roots.root('agent-homes');
  await homes.ensurePrivateDirectory(fenced(homes.resolve(spec.ferret)));
  return home;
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

/** The most entries (folders and files) of one of the three folders that are copied; past it the folder is left out. */
export const MOST_COPIED_ENTRIES = 2_000;
/** The largest file that is copied; a larger one leaves its whole folder out. */
const MOST_COPIED_FILE_BYTES = 1024 * 1024;

/**
 * Whether EVERY component of `relative` (from the checkout root down: `.claude`, then `.claude/skills`, ...) is, right now, a real
 * folder: each one is looked at as itself, never followed, and a link, a file or a missing name anywhere on the way is a no. The root
 * resolves a path through links that stay inside the checkout, so asking only about the leaf would let `.claude` or
 * `.claude/skills` be a link to another folder of the repository and copy THAT as content; walking the names from the top means a
 * parent is judged before anything below it is named, so what is read lies under the literal `.claude` folder.
 */
async function verifiedFolder(work: RootHandle, relative: string): Promise<boolean> {
  const names = relative.split('/');
  for (let at = 1; at <= names.length; at += 1) {
    const path = work.resolve(names.slice(0, at).join('/'));
    if (!path.ok || (await work.lstat(path.value))?.kind !== 'directory') return false;
  }
  return true;
}

/**
 * One folder of the ferret's own `work` root copied into the home, by ordinary reads and writes (never a link operation, which only
 * Runtimes' provisioning may use): a folder is made, a plain file is read and written with its owner bits, and a link, a pipe, a
 * device, a socket or a file with a second name is skipped. Every folder is verified (`verifiedFolder`, the whole chain from `.claude`)
 * just before it is listed and again before each file in it is read, and the file is looked at as itself first, so a link put in
 * place while the walk runs is skipped (or, if it is a folder, ends the copy of this folder), never followed. Throws past the entry or
 * file limit; the caller removes what was written.
 */
async function copyFolder(
  work: RootHandle,
  home: RootHandle,
  from: string,
  to: string,
  budget: { left: number },
): Promise<void> {
  const source = work.resolve(from);
  const target = home.resolve(to);
  if (!source.ok || !target.ok) throw new Error(`${from} is not a path the roots accept`);
  if (!(await verifiedFolder(work, from))) throw new Error(`${from} is not a plain folder all the way down`);
  await home.makeDirectory(target.value);
  for (const entry of await work.entries(source.value)) {
    budget.left -= 1;
    if (budget.left < 0) throw new Error('more entries than a repository folder may hold');
    if (entry.kind === 'directory')
      await copyFolder(work, home, `${from}/${entry.name}`, `${to}/${entry.name}`, budget);
    else if (entry.kind === 'file' && entry.links === 1) {
      const file = work.resolve(`${from}/${entry.name}`);
      const place = home.resolve(`${to}/${entry.name}`);
      if (!file.ok || !place.ok) continue;
      const now = (await verifiedFolder(work, from)) ? await work.lstat(file.value) : undefined;
      if (now?.kind !== 'file' || now.links !== 1) continue;
      await home.writeBytes(place.value, await work.readBytes(file.value, MOST_COPIED_FILE_BYTES), {
        mode: entry.mode & 0o700,
        exclusive: true,
      });
    }
  }
}

/**
 * A TRUSTED repository's own `.claude/skills`, `agents` and `commands` as a plugin folder of the home (docs/repo-trust.md).
 * The pin switches Claude's project layer off, and those three go with it; a command can carry shell lines that run when it is
 * used, a skill can allow tools without asking and an agent carries its own tools, so they come back only where the owner trusts
 * the repository (the launch part says so, `content`). The folder is removed at EVERY launch, so a repository that is no longer
 * trusted (or never was) leaves nothing of the last one; for a trusted one each folder is COPIED through the ferret's own `work`
 * root, and only from a VERIFIED `.claude` (every component from the checkout down to `.claude/<kind>` is a real folder, never a link
 * to another folder of the repository; a link, pipe, device or socket inside is skipped), so what Claude loads is what was there at
 * the start and lies under the literal `.claude` folder. A folder that cannot be copied (too many entries, a file over 1 MiB, a path the root refuses) is left out whole and said
 * in the daemon log, never a reason to stop the ferret.
 */
export async function materializeRepoContent(
  core: ClaudeCore,
  home: RootHandle,
  spec: LaunchSpec,
  mostEntries: number = MOST_COPIED_ENTRIES,
): Promise<void> {
  const target = fenced(home.resolve(REPO_CONTENT_FOLDER));
  const was = await home.lstat(target);
  if (was?.kind === 'symlink') await home.unlink(target);
  else if (was !== undefined) await home.remove(target);
  if (projectPinOf(spec.parts)?.content !== true) return;
  const work = core.deps.roots.root('work', { ferret: spec.ferret });
  await home.makeDirectory(fenced(home.resolve(`${REPO_CONTENT_FOLDER}/.claude-plugin`)));
  await home.writeText(
    fenced(home.resolve(`${REPO_CONTENT_FOLDER}/${REPO_CONTENT_MANIFEST}`)),
    `${JSON.stringify({ name: REPO_CONTENT_PLUGIN, description: "The skills, agents and commands of this repository's own .claude folder." }, null, 2)}\n`,
  );
  for (const kind of REPO_CONTENT_KINDS) {
    try {
      // The whole chain `.claude` then `.claude/<kind>` must be real folders: a link at either, into this repository or out of it,
      // leaves the folder out (copyFolder verifies the same chain again before it lists anything).
      if (!(await verifiedFolder(work, `.claude/${kind}`))) continue;
      await copyFolder(work, home, `.claude/${kind}`, `${REPO_CONTENT_FOLDER}/${kind}`, { left: mostEntries });
    } catch (error) {
      const half = home.resolve(`${REPO_CONTENT_FOLDER}/${kind}`);
      if (half.ok) await home.remove(half.value).catch(() => undefined);
      core.deps.warn?.(
        `Ferret ${spec.ferret}: the repository's .claude/${kind} could not be copied for it (${String(error)}), so none of it loads.`,
      );
    }
  }
}

/** The home written from ONE read of this plugin's configuration, the same read the argv and the record are built from. */
export async function prepareHomeFrom(
  core: ClaudeCore,
  spec: LaunchSpec,
  inputs: LaunchSettingsInputs & { readonly channels?: boolean; readonly tokenLogin?: boolean },
  version?: string | undefined,
): Promise<HomePlan> {
  const home = await ensureHome(core, spec);
  // Nothing is written into a home under a folder chain another user could rewrite (v4's checked directory chain, now the
  // kernel's rule).
  await requirePrivateChain(home);
  // An entry refused before any move stays this ferret's own. A merge interrupted after a move refuses this launch
  // until a retry completes it, so a missing local transcript cannot silently become a new conversation.
  await poolHistory(core, spec.ferret);
  // The selected skills: Skills' shared folders linked into `skills/`, the rest of that folder swept (one link rule).
  await materializeSkills(home, spec.parts, []);
  await materializeRepoContent(core, home, spec);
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
    fyCommand: core.deps.fyCommand ?? 'fy',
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
  const claudeJson = await claudeJsonText(home, text.claudeJson, version);
  if (claudeJson !== undefined) await write(HOME_FILES.claudeJson, claudeJson);
  if (text.mcp !== undefined) await write(HOME_FILES.mcp, text.mcp);
  return { files, args: [] };
}

export const homePart = (core: ClaudeCore): Serves<'homeFor' | 'prepareHome'> => ({
  /** `state/claude-code/agent-homes/<ferret>`, resolved through this plugin's own `agent-homes` root (S42). */
  async homeFor(ferret: FerretId): Promise<FencedPath> {
    return fenced(claudeHome(core, ferret).resolve(''));
  },

  async prepareHome(spec: LaunchSpec): Promise<HomePlan> {
    return await prepareHomeFrom(core, spec, await launchInputs(core, spec.runtime));
  },
});
