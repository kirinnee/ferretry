import { usableOf } from '@ferretry/core-ferrets/contract';
import type { Loosens } from '@ferretry/kernel/contract';
import type { ModelCatalogFile } from './wire.ts';

/** The halves of a model catalog file, which is also the harness key whose usable share applies (`usableOf`). */
export const HALVES = [
  'claude',
  'codex',
  'gemini',
  'copilot',
  'kiro',
  'opencode',
] as const satisfies readonly (keyof ModelCatalogFile)[];

/**
 * The owner's own window for a model (`ownContext`) beats everything a reader knows (`windowOf`), so RAISING it lets a
 * too-large compact-at or a move onto a smaller real window pass. That is a loosening: held for the owner when anyone else
 * writes it. Lowering it applies at once.
 *
 * "Raised" means above what the model list states for that entry, in the part a harness lets a conversation use
 * (`usableOf`: Codex 95 %), and above the number already in effect. A model whose entry lists no window has nothing to
 * stay under, so any `ownContext` on it is held.
 *
 * GAP(window): the number a harness REPORTS each turn is a runtime fact this file-level judge cannot read, so the list's
 * usable window stands in for it; an own number between a lower report and the list is not held.
 */
export const modelCatalogLoosens: Loosens<ModelCatalogFile> = (before, after) =>
  HALVES.flatMap(harness =>
    (after[harness]?.models ?? []).flatMap(model => {
      const own = model.ownContext;
      if (own === undefined) return [];
      const was = before?.[harness]?.models.find(entry => entry.id === model.id)?.ownContext;
      const ceiling = model.context === undefined ? 0 : usableOf(harness, model.context);
      if (own <= ceiling || (was !== undefined && own <= was)) return [];
      return [
        `${harness} model "${model.id}"'s own context window is ${String(own)} tokens, above ${
          ceiling === 0 ? 'any window the list states' : `the ${String(ceiling)} the list allows`
        }`,
      ];
    }),
  );
