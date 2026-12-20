import { z } from 'zod';

const Folder = z
  .string()
  .min(2)
  .max(4096)
  .refine(
    path =>
      path.startsWith('/') &&
      ![...path].some(point => point === '\\' || point.charCodeAt(0) < 32 || point.charCodeAt(0) === 127) &&
      path
        .split('/')
        .slice(1)
        .every(part => part !== '' && part !== '.' && part !== '..') &&
      !['/proc', '/sys', '/dev'].some(root => path === root || path.startsWith(`${root}/`)),
    'a folder must be an absolute, plain path outside /proc, /sys and /dev',
  );

/** Read from the same manifest/hash as the code. Merely requesting a limit never changes machine settings. */
const PluginLimitsSchema = z.strictObject({
  memoryMiB: z.number().int().min(32).max(1_048_576).default(512),
  folders: z
    .array(z.strictObject({ path: Folder, write: z.boolean().default(false) }))
    .max(50)
    .default([]),
});
export type PluginLimits = z.infer<typeof PluginLimitsSchema>;

export function readPluginLimits(raw: unknown): PluginLimits | undefined {
  const input = z
    .looseObject({ osLimits: z.boolean().default(false), limits: PluginLimitsSchema.optional() })
    .parse(raw);
  if (!input.osLimits) {
    if (input.limits !== undefined) throw new Error('set osLimits: true to apply the declared limits');
    return undefined;
  }
  const limits = input.limits ?? PluginLimitsSchema.parse({});
  if (new Set(limits.folders.map(folder => folder.path)).size !== limits.folders.length)
    throw new Error('a limited folder is declared twice');
  return limits;
}

/** Runtime libraries are read-only plumbing; everything else the plugin can see must be declared. */
export const PLUGIN_RUNTIME_FOLDERS = ['/usr', '/bin', '/lib', '/lib64', '/nix/store'] as const;

export interface LimitedLaunch {
  readonly scope: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly limits: PluginLimits;
  /** Only runtime directories actually present on this host. */
  readonly runtimeFolders: readonly string[];
  readonly path: string;
  /** The generated child host and built entry live beside the approved copy, so expose just those files. */
  readonly files: readonly string[];
  /** Canonical sources, checked by the host immediately before launch; targets keep the approved spelling. */
  readonly folderSources?: ReadonlyMap<string, string>;
  /** Test wiring may name a candidate from the pinned Nix store; product wiring uses the existing program search. */
  readonly bubblewrap?: string;
}

/** systemd owns the cgroup before exec; bubblewrap installs the filesystem namespace before plugin code loads. */
export function limitedPluginArgs(input: LimitedLaunch): readonly string[] {
  const limits = PluginLimitsSchema.parse(input.limits);
  const scope = z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_-]+\.scope$/u)
    .parse(input.scope);
  Folder.parse(input.cwd);
  Folder.parse(input.executable);
  const runtime = input.runtimeFolders.flatMap(path => {
    if (!(PLUGIN_RUNTIME_FOLDERS as readonly string[]).includes(path)) throw new Error('unknown plugin runtime folder');
    return ['--ro-bind', path, path];
  });
  const folders = limits.folders.flatMap(folder => [
    folder.write ? '--bind' : '--ro-bind',
    Folder.parse(input.folderSources?.get(folder.path) ?? folder.path),
    folder.path,
  ]);
  const files = input.files.flatMap(path => ['--ro-bind', Folder.parse(path), path]);
  return [
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    `--unit=${scope}`,
    '--no-ask-password',
    '--expand-environment=no',
    `--property=MemoryMax=${String(limits.memoryMiB)}M`,
    '--property=MemorySwapMax=0',
    '--property=KillMode=control-group',
    '--',
    // A scope keeps the wrapper as parent, so ownGroup + die-with-parent also ends every namespaced descendant.
    'env',
    '-i',
    `PATH=${input.path}`,
    input.bubblewrap === undefined ? 'bwrap' : Folder.parse(input.bubblewrap),
    '--unshare-user',
    '--unshare-pid',
    '--die-with-parent',
    '--new-session',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    ...runtime,
    ...folders,
    ...files,
    '--ro-bind',
    input.cwd,
    input.cwd,
    '--chdir',
    input.cwd,
    '--',
    input.executable,
    ...input.args,
  ];
}
