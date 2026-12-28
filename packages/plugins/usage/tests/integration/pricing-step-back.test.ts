import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { defineState } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { PRICING_STATE, PricingFileSchema } from '../../contract/index.ts';
import { StatePricingConfiguration } from '../../daemon/adapters/pricing/pricing-state.ts';

/** The rate catalog as the release BEFORE this one declared it: format 1, no step. Same file, same name, same schema reader. */
const PRICING_STATE_BEFORE = defineState({
  name: 'pricing',
  path: 'pricing.json',
  store: 'json',
  format: 1,
  schema: PricingFileSchema,
});

test('a person who steps back by hand: the older release says the file is from a newer Ferretry, prices nothing from nothing, and the owner’s own price stays in the file', async () => {
  const folder = new MemoryStateFolder();
  folder.plant(PRICING_STATE, readFileSync(new URL('../fixtures/upgrade/pricing.v1.json', import.meta.url), 'utf8'));
  // This release reads the format 1 file (the step runs in memory), and the first write of the owner's prices puts format 2 on disk.
  const port = folder.port([PRICING_STATE]);
  const now = await new StatePricingConfiguration(port).readPricing();
  expect(now.kind).toBe('read');
  const touched = await port.update(PRICING_STATE, current => ({
    catalog: current?.catalog ?? [],
    sources: current?.sources ?? [],
  }));
  expect(touched.ok).toBe(true);
  const onDisk = folder.raw(PRICING_STATE) ?? '';
  expect(JSON.parse(onDisk).format).toBe(2);
  expect(onDisk).toContain('my-claude');

  // The older release's own reader (format 1): what its state port answers is what `StatePricingConfiguration.readPricing` turns into
  // "unavailable" (no error page, no empty catalog, which would read as free) and what its write turns into "unavailable" too.
  const before = folder.port([PRICING_STATE_BEFORE]);
  const back = await before.read(PRICING_STATE_BEFORE);
  expect(back.ok).toBe(false);
  if (back.ok) return;
  expect(back.error.reason).toBe('higher_format');
  expect(back.error.sentence).toContain('state/usage/pricing.json was written by a newer Ferretry (format 2)');
  expect(back.error.sentence).toContain('Update Ferretry to read it.');
  const wrote = await before.update(PRICING_STATE_BEFORE, () => ({ catalog: [], sources: [] }));
  expect(wrote.ok).toBe(false);
  // Nothing was changed: the file is byte for byte what it was, so going forward again reads the owner's price whole.
  expect(folder.raw(PRICING_STATE)).toBe(onDisk);
  const again = await new StatePricingConfiguration(folder.port([PRICING_STATE])).readPricing();
  expect(again.kind === 'read' && again.configuration.catalog.map(rate => rate.modelId)).toEqual(['my-claude']);
});
