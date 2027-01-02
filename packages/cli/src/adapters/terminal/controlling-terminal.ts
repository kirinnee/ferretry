import { closeSync, openSync } from 'node:fs';

/**
 * Whether this process has no controlling terminal: the one `/dev/tty` names, whatever its own three streams were sent to. `cat notes | fy send nova > log`
 * typed by hand still has one; a timer, a service and a hook have none. Any other failure to open it says nothing, and is read as a terminal.
 */
export function hasNoTerminal(open: (path: string) => number = path => openSync(path, 'r')): boolean {
  try {
    closeSync(open('/dev/tty'));
    return false;
  } catch (error) {
    return (error as { readonly code?: unknown }).code === 'ENXIO';
  }
}
