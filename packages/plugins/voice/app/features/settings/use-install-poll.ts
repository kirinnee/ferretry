/**
 * THE PROGRESS READS OF AN INSTALL THAT RUNS ON THE MACHINE (speech and the reply voice share this one).
 *
 * While the machine says "installing" the page reads its state once a second. One failed read is a dropped packet, not the end of
 * the download: it is tried again, up to {@link MAX_POLL_FAILURES} reads in a row. After that the page stops guessing: it is told
 * `lost`, so it clears the stale progress bar and says it lost touch, with a "Check again" that starts reading from the top.
 * A read that works at any point puts the page back on the machine's own numbers.
 */
import { useCallback, useEffect, useState } from 'react';
import type { VoiceEngineClient } from './voice-engine-api.ts';

const POLL_MS = 1_000;
/** Failed reads in a row that end the retries. */
const MAX_POLL_FAILURES = 3;

export interface InstallPoll {
  /** The machine could not be reached for {@link MAX_POLL_FAILURES} reads in a row: the progress shown is no longer known. */
  readonly lost: boolean;
  /** Reads again from the top (the "Check again" button). */
  readonly recheck: () => void;
}

export function useInstallPoll<View extends { readonly state: string }>(args: {
  readonly client: VoiceEngineClient | null;
  readonly installing: boolean;
  /** Whether this answer still waits for a download (absent: while its state is "installing"). Kept by identity, like `read`. */
  readonly waits?: ((view: View) => boolean) | undefined;
  readonly read: (client: VoiceEngineClient) => Promise<View>;
  readonly apply: (view: View) => void;
}): InstallPoll {
  const { client, installing, read, apply, waits } = args;
  const [lost, setLost] = useState(false);

  useEffect(() => {
    if (!installing || client === null) {
      setLost(false);
      return undefined;
    }
    // Lost: the reads stop until "Check again" clears it (which runs this effect again, from the top).
    if (lost) return undefined;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One read a second until the machine stops saying "installing" (the effect ends then, with the state it set).
    const poll = (failures: number): void => {
      timer = setTimeout(() => {
        void read(client).then(
          view => {
            if (!current) return;
            setLost(false);
            apply(view);
            if (waits?.(view) ?? view.state === 'installing') poll(0);
          },
          () => {
            if (!current) return;
            if (failures + 1 >= MAX_POLL_FAILURES) setLost(true);
            else poll(failures + 1);
          },
        );
      }, POLL_MS);
    };
    poll(0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [installing, client, read, apply, waits, lost]);

  const recheck = useCallback(() => setLost(false), []);
  return { lost, recheck };
}
