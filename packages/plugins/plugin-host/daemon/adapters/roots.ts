import type { FencedPath, RootHandle } from '@ferretry/kernel/contract';

/** `resolve` answers a result; a plugin's own folders are always inside its roots, so a refusal is a bug, not a state. */
export function fenced(root: RootHandle, relative: string): FencedPath {
  const resolved = root.resolve(relative);
  if (!resolved.ok) throw new Error(`the path ${relative} is outside the plugin's folder (${resolved.error})`);
  return resolved.value;
}
