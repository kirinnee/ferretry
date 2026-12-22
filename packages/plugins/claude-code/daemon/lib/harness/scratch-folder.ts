/**
 * The scratch folder Claude Code's own transcript names: the `environment` attachment's `snapshot.scratchpadDirectory`
 * (`/tmp/claude-<uid>/s/<12 digits>/scratchpad`). The transcript is a file an agent can write, so this only REPORTS the text
 * of the newest such line; Core accepts it only in the exact shape, for one claimant, and records what is on the disk.
 * A line carrying `forkedFrom` was copied from a parent conversation and names the PARENT's folder: never taken.
 */
/**
 * Whether a record states the environment with its scratch folder. A copy of such a record into another conversation (a fork,
 * an account move) is the SOURCE's statement, so the copy is marked `forkedFrom`, as Claude marks its own forks.
 */
export const namesScratch = (record: Record<string, unknown>): boolean =>
  typeof (record.attachment as { snapshot?: { scratchpadDirectory?: unknown } } | undefined)?.snapshot
    ?.scratchpadDirectory === 'string';

export function scratchFolderOf(text: string): string | undefined {
  let found: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes('"scratchpadDirectory"')) continue;
    try {
      const record = JSON.parse(line) as {
        readonly type?: unknown;
        readonly forkedFrom?: unknown;
        readonly attachment?: {
          readonly type?: unknown;
          readonly snapshot?: { readonly scratchpadDirectory?: unknown };
        };
      };
      const folder = record.attachment?.snapshot?.scratchpadDirectory;
      if (
        record.type === 'attachment' &&
        record.attachment?.type === 'environment' &&
        record.forkedFrom === undefined &&
        typeof folder === 'string'
      )
        found = folder;
    } catch {
      // A line cut by the window, or not JSON: it names nothing.
    }
  }
  return found;
}
