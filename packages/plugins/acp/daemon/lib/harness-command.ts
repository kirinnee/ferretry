import { ACP_HOME_ENV } from '../../contract/harness-entry.ts';

/** The same private selectors on every start and resume; values are paths, never sign-in values. */
export function registryAcpCommand(home: string, command: readonly string[]): readonly string[] {
  return [
    'env',
    ...Object.entries(ACP_HOME_ENV).map(([name, folder]) => `${name}=${folder === '.' ? home : `${home}/${folder}`}`),
    ...command,
  ];
}
