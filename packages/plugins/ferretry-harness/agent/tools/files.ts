// Small file helpers shared by write, edit and apply_patch. Ferretry-owned.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { decodeFile } from './text';

/** One queue per real path, so two edits of one file never interleave their read-modify-write. */
const tails = new Map<string, Promise<unknown>>();

export async function withFileLock<T>(real: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(real) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.catch(() => undefined);
  tails.set(real, tail);
  try {
    return await run;
  } finally {
    if (tails.get(real) === tail) tails.delete(real);
  }
}

export async function writeWithDirs(real: string, text: string): Promise<void> {
  await mkdir(dirname(real), { recursive: true });
  await writeFile(real, text);
}

export async function existsFile(real: string): Promise<boolean> {
  return (await stat(real).catch(() => undefined)) !== undefined;
}

export async function readText(real: string): Promise<{ readonly bom: boolean; readonly text: string }> {
  return decodeFile(await readFile(real));
}
