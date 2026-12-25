/** `launch.parts`: every ferret gets Ferretry's own process-ending pair first on its `PATH`, and its harness hook learns where it is. */
import {
  AGENT_SCOPE_STEM,
  FLEET_SLICE_STEM,
  OWN_KILL_ENV,
  OWN_KILL_LOOK_ENV,
  type LaunchPart,
  type LaunchPartSource,
} from '../../../contract/index.ts';
import { killLookScript } from './look.ts';
import { ownKillScript, type OwnKillSeams } from './script.ts';

const PLUGIN = 'ferrets';
/** The two names, one text (the file tells itself apart by the name it is called by). */
export const OWN_KILL_NAMES = ['pkill', 'killall'] as const;
/** The one file a ferret's plain `kill` asks (its own folder, never the `PATH` one). */
export const KILL_LOOK_NAME = 'kill-look';

/** A second private folder of our own, beside the `PATH` one: it holds only {@link KILL_LOOK_NAME}. */
export interface KillLookPorts {
  /** The absolute folder, inside the state home. */
  readonly folder: string;
  readonly publish: (name: string, text: string, mode: number) => Promise<void>;
  readonly isPrivate: () => Promise<boolean>;
  /** Whether the file is there as a plain file. */
  readonly present: () => Promise<boolean>;
}

/** What the part needs from its composition: one private folder it may write in, and who this daemon is. */
export interface OwnKillPorts {
  /** The absolute folder, inside the state home, that holds the two files. */
  readonly folder: string;
  /** Writes one file with exactly `mode`, atomically, through the root's checked handle; refuses a link. */
  readonly publish: (name: string, text: string, mode: number) => Promise<void>;
  /** Whether every folder down to {@link folder} is a plain folder only this user can change. */
  readonly isPrivate: () => Promise<boolean>;
  /** Whether both files are there as plain files (a deleted one is written again at the next launch). */
  readonly present: () => Promise<boolean>;
  /**
   * The daemon's own search path, or `undefined`/empty when it cannot be read. A part that puts a folder first on `PATH` makes the
   * ferret's start SET a `PATH`; with no daemon path to put behind it the ferret would get the bare system one and may not find
   * `claude`, `node` or `fy`, so the part is left out then. Never throws.
   */
  readonly daemonPath: () => string | undefined;
  /** This daemon's pid and start time (field 22 of its stat), or `undefined` when they cannot be read. */
  readonly daemon: () => Promise<OwnKillSeams['daemon']>;
  readonly warn: (message: string, fields: Record<string, string>) => void;
  /** Where the look for a ferret's plain `kill` goes. Without it no `kill` is changed and the pair above is as it was. */
  readonly look?: KillLookPorts;
}

/** The part, and the boot write that gives the files this daemon's own number before any launch (a restarted daemon is a new number). */
export interface OwnKillSource extends LaunchPartSource {
  readonly refresh: () => Promise<void>;
  /** The folder after both files are there, or `undefined` (logged once per try) when they cannot be written. Never throws. */
  readonly folder: () => Promise<string | undefined>;
}

/**
 * The part for one launch. OPTIONAL: when the folder is not private, a file cannot be written or the daemon's own PATH cannot be
 * read, the launch goes on without the pair (no `pathPrepend`, exactly the start there was before this part) and says so in one log line (a ferret without ours has the real `pkill`, as before this part existed).
 * Only the two files are written, when their text changed or one is gone; nothing outside our own folder, never a person's file.
 */
export function ownKillLaunchParts(ports: OwnKillPorts): OwnKillSource {
  let published: string | undefined;
  let publishedLook: string | undefined;
  /** Writes the look when its text changed or the file is gone; throws when it cannot. */
  const writeLook = async (): Promise<void> => {
    const look = ports.look;
    if (look === undefined) throw new Error('no folder for the look');
    if (!(await look.isPrivate())) throw new Error('the folder is not private');
    const text = killLookScript({ stem: FLEET_SLICE_STEM, daemon: await ports.daemon() });
    if (publishedLook === text && (await look.present())) return;
    await look.publish(KILL_LOOK_NAME, text, 0o755);
    publishedLook = text;
  };
  /** Whether the look is there: said once per try when it is not (the pair and the launch go on without a `kill`). */
  const lookReady = async (message: string): Promise<boolean> => {
    if (ports.look === undefined) return false;
    try {
      await writeLook();
      return true;
    } catch (error) {
      publishedLook = undefined;
      ports.warn(message, { reason: error instanceof Error ? error.message : 'unknown' });
      return false;
    }
  };
  /** Writes the pair when its text changed or a file is gone; throws when it cannot. */
  const write = async (): Promise<void> => {
    if (!(await ports.isPrivate())) throw new Error('the folder is not private');
    const text = ownKillScript({
      stem: FLEET_SLICE_STEM,
      scopePrefix: AGENT_SCOPE_STEM,
      daemon: await ports.daemon(),
    });
    if (published === text && (await ports.present())) return;
    for (const name of OWN_KILL_NAMES) await ports.publish(name, text, 0o755);
    published = text;
  };
  const guarded = async (message: string): Promise<boolean> => {
    try {
      await write();
      return true;
    } catch (error) {
      published = undefined;
      ports.warn(message, { reason: error instanceof Error ? error.message : 'unknown' });
      return false;
    }
  };
  return {
    refresh: async () => {
      await guarded("Ferretry's pkill and killall could not be written at boot");
      await lookReady("Ferretry's kill look could not be written at boot");
    },
    folder: async () =>
      (await guarded("a terminal opens without Ferretry's pkill and killall")) ? ports.folder : undefined,
    async parts(): Promise<readonly LaunchPart[]> {
      const own = ports.daemonPath();
      if (own === undefined || own.trim() === '') {
        ports.warn("a ferret starts without Ferretry's pkill and killall: the daemon's own PATH cannot be read", {});
        return [];
      }
      if (!(await guarded("a ferret starts without Ferretry's pkill and killall"))) return [];
      // A look that cannot be written leaves its variable out: the hook then writes no `kill` and the plain one is untouched.
      const look = (await lookReady("a ferret starts without Ferretry's kill look")) ? ports.look : undefined;
      return [
        {
          kind: 'pane-env',
          plugin: PLUGIN,
          env: { [OWN_KILL_ENV]: ports.folder, ...(look === undefined ? {} : { [OWN_KILL_LOOK_ENV]: look.folder }) },
          pathPrepend: [ports.folder],
        },
      ];
    },
  };
}
