/**
 * The two small programs Git signs with over SSH. The first names the ferret's SIGNING-ONLY socket itself, so an account that came after the
 * start signs too: a socket in the environment is fixed for the ferret's life. The second is for a ferret with no identity: it refuses to sign
 * (`git commit -S` would take the person's key) and still checks the signatures of others.
 */
import type { RunFolder } from '@ferretry/plugin-accounts/contract';

const word = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** Every call is handed through as Git makes it: it also checks signatures (`find-principals`, `verify`) with this program. */
export const signingProgramText = (socket: string): string => `#!/bin/sh
SSH_AUTH_SOCK=${word(socket)} exec ssh-keygen "$@"
`;

export const REFUSE_TO_SIGN_TEXT = `#!/bin/sh
for arg do
  case "$arg" in
    --verify) exec gpg "$@" ;;
    verify | find-principals | match-principals | check-novalidate) exec ssh-keygen "$@" ;;
  esac
done
printf '%s\\n' 'Ferretry: this ferret has no Git account here, so nothing is signed. Commit without -S, or ask the person to link an account to the project.' >&2
exit 1
`;

/** Written beside the socket, under its name: one per project key, the same text every time. */
export function signingPrograms(folder: Pick<RunFolder, 'path' | 'publish'>): (socket: string) => Promise<string> {
  return async socket => {
    const name = `${socket.slice(socket.lastIndexOf('/') + 1).replace(/\.sig$/u, '')}.ssh-sign`;
    await folder.publish(name, signingProgramText(socket), 0o700);
    return `${folder.path}/${name}`;
  };
}
