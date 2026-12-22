import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';

/**
 * A temporary folder for a fixture that writes real files and reads them back: on memory-backed `/dev/shm` where the
 * host has it (an `fsync` there costs nothing, on a disk it costs milliseconds and a start does dozens), otherwise the
 * ordinary temporary folder. The caller removes it.
 */
export async function fastTempParent(prefix: string): Promise<string> {
  return await mkdtemp(`${process.platform === 'linux' ? '/dev/shm' : tmpdir()}/${prefix}`).catch(
    async () => await mkdtemp(`${tmpdir()}/${prefix}`),
  );
}
