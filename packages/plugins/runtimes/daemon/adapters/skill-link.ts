/**
 * Follow only skill-shaped directories in the home or Nix store. Every mounted descendant is judged again before
 * traversal, hashing or copying; collections are browse-only and each child needs its own regular SKILL.md.
 * The kernel fences FY_HOME/private identities, hard links and escapes from each scoped root. It has no hop view or
 * atomic canonical-directory binding for harness-home: see docs/catalogs.md BG-033 for those declared limitations.
 */
import { isAbsolute, join, relative, sep } from 'node:path';
import type { RootHandle, RootsPort } from '@ferretry/kernel/contract';
import { isSignInName } from '../lib/account/credentials.ts';
import type { HostMounts } from './root-host-files.ts';

const NIX_STORE = '/nix/store';
const STORE_ITEM = /^[0-9a-df-np-sv-z]{32}-[^/]+$/u;
/** Private names are refused at any depth, including copies of a credential directory inside a skill. */
const PRIVATE_BELOW_HOME: readonly string[] = [
  '.ssh',
  '.gnupg',
  '.pki',
  '.password-store',
  '.secrets',
  '.netrc',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.terraform.d',
  '.oci',
  '.cargo',
  '.mozilla',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.config/gcloud',
  '.config/gh',
  '.config/doctl',
  '.config/op',
  '.config/google-chrome',
  '.local/share/keyrings',
  '.local/share/gnome-keyring',
  'library/keychains',
];

export type SkillLink = { readonly ok: true; readonly real: string } | { readonly ok: false; readonly reason: string };
const refuse = (reason: string): SkillLink => ({ ok: false, reason });
const inside = (base: string, path: string): string | undefined => {
  const found = relative(base, path);
  return found === '..' || found.startsWith(`..${sep}`) || isAbsolute(found) ? undefined : found;
};
const touches = (a: string, b: string): boolean => inside(a, b) !== undefined || inside(b, a) !== undefined;
interface SkillExclusions {
  readonly harness: readonly string[];
  readonly private: readonly { readonly path: string; readonly label: string }[];
}

export interface SkillLinksOptions {
  readonly userHome: string;
  readonly harnessHomes: readonly string[];
  /** Tests only; production is always /nix/store. */
  readonly storeRoot?: string;
}

/** Context known by the scanner: a collection is listed only, and configured homes must also be excluded. */
export interface SkillFollowOptions {
  readonly collection?: boolean;
  readonly harnessHomes?: readonly string[];
}

export class SkillLinks {
  readonly #approved = new Map<string, boolean>();
  readonly #held = new Map<string, RootHandle>();
  readonly #harnessHomes = new Set<string>();
  readonly #store: string;

  constructor(
    private readonly roots: Pick<RootsPort, 'root'>,
    private readonly options: SkillLinksOptions,
  ) {
    this.#store = options.storeRoot ?? NIX_STORE;
    for (const home of options.harnessHomes) this.#harnessHomes.add(home);
  }

