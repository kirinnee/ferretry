/**
 * Once at the daemon's start: the old `shell_snapshots` folder of every STOPPED ferret goes (`SNAPSHOT_FOLDER`).
 *
 * WHY. Codex writes a copy of its shell environment into each ferret's Codex home at every start. Before a login's own key was
 * kept out of it, that copy held the secret as a plain file. A ferret that is stopped never launches again until somebody starts it,
 * so the launch's own clean-up (`clearSnapshots`) would not reach its old files; this does, once.
 *
 * NEVER A RUNNING ONE. A running ferret's Codex reads its snapshot before every login command, so its folder is left alone (it goes at
 * that ferret's next launch). A ferret nobody can name (a folder that is no ferret's, such as the model catalog's) is left alone too.
 * Codex makes a new snapshot at the next start, so nothing is lost. Pure: the ports do the looking and the removing.
 */
export interface SnapshotSweepPorts {
  /** The names of the folders in this plugin's `agent-homes`. */
  readonly homes: () => Promise<readonly string[]>;
  /** Whether the ferret of that name is KNOWN and stopped. A name that is no ferret, a failed look or a running ferret is `false`. */
  readonly stopped: (ferret: string) => Promise<boolean>;
  /** Whether that ferret has a `shell_snapshots` to remove (a look; nothing is changed). */
  readonly has: (ferret: string) => Promise<boolean>;
  /** Removes that ferret's `shell_snapshots`; `true` when there was one and it is gone. A failure is `false` (said by the port, never a value). */
  readonly clear: (ferret: string) => Promise<boolean>;
}

/** What one sweep did, for the one log line it makes. */
export interface SnapshotSweepResult {
  readonly looked: number;
  readonly cleared: number;
}

export async function sweepStoppedSnapshots(ports: SnapshotSweepPorts): Promise<SnapshotSweepResult> {
  let looked = 0;
  let cleared = 0;
  for (const ferret of await ports.homes()) {
    looked += 1;
    if (!(await ports.stopped(ferret))) continue;
    if (!(await ports.has(ferret))) continue;
    // ASKED AGAIN right before the removal: a start can land between the first look and here (there is no launch lock within reach of
    // this plugin), and a ferret that is no longer stopped keeps its folder; its own launch clears it. Codex of a start that lands after
    // this second look runs on without its snapshot, and its commands still work; Codex writes a new one at its next start (measured, docs/secrets.md).
    if (!(await ports.stopped(ferret))) continue;
    if (await ports.clear(ferret)) cleared += 1;
  }
  return { looked, cleared };
}
