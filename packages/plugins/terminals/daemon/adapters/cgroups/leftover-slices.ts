import { join } from 'node:path';
import { readdir, readFile, stat } from '../host/fs.ts';
import {
  type CgroupHostFacts,
  FLEET_SLICE,
  type LeftoverSlicesPort,
  sessionOfSlice,
  sliceCgroupPath,
  type SliceLook,
  userManagerPath,
} from '../../lib/cgroups/index.ts';

/**
 * The ferret slices a host still holds, from the one folder `systemctl --user set-property --runtime` writes into
 * (`<runtime dir>/systemd/user.control/<slice>.d`), and what one of them holds, from its cgroup files. Reads only: the
 * removal itself is `systemctl`'s (see `SliceReaper`).
 */
export class HostLeftoverSlices implements LeftoverSlicesPort {
  private readonly fleet: string | undefined;

  constructor(
    host: CgroupHostFacts,
    private readonly runtimeDirectory: string,
    cgroupRoot = '/sys/fs/cgroup',
    slice: string = FLEET_SLICE,
  ) {
    const manager = host.ownCgroup === undefined ? undefined : userManagerPath(host.ownCgroup);
    this.fleet = manager === undefined ? undefined : join(cgroupRoot, manager, ...sliceCgroupPath(slice));
  }

  async names(): Promise<readonly string[]> {
    const entries = await readdir(join(this.runtimeDirectory, 'systemd', 'user.control')).catch(() => [] as string[]);
    return entries
      .filter(entry => entry.endsWith('.slice.d'))
      .map(entry => entry.slice(0, -2))
      .filter(name => sessionOfSlice(name) !== undefined);
  }

  async look(slice: string): Promise<SliceLook> {
    if (this.fleet === undefined) return 'unknown';
    const directory = join(this.fleet, slice);
    const children = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => error);
    if (!Array.isArray(children)) {
      // "No group" is only believed when the fleet's own folder is there to have held it.
      const fleetThere = await stat(this.fleet).then(
        () => true,
        () => false,
      );
      return fleetThere && (children as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unknown';
    }
    if (children.some((child: { isDirectory(): boolean }) => child.isDirectory())) return 'busy';
    const events = await readFile(join(directory, 'cgroup.events'), 'utf8').catch(() => undefined);
    const populated = events?.split('\n').find(line => line.startsWith('populated '));
    return populated === 'populated 0' ? 'empty' : populated === undefined ? 'unknown' : 'busy';
  }
}
