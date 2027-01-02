import type { FerretId, RootHandle } from '@ferretry/kernel/contract';
import { withoutOwnParts } from '../../lib/harness/start-file.ts';
import { type ClaudeCore, claudeHome } from './core.ts';

/** Claude's folder of start files, one folder per conversation in it: an entry of the shared history pool. */
const START_FILES = 'session-env';
/** The names Claude reads at a start, in its own pattern. */
const START_FILE = /^sessionstart-hook-\d+\.sh$/u;
/** The longest start file that is looked at: some 500 copies of both parts. A longer one is said and left. */
const LONGEST_BYTES = 8 * 1024 * 1024;

/** Where this ferret's start files really lie: the pool its home links to, or the home itself when that entry was never pooled. */
async function startFilesRoot(core: ClaudeCore, ferret: FerretId): Promise<RootHandle | undefined> {
  const home = claudeHome(core, ferret);
  const entry = home.resolve(START_FILES);
  const kind = entry.ok ? (await home.lstat(entry.value))?.kind : 'symlink';
  if (kind === 'directory') return home;
  return kind === 'symlink' ? core.deps.roots.historyPool() : undefined;
}

/**
 * Before Claude is started on a conversation it already had: what our start hooks left in its start files is taken out, and the hooks
 * of this start write it anew, once (`lib/harness/start-file.ts` says why that matters). It is done HERE because this is the one moment
 * that counts: Claude reads the files at its first command after a start and keeps the text until it ends, so neither a smaller file
 * nor a compaction changes a Claude that runs. It also reaches a ferret whose running hooks are those of an older version.
 *
 * Only files of this one conversation, only whole parts of ours; a file that changed while it was read stays as it is. Never a reason
 * not to start: what could not be done is one sentence in the daemon log.
 */
export async function clearStartFiles(core: ClaudeCore, ferret: FerretId, conversation: string): Promise<void> {
  try {
    const root = await startFilesRoot(core, ferret);
    const folder = root?.resolve(`${START_FILES}/${conversation}`);
    if (root === undefined || !folder?.ok || (await root.lstat(folder.value))?.kind !== 'directory') return;
    for (const entry of await root.entries(folder.value)) {
      const file = root.resolve(`${START_FILES}/${conversation}/${entry.name}`);
      if (entry.kind !== 'file' || !START_FILE.test(entry.name) || !file.ok) continue;
      const before = await root.stat(file.value);
      const text = await root.readText(file.value, LONGEST_BYTES);
      const kept = withoutOwnParts(text);
      if (kept === text) continue;
      await root.writeText(file.value, kept, {
        replaceExisting: true,
        beforeReplace: async () => {
          const now = await root.stat(file.value);
          if (now?.size !== before?.size || now?.modified !== before?.modified) throw new Error('it changed meanwhile');
        },
      });
    }
  } catch (error) {
    core.deps.warn?.(
      `Ferret ${ferret}: the files Claude reads at a start could not be tidied (${String(error)}), so its shell may be refused as too long.`,
    );
  }
}
