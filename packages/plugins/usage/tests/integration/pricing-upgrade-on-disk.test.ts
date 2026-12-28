import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { PRICING_STATE } from '../../contract/index.ts';
import { StatePricingConfiguration } from '../../daemon/adapters/pricing/pricing-state.ts';

test('the REAL bytes a format 1 release wrote (tests/fixtures/upgrade/pricing.v1.json) open through the step with the owner’s own price whole', async () => {
  const folder = new MemoryStateFolder();
  folder.plant(PRICING_STATE, readFileSync(new URL('../fixtures/upgrade/pricing.v1.json', import.meta.url), 'utf8'));
  const read = await new StatePricingConfiguration(folder.port([PRICING_STATE])).readPricing();
  expect(read.kind).toBe('read');
  if (read.kind !== 'read') return;
  expect(read.configuration.catalog.map(rate => [rate.modelId, rate.aliases, rate.source.kind])).toEqual([
    ['my-claude', ['claude-opus-5.5'], 'manual'],
  ]);
  expect(read.configuration.sources).toEqual([]);
});
