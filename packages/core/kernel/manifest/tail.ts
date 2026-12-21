import type { HostMethodName } from '../contract/bus/index.ts';

/**
 * The plugin's TAIL half: code the Tail host loads and runs for it (translators, channels). It runs in the host's own
 * process, never the daemon's, and gets only what its `welcome` grants: the host methods named here, each also held to
 * the plugin's `permissions`. A plugin with no `tail` runs nothing there.
 */
export interface TailHalfDecl {
  /** The module the Tail host loads, relative to the plugin folder. */
  readonly entry: string;
  /**
   * The hosted program this plugin OWNS (its `fyd <word>`: `tails`): the kernel starts it at boot, supervises it, and hands
   * this plugin alone the read-only `kernel.hosted` port to it. At most one plugin owns a word.
   */
  readonly hosts?: string;
  /**
   * The hosted program of ANOTHER plugin whose process this half's `service` runs in (`tails`): the plugin is handed a read-only
   * `kernel.hosted` peer to it, confined to names starting `<plugin id>.`. Never a word this plugin owns; a word nobody
   * declares fails the registry generation. Built-in plugins only (an added plugin's manifest has no `tail`).
   */
  readonly joins?: string;
  readonly translators?: readonly string[];
  readonly channels?: readonly string[];
  /** The host methods the half may call. Absent: none. */
  readonly hostMethods?: readonly HostMethodName[];
}
