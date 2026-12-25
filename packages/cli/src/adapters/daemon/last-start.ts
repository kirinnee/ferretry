/** What the last start said about the copy of the data, read from the home with no daemon needed (`fy daemon status`). */
import { lstat, readFile } from 'node:fs/promises';
import { LAST_START_PATH, LastStartSchema } from '@ferretry/kernel/contract/copies';

const LIMIT = 64 * 1024;

/** One sentence, or `undefined` when there is none or it cannot be read. */
export async function readLastStart(home: string): Promise<string | undefined> {
  try {
    const path = `${home}/${LAST_START_PATH}`;
    const info = await lstat(path);
    if (!info.isFile() || info.size > LIMIT) return undefined;
    const parsed = LastStartSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
    if (!parsed.success) return undefined;
    return parsed.data.kind === 'refused'
      ? `the last start was refused: ${parsed.data.sentence}`
      : `the last start went on without a copy of your data: ${parsed.data.sentence}`;
  } catch {
    return undefined;
  }
}
