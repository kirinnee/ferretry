import { stat } from '../host/fs.ts';

/** When one file was last changed, in epoch milliseconds, or `undefined` when it cannot be looked at. It reads none of the file's content. */
export async function fileTimeMs(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return undefined;
  }
}
