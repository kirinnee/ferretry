/** Optional limits on an added plugin's process; enabled only by `osLimits: true` on that approved version. */
export interface PluginOsLimits {
  /** Linux cgroup ceiling in MiB, swap disabled. Default 512. */
  readonly memoryMiB?: number;
  /** Extra folders exposed in the mount namespace, read-only unless `write` is true. */
  readonly folders?: readonly { readonly path: string; readonly write?: boolean }[];
}

/** A recurring job owned by one approved live version. Each invocation finishes before its next timer starts. */
export interface PluginJobDecl {
  readonly id: string;
  /** Whole milliseconds, 1,000 through 86,400,000. */
  readonly everyMs: number;
}
