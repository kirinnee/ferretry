import type { LoginUsage, LoginUsageWindow, ProviderQuotaReading, UsageAccountView } from '../../../contract/index.ts';

const windowOf = (reading: ProviderQuotaReading, label: '5h' | 'week' | 'month') =>
  reading.windows.find(window => window.label === label);

const loginWindow = (reading: ProviderQuotaReading, label: '5h' | 'week'): LoginUsageWindow => ({
  usedPercent: windowOf(reading, label)?.usedPercent,
  resetsAt: windowOf(reading, label)?.resetsAt,
});

type Windowed = { readonly usedPercent?: number; readonly resetsAt?: string } | undefined;
/** A window's share as the feed carries it: bounded to 100, absent when nobody measured it. */
export const percentOf = (window: Windowed): number | undefined =>
  window?.usedPercent === undefined ? undefined : Math.min(100, window.usedPercent);
export const resetAtOf = (window: Windowed): number | undefined =>
  window?.resetsAt === undefined ? undefined : Date.parse(window.resetsAt);

/** A provider reading as a login's usage: its 5-hour and weekly windows, with the reading itself riding along. */
export const loginUsageOf = (reading: ProviderQuotaReading): LoginUsage => ({
  fiveHour: loginWindow(reading, '5h'),
  weekly: loginWindow(reading, 'week'),
  source: reading.via === 'endpoint' ? 'provider-quota' : undefined,
  at: reading.at,
  provider: reading,
});

/** The feed-row fields a reading states, and only those: a window it did not measure stays absent, never 0%. */
export function providerFields(reading: ProviderQuotaReading): Partial<UsageAccountView> {
  const five = windowOf(reading, '5h');
  const week = windowOf(reading, 'week');
  const month = windowOf(reading, 'month');
  // The month window the provider reported in dollars is what was actually read; else the transcript-counted spend.
  const spent = month?.unit === 'usd' && month.used !== undefined ? month.used : reading.spend?.amountUsd;
  const fields = {
    fiveHourPercent: percentOf(five),
    weeklyPercent: percentOf(week),
    fiveHourResetAt: resetAtOf(five),
    weeklyResetAt: resetAtOf(week),
    atLimit: reading.via === 'endpoint' ? reading.exhausted : undefined,
    balance: reading.balance,
    spendUsd: spent,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