  /** Metadata only until the shape and final-target policy both pass. Never reads the marker's contents. */
  async follow(path: string, context: SkillFollowOptions = {}): Promise<SkillLink> {
    const wide = this.roots.root('harness-home', { subfolder: '/' });
    const link = wide.resolve(path);
    if (!link.ok) return refuse('it could not be resolved');
    let real: string;
    try {
      for (const home of context.harnessHomes ?? []) this.#harnessHomes.add(home);
      real = await wide.realPath(link.value);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'ENOENT') return refuse('it leads to nothing (the folder it names is not there)');
      if (code === 'ELOOP') return refuse('it loops back on itself');
      if ((error as { refusal?: string }).refusal === 'fenced') {
        return refuse("it leads into Ferretry's own folder, a place the kernel keeps private, or round in a circle");
      }
      return refuse('it could not be resolved');
    }
    try {
      const location = this.#location(real);
      if (location !== undefined) return refuse(location);
      // Shape comes before the private-path list. A collection is a narrow metadata-only exception, never a copy source.
      await this.#shape(real, context.collection === true);
      await this.#check(real, '', context.collection === true);
    } catch (error) {
      return refuse(error instanceof Error ? error.message : 'the folder it leads to could not be opened');
    }
    this.#approved.set(real, context.collection === true);
    return { ok: true, real };
  }

  mounts(): HostMounts {
    return absolute => {
      // A child's skill scope wins over its browse-only collection.
      for (const [real, collection] of [...this.#approved].sort((a, b) => b[0].length - a[0].length)) {
        const below = inside(real, absolute);
        if (below === undefined || (collection && below.includes(sep))) continue;
        return {
          kind: 'root',
          root: this.#reach(real),
          inside: below,
          check: path => this.#check(real, path, collection),
          ...(collection ? { browseOnly: true as const } : {}),
        };
      }
      return undefined;
    };
  }

  #location(real: string): string | undefined {
    const home = inside(this.options.userHome, real);
    const store = inside(this.#store, real);
    if (store !== undefined) {
      if (!STORE_ITEM.test(store.split(sep)[0] ?? ''))
        return 'it leads into the Nix store, but not into one of its items';
    } else if (home === undefined || home === '') return 'it leads outside your home folder and the Nix store';
    return undefined;
  }

  /** Named exclusions AND their current canonical destinations, refreshed at scan and before apply reads. */
  async #exclusions(): Promise<SkillExclusions> {
    const wide = this.roots.root('harness-home', { subfolder: '/' });
    const canonical = async (path: string): Promise<readonly string[]> => {
      const at = wide.resolve(path);
      if (!at.ok) throw new Error('a private folder or harness home could not be checked');
      try {
        return [path, await wide.realPath(at.value)];
      } catch (error) {
        const code = (error as { code?: string }).code;
        // Missing names keep their spelling exclusion. Kernel-private destinations remain fenced by the kernel.
        if (code === 'ENOENT' || code === 'ENOTDIR' || (error as { refusal?: string }).refusal === 'fenced')
          return [path];
        throw new Error('a private folder or harness home could not be checked');
      }
    };
    const [harness, privatePaths] = await Promise.all([
      Promise.all([...this.#harnessHomes].map(canonical)),
      Promise.all(
        PRIVATE_BELOW_HOME.map(async label =>
          (await canonical(join(this.options.userHome, label))).map(path => ({ path, label })),
        ),
      ),
    ]);
    return { harness: harness.flat(), private: privatePaths.flat() };
  }

  #judge(real: string, exclusions: SkillExclusions): string | undefined {
    const location = this.#location(real);
    if (location !== undefined) return location;
    if (exclusions.harness.some(home => touches(home, real))) {
      return "it leads into or contains a harness's own folder";
    }
    const home = inside(this.options.userHome, real);
    const store = inside(this.#store, real);
    const lower = (home ?? store ?? '').toLowerCase();
    for (const { path, label } of exclusions.private) {
      if (touches(path.toLowerCase(), real.toLowerCase()) || `/${lower}/`.includes(`/${label}/`)) {
        return `it leads into or contains a private folder (~/${label})`;
      }
    }
    return real.split(sep).some(isSignInName) ? 'it passes through a sign-in file name' : undefined;
  }

  async #shape(real: string, collection: boolean): Promise<void> {
    const root = this.#reach(real);
    const at = root.resolve('.');
    if (!at.ok || (await root.stat(at.value))?.kind !== 'directory') throw new Error('it does not lead to a folder');
    if (collection) return;
    const marker = root.resolve('SKILL.md');
    if (!marker.ok || (await root.lstat(marker.value))?.kind !== 'file') {
      throw new Error('it does not hold a regular SKILL.md file at its root');
    }
  }

  /** Rechecked at every scan read and every copied file; no earlier subtree approval substitutes for this. */
  async #check(real: string, path: string, collection: boolean): Promise<void> {
    const root = this.#reach(real);
    await this.#shape(real, collection);
    const exclusions = await this.#exclusions();
    const reason = this.#judge(real, exclusions);
    if (reason !== undefined) throw new Error(reason);
    const absolute = join(real, path);
    const at = root.resolve(path === '' ? '.' : path);
    if (!at.ok) throw new Error('the skill path could not be resolved');
    const canonical = await root.realPath(at.value);
    if (canonical !== absolute || inside(real, canonical) === undefined)
      throw new Error('the skill path changed or leads out of its folder');
    const refusal = this.#judge(canonical, exclusions);
    if (refusal !== undefined) throw new Error(refusal);
    if (inside(this.#store, real) === undefined) return;
    // Include the store itself, its item, every directory, and the final file.
    const parts = relative(this.#store, absolute).split(sep).filter(Boolean);
    const wide = this.roots.root('harness-home', { subfolder: '/' });
    let current = this.#store;
    for (let index = 0; index <= parts.length; index += 1) {
      const name = wide.resolve(current);
      const info = name.ok ? await wide.lstat(name.value) : undefined;
      const bits = info?.kind === 'directory' ? 0o005 : 0o004;
      if (info === undefined || (info.mode & bits) !== bits)
        throw new Error('it leads to a Nix store path that is not readable by everyone');
      current = join(current, parts[index] ?? '');
    }
  }

  #reach(real: string): RootHandle {
    const held = this.#held.get(real);
    if (held !== undefined) return held;
    // Include the item itself in the kernel's no-link walk by anchoring at the store, not at the item.
    const root = this.roots.root('harness-home', {
      subfolder: real,
      within: inside(this.#store, real) === undefined ? this.options.userHome : this.#store,
    });
    this.#held.set(real, root);
    return root;
  }
}
