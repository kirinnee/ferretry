import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { BuildHash } from '../../../contract/bus/index.ts';
import type { LaunchPlan } from '../lib/launch.ts';
import type { ExecutableCheck, ExecutableVerifier } from '../lib/supervisor.ts';

/** Hashes incrementally: a compiled daemon is large, and checking it must not hold another copy in memory. */
async function sha256(path: string): Promise<BuildHash> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex') as BuildHash;
}

/** The host supplies its running file, not a pathname read from FYD_HOSTED or from the candidate. */
export class ExecutableBuildCheck implements ExecutableVerifier {
  private readonly ownHash: Promise<BuildHash | undefined>;

  constructor(private readonly running: { readonly executable: string; readonly source: boolean }) {
    // Capture the running file once at startup, before a later install can replace its pathname.
    this.ownHash = running.source ? Promise.resolve(undefined) : sha256(running.executable).catch(() => undefined);
  }

  async verify(plan: LaunchPlan): Promise<ExecutableCheck> {
    if (this.running.source)
      return {
        kind: 'gap',
        sentence:
          'GAP: source runs via Bun cannot prove the hosted executable build; the hello build check still applies.',
      };
    const word = plan.argv.at(-1) ?? 'hosted process';
    const unreadable: ExecutableCheck = {
      kind: 'refused',
      sentence: `fyd ${word} executable build could not be verified; reinstall`,
    };
    const own = await this.ownHash;
    const program = plan.executable[0];
    // A compiled host only launches an absolute executable, including when systemd-run wraps it. An interpreter
    // plus a script is not that program's build and cannot turn a compiled run into a declared development gap.
    if (
      own === undefined ||
      program === undefined ||
      !isAbsolute(program) ||
      plan.executable.length !== 1 ||
      plan.argv.at(-2) !== program
    )
      return unreadable;
    try {
      const hash = await sha256(program);
      if (hash !== own)
        return {
          kind: 'refused',
          sentence: `fyd ${word} is a different build than this daemon; reinstall`,
        };
      return { kind: 'verified', sha256: hash };
    } catch {
      return unreadable;
    }
  }
}
