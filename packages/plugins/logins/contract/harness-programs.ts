import { HARNESS_PLUGIN_IDS, HarnessPluginKeySchema } from '@ferretry/core-ferrets/contract';
import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * WHERE A HARNESS'S PROGRAM IS, asked of the plugin that owns the harness (`docs/harness-paths.md`: one rule, one owner).
 *
 * Logins runs a harness's own command for a sign-in, a sign-out, the 1-year token and a renewal. It used to start the bare
 * name (`claude`) on the daemon's `PATH`, while the setup scan, a start and the version check used the harness's rule: what
 * the config names, then Ferretry's own downloaded copy (which is on no `PATH`), then `PATH`, then the folders installers
 * write to. So a tool the setup had just installed was missing one page later. Now there is one answer: Claude Code and
 * Codex each fill this slot with the very lookup their starts use.
 *
 * A slot and not a port: both harness plugins stand above Logins. Asked at every use, never kept, so a tool installed a
 * second ago is found with no restart. A path or a sentence crosses, and nothing else.
 */

/** Where the program is now, or why there is none (`named`: the file the config names, which will not run; nothing else is tried). */
export const HarnessProgramSchema = z.discriminatedUnion('found', [
  z.strictObject({ found: z.literal(true), path: z.string().startsWith('/') }),
  z.strictObject({ found: z.literal(false), named: z.string().optional() }),
]);
export type HarnessProgram = z.infer<typeof HarnessProgramSchema>;

/** A harness plugin's own location answer (both plugins spell it alike), as this slot carries it. */
export const harnessProgramOf = (
  location: { readonly outcome: 'located' | 'override-absent'; readonly path: string } | { readonly outcome: 'absent' },
): HarnessProgram => {
  switch (location.outcome) {
    case 'located':
      return { found: true, path: location.path };
    case 'override-absent':
      return { found: false, named: location.path };
    case 'absent':
      return { found: false };
  }
};

/** The one lookup. Its answer is parsed with {@link HarnessProgramSchema}; anything else reads as absent. */
export interface HarnessProgramSource {
  locate(): Promise<HarnessProgram>;
}

/** `logins.harness-programs:<harness key>`: offered by Logins, filled by that harness's own plugin and nobody else. */
export const LoginsHarnessPrograms = defineHook('logins.harness-programs', {
  mode: 'provide',
  key: HarnessPluginKeySchema,
  value: z.custom<HarnessProgramSource>(
    value =>
      typeof value === 'object' && value !== null && typeof (value as HarnessProgramSource).locate === 'function',
  ),
  takers: HARNESS_PLUGIN_IDS,
});
