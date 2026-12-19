// Usage, the login price table and the cost of a run. Usage is the PROVIDER's own count, never an estimate.
import { z } from 'zod';

export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cached: number;
}
export const NO_USAGE: Usage = { input: 0, output: 0, cached: 0 };
export const addUsage = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cached: a.cached + b.cached,
});

/** USD per million tokens. `cached` is the price of a cache READ and is charged on top of nothing: `input` excludes it. */
const PriceSchema = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cached: z.number().nonnegative(),
});
export type Price = z.infer<typeof PriceSchema>;
/** Keyed by login kind (the login's own price table; loaded from FY_BENCH_PRICES, a JSON file the owner keeps). */
const PriceTableSchema = z.record(z.string(), PriceSchema);
export type PriceTable = z.infer<typeof PriceTableSchema>;

export function parsePriceTable(json: string): PriceTable {
  return PriceTableSchema.parse(JSON.parse(json));
}

/** Cost in USD, or null when the table has no price for the kind (unknown is never rendered as zero). */
export function costOf(usage: Usage, price: Price | undefined): number | null {
  if (price === undefined) return null;
  return (usage.input * price.input + usage.output * price.output + usage.cached * price.cached) / 1_000_000;
}

/** Reads a usage object in either ACP-ish spelling: `inputTokens/outputTokens/cachedReadTokens` or `input/output/cached`. */
const UsageWire = z
  .object({
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cachedReadTokens: z.number().optional(),
    cachedTokens: z.number().optional(),
    input: z.number().optional(),
    output: z.number().optional(),
    cached: z.number().optional(),
  })
  .passthrough();

export function readUsage(value: unknown): Usage {
  const parsed = UsageWire.safeParse(value);
  if (!parsed.success) return NO_USAGE;
  const u = parsed.data;
  return {
    input: u.inputTokens ?? u.input ?? 0,
    output: u.outputTokens ?? u.output ?? 0,
    cached: u.cachedReadTokens ?? u.cachedTokens ?? u.cached ?? 0,
  };
}
