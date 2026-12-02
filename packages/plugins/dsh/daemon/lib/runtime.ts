import lock from '../runtime/package-lock.json' with { type: 'json' };
import manifest from '../runtime/package.json' with { type: 'json' };

/** The only registry the install may use. Forced on the command line AND in the environment, so no configuration of the host can change it. */
export const DSH_REGISTRY = 'https://registry.npmjs.org/';

/**
 * The dsh runtime as DATA: the `package.json` that names the one release and the `package-lock.json` that pins it and every
 * dependency it loads, each with its `integrity` (sha512) and a `resolved` address on the registry. They are committed beside this
 * plugin (`daemon/runtime/`), compiled into the daemon, and written into a fresh folder at install time: `npm ci` then refuses any tarball
 * whose bytes do not match the lockfile, before a line of it is run.
 */
export interface DshRuntime {
  readonly packageJson: string;
  readonly lock: string;
  readonly registry: string;
}

const text = (document: unknown): string => `${JSON.stringify(document, null, 2)}\n`;

export const PRODUCTION_RUNTIME: DshRuntime = {
  packageJson: text(manifest),
  lock: text(lock),
  registry: DSH_REGISTRY,
};
