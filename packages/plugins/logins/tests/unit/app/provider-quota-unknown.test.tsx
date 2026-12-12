import { describe, expect, it } from 'bun:test';
import { ProviderQuota } from '../../../app/components/account-status.tsx';
import type { ProviderQuotaReading } from '../../../contract/index.ts';
import { QUOTA_NO_NUMBERS_NOTES } from '../../../contract/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { mount } from '../support/dom.ts';

const NOW = Date.parse('2026-11-01T10:00:00.000Z');
const unknown = (note?: string): ProviderQuotaReading => ({
  source: 'none',
  via: 'unknown',
  windows: [],
  exhausted: false,
  unverified: false,
  ...(note === undefined ? {} : { note }),
  at: instantFromEpochMs(NOW),
});

const lineFor = async (reading: ProviderQuotaReading): Promise<string> => {
  const view = await mount(<ProviderQuota reading={reading} now={NOW} />);
  const text = view.container.querySelector('[data-credential-usage="unknown"]')?.textContent ?? '';
  await view.unmount();
  return text;
};

describe('ProviderQuota with no usage numbers', () => {
  it('keeps the short line when there is simply nothing to read', async () => {
    expect(await lineFor(unknown())).toBe('No usage numbers for this login.');
    expect(await lineFor(unknown(QUOTA_NO_NUMBERS_NOTES.local))).toBe('No usage numbers for this login.');
    expect(await lineFor(unknown(QUOTA_NO_NUMBERS_NOTES.nothingPriced))).toBe('No usage numbers for this login.');
  });

  it('says why when the provider refused the key, instead of hiding it', async () => {
    const refused = 'The provider refused this login’s key, so its quota could not be read.';
    expect(await lineFor(unknown(refused))).toBe(`No usage numbers. ${refused}`);
  });
});
