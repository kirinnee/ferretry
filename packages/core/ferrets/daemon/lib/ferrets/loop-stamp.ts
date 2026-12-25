import type { StatePort } from '@ferretry/kernel/contract';
import { FerretLoopRunFiles, type FerretId, type LoopRunMembership } from '../../../contract/index.ts';

export interface LoopStampRead {
  readonly missing?: true;
  readonly run?: LoopRunMembership;
  readonly unreadable?: true;
}
export interface LoopStampStore {
  readonly home: string;
  read(ferret: FerretId): Promise<LoopStampRead>;
  write(ferret: FerretId, run: LoopRunMembership | undefined): Promise<LoopRunMembership | undefined>;
}

/** StatePort owns the whole-file 0600 temp + rename. Every uncertainty is inside, never an empty stamp. */
export function loopStampStore(
  state: Pick<StatePort, 'read' | 'write' | 'version' | 'remove'>,
  home: string,
): LoopStampStore {
  const read = async (ferret: FerretId): Promise<LoopStampRead> => {
    try {
      const answer = await state.read(FerretLoopRunFiles, ferret);
      if (!answer.ok) return { unreadable: true };
      const stamp = answer.value;
      if (stamp === undefined)
        return (await state.version(FerretLoopRunFiles, ferret)) === undefined
          ? { missing: true }
          : { unreadable: true };
      return stamp.state === 'ended'
        ? {}
        : { run: { task: stamp.task, generation: stamp.generation, home: stamp.home } };
    } catch {
      return { unreadable: true };
    }
  };
  return {
    home,
    read,
    write: async (ferret, run) => {
      const kept = run === undefined ? undefined : { ...run, home: run.home ?? home };
      // Only a trusted end may repair damage. Its owner confirmed outside even if the process dies between these two writes.
      if (kept === undefined && (await read(ferret)).unreadable) await state.remove(FerretLoopRunFiles, ferret);
      await state.write(
        FerretLoopRunFiles,
        kept === undefined ? { state: 'ended', home } : { ...kept, state: 'active' },
        ferret,
      );
      return kept;
    },
  };
}
