#!/usr/bin/env bun
/**
 * The `fy` host file (≤150 lines, names no subsystem): decide which composition root this invocation needs, then load
 * only that one. The BINARY name is this package's `bin` key and the PRODUCT name is the root package's `name`; neither
 * is written anywhere else.
 *
 * Nothing is imported statically but the pure routing rule, because everything imported here is evaluated by EVERY `fy`
 * process before it reads its arguments. A ferret's `fy mcp serve`, which lives as long as its pane, loads the slim root
 * (`bin/mcp-serve.ts`), a ferret's `fy acp` the agent's (`bin/acp.ts`) and `fy --version` one that prints the version
 * (`bin/version.ts`); every other invocation loads the full program, `bin/program.ts`, exactly as before. The rule and
 * why it is narrow: `src/lib/entry/route.ts`.
 */
import pkg from '../package.json' with { type: 'json' };
import { endsWhenFailed, entrySlice } from '../src/lib/entry/route.ts';

if (import.meta.main) {
  const slice = entrySlice(process.argv.slice(2), { as: process.argv0, client: Object.keys(pkg.bin)[0] ?? '' });
  const { execute } =
    slice === 'docker-credential'
      ? await import('./docker-credential.ts')
      : slice === 'mcp-serve'
        ? await import('./mcp-serve.ts')
        : slice === 'agent-stdio'
          ? await import('./acp.ts')
          : slice === 'version'
            ? await import('./version.ts')
            : await import('./program.ts');
  const code = await execute(process.argv);
  process.exitCode = code;
  // `fy agenda all` (a ferret's after-compaction hook waits on it) ends the process when it failed: a retry still pending, a daemon
  // that is down is waited out for a minute, must not hold it after the answer. Every other command ends as it always did.
  if (code !== 0 && endsWhenFailed(process.argv.slice(2)))
    await (await import('../src/adapters/terminal/exit-now.ts')).exitNow(code);
}
