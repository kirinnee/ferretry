/**
 * The setup scan's command lookup: the daemon's `PATH` first (as for every command), and for `claude` and `codex` ONLY,
 * the folders their installers write to when `PATH` found nothing (`harnessFallbackDirectories` in `@ferretry/core-ferrets/contract`, the one list the
 * Claude Code and Codex onboarding lookups use too). A tool installed after the daemon's `PATH` was captured, into a
 * folder that `PATH` never listed, is then found without a restart, and removed, is gone at the next lookup.
 *
 * Ferretry's own pinned copy of a harness (`kit.installer.installed()`, via `pinned`) is asked FIRST, before `PATH`: it is the one
 * install this daemon made itself, so every reader of the cache (the setup scan, the launch check, the install's own check)
 * finds the same copy.
 *
 * The kernel's own lookup searches the caller's `directories` first and `PATH` second; that is the same answer here
 * because `PATH` has just missed, so PATH keeps its precedence.
 */
import { harnessFallbackDirectories } from '@ferretry/core-ferrets/contract';
import { supportedKinds } from '../lib/harness-kind.ts';
import type { HostPlatform } from './host-platform.ts';

export interface HarnessLookupDeps {
  /** `kernel.paths.which`. */
  readonly which: (name: string, options?: { readonly directories?: readonly string[] }) => Promise<string | undefined>;
  /** The person's home folder. */
  readonly home: () => string;
  readonly platform: Pick<HostPlatform, 'name' | 'prime'>;
  /** The path of Ferretry's pinned copy of the harness command `name`, when the plugin has one and it is on disk. */
  readonly pinned?: (name: string) => Promise<string | undefined> | undefined;
}

/** The pinned lookup's answer, or `undefined` when this harness has none to ask (no turn is spent then). A throw is a miss. */
function pinnedAnswer(deps: HarnessLookupDeps, name: string): Promise<string | undefined> | undefined {
  try {
    return deps.pinned?.(name);
  } catch {
    return undefined;
  }
}

export function harnessAwareWhich(deps: HarnessLookupDeps): (name: string) => Promise<string | undefined> {
  return async name => {
    const kind = (supportedKinds() as readonly string[]).includes(name);
    // No pinned source: no extra turn, so the order the kernel is asked in stays exactly the base's.
    const asked = kind ? pinnedAnswer(deps, name) : undefined;
    if (asked !== undefined) {
      const own = await asked.catch(() => undefined);
      if (own !== undefined) return own;
    }
    const onPath = await deps.which(name);
    if (onPath !== undefined || !kind) return onPath;
    await deps.platform.prime();
    return await deps.which(name, {
      directories: harnessFallbackDirectories({ home: deps.home(), platform: deps.platform.name() }),
    });
  };
}
