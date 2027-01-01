import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * One Chrome scene composes the real Agenda page and slot with the real Asks app registration. A fake page or half cannot prove
 * that the shared controls mount there. The named scene omits unrelated surfaces so its cold browser file stays below its budget.
 */
export const RULES_ITEM_SCENE = 'tests/integration/fixtures/rules-item-scene.tsx';
export const RULES_ITEM_SCENE_FILES: readonly (readonly [string, string])[] = [
  ['@ferretry/core-asks', 'app/index.ts'],
  ['@ferretry/core-asks', 'manifest.ts'],
  ['@ferretry/plugin-agenda', 'app/features/agenda/ask-page.tsx'],
  ['@ferretry/plugin-agenda', 'app/features/outbox/agenda-outbox.ts'],
  ['@ferretry/plugin-agenda', 'app/lib/agenda-runtime.ts'],
  ['@ferretry/plugin-agenda', 'app/lib/ask-answers.ts'],
  ['@ferretry/plugin-agenda', 'app/lib/ask-store.ts'],
  ['@ferretry/plugin-agenda', 'app/lib/ferret-names.ts'],
  ['@ferretry/plugin-agenda', 'app/lib/machine.ts'],
];

export function rulesItemSceneExemption(edge: ImportEdge): boolean {
  const target = edge.toPkg;
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/app' &&
    edge.from === resolve(edge.fromPkg.dir, RULES_ITEM_SCENE) &&
    target !== undefined &&
    RULES_ITEM_SCENE_FILES.some(
      ([name, file]) =>
        target.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(target.dir, file),
    )
  );
}
