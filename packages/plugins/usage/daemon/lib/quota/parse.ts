import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type { ProviderQuotaBalance, ProviderQuotaWindow } from '../../../contract/index.ts';

export interface ParsedQuota {
  readonly windows: readonly ProviderQuotaWindow[];
  readonly balance?: ProviderQuotaBalance;
  readonly exhausted: boolean;
}

export type QuotaParse =
  | { readonly kind: 'quota'; readonly quota: ParsedQuota }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'malformed' };

// A field the reply does not state stays absent: "unknown", never a 0 that reads as "nothing used".
const MALFORMED: QuotaParse = { kind: 'malformed' };

type Row = Readonly<Record<string, unknown>>;
const rec = (value: unknown): Row | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : undefined;
const isRow = (value: Row | undefined): value is Row => value !== undefined;
const rows = (value: unknown): readonly Row[] => (Array.isArray(value) ? value.map(rec).filter(isRow) : []);

/** A finite number, or a numeric string, as several providers send money. */
const num = (value: unknown): number | undefined => {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};
const nonNeg = (value: unknown): number | undefined => {
  const amount = num(value);
  return amount === undefined || amount < 0 ? undefined : amount;
};
/** A share in percentage points; anything outside 0..100 is not one this reader trusts. */
const share = (value: unknown): number | undefined => {
  const amount = nonNeg(value);
  return amount === undefined || amount > 100 ? undefined : amount;
};
const fromMs = (value: unknown): Instant | undefined => {
  const ms = num(value);
  return ms === undefined || ms <= 0 || ms > 8.64e15 ? undefined : instantFromEpochMs(ms);
};
const fromText = (value: unknown): Instant | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? undefined : instantFromEpochMs(ms);
};
const ratio = (used: number | undefined, limit: number | undefined): number | undefined =>
  used === undefined || limit === undefined || limit <= 0 ? undefined : Math.round((used / limit) * 10_000) / 100;
const capped = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : Math.min(100, value);
const full = (windows: readonly ProviderQuotaWindow[]): boolean => windows.some(w => (w.usedPercent ?? 0) >= 100);

const quota = (
  windows: readonly ProviderQuotaWindow[],
  balance?: ProviderQuotaBalance,
  exhausted = false,
): QuotaParse => ({
  kind: 'quota',
  quota: { windows, balance, exhausted: exhausted || full(windows) },
});

/** Z.ai: the two `TOKENS_LIMIT` entries are the 5-hour and weekly windows, told apart by which resets sooner. */
export function parseZai(payload: unknown): QuotaParse {
  const limits = rec(rec(payload)?.data)?.limits;
  if (!Array.isArray(limits)) return MALFORMED;
  const entries = rows(limits);
  const resetOf = (entry: Row): number => num(entry.nextResetTime) ?? Infinity;
  const bySoonest = (left: Row, right: Row): number => {
    if (resetOf(left) === resetOf(right)) return 0;
    return resetOf(left) < resetOf(right) ? -1 : 1;
  };
  const prompts = entries.filter(entry => entry.type === 'TOKENS_LIMIT').toSorted(bySoonest);
  const tools = entries.find(entry => entry.type === 'TIME_LIMIT');
  if (prompts.length === 0 && tools === undefined) return MALFORMED;
  const prompt = (label: '5h' | 'week', entry: Row | undefined): ProviderQuotaWindow[] =>
    entry === undefined ? [] : [{ label, usedPercent: share(entry.percentage), resetsAt: fromMs(entry.nextResetTime) }];
  const windows = [...prompt('5h', prompts[0]), ...prompt('week', prompts.length > 1 ? prompts.at(-1) : undefined)];
  const exhausted = full(windows);
  if (tools !== undefined) {
    const used = nonNeg(tools.currentValue);
    const limit = nonNeg(tools.usage);
    const usedPercent = share(tools.percentage) ?? ratio(used, limit);
    windows.push({ label: 'tools', unit: 'requests', used, limit, usedPercent, resetsAt: fromMs(tools.nextResetTime) });
  }
  // A full tool allowance does not stop a ferret, so only the prompt windows say exhausted.
  return { kind: 'quota', quota: { windows, exhausted } };
}

/** MiniMax's own "login fail" and "invalid key" codes, which it answers with HTTP 200. */
const MINIMAX_AUTH_CODES = new Set([1004, 2049]);

/**
 * MiniMax: `current_*_usage_count` is what REMAINS, not what was used (MiniMax-AI/MiniMax-M2#99), and so is
 * `*_remaining_percent`. A total of 0 says nothing about use, so that window stays unknown.
 */
