/** THROWAWAY (never committed): which (catalog, model) pairs change their list price if a login at a catalog is priced by THAT catalog first. */
import { it } from 'bun:test';
import { builtInModelCatalogs } from '../../logins/daemon/lib/catalog/catalog.ts';
import { modelPriceCatalogs } from '../../logins/daemon/lib/models/prices.ts';
import { modelCatalogPricingRates } from '../daemon/lib/analytics/model-catalog-rates.ts';
import { normalizeAnalyticsModelIdentity } from '../contract/index.ts';

const MAKER: Record<string, string> = {
  anthropic: 'anthropic', openai: 'openai', deepseek: 'deepseek', moonshot: 'kimi', zai: 'zai',
  minimax: 'minimax', alibaba: 'qwen', google: 'google-gemini', mistral: 'mistral-codex', xai: 'xai',
};
const idOf = (s: string): string => normalizeAnalyticsModelIdentity(s)?.modelId ?? s;
const look = (rate: { rates: object; validFrom: string; source: { conflict?: boolean } } | undefined): string =>
  rate === undefined ? 'none' : rate.source.conflict === true ? 'CONFLICT(none)' : JSON.stringify([rate.rates, rate.validFrom]);
const nice = (key: string): string => {
  if (key === 'none' || key.startsWith('CONFLICT')) return key;
  const [r] = JSON.parse(key) as [Record<string, number | null>];
  return `in ${(r.input ?? 0) / 1e6} out ${(r.output ?? 0) / 1e6} cacheRead ${(r.cachedInput ?? 0) / 1e6}`;
};

it('pairs', () => {
  const catalogs = modelPriceCatalogs(builtInModelCatalogs());
  const all = modelCatalogPricingRates(catalogs);
  const before = new Map<string, (typeof all)[number]>();
  for (const rate of all) before.set(idOf(rate.modelId), rate);
  const own = new Map<string, Map<string, (typeof all)[number]>>();
  const listed = new Map<string, Set<string>>();
  for (const catalog of catalogs) {
    const rates = modelCatalogPricingRates([catalog]);
    own.set(catalog.id, new Map(rates.map(rate => [idOf(rate.modelId), rate])));
    const names = new Set<string>();
    for (const half of ['claude', 'codex', 'gemini', 'copilot', 'kiro', 'opencode'] as const)
      for (const model of catalog[half]?.models ?? []) names.add(idOf(model.id));
      for (const half of ['claude', 'codex', 'gemini', 'copilot', 'kiro', 'opencode'] as const)
        for (const model of catalog[half]?.unpriced ?? []) names.add(idOf(model.id));
    listed.set(catalog.id, names);
  }
  const lines: string[] = [];
  const count = { pairs: 0, same: 0, lost: 0, differs: 0, gains: 0, atLeast: 0, pricedBoth: 0 };
  for (const [catalogId, names] of listed) {
    const mine = own.get(catalogId) as Map<string, (typeof all)[number]>;
    const ownPrices = mine.size;
    for (const name of [...names].sort()) {
      count.pairs += 1;
      const was = before.get(name);
      const own1 = mine.get(name);
      let after = own1;
      let mark = '';
      if (after === undefined) {
        const provider = was?.provider ?? [...own.values()].map(m => m.get(name)?.provider).find(p => p !== undefined);
        const makerId = provider === undefined ? undefined : MAKER[provider];
        const maker = makerId === undefined ? undefined : own.get(makerId)?.get(name);
        if (maker !== undefined && makerId !== catalogId) {
          after = maker;
          if (ownPrices > 0) { mark = ' [AT LEAST: maker row stands in at a shop with prices of its own]'; count.atLeast += 1; }
        }
      }
      const a = look(was);
      const b = look(after);
      if (a === b) { count.same += 1; continue; }
      const kind = b === 'none' || b.startsWith('CONFLICT') ? 'LOSES' : a === 'none' || a.startsWith('CONFLICT') ? 'GAINS' : 'DIFFERS';
      if (kind === 'LOSES') count.lost += 1; else if (kind === 'GAINS') count.gains += 1; else count.differs += 1;
      lines.push(`PAIR|${kind}|${catalogId}|${name}|before ${nice(a)}|after ${nice(b)}${mark}`);
    }
  }
  // names priced by shops only (no row of their maker): a login at ANOTHER catalog would stop being priced by them
  const shopOnly: string[] = [];
  for (const [name, rate] of before) {
    if (rate.source.conflict === true) continue;
    const makerId = MAKER[rate.provider];
    if (makerId !== undefined && own.get(makerId)?.has(name)) continue;
    const holders = [...own].filter(([, m]) => m.has(name)).map(([id]) => id);
    shopOnly.push(`${name} <- ${holders.join(',')}`);
  }
  console.log(`PAIRCOUNT|${JSON.stringify(count)}`);
  for (const line of lines) console.log(line);
  console.log(`SHOPONLY|${shopOnly.length}`);
  for (const line of shopOnly.sort()) console.log(`SHOPONLY|${line}`);
});
