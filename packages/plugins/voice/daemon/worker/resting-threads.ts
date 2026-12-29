import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * A WAITING THREAD OF THE NATIVE ENGINE RESTS. onnxruntime's helper threads wait for their next piece of work by SPINNING: each
 * keeps a processor busy for a while after every decode (up to 0.4 s on one Intel chip), and Parakeet has three sessions with
 * helpers of their own. While a person speaks that was most of a small computer (measured: `docs/voice/host.md`, "Threads that rest").
 *
 * AND IT GIVES MEMORY BACK. onnxruntime keeps every block it ever needed for the next decode; without that store (`EnableCpuMemArena=0`) hearing
 * holds about a quarter less, and a decode takes 0.02 to 0.03 s longer (measured: the same place).
 *
 * sherpa-onnx takes settings for a session only from a FILE it is named: `provider` is `cpu:<path>`, and a line `SessionConfig.<key>`
 * goes to onnxruntime as it is. The file is written beside the library, fresh at every load and put in place whole, so what is
 * read is always what this build says. One that cannot be written leaves the engine as it comes: louder, and just as right. (It
 * must never be named without being there: sherpa-onnx ends the whole process over a file it cannot open.)
 */
export const RESTING = [
  'SessionConfig.session.intra_op.allow_spinning=0',
  'SessionConfig.session.inter_op.allow_spinning=0',
  'EnableCpuMemArena=0',
  '',
].join('\n');

/** The file's name, beside the library of the engine that reads it. */
export const SETTINGS_FILE = 'engine-settings';

/** What the engine that loads `addon` is given as its `provider`. */
export async function restingCpu(addon: string): Promise<string> {
  const path = join(dirname(addon), SETTINGS_FILE);
  const partial = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(partial, RESTING, { mode: 0o600 });
    await rename(partial, path);
    return `cpu:${path}`;
  } catch {
    await rm(partial, { force: true }).catch(() => undefined);
    return 'cpu';
  }
}
