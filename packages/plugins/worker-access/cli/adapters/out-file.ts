import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { OutFile } from '../lib/verbs.ts';

export async function openOutFile(path: string): Promise<OutFile> {
  // Opened and not yet emptied: when nothing runs, what stood in it stays.
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT, 0o600);
  return {
    begin: async () => {
      if ((await file.stat()).isFile()) await file.truncate(0);
    },
    write: async bytes => {
      await file.writeFile(bytes);
    },
    close: async () => await file.close(),
  };
}
