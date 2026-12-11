import { readFile } from 'node:fs/promises';
import type { CommandOutcome } from '../../lib/daemon/ports.ts';
import { findRunningUnit, type RunningUnit } from '../../lib/daemon/running-unit.ts';

/** What the reader is built from; tests point `procDirectory`, `platform` and `run` elsewhere. */
export interface RunningUnitInputs {
  /** The daemon's run record (`<home>/run/daemon.json`). */
  readonly runPath: string;
  readonly run: (argv: readonly string[]) => Promise<CommandOutcome>;
  readonly procDirectory?: string;
  readonly platform?: string;
}

const textOrUndefined = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
};

/** The reader of the running daemon's unit. Never throws; macOS (no cgroups) and every miss answer `undefined`. */
export function createRunningUnitReader(inputs: RunningUnitInputs): () => Promise<RunningUnit | undefined> {
  const proc = inputs.procDirectory ?? '/proc';
  if ((inputs.platform ?? process.platform) !== 'linux') return async () => undefined;
  return async () => {
    try {
      return await findRunningUnit({
        runRecord: () => textOrUndefined(inputs.runPath),
        cgroup: pid => textOrUndefined(`${proc}/${String(pid)}/cgroup`),
        killMode: async unit => (await inputs.run(['systemctl', '--user', 'show', '-p', 'KillMode', unit])).stdout,
      });
    } catch {
      return undefined;
    }
  };
}
