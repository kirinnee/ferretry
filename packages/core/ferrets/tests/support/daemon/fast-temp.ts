import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';

/**
 * Where the fast temporary folders go: memory-backed `/dev/shm` where the host has it (an `fsync` there costs nothing, on a disk
 * it costs milliseconds and a start does dozens), otherwise the ordinary temporary folder. Where `/dev/shm` is mounted `noexec`
 * (GitHub's runners) it is the ordinary folder too: a fixture may launch a file it wrote, and that exits 126 on a `noexec` mount.
 */
function scratchBase(): string {
  if (process.platform !== 'linux') return tmpdir();
  try {
    const mount = readFileSync('/proc/mounts', 'utf8')
      .split('\n')
      .map(line => line.split(' '))
      .find(([, folder]) => folder === '/dev/shm');
    return mount === undefined || mount[3]?.split(',').includes('noexec') === true ? tmpdir() : '/dev/shm';
  } catch {
    return tmpdir();
  }
}

/** A temporary folder for a fixture that writes real files and reads them back. The caller removes it. */
export async function fastTempParent(prefix: string): Promise<string> {
  return await mkdtemp(`${scratchBase()}/${prefix}`).catch(async () => await mkdtemp(`${tmpdir()}/${prefix}`));
}
