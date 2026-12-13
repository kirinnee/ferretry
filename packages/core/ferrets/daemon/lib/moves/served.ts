import type { RuntimeModelCatalog } from '../../../contract/view/runtime-control.ts';

/** A `[1m]`-style selector, which the harness is handed with a model but a catalogue never lists. */
const SELECTOR = /\[[^\]]*\]$/u;

/** One entry of a runtime's model catalogue. */
export type ServedChoice = RuntimeModelCatalog['choices'][number];

/**
 * The catalogue entry a model id names, with or without the selector a ferret records it with
 * (on either side: a catalogue may list `[1m]` and a ferret record the bare id, or the reverse).
 *
 * The ONE rule for "does this runtime serve this model": a start and a move both ask it, so they can never disagree.
 */
export function served(catalog: RuntimeModelCatalog | undefined, model: string | undefined): ServedChoice | undefined {
  if (catalog === undefined || model === undefined) return undefined;
  const bare = model.replace(SELECTOR, '');
  return (
    catalog.choices.find(entry => entry.value === model) ??
    catalog.choices.find(entry => entry.value === bare || entry.value.replace(SELECTOR, '') === bare)
  );
}
