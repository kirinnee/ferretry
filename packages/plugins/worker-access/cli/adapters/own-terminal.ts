import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import type { OwnTerminal } from '../lib/terminal-line.ts';

const WORD_BYTES = 64;

/** Reads a word and takes its file away. A link in its place is not followed. */
export async function wordOf(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(WORD_BYTES), 0, WORD_BYTES, 0);
    return buffer.toString('latin1', 0, bytesRead);
  } finally {
    await file.close();
    await unlink(path).catch(() => undefined);
  }
}

export const ownTerminal = (input = process.stdin, output = process.stdout): OwnTerminal => ({
  raw: () => {
    if (input.isTTY) input.setRawMode(true);
  },
  size: () => ({ cols: output.columns ?? 80, rows: output.rows ?? 24 }),
  onSize: listener => void output.on('resize', listener),
  onTyped: listener => void input.on('data', (bytes: Buffer) => listener(bytes)),
  print: bytes => void output.write(bytes),
  close: () => {
    if (input.isTTY) input.setRawMode(false);
    input.pause();
  },
});
