import { readSync } from 'node:fs';
import { readdir } from 'node:fs/promises';

// A throwaway proof for the preflight: one blocking read and one whole-folder walk in kernel host code.
export const probeRead = (fd: number, buffer: Uint8Array): number => readSync(fd, buffer);
export const probeWalk = (dir: string): Promise<string[]> => readdir(dir);
