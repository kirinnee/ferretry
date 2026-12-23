/**
 * Whether ANOTHER program called `fy` lies in one of the usual places, besides the one a ferret's pane finds first.
 *
 * Only file looks (`which`, `test`, `realpath`, through {@link HostPrograms}), never a shell and never the person's profile:
 * the answer decides whether a launch pins the pane's `PATH` (`lib/pane-path.ts`), and a launch where no second `fy` lies
 * stays byte for byte as it was, because pinning costs a person whose `.zshrc` adds a version manager's folder those programs.
 * A second `fy` somewhere else is not found: that is today's state, no worse. Every doubt (no `HOME`, no own `fy`, a look that
 * failed) answers `undefined`.
 */
import type { Clock } from '@ferretry/kernel/contract';
import { seconds, type Duration } from '@ferretry/std';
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

/** One limit for the whole look, however many places there are. */
const LOOK_LIMIT = seconds(2);

export class AnotherFy {
  readonly #host: Pick<HostPrograms, 'resolve' | 'runnable' | 'realpath' | 'environment'>;
  readonly #client: string;
  readonly #clock: Pick<Clock, 'after'>;
  readonly #limit: Duration;

  /** `client` is the product's client program as the daemon knows it (`kernel.identity.binaries.client`). */
  constructor(
    host: Pick<HostPrograms, 'resolve' | 'runnable' | 'realpath' | 'environment'>,
    client: string,
    clock: Pick<Clock, 'after'>,
    limit: Duration = LOOK_LIMIT,
  ) {
    this.#host = host;
    this.#client = client;
    this.#clock = clock;
    this.#limit = limit;
  }

  /** The usual places, all at once; the first (in the list's order) holding a client that is not the pane's own. */
  async #look(): Promise<string | undefined> {
    const own = await this.#host.resolve(this.#client);
    if (own === undefined) return undefined;
    const [home, ownReal] = await Promise.all([this.#host.environment('HOME'), this.#host.realpath(own)]);
    const verdicts = await Promise.all(
      USUAL_FY_PLACES.map(async place => {
        const folder = place.startsWith('~/') ? (home === undefined ? undefined : `${home}${place.slice(1)}`) : place;
        if (folder === undefined) return false;
        const candidate = `${folder}/${this.#client}`;
        return (await this.#host.runnable(candidate)) && (await this.#host.realpath(candidate)) !== ownReal;
      }),
    );
    return USUAL_FY_PLACES.find((_, index) => verdicts[index] === true);
  }

  /** The first usual place holding a client that is not the pane's own, or `undefined`. Asked at every launch; never throws, never waits past one limit; the caller says what it did with the answer. */
  async where(): Promise<string | undefined> {
    let cancel: (() => void) | undefined;
    try {
      const limit = new Promise<undefined>(resolve => {
        cancel = this.#clock.after(this.#limit, () => resolve(undefined));
      });
      return await Promise.race([this.#look().catch(() => undefined), limit]);
    } catch {
      return undefined;
    } finally {
      cancel?.();
    }
  }
}