export function parseMinimax(payload: unknown, nowMs: number): QuotaParse {
  const body = rec(payload);
  const status = num(rec(body?.base_resp)?.status_code);
  if (status !== undefined && MINIMAX_AUTH_CODES.has(status)) return { kind: 'rejected' };
  if (status !== 0) return MALFORMED;
  const remains = rows(body?.model_remains);
  const entry = remains.find(candidate => candidate.model_name === 'general') ?? remains[0];
  if (entry === undefined) return MALFORMED;
  const window = (label: '5h' | 'week', kind: 'interval' | 'weekly', prefix: string): ProviderQuotaWindow => {
    const remainingPercent = share(entry[`current_${kind}_remaining_percent`]);
    const total = nonNeg(entry[`current_${kind}_total_count`]);
    const remaining = nonNeg(entry[`current_${kind}_usage_count`]);
    const counted = total !== undefined && total > 0 && remaining !== undefined;
    const used = counted ? Math.max(0, total - remaining) : undefined;
    const usedPercent = remainingPercent === undefined ? ratio(used, total) : 100 - remainingPercent;
    const left = nonNeg(entry[`${prefix}remains_time`]);
    return {
      label,
      unit: counted ? 'prompts' : undefined,
      used,
      limit: counted ? total : undefined,
      usedPercent: capped(usedPercent),
      resetsAt: fromMs(entry[`${prefix}end_time`]) ?? (left === undefined ? undefined : fromMs(nowMs + left)),
    };
  };
  return quota([window('5h', 'interval', ''), window('week', 'weekly', 'weekly_')]);
}

/** DeepSeek: the balance in US dollars when the account has any, else its first currency. */
export function parseDeepseek(payload: unknown): QuotaParse {
  const body = rec(payload);
  if (!Array.isArray(body?.balance_infos)) return MALFORMED;
  const infos = rows(body.balance_infos);
  const chosen = infos.find(info => info.currency === 'USD') ?? infos[0];
  const amount = num(chosen?.total_balance);
  const currency = typeof chosen?.currency === 'string' ? chosen.currency.toUpperCase() : '';
  const balance = amount === undefined || !/^[A-Z]{3}$/u.test(currency) ? undefined : { amount, currency };
  if (balance === undefined && typeof body.is_available !== 'boolean') return MALFORMED;
  return quota([], balance, body.is_available === false || (balance !== undefined && balance.amount <= 0));
}

/** Moonshot: the international platform bills in dollars, the mainland one in yuan; the reader says which. */
export function parseMoonshot(payload: unknown, currency: 'USD' | 'CNY'): QuotaParse {
  const body = rec(payload);
  const amount = num(rec(body?.data)?.available_balance);
  if (amount === undefined || (body?.code !== undefined && body.code !== 0)) return MALFORMED;
  return quota([], { amount, currency }, amount <= 0);
}

/** OpenRouter: a key with a spending limit is a `key` window and its remainder the balance; this month's spend rides along. */
export function parseOpenRouter(payload: unknown): QuotaParse {
  const data = rec(rec(payload)?.data);
  if (data === undefined) return MALFORMED;
  const used = nonNeg(data.usage);
  const limit = nonNeg(data.limit);
  const remaining = num(data.limit_remaining);
  const monthly = nonNeg(data.usage_monthly);
  const windows: ProviderQuotaWindow[] = [];
  if (limit !== undefined)
    windows.push({ label: 'key', unit: 'usd', used, limit, usedPercent: capped(ratio(used, limit)) });
  if (monthly !== undefined) windows.push({ label: 'month', unit: 'usd', used: monthly });
  if (windows.length === 0 && remaining === undefined && used === undefined) return MALFORMED;
  const balance = remaining === undefined ? undefined : { amount: remaining, currency: 'USD' };
  return quota(windows, balance, remaining !== undefined && remaining <= 0);
}

/** LiteLLM: the key's spend against the budget its proxy admin set; no budget is no limit, so only the spend. */
export function parseLitellm(payload: unknown): QuotaParse {
  const info = rec(rec(payload)?.info);
  const used = nonNeg(info?.spend);
  if (info === undefined || used === undefined) return MALFORMED;
  const limit = nonNeg(info.max_budget);
  const window: ProviderQuotaWindow = {
    label: 'key',
    unit: 'usd',
    used,
    limit,
    usedPercent: capped(ratio(used, limit)),
    resetsAt: fromText(info.budget_reset_at),
  };
  return quota([window], limit === undefined ? undefined : { amount: limit - used, currency: 'USD' });
}

/** Vercel AI Gateway: `{ balance }`, US dollars as a string. */
export function parseVercel(payload: unknown): QuotaParse {
  const amount = num(rec(payload)?.balance);
  return amount === undefined ? MALFORMED : quota([], { amount, currency: 'USD' }, amount <= 0);
}
