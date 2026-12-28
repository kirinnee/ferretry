/**
 * Which part of the CLI an invocation needs, decided from its words alone, before anything heavy is loaded. Pure: the
 * binary's entry (`bin/fy.ts`) asks this first and then loads exactly one composition root.
 *
 * Two invocations are narrowed: `fy mcp serve` and `fy acp` (below). Every agent runtime starts one and keeps it for the life of its pane, so a
 * machine running thirty ferrets runs thirty of them; each used to hold the whole command registry to forward tool calls.
 * It is also the one command that must NEVER act as the owner: it is a ferret's tools server, so the slim root
 * (`bin/mcp-serve.ts`) authenticates with the pane credential and nothing else, whatever else is in the environment or
 * on the line. That is why the route does not depend on the environment: an owner credential (`FY_TOKEN`) or a missing
 * pane credential must reach the slim root and be refused there, not fall through to a path that would use it.
 *
 * `fy acp` is the Ferretry harness's agent, started by the daemon's ACP runner once per ferret and kept for the life of that
 * ferret, so it is a slice for the same reason, and it must never act as the owner either: its slim root (`bin/acp.ts`) takes the
 * ferret's own `fys_` credential at most, and refuses `FY_TOKEN` and `--as-owner`.
 *
 * What stays on the full path is only what never connects: help and an option the router refuses by name. `--version`
 * is the third slice (`bin/version.ts`): it is asked thousands of times by scripts and status lines, and it reads nothing
 * but this binary's own version, so it loads nothing else. It answers exactly when the router would answer it: the
 * leading flags (`leading.ts`, the router's own reading) are all known and one of them is `--version` or `-v`.
 */
import { leadingFlags } from './leading.ts';

export type EntrySlice = 'mcp-serve' | 'agent-stdio' | 'version' | 'docker-credential' | 'full';

/** What `mcp serve` was asked with, for the slim root to refuse what it must. */
export interface ServeInvocation {
  /** `--as-owner` before the verb: refused by the slim root, which acts as the pane's ferret only. */
  readonly asOwner: boolean;
  /** The words after `mcp serve`, for the slim root's option guard (`serve-guard.ts`). */
  readonly rest: readonly string[];
}

/** The `mcp serve` invocation `args` (without the runtime and script) spell, or undefined when they spell another. */
export function mcpServeInvocation(args: readonly string[]): ServeInvocation | undefined {
  let asOwner = false;
  let index = 0;
  for (; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith('-')) break;
    // Any other leading flag (`--help`, `--version`, an unknown one) is answered or refused by the router before it connects.
    if (token === '--as-owner') asOwner = true;
    else return undefined;
  }
  if (args[index] !== 'mcp' || args[index + 1] !== 'serve') return undefined;
  // `--help` or `-h` anywhere after the verb (before `--`) is answered by the router before it connects.
  const rest = args.slice(index + 2);
  for (const token of rest) {
    if (token === '--') break;
    if (token === '--help' || token === '-h') return undefined;
  }
  return { asOwner, rest };
}

/** What `acp` was asked with, for the slim root to refuse what it must. */
export interface AcpInvocation {
  /** `--as-owner` before the verb: refused by the slim root. */
  readonly asOwner: boolean;
  /** The words after `acp`: the agent takes none, so any is refused by the slim root. */
  readonly rest: readonly string[];
}

/** The `acp` invocation `args` (without the runtime and script) spell, or undefined when they spell another. */
export function acpInvocation(args: readonly string[]): AcpInvocation | undefined {
  let asOwner = false;
  let index = 0;
  for (; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith('-')) break;
    if (token === '--as-owner') asOwner = true;
    else return undefined;
  }
  if (args[index] !== 'acp') return undefined;
  const rest = args.slice(index + 1);
  for (const token of rest) {
    if (token === '--') break;
    if (token === '--help' || token === '-h') return undefined;
  }
  return { asOwner, rest };
}

/**
 * `invokedAs` is the name the program was started under (handed in by the entry point) and `client` is the binary name: docker runs
 * `docker-credential-<client>`, a link to this binary, and that name alone selects the helper slice — never an argument,
 * so no `fy` command line can reach it.
 */
export function entrySlice(
  args: readonly string[],
  invoked?: { readonly as: string; readonly client: string },
): EntrySlice {
  if (invoked !== undefined && invoked.as.split('/').pop() === `docker-credential-${invoked.client}`)
    return 'docker-credential';
  if (mcpServeInvocation(args) !== undefined) return 'mcp-serve';
  if (acpInvocation(args) !== undefined) return 'agent-stdio';
  const leading = leadingFlags(args);
  return typeof leading !== 'string' && leading.version ? 'version' : 'full';
}

/**
 * Whether this command ends the process at once, whatever its exit code, instead of letting the event loop drain. Only `agenda all`:
 * a ferret's after-compaction hook waits on it, and a page printed at the deadline (exit 0) or a failure while the daemon is down, a retry that waits it out for a minute would
 * otherwise hold the process long after the command has answered. Every other command ends as it always did, so a long
 * output still goes whole to a slow reader.
 */
export const endsAtOnce = (args: readonly string[]): boolean => args[0] === 'agenda' && args[1] === 'all';
