/**
 * Ferretry's `ssh` on every ferret's `PATH` (W3-3b): a `sh` file named `ssh` that checks the installed client, asks the daemon what
 * to do with the arguments (`fy ssh-plan -- …`), and then REPLACES ITSELF with exactly that program (`exec`). So a pinned server runs
 * the real ssh with the account's agent, and any other destination runs the real ssh as typed; either way the program in the
 * terminal is the real `ssh`, which is what the proved ssh password prompt looks for (that request is unchanged).
 *
 * The plan arrives as one line of single-quoted words made by the client from the daemon's answer; a refusal is a sentence on stderr
 * and exit 1. The file lives in `agent-homes/ssh/shims` (folder `0700`, file `0755`: the ferret's user runs it, nobody else writes it).
 */
import type { BoundProgram } from '@ferretry/kernel/contract';
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { RunFolder } from '../../../contract/ssh-agents.ts';

const SHIM_FOLDER = 'shims';
const SHIM_NAME = 'ssh';
const PLUGIN = 'accounts';

/** One word for `sh`: plain, or single-quoted. */
const word = (text: string): string => (/^[A-Za-z0-9_./-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

/** The shim's text. Only a bound canonical client and its trusted identity verifier are accepted. */
export const sshShimScript = (client: BoundProgram): string => `#!/bin/sh
if [ -L ${word(client.program)} ] || [ "$(LC_ALL=C ${client.check.argv.map(word).join(' ')} 2>/dev/null)" != ${word(client.check.expected)} ]; then
  printf '%s\\n' 'Ferretry client unavailable' >&2
  exit 1
fi
plan=$(${word(client.program)} ssh-plan -- "$@") || exit 1
eval "set -- $plan"
exec "$@"
`;

/** `<shim folder>/shims`: the folder a pane's `PATH` starts with. */
export const sshShimsFolder = (folder: RunFolder): string => `${folder.path}/${SHIM_FOLDER}`;

/** Writes the shim and answers its folder; `undefined` when the folder is not private. Written again on every launch, so an edit is repaired. */
export async function installSshShim(folder: RunFolder, client: BoundProgram): Promise<string | undefined> {
  if (!(await folder.isPrivate())) return undefined;
  await folder.publish(`${SHIM_FOLDER}/${SHIM_NAME}`, sshShimScript(client), 0o755);
  return sshShimsFolder(folder);
}

/** What a ferret is told about `ssh`. */
export const SSH_INSTRUCTION =
  "`ssh` here is Ferretry's. For a server the owner added to an SSH key account it uses that key for you (the key itself is never visible to you); for any other host it is plain ssh with no key. If it says it asked the owner, run the same command again once they answer.";

/**
 * `launch.parts`: every ferret gets Ferretry's `ssh` first on its `PATH`. When the shim cannot be made (no client, a folder that is
 * not private) nothing is added: the ferret then has plain ssh and no Ferretry identity, which is today's behaviour. It never
 * refuses a launch: a ferret without a key account loses nothing.
 */
export function sshShimLaunchParts(folders: () => Promise<string | undefined>): LaunchPartSource {
  return {
    required: false,
    async parts(): Promise<readonly LaunchPart[]> {
      const shims = await folders();
      if (shims === undefined) return [];
      return [
        { kind: 'pane-env', plugin: PLUGIN, env: {}, pathPrepend: [shims] },
        { kind: 'instruction', id: 'accounts-ssh', text: SSH_INSTRUCTION },
      ];
    },
  };
}
