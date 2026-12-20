/** The program Bun is asked to run, as `kernel.spawn` names it in `permissions.spawn`. */
export const BUN = 'bun';
/** No installing anything from the network on a plugin's behalf, ever. */
export const BUN_NO_INSTALL = '--no-install';
/** Use the OS null device, not an editable config file. No implicit bunfig, tsconfig, preload or dotenv is consulted. */
export const BUN_CHILD_FLAGS = [
  BUN_NO_INSTALL,
  '--config=/dev/null',
  '--tsconfig-override=/dev/null',
  '--no-env-file',
  '--no-macros',
  '--eval',
] as const;
