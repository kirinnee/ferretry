import { statSync } from 'node:fs';

/** Whether `path` is a regular file someone may execute. Its own file: the daemon launcher asks it on every start. */
export function executable(path: string): boolean {
  try {
    const state = statSync(path);
    return state.isFile() && (state.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}
