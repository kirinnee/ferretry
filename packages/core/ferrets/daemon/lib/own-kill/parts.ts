/** `launch.parts`: every ferret gets Ferretry's `pkill` and `killall` first on its `PATH`, and its harness hook learns where they are. */
import {
  AGENT_SCOPE_STEM,
  FLEET_SLICE_STEM,
  OWN_KILL_ENV,
  type LaunchPart,
  type LaunchPartSource,
} from '../../../contract/index.ts';
import { ownKillScript, type OwnKillSeams } from './script.ts';

const PLUGIN = 'ferrets';
/** The two names, one text (the file tells itself apart by the name it is called by). */
export const OWN_KILL_NAMES = ['pkill', 'killall'] as const;

/** What the part needs from its composition: one private folder it may write in, and who this daemon is. */
export interface OwnKillPorts {
  /** The absolute folder, inside the state home, that holds the two files. */
  readonly folder: string;
  /** Writes one file with exactly `mode`, atomically, through the root's checked handle; refuses a link. */
  readonly publish: (name: string, text: string, mode: number) => Promise<void>;
  /** Whether every folder down to {@link folder} is a plain folder only this user can change. */
  readonly isPrivate: () => Promise<boolean>;
  /** This daemon's pid and start time (field 22 of its stat), or `undefined` when they cannot be read. */
  readonly daemon: () => Promise<OwnKillSeams['daemon']>;
  readonly warn: (message: string, fields: Record<string, string>) => void;
}

/**
 * The part for one launch. OPTIONAL: when the folder is not private or a file cannot be written, the launch goes on without
 * the pair and says so in one log line (a ferret without ours has the real `pkill`, as before this part existed).
 * Only the two files are written, only when their text changed; nothing outside our own folder, never a person's file.
 */
export function ownKillLaunchParts(ports: OwnKillPorts): LaunchPartSource {
  let published: string | undefined;
  return {
    async parts(): Promise<readonly LaunchPart[]> {
      try {
        if (!(await ports.isPrivate())) throw new Error('the folder is not private');
        const text = ownKillScript({
          stem: FLEET_SLICE_STEM,
          scopePrefix: AGENT_SCOPE_STEM,
          daemon: await ports.daemon(),
        });
        if (published !== text) {
          for (const name of OWN_KILL_NAMES) await ports.publish(name, text, 0o755);
          published = text;
        }
      } catch (error) {
        published = undefined;
        ports.warn("a ferret starts without Ferretry's pkill and killall", {
          reason: error instanceof Error ? error.message : 'unknown',
        });
        return [];
      }
      return [{ kind: 'pane-env', plugin: PLUGIN, env: { [OWN_KILL_ENV]: ports.folder }, pathPrepend: [ports.folder] }];
    },
  };
}
