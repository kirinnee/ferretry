import { describe, it } from 'bun:test';
import should from 'should';
import { ModelPriceCatalogSchema } from '../../../contract/index.ts';
import { builtInModelCatalogs } from '../../../daemon/lib/catalog/catalog.ts';
import { modelPriceCatalogs } from '../../../daemon/lib/models/prices.ts';

describe('modelPriceCatalogs (what Usage prices a session from)', () => {
  const catalogs = modelPriceCatalogs(builtInModelCatalogs());

  it('should carry every priced model with the whole price, and no model that states none', () => {
    // Act
    const parsed = catalogs.map(catalog => ModelPriceCatalogSchema.parse(catalog));
    const priced = parsed.flatMap(catalog => [...(catalog.claude?.models ?? []), ...(catalog.codex?.models ?? [])]);

    // Assert
    should(priced.length).be.above(0);
    for (const model of priced) {
      should(model.price.input).be.a.Number();
      should(model.price.cacheRead).be.a.Number();
      should(model.price.source).startWith('https://');
    }
    const anthropic = parsed.find(catalog => catalog.id === 'anthropic')?.claude?.models ?? [];
    should(
      anthropic.every(model => model.price.cacheWrite5m !== undefined && model.price.cacheWrite1h !== undefined),
    ).be.true();
  });

  it('should pin Claude Code’s tier slots to bare model ids, as the maker’s catalog states them', () => {
    // Act
    const tiers = catalogs.find(catalog => catalog.id === 'anthropic')?.claude?.tiers;

    // Assert
    should(Object.keys(tiers ?? {}).sort()).eql(['haiku', 'opus', 'sonnet']);
    for (const id of Object.values(tiers ?? {})) should(id).not.match(/\[/u);
  });
});

/**
 * COVERAGE OF THE MODELS THE FLEET RUNS. A session on a model with no list price shows "unknown cost" in Usage, so every
 * Codex (OpenAI) and GLM (Z.ai) model a ferret is started on has a whole price in its MAKER's catalog. `fy recommend` and
 * the routing prompt name these; a model added there is added here.
 */
describe('modelPriceCatalogs for the models the fleet runs', () => {
  const catalogs = modelPriceCatalogs(builtInModelCatalogs());
  const priceOf = (catalog: string, half: 'claude' | 'codex', id: string) =>
    catalogs.find(entry => entry.id === catalog)?.[half]?.models.find(model => model.id === id)?.price;

  const FAMILIES = [
    {
      catalog: 'openai',
      half: 'codex',
      provider: 'openai',
      ids: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna'],
    },
    { catalog: 'zai', half: 'claude', provider: 'zai', ids: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'] },
  ] as const;

  for (const family of FAMILIES)
    for (const id of family.ids)
      it(`should price ${id} in the ${family.catalog} catalog with the whole of a list price and where it came from`, () => {
        // Act
        const price = priceOf(family.catalog, family.half, id);

        // Assert
        should(price).not.be.undefined();
        should(price?.provider).equal(family.provider);
        should(price?.input).be.above(0);
        should(price?.output).be.above(0);
        should(price?.cacheRead).be.above(0);
        should(price?.source).startWith('https://');
      });

  it('should price GPT-6.3 Astra at the list price models.dev states for it', () => {
    // Act
    const price = priceOf('openai', 'codex', 'gpt-6.3-astra');

    // Assert
    should(price).containDeep({
      input: 8,
      output: 40,
      cacheRead: 0.4,
      cacheWrite: 10,
      source: 'https://models.dev/api.json',
    });
  });
});
