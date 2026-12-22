import should from 'should';
import type { z } from 'zod';

export interface SchemaCase {
  name: string;
  schema: z.ZodType;
  value: unknown;
}

export const assertRoundTrips = (cases: readonly SchemaCase[]): void => {
  for (const entry of cases) {
    const first = entry.schema.parse(entry.value);
    const second = entry.schema.parse(first);
    should(second).deepEqual(first);
  }
};

export const assertRejects = (cases: readonly SchemaCase[]): void => {
  for (const entry of cases) {
    should(entry.schema.safeParse(entry.value).success).be.false();
  }
};

export const assertCoversEverySchema = (
  module: Readonly<Record<string, unknown>>,
  cases: readonly SchemaCase[],
): void => {
  const covered = new Set(cases.map(entry => entry.schema));
  const missing = Object.entries(module)
    .filter(([name]) => name.endsWith('Schema'))
    .filter(([, schema]) => !covered.has(schema as z.ZodType))
    .map(([name]) => name)
    .sort();
  should(missing).deepEqual([]);
};

/** Pricing is one module; the catalog test and the API test each cover their half, split by these names. */
const PRICING_API_NAMES = /Fingerprint|PreviewId|ModelCatalog|View|Manual|Patch|Sync/u;
export const pricingHalf = (
  module: Readonly<Record<string, unknown>>,
  api: boolean,
): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(module).filter(([name]) => PRICING_API_NAMES.test(name) === api));
