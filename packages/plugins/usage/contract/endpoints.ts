import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { AnalyticsResponseSchema } from './analytics.ts';
import {
  AnalyticsPricingPatchSchema,
  AnalyticsPricingSyncApplySchema,
  AnalyticsPricingSyncPreviewRequestSchema,
  AnalyticsPricingSyncPreviewSchema,
  AnalyticsPricingViewSchema,
} from './pricing.ts';
import { ContextAnalysisSchema } from './context.ts';
import { LiveCostSchema } from './spend.ts';
import { AccountUsageSchema, UsageFeedViewSchema } from './spend.ts';
import { PerformanceProfileRequestSchema, PerformanceProfileViewSchema } from './performance.ts';
import { DeviceTimeZoneSchema } from './state.ts';
import { BudgetsViewSchema, FerretBudgetsViewSchema } from './budget.ts';

/** The existing bound on Usage's bodies: a rate catalog edit or a sync selection fits well below it. */
const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: 256 * 1024 });

/** Usage's JSON routes: one row gives the daemon its parser and both clients their calls. */
export const usageApi = endpoints({
  feed: endpoint('GET /v1/usage', { response: UsageFeedViewSchema }),
  publicFeed: endpoint('GET /usage', {
    response: z.object({ at: z.number(), ready: z.boolean(), accounts: AccountUsageSchema.array().readonly() }),
  }),
  budgets: endpoint('GET /v1/usage/budgets', { response: z.union([BudgetsViewSchema, FerretBudgetsViewSchema]) }),
  pricing: endpoint('GET /v1/usage/pricing', { response: AnalyticsPricingViewSchema }),
  patchPricing: endpoint('PATCH /v1/usage/pricing', {
    ...body(AnalyticsPricingPatchSchema),
    response: AnalyticsPricingViewSchema,
  }),
  previewPricing: endpoint('POST /v1/usage/pricing/sync/preview', {
    ...body(AnalyticsPricingSyncPreviewRequestSchema),
    response: AnalyticsPricingSyncPreviewSchema,
  }),
  applyPricing: endpoint('POST /v1/usage/pricing/sync/apply', {
    ...body(AnalyticsPricingSyncApplySchema),
    response: AnalyticsPricingViewSchema,
  }),
  startProfile: endpoint('POST /v1/diagnostics/profile', {
    ...body(PerformanceProfileRequestSchema),
    response: PerformanceProfileViewSchema,
    status: 202,
  }),
  profile: endpoint('GET /v1/diagnostics/profile/:id', {
    response: PerformanceProfileViewSchema,
    names: { id: 'profile id' },
  }),
  reportTimeZone: endpoint('POST /v1/usage/time-zone', {
    ...body(DeviceTimeZoneSchema),
    response: DeviceTimeZoneSchema,
  }),
  cost: endpoint('GET /v1/usage/cost', { response: LiveCostSchema }),
  context: endpoint('GET /v1/ferrets/:ferretId/context', { response: ContextAnalysisSchema }),
  insights: endpoint('GET /v1/usage/insights', { response: AnalyticsResponseSchema }),
});
