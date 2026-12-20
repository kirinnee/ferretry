/**
 * WHICH FERRETS HAVE A TAIL, and which transcript file each one writes: the daemon's answer to the Tail host. It reads the
 * ferret registry and asks each ferret's harness for the file it proves (`transcriptStamp`), so Ferrets opens no transcript
 * path of its own. The answer is kept so the supervisor can read it at once; a ferret whose harness has proved no file yet
 * has no tail yet and is looked at again on the next `refresh`.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import type { RosterItem } from './supervisor.ts';

export interface RosterSource {
  /** Every ferret that is not stopped, with the harness it runs. */
  live(): readonly { readonly ferretId: string; readonly harness: string | undefined }[];
  /** The transcript file the ferret's harness proves right now, or `undefined`. Never rejects. */
  transcript(ferretId: string): Promise<string | undefined>;
}

export interface TailRoster {
  list(): readonly RosterItem[];
  onChange(listener: () => void): Cancel;
  /** Looks at every live ferret again (a ferret started, stopped, or its harness wrote a new file). */
  refresh(): Promise<void>;
}

export function createTailRoster(source: RosterSource): TailRoster {
  let items: readonly RosterItem[] = [];
  const listeners = new Set<() => void>();
  let signature = '[]';
  let running: Promise<void> | undefined;
  let again = false;

  const pass = async (): Promise<void> => {
    const next: RosterItem[] = [];
    for (const { ferretId, harness } of source.live()) {
      if (harness === undefined) continue;
      const file = await source.transcript(ferretId).catch(() => undefined);
      if (file !== undefined) next.push({ ferretId, harness, file });
    }
    const moved = JSON.stringify(next);
    if (moved === signature) return;
    signature = moved;
    items = next;
    for (const listener of [...listeners])
      try {
        listener();
      } catch {
        // The other listeners still hear the change.
      }
  };

  return {
    list: () => items,
    onChange: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    // One pass at a time; a refresh asked for during a pass runs once more after it, so no change is missed.
    refresh: async () => {
      if (running !== undefined) {
        again = true;
        return await running;
      }
      do {
        again = false;
        running = pass().finally(() => {
          running = undefined;
        });
        await running;
      } while (again);
    },
  };
}
