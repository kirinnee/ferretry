import { open } from 'node:fs/promises';

/** The file a run's output goes to, as it came. */
export interface OutFile {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export async function openOutFile(path: string): Promise<OutFile> {
  const file = await open(path, 'w', 0o600);
  return {
    write: async bytes => {
      await file.writeFile(bytes);
    },
    close: async () => await file.close(),
  };
}
