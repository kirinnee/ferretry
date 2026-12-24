/**
 * A PROJECT OUTSIDE THE HOME FOLDER, SAID TRUTHFULLY. The daemon does not look into a folder outside the owner's home
 * unless the device holds `filesystem.configure` (a paired device after its passkey unlock), and it answers a scan of such a
 * project with its saved repos and `truncatedBy: 'refused'` — which is also what a folder it could not read inside the home
 * says. So the page works out for itself which one it is (the project's folder against the home folder the daemon lists) and
 * offers the ONE existing unlock press ("Confirm it's you to see this") only for the outside case.
 *
 * Whether this device may EVER look there is read first, quietly (nothing is asked, no passkey prompt): a device refused
 * for good (a `--limited` one) is told so at once and is offered nothing it cannot use. Nothing here grants anything. The press asks for the passkey through the same step-up every outside-home read already uses
 * (a listing of the project's own folder, sent as a press); what the daemon then allows is the daemon's own decision.
 */
import { isStepUpRefusal } from '@ferretry/app/ui';
import type { ProjectsClient } from '../../lib/client.ts';
import { listFolder } from '../folder-explorer/folders-api.ts';

/** What the card says for a project outside the home folder that this device has not unlocked. */
export const OUTSIDE_HOME_NOTE =
  'This project is outside your home folder. Unlock this device with your passkey, then scan again.';

/** What it says after the daemon refused the unlock press itself: this device is never allowed there. */
export const MAY_NOT_LOOK_NOTE = 'This device may not look there.';

/** What it says when the press could not be carried out (the read failed for another reason). */
export const UNLOCK_FAILED_NOTE = 'Could not ask for the unlock just now. Try again.';

/** How a press ended: the daemon let the folder through, it refused for good, or the person has not confirmed yet. */
export type UnlockResult = 'allowed' | 'not-allowed' | 'waiting';

export interface OutsideAsk {
  /** Whether the project's folder is outside the daemon's home folder; rejects when that cannot be told. */
  readonly outside: () => Promise<boolean>;
  /** A quiet look (no prompt) at whether the daemon lets this device into the folder now. */
  readonly probe: () => Promise<UnlockResult>;
  /** The person's press: ask for the passkey step-up, then see whether the daemon lets the folder through. */
  readonly unlock: () => Promise<UnlockResult>;
}

/** `path` is `folder` or inside it (whole segments only: `/home/kate` does not hold `/home/katelyn`). */
export const isInsideFolder = (path: string, folder: string): boolean => {
  const base = folder.length > 1 && folder.endsWith('/') ? folder.slice(0, -1) : folder;
  return path === base || path.startsWith(base === '/' ? '/' : `${base}/`);
};

/** A refusal that is not for want of the step-up: the grant itself is off (a `--limited` device, say). */
const refusedForGood = (cause: unknown): boolean =>
  typeof cause === 'object' && cause !== null && 'status' in cause && cause.status === 403 && !isStepUpRefusal(cause);

export const outsideAskFor = (client: ProjectsClient, projectPath: string): OutsideAsk => {
  /** One listing of the project's own folder, as a press (`quiet: false`: the step-up may be asked for) or quietly. */
  const look = async (quiet: boolean): Promise<UnlockResult> => {
    try {
      await client.call('GET /v1/projects/folders', { query: { path: projectPath }, quiet });
      return 'allowed';
    } catch (cause) {
      if (isStepUpRefusal(cause)) return 'waiting';
      if (refusedForGood(cause)) return 'not-allowed';
      throw cause;
    }
  };
  return {
    outside: async () => !isInsideFolder(projectPath, (await listFolder(client, '~', false)).path),
    probe: () => look(true),
    unlock: () => look(false),
  };
};
