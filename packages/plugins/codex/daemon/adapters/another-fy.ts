/**
 * Whether ANOTHER program called `fy` lies in one of the usual places, besides the one a ferret's pane finds first.
 *
 * Only file looks (`which`, `test`, `realpath`, through {@link HostPrograms}), never a shell and never the person's profile:
 * the answer decides whether a launch pins the pane's `PATH` (`lib/pane-path.ts`), and a launch where no second `fy` lies
 * stays byte for byte as it was, because pinning costs a person whose `.zshrc` adds a version manager's folder those programs.
 * A second `fy` somewhere else is not found: that is today's state, no worse. Every doubt (no `HOME`, no own `fy`, a look that
 * failed) answers `false`.
 */
import type { Log } from '@ferretry/kernel/contract';
import type { HostPrograms } from './host-programs.ts';

/** The usual places, `~` standing for the person's home. Nothing outside them is looked at. */
const USUAL_FY_PLACES: readonly string[] = [
  '~/.nix-profile/bin',
  '/run/current-system/sw/bin',
  '/nix/var/nix/profiles/default/bin',
  '~/.local/bin',
  '~/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/home/linuxbrew/.linuxbrew/bin',
];

export class AnotherFy {
  readonly #host: Pick<HostPrograms, 'resolve' | 'runnable' | 'realpath' | 'environment'>;
  readonly #log: Pick<Log, 'info'>;

  constructor(host: Pick<HostPrograms, 'resolve' | 'runnable' | 'realpath' | 'environment'>, log: Pick<Log, 'info'>) {
    this.#host = host;
    this.#log = log;
  }

  /** The first usual place holding an `fy` that is not the pane's own, or `undefined`. Asked at every launch; never throws. */
  async where(): Promise<string | undefined> {
    try {
      const own = await this.#host.resolve('fy');
      if (own === undefined) return undefined;
      const home = await this.#host.environment('HOME');
      const ownReal = await this.#host.realpath(own);
      for (const place of USUAL_FY_PLACES) {
        const folder = place.startsWith('~/') ? (home === undefined ? undefined : `${home}${place.slice(1)}`) : place;
        if (folder === undefined) continue;
        const candidate = `${folder}/fy`;
        if (!(await this.#host.runnable(candidate))) continue;
        if ((await this.#host.realpath(candidate)) !== ownReal) {
          this.#log.info('Codex pins the ferret PATH: another fy lies in a usual place', { place });
          return place;
        }
      }
    } catch {
      /* a look that failed is "no": the launch stays as it was */
    }
    return undefined;
  }

  async found(): Promise<boolean> {
    return (await this.where()) !== undefined;
  }
}
