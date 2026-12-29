import { describe, it } from 'bun:test';
import should from 'should';
import { ModelPriceCatalogSchema } from '../../../contract/index.ts';
import { builtInModelCatalogs } from '../../../daemon/lib/catalog/catalog.ts';
import { modelPriceCatalogs } from '../../../daemon/lib/models/prices.ts';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';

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

  it('should price GPT-6.3 Astra at the list price the OpenAI pricing page states for it', () => {
    // Act
    const price = priceOf('openai', 'codex', 'gpt-6.3-astra');

    // Assert
    should(price).containDeep({
      input: 8,
      output: 40,
      cacheRead: 0.4,
      cacheWrite: 10,
      source: 'https://developers.openai.com/api/docs/pricing',
    });
  });
});

/** GPT-6 requests above 272 000 input tokens (cache included) are priced whole at a higher rate: the page says so for each. */
describe('modelPriceCatalogs: GPT-6 long-context prices', () => {
  const catalogs = modelPriceCatalogs(builtInModelCatalogs());
  const priceOf = (id: string) =>
    catalogs.find(entry => entry.id === 'openai')?.codex?.models.find(model => model.id === id)?.price;

  it('should price GPT-6.3 Astra above 272 000 input tokens at 16 / 60 with its cache at 0.8 / 20', () => {
    should(priceOf('gpt-6.3-astra')).containDeep({
      input: 8,
      output: 40,
      cacheRead: 0.4,
      cacheWrite: 10,
      longContext: { above: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 },
      source: 'https://developers.openai.com/api/docs/pricing',
    });
  });

  for (const id of ['gpt-6-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-luna'])
    it(`should state ${id}'s long-context tier, at more than its short price for both input and output`, () => {
      const price = priceOf(id);
      should(price?.longContext?.above).equal(272_000);
      should(price?.longContext?.input).be.above(price?.input ?? Infinity);
      should(price?.longContext?.output).be.above(price?.output ?? Infinity);
    });
});

describe('a name another maker writes the same way carries no price of the maker that listed it', () => {
  it('should leave Novita’s DeepSeek model without a price, as OpenRouter writes the same name', () => {
    // Act
    const novita = modelPriceCatalogs(builtInModelCatalogs()).find(catalog => catalog.id === 'novita');
    const ids = (novita?.claude?.models ?? []).map(model => model.id);

    // Assert
    should(ids).not.containEql('deepseek/deepseek-v4.1-flash-1214');
    should(ids).containEql('moonshotai/kimi-k3.1-pro');
  });
});

describe('the seven makers: the model a new login takes has a price, or its maker is NAMED here as one that has none', () => {
  // Baseten, Friendli and DeepInfra write one name at different prices (a price goes by the name alone, so none is taken); a daily limit asks
  // about these ferrets. A fourth maker must not slip in: it has a price on all four slots, or is added to this list on purpose.
  const KNOWN: Readonly<Record<string, readonly string[]>> = {
    baseten: ['opus', 'sonnet'],
    friendli: ['opus', 'sonnet'],
    // (the price wire carries the three tier slots opus, sonnet and haiku; DeepInfra's subagent slot names the same model as its sonnet)
    deepinfra: ['opus', 'sonnet'],
  };
  const bare = (id: string): string => id.replace(/\[[^\]]*\]$/u, '');
  for (const maker of ['baseten', 'fireworks', 'friendli', 'novita', 'synthetic', 'together', 'deepinfra']) {
    it(`should have a price on every slot of ${maker} but the ones named`, () => {
      const claude = modelPriceCatalogs(builtInModelCatalogs()).find(catalog => catalog.id === maker)?.claude;
      const priced = new Set((claude?.models ?? []).map(model => model.id));
      const without = Object.entries(claude?.tiers ?? {})
        .filter(([, id]) => !priced.has(bare(id)))
        .map(([slot]) => slot)
        .sort();
      should(without).eql([...(KNOWN[maker] ?? [])].sort());
    });
  }
});

describe('the seven makers: the small model a new login names is the one its list names for haiku', () => {
  for (const maker of ['baseten', 'fireworks', 'friendli', 'novita', 'synthetic', 'together', 'deepinfra']) {
    it(`should name the same small model in the ${maker} preset and its list`, () => {
      const preset = builtInPresets().find(entry => entry.id === maker);
      const haiku = modelPriceCatalogs(builtInModelCatalogs()).find(catalog => catalog.id === maker)?.claude?.tiers
        ?.haiku;
      should(preset?.env.ANTHROPIC_SMALL_FAST_MODEL?.value).equal((haiku ?? '').replace(/\[[^\]]*\]$/u, ''));
    });
  }
});
