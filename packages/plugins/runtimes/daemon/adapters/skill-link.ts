/**
 * A skill (or the skills folder) in a harness home that is a LINK, followed only where a real folder at the same
 * place would have been read. Home-manager lays skills out this way: `~/.claude/skills/x` is a link to a Nix store
 * item, or (out-of-store) to a real folder in the person's own checkout such as `~/.config/home-manager/skills/x`.
 *
 * A link is never more trusted than the folder it points to. It is followed when its REAL path (every hop resolved
 * by the kernel, never the spelling) is
 *
 *  - inside a Nix store item (`<store>/<32-char hash>-<name>`), or
 *  - strictly inside the person's home folder,
 *
 * and in both cases passes what a real in-home skill folder passes today:
 *
 *  - nothing inside Ferretry's own folder or a kernel-private place (the kernel root refuses it, `fenced`);
 *  - nothing under any harness home (a link from one harness into another's sign-in, or back into itself);
 *  - nothing under a private folder: `~/.ssh`, `~/.gnupg`, keyrings, the cloud-credential and token folders;
 *  - no sign-in file name on the real path, nor on any name inside (the scan and the copy refuse those at every depth);
 *  - it must lead to a FOLDER. A loop, a link to nothing and a `..` that escapes all fail the real-path step.
 *
 * The scan records `source = the real path`, so the copy takes exactly what was previewed; a retarget after the scan
 * is a different path, and the next scan judges it afresh (an apply scans again). The real folder is served through a
 * `harness-home` root scoped to THAT folder and anchored at the home (or store item), so a link inside it that leaves it,
 * or a folder on the way swapped for a link after it was approved, is `link_escape` on every call. Files are COPIED, never bound.
 *
 * Declared residual: the kernel does not report who owns a file, so "owned by the person" is not asked; "strictly inside
 * the person's home folder" and the private-folder list above stand in for it.
 */
import { isAbsolute, join, relative, sep } from 'node:path';
import type { RootHandle, RootsPort } from '@ferretry/kernel/contract';
import { isSignInName } from '../lib/account/credentials.ts';
import type { HostMounts } from './root-host-files.ts';

/** Where Nix keeps its store; the one place a link is followed outside the home. Injected by tests only. */
const NIX_STORE = '/nix/store';

/** A store item's name: a 32-character Nix base32 hash, a dash, a name. */
const STORE_ITEM = /^[0-9a-df-np-sv-z]{32}-[^/]+$/u;

/** Folders of the person's home that hold credentials or keys, as paths below it (compared lower case). */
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
  '.config/gcloud',
  '.config/gh',
  '.local/share/keyrings',
  '.local/share/gnome-keyring',
  'library/keychains',
];

export type SkillLink = { readonly ok: true; readonly real: string } | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): SkillLink => ({ ok: false, reason });

/** The path of `path` below `base`, or `undefined` when it is not strictly inside it. */
function inside(base: string, path: string): string | undefined {
  const found = relative(base, path);
  return found === '' || found === '..' || found.startsWith(`..${sep}`) || isAbsolute(found) ? undefined : found;
}

export interface SkillLinksOptions {
  /** The person's home folder. */
  readonly userHome: string;
  /** Every harness home on this machine: a link into one is refused. */
  readonly harnessHomes: readonly string[];
  /** Tests only; production is always {@link NIX_STORE}. */
  readonly storeRoot?: string;
}

export class SkillLinks {
  readonly #approved = new Set<string>();
  readonly #held = new Map<string, RootHandle>();
  readonly #store: string;

  constructor(
    private readonly roots: Pick<RootsPort, 'root'>,
    private readonly options: SkillLinksOptions,
  ) {
    this.#store = options.storeRoot ?? NIX_STORE;
  }

  /** The real folder `path` (a link, spelled as found) leads to, approved for reading, or one sentence for why not. */
  async follow(path: string): Promise<SkillLink> {
    const wide = this.roots.root('harness-home', { subfolder: '/' });
    const link = wide.resolve(path);
    if (!link.ok) return refuse('it could not be resolved');
    let real: string;
    try {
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
    const verdict = this.#judge(real);
    if (verdict !== undefined) return refuse(verdict);
    const reach = this.#reach(real);
    try {
      const at = reach.resolve('.');
      const found = at.ok ? await reach.stat(at.value) : undefined;
      if (found?.kind !== 'directory') return refuse('it does not lead to a folder');
      // A Nix store item is world-readable by construction; one that is not is not the item a skill link was meant to reach.
      if (inside(this.#store, real) !== undefined && (found.mode & 0o005) !== 0o005) {
        return refuse('it leads to a Nix store folder that is not readable by everyone');
      }
    } catch {
      return refuse('the folder it leads to could not be opened');
    }
    this.#approved.add(real);
    return { ok: true, real };
  }

  /** Serves what a followed link led to: the approved real folders, each through a root scoped to it. */
  mounts(): HostMounts {
    return absolute => {
      for (const real of this.#approved) {
        const below = relative(real, absolute);
        if (isAbsolute(below) || below === '..' || below.startsWith(`..${sep}`)) continue;
        return { kind: 'root', root: this.#reach(real), inside: below };
      }
      return undefined;
    };
  }

  /** A sentence for why `real` may not be read, or `undefined` when it may. Pure: the real path alone decides. */
  #judge(real: string): string | undefined {
    const named = (name: string): boolean => isSignInName(name);
    const { userHome, harnessHomes } = this.options;
    const store = inside(this.#store, real);
    if (store !== undefined) {
      const [item, ...rest] = store.split(sep);
      if (item === undefined || !STORE_ITEM.test(item))
        return 'it leads into the Nix store, but not into one of its items';
      return [item, ...rest].some(named) ? 'it passes through a sign-in file name' : undefined;
    }
    const home = inside(userHome, real);
    if (home === undefined) return 'it leads outside your home folder and the Nix store';
    if (harnessHomes.some(harness => inside(harness, real) !== undefined || harness === real)) {
      return "it leads into a harness's own folder";
    }
    const lower = home.toLowerCase();
    const held = PRIVATE_BELOW_HOME.find(folder => lower === folder || lower.startsWith(`${folder}/`));
    if (held !== undefined) return `it leads into a private folder (~/${held})`;
    return home.split(sep).some(named) ? 'it passes through a sign-in file name' : undefined;
  }

  /**
   * The root scoped to one approved real folder, anchored at the home folder (or the store item): every folder from the
   * anchor down to it must be no link, so a folder swapped for a link after it was approved is refused `link_escape` on
   * every call, and a link INSIDE it that leaves it is refused the same way. The kernel's own copy needs this very handle.
   */
  #reach(real: string): RootHandle {
    const held = this.#held.get(real);
    if (held !== undefined) return held;
    const store = inside(this.#store, real);
    const within = store === undefined ? this.options.userHome : join(this.#store, store.split(sep)[0] ?? '');
    const root = this.roots.root('harness-home', { subfolder: real, within });
    this.#held.set(real, root);
    return root;
  }
}
