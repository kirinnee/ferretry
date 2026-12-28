import { describe, expect, it } from 'bun:test';
import { stepOf } from '@ferretry/kernel/contract';
import { widenPricing } from '../../../contract/pricing.upgrade.ts';
import { PRICING_STATE } from '../../../contract/state.ts';

describe('the rate catalog, format 1 to 2', () => {
  it('hands a format 1 body on unchanged', () => {
    const old = { catalog: { providers: {}, models: {} }, sources: [] };
    expect(widenPricing(old)).toEqual(old);
  });

  it('keeps a key the old body had that this step does not know, and refuses what is not a document', () => {
    expect(widenPricing({ catalog: 1, sources: 2, extra: 3 })).toEqual({ catalog: 1, sources: 2, extra: 3 });
    expect(() => widenPricing('not a document')).toThrow();
  });

  it('is the one step of the stored file, from format 1', () => {
    expect(PRICING_STATE.format).toBe(2);
    expect(stepOf(PRICING_STATE)?.from).toBe(1);
  });
});
