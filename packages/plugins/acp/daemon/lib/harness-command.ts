/** Paths relative to the ACP ferret's private root, shared by home preparation and every launch. */
export const ACP_HOME_ENV = {
  HOME: '.',
  XDG_CONFIG_HOME: 'config',
  XDG_DATA_HOME: 'data',
  XDG_STATE_HOME: 'state',
  XDG_CACHE_HOME: 'cache',
  TMPDIR: 'tmp',
};

/** The same private selectors on every start and resume; values are paths, never sign-in values. */
export function registryAcpCommand(home: string, command: readonly string[]): readonly string[] {
  return [
    'env',
    ...Object.entries(ACP_HOME_ENV).map(([name, folder]) => `${name}=${folder === '.' ? home : `${home}/${folder}`}`),
    ...command,
  ];
}
