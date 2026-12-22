import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type ApiRequest, errorResponse, queryValues, textResponse } from '@ferretry/kernel/contract';
import type { LoginId } from '@ferretry/plugin-logins/contract';
import { implementDaemon, rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { INSIGHTS_STATE, InsightsChanged, USAGE_CONFIG, type UsageAccountView, usageApi } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { insightsTable } from './adapters/insights-table.ts';
import { buildBudgets } from './lib/budget/index.ts';
import { buildContext, indexedPacks } from './lib/context/index.ts';
import { buildFeed } from './lib/feed/index.ts';
import { compactionHistory, reminderZone } from './lib/feed/remembered.ts';
import { insightsIndex } from './lib/insights/index.ts';
import { askInsights, type InsightsQuestion, spentToday } from './lib/insights/query.ts';
import { isInsightsZone } from './lib/insights/zone.ts';
import { buildPerformance } from './lib/performance/index.ts';
import { rateCatalog } from './lib/pricing/catalog.ts';
import { listPriceRates } from './lib/pricing/list-prices.ts';
import { pricerOf } from './lib/pricing/pricer.ts';
import { buildQuota } from './lib/quota/index.ts';

const BUDGET_EVERY = milliseconds(60_000);
const INGEST_EVERY = milliseconds(15 * 60_000);
/** A turn's last records settle before its ferret is read. */
const TURN_SETTLES = milliseconds(30_000);
const NEXT_PASS = milliseconds(60_000);

const hostTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What is left of the tighter window, in percent. */
function headroomOf(row: UsageAccountView | undefined): number | undefined {
  const used = [row?.fiveHourPercent, row?.weeklyPercent].filter(value => value !== undefined);
  return used.length === 0 ? undefined : Math.max(0, 100 - Math.max(...used));
}

/** `?q=`, `?session=` and `?tz=`, each given at most once. */
function insightsQuestion(request: ApiRequest): InsightsQuestion {
  for (const [name] of request.query)
    if (!['q', 'session', 'tz'].includes(name))
      throw new ApiError(400, `unknown insights parameter ${name}`, 'unknown_parameter');
  const [session, timeZone] = (['session', 'tz'] as const).map(name => {
    const given = queryValues(request, name);
    if (given.length > 1) throw new ApiError(400, `insights parameter ${name} may be given once`, 'repeated_parameter');
    return given[0];
  });
  if (timeZone !== undefined && !isInsightsZone(timeZone))
    throw new ApiError(
      400,
      `tz must be an IANA time zone such as Asia/Singapore, not ${JSON.stringify(timeZone)}`,
      'invalid_time_zone',
    );
  return { query: request.query.get('q')?.[0], session, timeZone };
}

/**
 * Usage: what every login spent and has left, and a pause at the owner's budget. It never holds a provider's key: a
 * quota read names a login, and Logins has the Vault place that login's key on one request to an allowed host.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs }) {
    const { ferrets } = needs;
    const pricing = rateCatalog(kernel, async () => listPriceRates(await needs.logins.modelPrices()));
    const ingest = (): void => kernel.jobs.kick('usage-ingest');

    const insights = insightsIndex({
      clock: kernel.clock,
      table: insightsTable(kernel.state.sqlite(INSIGHTS_STATE)),
      ferrets,
      rates: pricing.effective,
      moreWaiting: () => kernel.clock.after(NEXT_PASS, ingest),
    });
    const ask = async (question: InsightsQuestion, mayRead?: (ferret: string) => boolean) =>
      askInsights(
        insights.read,
        question,
        (await needs.logins.list().catch(() => undefined))?.machine ?? null,
        mayRead,
      );

    const budgets = buildBudgets({
      kernel,
      ferrets,
      logins: needs.logins,
      prices: async () => pricerOf(await pricing.effective()),
      hostTimeZone,
    });
    const quota = buildQuota({
      kernel,
      logins: needs.logins,
      authorize: async (loginId, variable, hosts, request, placement) =>
        await needs.logins.authorizeFetch(loginId as LoginId, variable, hosts, request, placement),
      spentRows: () => insights.rows().map(row => row.raw),
    });
    const feed = buildFeed({ kernel, logins: needs.logins, ferrets, quota });
    const zone = reminderZone(kernel.state, hostTimeZone);
    const performance = buildPerformance({ kernel, ferrets, version: manifest.version });
    const context = buildContext({
      kernel,
      ferrets,
      conversation: needs.conversation,
      rates: pricing.effective,
      packs: indexedPacks(insights),
    });

    kernel.jobs.add({ id: 'usage-restore', schedule: { onceAfterStart: true }, run: budgets.restore });
    kernel.jobs.add({
      id: 'usage-budget',
      schedule: { every: BUDGET_EVERY },
      after: ['usage-restore'],
      run: budgets.tick,
    });
    kernel.config.watch(USAGE_CONFIG, () => kernel.jobs.kick('usage-budget'));
    kernel.jobs.add({
      id: 'usage-ingest',
      schedule: { every: INGEST_EVERY },
      run: async () => {
        await insights.ingest();
        kernel.events.publish(InsightsChanged, {});
      },
    });

    /** `/usage` and `/metrics` take no credential, so they do not exist until the owner turns them on. */
    const isPublic = (): boolean => kernel.config.file(USAGE_CONFIG)?.publicFeed === true;
    const unrouted = ({ method, path }: ApiRequest) =>
      errorResponse(404, `There is no ${method} ${path}.`, 'not_found');

    return {
      routes: {
        ...serveEndpoints(usageApi, {
          feed: async () => await feed.view({ watched: true }),
          publicFeed: async ({ call }) => (isPublic() ? await feed.document() : rawAnswer(unrouted(call.request))),
          budgets: async ({ call }) => {
            const ferret = ferretOf(call);
            return ferret === undefined ? budgets.standings() : await budgets.standingsFor(ferret);
          },
          insights: async ({ call }) => {
            const ferret = ferretOf(call);
            const question = insightsQuestion(call.request);
            return ferret === undefined
              ? await ask(question)
              : await ask(question, other => ferrets.mayTouch(ferret, other as FerretId));
          },
          pricing: pricing.view,
          patchPricing: async ({ body }) => await pricing.patch(body),
          previewPricing: async ({ body }) => await pricing.preview(body),
          applyPricing: async ({ body }) => await pricing.apply(body),
          reportTimeZone: async ({ call, body }) => {
            if (call.request.principal?.kind !== 'device')
              throw new ApiError(403, 'Only an owner device can report its time zone.', 'owner_device_required');
            await zone.report(body.timeZone);
            return body;
          },
          startProfile: performance.routes.start,
          profile: performance.routes.read,
          context: context.handler,
          cost: context.cost,
        }),
        'GET /metrics': async ({ request }) =>
          isPublic()
            ? textResponse(await feed.metrics(), 200, 'text/plain; version=0.0.4; charset=utf-8')
            : unrouted(request),
      },
      provides: {
        usage: {
          reminderTimeZone: zone.current,
          headroomPercent: async login =>
            headroomOf((await feed.view({ watched: true })).accounts.find(row => row.agent === login)),
          feed: feed.view,
          paneLimits: feed.paneLimits,
          pauses: budgets.pauses,
          pauseOf: budgets.pauseOf,
          budgets: async () => budgets.standings(),
          quota: quota.quota,
          readings: quota.readings,
          insights: ask,
          spentToday: async request => spentToday(insights.read(), request),
          sessionCostUsd: async session => insights.costUsd(session),
          sessionSpend: context.sessionSpend,
          pricing: pricing.view,
          patchPricing: pricing.patch,
          previewPricing: pricing.preview,
          applyPricing: pricing.apply,
          startProfile: performance.start,
          profile: performance.view,
        },
      },
      subscribers: { 'logins.changed': feed.invalidate },
      hooks: {
        // A start that names no login is asked about again once Ferrets has picked one.
        'start.decide': ({ login }) => {
          const reason = login === undefined ? undefined : budgets.refusal(login);
          return reason === undefined ? { allow: true } : { allow: false, reason };
        },
        'logins.budget:usage': { view: budgets.view },
        'logins.quota:usage': { peek: quota.peek, watch: quota.watch },
        'ferrets.compaction-history:usage': compactionHistory(kernel.state),
        'turn.ended': ({ ferret, outcome }) => {
          insights.heard(ferret, outcome);
          kernel.clock.after(TURN_SETTLES, ingest);
        },
      },
    };
  },
});
