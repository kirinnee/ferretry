/**
 * WHOSE HAND A TERMINAL IS IN, for a start typed there (docs/pack-mode.md). Every terminal Ferretry opens carries its OWN name from its opening,
 * never a ferret's: a shell keeps the surroundings it was started with, so a terminal that is handed over or taken back later would say the wrong
 * one. The daemon looks up whose hand it is in at the moment of the start.
 */

/** The variable a terminal's shell holds its own name in. `fy` sends it with a start and with nothing else. */
export const TERMINAL_NAME_ENV = 'FY_TERMINAL';
/** The query of `POST /v1/ferrets` that names the terminal a start was typed in. */
export const TERMINAL_QUERY = 'terminal';
/** The header that says which ferret a call of the host's own token is made as. */
export const SPEAKS_AS_HEADER = 'x-ferretry-session-id';
/** The code of the answer that started nothing because the terminal is a ferret's: `ferret` names it, `fy` starts again as that ferret. */
export const TERMINAL_OF_FERRET_CODE = 'terminal_of_ferret';

/** A terminal's own name: the ferret it stands under, and its id. */
export const terminalNameOf = (owner: string, id: string): string => `${owner}/${id}`;

export function parseTerminalName(name: string): { readonly owner: string; readonly id: string } | undefined {
  const found = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/u.exec(name.trim());
  return found === null ? undefined : { owner: found[1] as string, id: found[2] as string };
}

/** A ferret's (it opened the terminal, or a person handed it over), or a person's. */
export type TerminalHand = { readonly by: 'person' } | { readonly by: 'ferret'; readonly ferret: string };
