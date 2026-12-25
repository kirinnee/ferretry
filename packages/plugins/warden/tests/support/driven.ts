import type { DrivenAssist, DrivenKeys as DrivenKeysType, ScreenState } from '../../daemon/lib/index.ts';
import { DrivenKeys } from '../../daemon/lib/index.ts';

/** A fake screen proof and memory for a ferret the owner drives, the way the Warden's feature wires them. */
export interface ScreenRig {
  readonly assist: DrivenAssist;
  readonly records: string[];
  screen: ScreenState | 'throws';
  reads: number;
}

export const screenRig = (screen: ScreenState | 'throws' = 'idle'): ScreenRig => {
  const store: Record<string, readonly string[]> = {};
  const rig: ScreenRig = {
    records: [],
    screen,
    reads: 0,
    assist: {
      screen: async () => {
        rig.reads++;
        if (rig.screen === 'throws') throw new Error('pane gone');
        return rig.screen;
      },
      memory: {
        read: async () => ({ ...store }),
        write: async members => {
          for (const key of Object.keys(store)) delete store[key];
          Object.assign(store, members);
        },
      },
      note: () => undefined,
      record: type => void rig.records.push(type),
    },
  };
  return rig;
};

/** The gate over a rig, for a ferret whose mode is the owner's. */
export const keysOf = (rig: ScreenRig): DrivenKeysType =>
  new DrivenKeys(
    () => rig.assist,
    async () => 'interactive' as const,
  );
