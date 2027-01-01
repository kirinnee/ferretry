/**
 * WHOSE HAND A TERMINAL IS IN, for a start typed there (docs/pack-mode.md). Every terminal and every job Ferretry opens carries its OWN name from
 * its opening, never a ferret's: a shell keeps the surroundings it was started with, so a terminal that is handed over or taken back later would say
 * the wrong one. The daemon looks up whose hand it is in at the moment of the start. The name begins with the id of the Ferretry it is of (no
 * secret), for `fy` can steer another one from there: to that one it is no name at all.
 */

/** The variable a terminal's shell, or a job, holds its own name in. `fy` sends it with a start and with nothing else. */
export const TERMINAL_NAME_ENV = 'FY_TERMINAL';
/** The query of `POST /v1/ferrets` that names the terminal a start was typed in. */
export const TERMINAL_QUERY = 'terminal';
/** The header that says which ferret a call of the host's own token is made as. */
export const SPEAKS_AS_HEADER = 'x-ferretry-session-id';
/** The code of the answer that started nothing because the terminal is a ferret's: `ferret` names it, `fy` starts again as that ferret. */
export const TERMINAL_OF_FERRET_CODE = 'terminal_of_ferret';

/** What a name says: the Ferretry it is of, the ferret it stands under, its id, and whether it is a job's. */
export interface TerminalName {
  readonly daemon: string;
  readonly owner: string;
  readonly id: string;
  readonly job: boolean;
}

export const terminalNameOf = ({ daemon, owner, id, job }: TerminalName): string =>
  `${daemon}/${owner}/${job ? 'job/' : ''}${id}`;

export function parseTerminalName(name: string): TerminalName | undefined {
  const found = /^([\w-]{1,128})\/([\w-]{1,64})\/(job\/)?([\w-]{1,64})$/u.exec(name.trim());
  if (found === null) return undefined;
  return {
    daemon: found[1] as string,
    owner: found[2] as string,
    id: found[4] as string,
    job: found[3] !== undefined,
  };
}

/** A ferret's (it opened the terminal or started the job, or a person handed the terminal over), or a person's. */
export type TerminalHand = { readonly by: 'person' } | { readonly by: 'ferret'; readonly ferret: string };
