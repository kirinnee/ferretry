/**
 * THE NAME OF A TERMINAL, in the shell of every terminal, job and command Ferretry opens for somebody. It is no credential and says nobody's name for
 * good: it says where a call was typed, and the daemon looks up whose hand that is in (docs/pack-mode.md).
 */

/** The variable a terminal's shell, or a job, holds its own name in. */
export const TERMINAL_NAME_ENV = 'FY_TERMINAL';
/** The query that says in which terminal a call was typed. */
export const TERMINAL_QUERY = 'terminal';

/** What a name says: the Ferretry it is of, the ferret it stands under, its id, and whether it is a job's. Of a command it says `command` for an id. */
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

/**
 * The ferret a command typed here is about when it names none: the one this shell runs inside (`FY_SESSION_ID`), else the one its terminal stands
 * under. Only WHOM it is about: who types is the daemon's to say.
 */
export function ferretHere(env: Readonly<Record<string, string | undefined>> | undefined): string | undefined {
  const own = env?.FY_SESSION_ID?.trim() ?? '';
  return own === '' ? parseTerminalName(env?.[TERMINAL_NAME_ENV] ?? '')?.owner : own;
}
