import { defineConfig, defineState, notInEffectYet } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { PackCleanUpJobResultSchema } from './cleanup.ts';
import { DEFAULT_PACK_CONFIG, type PacksFile, PacksFileSchema, packConfigFromFile, RoutingUndoSchema } from './wire.ts';

/** What each limit counts, as a person reads it. */
const LIMIT_SAYS = {
  interactiveChildren: 'the limit of helpers at once for a ferret you talk to',
  autoChildren: 'the limit of helpers at once for a ferret that works alone',
  maxDepth: 'the depth to which helpers may start helpers of their own',
} as const;

/**
 * Which edits of `packs.yaml` LOOSEN what Pack mode may do or spend (§7.2): a loosening edit is held for the owner. Each
 * entry is a plain sentence naming what widened. Switching things off, lowering a limit or a cap never loosens; neither
 * does the routing prompt (it only says which model suits which work) or the probe.
 */
export function packsLoosens(before: PacksFile | undefined, after: PacksFile): readonly string[] {
  const was = packConfigFromFile(before ?? {});
  const now = packConfigFromFile(after);
  const out: string[] = [];
  if (!was.enabled && now.enabled) out.push('Pack mode is switched on');
  if (was.decision !== 'jev' && now.decision === 'jev') out.push('Jev decides which model a helper runs on');
  for (const limit of ['interactiveChildren', 'autoChildren', 'maxDepth'] as const)
    if (now.limits[limit] > was.limits[limit])
      out.push(`${LIMIT_SAYS[limit]} goes up from ${String(was.limits[limit])} to ${String(now.limits[limit])}`);
  if (now.jev.usdPerDay > was.jev.usdPerDay)
    out.push(
      `the daily spending limit of Jev goes up from $${String(was.jev.usdPerDay)} to $${String(now.jev.usdPerDay)}`,
    );
  return out;
}

/** `config/packs.yaml`: the switch, the decision mode, the limits, the probe, Jev's cap and the routing prompt. */
export const PACKS_CONFIG = defineConfig({
  file: 'packs.yaml',
  names: {
    enabled: 'Pack mode',
    decision: 'Who picks the model of a helper',
    'limits.interactiveChildren': 'Helpers at once for a ferret you talk to',
    'limits.autoChildren': 'Helpers at once for a ferret that works alone',
    'limits.maxDepth': 'How deep helpers may start helpers',
    'jev.usdPerDay': 'Most Jev may spend in a day, in dollars',
    'routing.prompt': 'Which model for which work',
  },
  inForce: written => packConfigFromFile(written ?? {}),
  schema: PacksFileSchema,
  axis: 'configure',
  loosens: packsLoosens,
  // Nothing reads `decision` or `jev` yet: the recommendation is always the agent's own, with the routing prompt, and Jev spends nothing.
  notes: written => {
    const file = (written ?? {}) as { decision?: unknown; jev?: { usdPerDay?: unknown } };
    return notInEffectYet(
      [
        ...(file.decision === undefined || file.decision === DEFAULT_PACK_CONFIG.decision
          ? []
          : ['who picks the model (decision)']),
        ...(file.jev?.usdPerDay === undefined || file.jev.usdPerDay === DEFAULT_PACK_CONFIG.jev.usdPerDay
          ? []
          : ["Jev's daily cap (jev.usdPerDay)"]),
      ],
      'The ferret that asks still picks the model; `fy recommend` shows it which ones are ready.',
    );
  },
});

/** `run.json` in a Clean up run's folder: the job and, once read, its checked suggestion. */
export const PackRunFileSchema = PackCleanUpJobResultSchema.extend({ format: z.literal(1) });
export type PackRunFile = z.infer<typeof PackRunFileSchema>;
/**
 * `state/packs/runs/<id>/`: one Clean up run's folder — `run.json` (above), the rough prompt (`rough.txt`), the idea
 * (`idea.txt`), the inventory it was shown (`inventory.json`) and the draft the short-lived ferret writes (`draft.json`).
 * The ferret writes the draft itself, so the folder is opaque to the store; the daemon reads `run.json` with the schema.
 */
export const PACK_RUNS = defineState({ name: 'runs', path: 'runs/*', store: 'opaque', format: 1 });

/** `state/packs/replaced.json`: the routing prompt the last accepted clean-up replaced, so ONE undo puts it back. */
export const ReplacedRoutingSchema = RoutingUndoSchema.extend({ format: z.literal(1), text: z.string().nullable() });
export type ReplacedRouting = z.infer<typeof ReplacedRoutingSchema>;
export const PACK_REPLACED = defineState({
  name: 'replaced',
  path: 'replaced.json',
  store: 'json',
  format: 1,
  schema: ReplacedRoutingSchema,
});

/** `state/packs/switches.json`: the ferrets whose own Pack switch is off or on (absent means on). */
export const SwitchesSchema = z.strictObject({
  format: z.literal(1),
  ferrets: z.record(z.string(), z.strictObject({ enabled: z.boolean(), at: z.string().min(1) })),
});
export type Switches = z.infer<typeof SwitchesSchema>;
export const PACK_SWITCHES = defineState({
  name: 'switches',
  path: 'switches.json',
  store: 'json',
  format: 1,
  schema: SwitchesSchema,
});
