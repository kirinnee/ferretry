/**
 * dsh's own two lines of its `sandbox-policy`, as it ships them (0.2.2-rc.5). dsh evaluates them in its own process: here they are text, like
 * `shell-plugin.ts`, and stand outside `lib/`, which reads nothing of a process.
 */
export const DSH_SANDBOX_POLICY: readonly string[] = [
  "    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
  '    workspaceRoot: !!js process.cwd()',
];
