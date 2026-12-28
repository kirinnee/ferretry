import { z } from 'zod';

const UsdPerMillionSchema = z.number().nonnegative().max(10_000);

/**
 * What a request above a size costs, WHOLE, when the maker charges more for it (OpenAI: a GPT-6 request over 272,000 input tokens,
 * cached input included, is priced entirely at these rates). The daemon's own schema (`daemon/lib/catalog/schema.ts`) refuses the
 * tier on an Anthropic price.
 */
const CatalogLongContextSchema = z.strictObject({
  above: z.number().int().positive(),
  input: UsdPerMillionSchema,
  output: UsdPerMillionSchema,
  cacheRead: UsdPerMillionSchema,
  cacheWrite: UsdPerMillionSchema.optional(),
});

/**
 * A price that holds only until a day ("introductory"): the numbers of the price it sits in are what applies from the NEXT day on.
 * Dates are UTC days; the last day counts. Not for long-context or cache-write splits: those follow the main price.
 */
const CatalogIntroductorySchema = z.strictObject({
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  input: UsdPerMillionSchema,
  output: UsdPerMillionSchema,
  cacheRead: UsdPerMillionSchema,
});

/** List price in dollars per million tokens, as today's catalog states it (cache-write rules are the port's). */
export const CatalogPriceSchema = z.strictObject({
  provider: z.enum([
    'openai',
    'anthropic',
    'deepseek',
    'moonshot',
    'zai',
    'minimax',
    'alibaba',
    'google',
    'mistral',
    'xai',
  ]),
  input: UsdPerMillionSchema,
  output: UsdPerMillionSchema,
  cacheRead: UsdPerMillionSchema,
  cacheWrite: UsdPerMillionSchema.optional(),
  cacheWrite5m: UsdPerMillionSchema.optional(),
  cacheWrite1h: UsdPerMillionSchema.optional(),
  reasoning: UsdPerMillionSchema.optional(),
  longContext: CatalogLongContextSchema.optional(),
  /** The lower price that holds until a day; the numbers above apply from the day after (the maker's own page says both). */
  introductory: CatalogIntroductorySchema.optional(),
  source: z.url(),
  verified: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
});
