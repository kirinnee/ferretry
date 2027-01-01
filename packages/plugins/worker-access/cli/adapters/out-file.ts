import { open } from 'node:fs/promises';
import type { OutFile } from '../lib/verbs.ts';

export async function openOutFile(path: string): Promise<OutFile> {
  const file = await open(path, 'w', 0o600);
  return {
    write: async bytes => {
      await file.writeFile(bytes);
    },
    close: async () => await file.close(),
  };
}
