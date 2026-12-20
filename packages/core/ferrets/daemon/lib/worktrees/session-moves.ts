import path from 'node:path';
import { isWithinDirectory } from './policy.ts';

/** One project folder that moved: where it was and where it is now. */
export interface FolderMove {
  readonly from: string;
  readonly to: string;
}

/**
 * The session facts as they stand AFTER the folder moves this daemon was told of. A live ferret's recorded folder names the place
 * it started in, so after a project folder moved, a ferret standing in a checkout inside it still names the OLD path while the
 * checkout's record names the new one. Without the same carry the sharing check would not see that ferret, and the checkout
 * would look free to remove. Moves apply in the order they happened; a folder outside every move is returned as it was.
 */
export function sessionsAfterMoves<T extends { readonly cwd: string }>(
  sessions: readonly T[] | undefined,
  moves: readonly FolderMove[],
): readonly T[] | undefined {
  if (sessions === undefined || moves.length === 0) return sessions;
  return sessions.map(session => {
    let cwd = session.cwd;
    for (const move of moves)
      if (isWithinDirectory(move.from, cwd))
        cwd = path.join(move.to, path.relative(path.resolve(move.from), path.resolve(cwd)));
    return cwd === session.cwd ? session : { ...session, cwd };
  });
}
