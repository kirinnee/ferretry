import type { HostedProgramFactory } from '../../../contract/bus/index.ts';

/** The prefix of an environment name the daemon sets for a hosted program (`FYD_HOSTED_STATE`); the bare `FYD_HOSTED` is the identity. */
export const PROGRAM_ENVIRONMENT_PREFIX = 'FYD_HOSTED_';

/** The program a word starts, or `undefined` when no package declared one for it (the process then holds still). */
export function programFor(
  programs: readonly HostedProgramFactory[],
  word: string | undefined,
): HostedProgramFactory | undefined {
  return word === undefined ? undefined : programs.find(program => program.word === word);
}

/** The values the daemon put in this process's environment for its program, by their name without the prefix. */
export function programEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment))
    if (
      name.startsWith(PROGRAM_ENVIRONMENT_PREFIX) &&
      name.length > PROGRAM_ENVIRONMENT_PREFIX.length &&
      value !== undefined
    )
      found[name.slice(PROGRAM_ENVIRONMENT_PREFIX.length)] = value;
  return found;
}
