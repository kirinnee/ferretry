import type { KernelPorts } from '@ferretry/kernel/contract';

/** The person's home folder as the disk spells it, once known. */
export interface RealHome {
  /** The resolved home, or the spelling the OS reported until the first resolution lands (or when none can). */
  readonly current: () => string;
}

/**
 * The person's home folder with its links resolved, which is how a pinned root is spelled. The home the OS reports can go
 * through a link (`/home -> /var/home`, an automount) while a root is always the real path, so an unresolved home never
 * matches the folder a ferret sits in and the harness homes `.claude*` / `.codex*` would be served from a home-rooted
 * ferret. Resolved through the kernel's `imports` root (the one machine read that refuses Ferretry's own home), once, at
 * build; a home that cannot be resolved stays as reported. The answer does not change while the daemon runs.
 */
export const realHomeOf = (kernel: Pick<KernelPorts, 'roots' | 'paths'>): RealHome => {
  const reported = kernel.paths.home();
  let real = reported;
  void (async () => {
    const root = kernel.roots.root('imports', { subfolder: reported });
    const fenced = root.resolve('');
    if (!fenced.ok) return;
    real = await root.realPath(fenced.value);
  })().catch(() => undefined);
  return { current: () => real };
};
