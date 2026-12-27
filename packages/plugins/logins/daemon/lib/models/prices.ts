/**
 * What `LoginsApi.modelPrices` answers (docs/model-catalog.md § Prices): every catalog in effect, each half's models that
 * state a list price with the WHOLE of it, and Claude Code's tier pins as bare model ids. Pure; public catalog data only.
 */
import type { ModelPriceCatalog } from '../../../contract/index.ts';
import { type CatalogHalf, type ModelCatalog, slotModelId } from '../catalog/schema.ts';

const HALVES = ['claude', 'codex', 'gemini', 'copilot', 'kiro', 'opencode'] as const;
const TIER_NAMES = ['opus', 'sonnet', 'haiku'] as const;

const half = (source: CatalogHalf | undefined): ModelPriceCatalog['claude'] => {
  if (source === undefined) return undefined;
  const tiers = Object.fromEntries(
    TIER_NAMES.flatMap(name => {
      const pinned = source.tiers?.[name];
      return pinned === undefined ? [] : [[name, slotModelId(pinned)]];
    }),
  );
  const unpriced = source.models.flatMap(model =>
    model.price === undefined && model.noPrice !== undefined ? [{ id: model.id, why: model.noPrice }] : [],
  );
  return {
    models: source.models.flatMap(model => (model.price === undefined ? [] : [{ id: model.id, price: model.price }])),
    ...(unpriced.length === 0 ? {} : { unpriced }),
    ...(Object.keys(tiers).length === 0 ? {} : { tiers }),
  };
};

export function modelPriceCatalogs(catalogs: Readonly<Record<string, ModelCatalog>>): readonly ModelPriceCatalog[] {
  return Object.values(catalogs).map(catalog => {
    const halves = Object.fromEntries(
      HALVES.flatMap(name => {
        const priced = half(catalog[name]);
        return priced === undefined ? [] : [[name, priced]];
      }),
    );
    return { id: catalog.id, ...halves };
  });
}
