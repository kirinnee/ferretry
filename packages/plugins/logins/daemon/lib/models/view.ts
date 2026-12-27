/**
 * `GET /v1/models` (docs/model-catalog.md): every catalog in effect, each model with its tier, context
 * window, efforts and whether it is the default, and the published catalog this machine follows.
 */
import { type CatalogHalf, catalogModelValue, type ModelCatalog } from '../catalog/schema.ts';
import type { Instant } from '@ferretry/std';
import type { ModelCatalogEntryView, ModelCatalogRefreshResult, ModelCatalogsView } from '../../../contract/index.ts';

const entries = (half: CatalogHalf): readonly ModelCatalogEntryView[] =>
  half.models.map(model => ({
    id: catalogModelValue(model),
    label: model.label,
    tier: model.tier,
    ...(model.context === undefined ? {} : { context: model.context }),
    efforts: [...model.efforts],
    default: model.default,
    ...(model.note === undefined ? {} : { note: model.note }),
    ...(model.price === undefined ? {} : { price: { input: model.price.input, output: model.price.output } }),
    ...(model.noPrice === undefined ? {} : { noPrice: model.noPrice }),
    ...(model.retires === undefined ? {} : { retires: model.retires }),
  }));

export interface PublishedCatalogState {
  readonly origin: string;
  readonly enabled: boolean;
  readonly version?: number;
  readonly fetchedAt?: Instant;
  readonly checkedAt?: Instant;
  readonly last?: ModelCatalogRefreshResult;
}

export function modelCatalogsView(
  catalogs: Readonly<Record<string, ModelCatalog>>,
  published: PublishedCatalogState,
): ModelCatalogsView {
  return {
    published,
    catalogs: Object.values(catalogs).map(catalog => ({
      id: catalog.id,
      label: catalog.label,
      origin: catalog.origin,
      verified: catalog.verified,
      customIds: catalog.customIds,
      ...(catalog.claude === undefined ? {} : { claude: entries(catalog.claude) }),
      ...(catalog.codex === undefined ? {} : { codex: entries(catalog.codex) }),
    })),
  };
}
