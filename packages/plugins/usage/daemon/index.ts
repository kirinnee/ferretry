import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { NOTICE_BUZZ_URGENCY, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import { ferretOf } from '@ferretry/core-gate/contract';
import {
  type ApiResponse,
  errorResponse,
  jsonResponse,
  type RouteHandler,
  textResponse,
} from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import type { LoginId } from '@ferretry/plugin-logins/contract';
import { type Instant, instantFromEpochMs, milliseconds } from '@ferretry/std';
import { platform } from 'node:os';
import manifest from '../manifest.ts';
import {
  BudgetReached,
  type BudgetsView,
  type FerretBudgetsView,
  INSIGHTS_STATE,
  LoginIdSchema,
  InsightsChanged,
  LoginPaused,
  LoginResumed,
  type LoginPause,
  type PaneLimitView,
  type Pause,
  pausePhrase,
  QUOTAS_STATE,
  USAGE_CONFIG,
  type UsageFeedView,
  type UsageAccountView,
} from '../contract/index.ts';
import { FerretBudgetSessions, PausesStore, ToldStore } from './adapters/budget/ports.ts';
import { budgetSave } from './lib/budget-save.ts';
import { aggregatePaneLimits } from './lib/usage/pane-limit.ts';
import { HttpAnalyticsPricingFeed } from './adapters/analytics/pricing-feed-source.ts';
import { openAnalyticsIndexStore } from './adapters/analytics/sqlite-analytics-store.ts';
import { StatePricingConfiguration } from './adapters/pricing/pricing-state.ts';
import { CachedUsageFeed } from './adapters/usage/cached-usage-feed.ts';
import { StateCompactionHistory } from './adapters/usage/state-compaction-history.ts';
import { StateReminderZone } from './adapters/usage/state-reminder-zone.ts';
import { StateProviderQuotas } from './adapters/usage/provider-quota/state.ts';
import { AnalyticsTranscriptSpend } from './adapters/usage/provider-quota/analytics-spend.ts';
import { endedStatus, type WatchedOutcome } from './lib/analytics/ended-status.ts';
import { JscStackSampler } from './adapters/performance/jsc-stack-sampler.ts';
import { ProcessGauges } from './adapters/performance/process-gauges.ts';
import { polledDirectoryLimitations } from './lib/performance/fallbacks.ts';
import { ProfileStackSampling } from './lib/performance/stack-sampling.ts';
import { effectiveAnalyticsPricing, modelCatalogPricingRates } from './lib/analytics/model-catalog-rates.ts';
import { AnalyticsIngestionService, type AnalyticsIngestCandidate } from './lib/analytics/ingestion.ts';
import type { AnalyticsPricingRate } from './lib/analytics/pricing.ts';
import { AnalyticsPricingService } from './lib/analytics/pricing-service.ts';
import { foldAnalyticsTurns } from './lib/analytics/turn-fold.ts';
import { BudgetService, type BudgetNotice } from './lib/budget/service.ts';
import { SpendMeter, type SpendMeterPorts, METER_WAIT_MS } from './lib/budget/meter.ts';
import { budgetAlternative, budgetedLogins } from './lib/budget/state.ts';
import { budgetNoticeText } from './lib/budget/notice.ts';
import { budgetNoticesOnAsks, itemStands } from './lib/budget/notices-asks.ts';
import { serialExecutor, type TurnUsageSource } from './lib/ports.ts';
import { PerformanceProfiler } from './lib/performance/profiler.ts';
import { PerformanceRecorder } from './lib/performance/recorder.ts';
import { feedLoopToProbe, feedWorkToProbe } from './lib/performance/loop-feed.ts';
import { IDLE_DAEMON_BUDGETS } from './lib/performance/budgets.ts';
import {
  CredentialUsageSource,
  providerQuotaLogins,
  ProviderQuotaService,
  renderUsageMetrics,
  type UsageFeedPort,
  WatchedUsageFeed,
  unattendedUsageFeed,
} from './lib/usage/index.ts';
import { buildContext } from './routes/context.ts';
import { buildTime } from './routes/time.ts';
import { indexedPacks } from './lib/context/indexed-packs.ts';
import { performanceHandlers } from './routes/performance.ts';
import { systemHandler } from './routes/system.ts';
import { systemHistoryJob } from './jobs/system-history.ts';
import { SystemHistory } from './lib/system/history.ts';
import { deviceTimeZoneHandler } from './routes/time-zone.ts';
import { pricingHandlers } from './routes/pricing.ts';
import { insightsAnswer, insightsForPort, insightsUsesTree, wantsRunning } from './routes/insights.ts';
import { insightsLive } from './routes/insights-live.ts';
import { commandInsightsAnswer } from './routes/command-insights.ts';
import { CommandCostFiller } from './lib/analytics/command-costs.ts';
import { COMMAND_COST_RULES_VERSION } from './lib/context/command-cost.ts';
import { limitTitle, noticeWords } from './lib/notice-words.ts';
import { commandCostJob, COMMAND_COSTS_JOB } from './jobs/command-costs.ts';
import { foldCommandSource } from './lib/analytics/command-cost-source.ts';
import { FillFoldStore } from './lib/analytics/fill-fold-store.ts';
import { spentToday } from './lib/analytics/spent-today.ts';
import { steadyUsageReadings } from './jobs/steady-reads.ts';

const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

/** How often the budgets are measured. */
const BUDGET_TICK = milliseconds(60_000);
/** The slow backstop under the ingestion trigger: a pass is also owed after any turn that ended. */
const INGEST_BACKSTOP = milliseconds(15 * 60_000);
/** How long after a turn ended its ferret's last records are settled enough to read once. */
const INGEST_SETTLE_MS = 30_000;
/** How long after a Context or Time page was read the commands' background reader keeps out of its way. */
const PAGE_QUIET_MS = 5_000;

const hostTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The tighter of the two windows' headroom, in percent. */
function headroomOf(row: UsageAccountView | undefined): number | undefined {
  if (row === undefined) return undefined;
  const used = [row.fiveHourPercent, row.weeklyPercent].filter((value): value is number => value !== undefined);
  return used.length === 0 ? undefined : Math.max(0, 100 - Math.max(...used));
}

/**
 * Usage (§2.3): what each login spent and has left, and a pause at the owner's budget.
 *
 * NOTHING HERE SPENDS A FERRET. A pause is read by `start.decide` (a refusal that names the reset). The only ferrets Usage
 * ever stops are those on a login past its HARD limit, through Ferrets' own stop. The provider's key is never held, and
 * Usage does not need the Vault and cannot name a secret: a quota read names a LOGIN (Logins' `authorizeFetch`), and
 * Logins resolves the key from that login's own record and has the Vault place it on one request to an allowlisted host.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs, uses }) {
    const nowMs = (): number => kernel.clock.nowMs();

    // ── what a ferret's harness says it spent ────────────────────────────────────────────────────────────────────────
    // Ferrets owns which harness a ferret runs and reads that harness's usage (token counts only, never transcript text).
    // `undefined` is PARTIAL (an unknown ferret, a harness that is off, a reader that threw): an unreadable ferret is
    // never counted as a free one.
    const turnUsage: TurnUsageSource = {
      turns: async (ferret, since) => await needs.ferrets.turnUsage(ferret as FerretId, since as Instant | undefined),
    };

    // ── pricing: the owner's rate catalog, plus list prices once Logins publishes them whole ──────────────────────────────
    const pricingConfiguration = new StatePricingConfiguration(kernel.state);
    const catalogRates = async (): Promise<readonly AnalyticsPricingRate[]> =>
      modelCatalogPricingRates(await needs.logins.modelPrices());
    const pricingFeed = new HttpAnalyticsPricingFeed({
      fetcher: async (url, init) => await kernel.fetch.request(url, init),
      scheduleTimeout: (onTimeout, timeoutMs) => kernel.clock.after(milliseconds(timeoutMs), onTimeout),
    });
    const pricing = new AnalyticsPricingService(
      pricingConfiguration,
      pricingFeed,
      serialExecutor(),
      { now: () => kernel.clock.now() },
      { next: () => kernel.ids.mint('preview') },
      { modelCatalogRates: catalogRates },
    );
    const effectiveRates = async (): Promise<readonly AnalyticsPricingRate[]> => {
      const read = await pricingConfiguration.readPricing();
      if (read.kind !== 'read') throw new Error(read.message);
      return effectiveAnalyticsPricing(read.configuration.catalog, await catalogRates());
    };

    // ── insights: one row per stopped ferret, in a cache the kernel drops and the daemon rebuilds ─────────────────────────
    const opened = openAnalyticsIndexStore(kernel.state.sqlite(INSIGHTS_STATE));
    const outcomes = new Map<string, WatchedOutcome>();
    // The ferret's own documents say which model it was started on and how many turns it took, and a ferret converted
    // from v4 has no transcript this daemon can fold, so they are the only source of either. They cost two disk reads
    // a ferret, so the ingestion pass asks (`evidence`) only for the ferrets it is about to ingest, never for the fleet
    // it lists. v4 passed both through (`config.model`, `state.turn`); the transcript's own figures still win where a
    // fold reads them (`deriveAnalyticsSessionRecord`).
    const candidateFrom = (ferret: FerretSummary): AnalyticsIngestCandidate => ({
      id: ferret.id,
      agent: ferret.login ?? null,
      harness: ferret.harness,
      mode: ferret.role,
      label: ferret.name,
      cwd: ferret.folder,
      parent: ferret.parent ?? null,
      purpose: ferret.purpose ?? null,
      selectedModel: ferret.model ?? null,
      createdAt: ferret.createdAt,
      finishedAt: ferret.state === 'stopped' ? ferret.stateAt : null,
      status: ferret.state === 'stopped' ? endedStatus(ferret.cause, outcomes.get(ferret.id)) : 'running',
    });
    let ingestSoon: (() => void) | undefined;
    const ingestion = new AnalyticsIngestionService({
      candidates: {
        listCandidates: async () => (await needs.ferrets.list()).map(candidateFrom),
        evidence: async ferret => await needs.ferrets.ingestEvidence?.(ferret as FerretId),
        // The ferrets the archive took out of the live list (their rows stay: docs/session-archive.md). A Ferrets that names none
        // has no archive; one that names `undefined` has not read it yet, and Insights then deletes nothing.
        archived: () => (needs.ferrets.archivedFerrets === undefined ? [] : needs.ferrets.archivedFerrets()),
        // Which of the ids Insights is about to forget have a folder that is really gone (purged, or never held here).
        ...(needs.ferrets.foldersGone === undefined
          ? {}
          : {
              gone: async (ferrets: readonly string[]) =>
                await needs.ferrets.foldersGone?.(ferrets as readonly FerretId[]),
            }),
        // Read by id from the ferret's own documents (a read never brings it back); a purged ferret has none.
        candidate: async ferret => {
          const summary = await needs.ferrets.get(ferret as FerretId).catch(() => undefined);
          return summary === undefined ? undefined : candidateFrom(summary);
        },
      },
      folds: {
        foldFor: async (ferret, aliasGroups) =>
          foldAnalyticsTurns(await turnUsage.turns(ferret).catch(() => undefined), aliasGroups),
      },
      store: opened.store,
      pricing: effectiveRates,
      clock: { now: () => kernel.clock.now() },
      concurrency: 2,
      readsPerPass: 200,
      rebuildRequired: opened.rebuildRequired,
      trigger: {
        nudge: delayMs => {
          kernel.clock.after(milliseconds(delayMs), () => ingestSoon?.());
        },
      },
    });

    // ── budgets: measured each minute from each ferret's turns; a pause is a hold on a login ───────────────────────────────
    const sessions = new FerretBudgetSessions(needs.ferrets);
    const compactionHistory = new StateCompactionHistory(kernel.state);
    const pauses = new PausesStore(kernel.state);
    const reminderZone = new StateReminderZone(kernel.state, hostTimeZone);
    // Read as Usage starts, not waited for: `reportedTimeZone()` answers from memory, so no tick or notice has to fill it.
    void reminderZone.reported().catch(() => undefined);
    const told = new ToldStore(kernel.state);
    // The budget counts what Context's fold counts, read by the same background reader (built just below): one number everywhere.
    let readSpendCells: SpendMeterPorts['read'] = async () => new Map();
    const meter = new SpendMeter(
      {
        ferrets: async sinceMs => (await __walkGate('metered', ''), await sessions.metered(sinceMs)),
        read: async ferrets => (await __walkGate('read', ''), await readSpendCells(ferrets)),
        history: async ferret => await sessions.history(ferret),
        archived: sinceMs => sessions.archived(sinceMs),
      },
      {
        nowMs,
        sleep: async (ms, signal) => await kernel.clock.sleep(milliseconds(ms), signal),
        waitMs: METER_WAIT_MS,
        log: line => kernel.log.warn(line),
      },
    );
    let published: Readonly<Record<string, Pause>> = {};
    let pauseRecordDamaged = false;
    const budget = new BudgetService({
      config: async () => {
        const file = kernel.config.file(USAGE_CONFIG);
        // A file that is broken with no version ever accepted reads as "no budgets": that is not the owner's word, and it would switch
        // every limit off. The service then skips the tick and keeps what it holds (the port's own promise).
        if (file === undefined && kernel.config.fileState(USAGE_CONFIG).state === 'invalid')
          throw new Error('usage.yaml is broken and no version of it was ever accepted');
        return {
          // No file in effect says nothing about the owner's limits: no notice is closed on it (the notices' own rule).
          known: file !== undefined,
          ...(file?.timeZone === undefined ? {} : { timeZone: file.timeZone }),
          logins: budgetedLogins(file?.budgets ?? {}),
        };
      },
      hostTimeZone,
      meter,
      nowMs,
      sleep: async (ms, signal) => await kernel.clock.sleep(milliseconds(ms), signal),
      log: line => kernel.log.warn(line),
      republish: async () => {
        const holds = budget.holds();
        for (const [login, pause] of Object.entries(holds)) {
          if (published[login]?.level !== pause.level)
            kernel.events.publish(LoginPaused, { login, level: pause.level, period: pause.period });
        }
        for (const login of Object.keys(published))
          if (holds[login] === undefined) kernel.events.publish(LoginResumed, { login });
        published = holds;
      },
      liveSessions: async logins => (await __walkGate('live', ''), await sessions.live(logins)),
      stop: async (session, reason) => await sessions.stop(session, reason),
      recentSession: async logins => await sessions.recent(logins),
      alternative: async (login, holds) => {
        const list = await needs.logins.list().catch(() => undefined);
        const current = list?.logins.find(candidate => candidate.id === login);
        const usable = list?.logins.filter(
          candidate => candidate.disabled === undefined && candidate.harness === current?.harness,
        );
        return budgetAlternative(usable?.map(candidate => candidate.id) ?? [], login, nowMs(), holds);
      },
      notify: async (notice: BudgetNotice) => {
        const text = budgetNoticeText(
          notice,
          'fy',
          (await needs.logins.list().catch(() => undefined))?.machine ?? 'this machine',
          await reminderZone.reported(),
        );
        // THE OWNER'S ONE NOTICE: an Asks notice kept under the ref for life, so a retry or a restart never says it twice
        // (a failed raise throws: nothing is told yet, and the next tick tries again). Asks is a core piece: only a bare test
        // host has none, and then there is no agenda to put it on.
        await itemStands(
          async () =>
            await (await __walkGate('raise', notice.login), uses.asks.current())?.raise(
              {
                kind: 'notice',
                title: limitTitle(text.title, notice.login, notice.period),
                ...noticeWords(text.body),
                urgency: NOTICE_BUZZ_URGENCY,
                about: { kind: 'machine' },
                raisedBy: 'daemon',
              },
              { requestId: `usage.budget:${text.ref}`, raiseKey: RaiseKeySchema.parse(text.ref) },
            ),
        );
        kernel.events.publish(BudgetReached, {
          ref: text.ref,
          login: notice.login,
          period: notice.period,
          ferret: notice.anchor.id,
          title: text.title,
          summary: text.summary,
          body: text.body,
          limit: text.limit,
          resets: text.resets,
          stopped: notice.stopped.map(({ id, name }) => ({ id, name })),
        });
      },
      notices: {
        ...budgetNoticesOnAsks(() => uses.asks.current()),
        // A short roster of ferrets reads as "nothing spent": nothing is closed for that unless every record was read.
        complete: async () => (await needs.ferrets.rosterComplete?.()) === true,
      },
      remember: async holds => {
        await pauses.write(holds);
        pauseRecordDamaged = false;
      },
      told: { read: async () => (await __walkGate('told', ''), await told.read()), write: async keys => await told.write(keys) },
    });

    // ── quotas: watchers and the steady-read job share provider reads through the Vault ─────────────────────────────────
    const quota = new ProviderQuotaService({
      logins: async () => providerQuotaLogins(await needs.logins.list(), await needs.logins.presets()),
      authorizer: {
        send: async (loginId, variable, hosts, request, placement) =>
          await needs.logins.authorizeFetch(loginId as LoginId, variable, hosts, request, placement),
      },
      spend: new AnalyticsTranscriptSpend(ingestion, nowMs),
      saved: new StateProviderQuotas(kernel.state),
      clock: { nowMs },
    });
    const readings = steadyUsageReadings(kernel, needs.logins, quota);

    // ── the limits live panes prove: read from Ferrets' session documents each time, kept nowhere ────────────────────────────
    // A Ferrets that cannot say (the member is optional, or the read fails) proves no limit: the pane evidence only ever
    // ADDS a limit the provider's own reading did not show, so its absence is never a reason to fail a feed.
    const paneLimits = async (): Promise<readonly PaneLimitView[]> => {
      const rows = (await needs.ferrets.paneLimits?.().catch(() => undefined)) ?? [];
      return aggregatePaneLimits(rows, nowMs()).map(
        ({ login, runtime, notice, spend, retryAt }): PaneLimitView => ({
          ...(login === undefined ? {} : { login }),
          ...(runtime === undefined ? {} : { runtime }),
          notice,
          spend,
          ...(retryAt === undefined ? {} : { retryAt }),
        }),
      );
    };

    // ── the feed: one reading per daemon, shared by every reader ───────────────────────────────────────────────────────────
    const inner = new CachedUsageFeed(
      [
        new CredentialUsageSource({
          enabled: async () => true,
          credentials: async () => (await needs.logins.list()).logins,
          // The feed row of a login a pane proves spent says so (`atLimit`, `spend_limit`, `retryAt`).
          limits: async () =>
            new Map(
              (await paneLimits()).flatMap(limit =>
                limit.login === undefined
                  ? []
                  : [
                      [
                        limit.login,
                        {
                          notice: limit.notice,
                          spend: limit.spend,
                          ...(limit.retryAt === undefined ? {} : { retryAt: limit.retryAt }),
                        },
                      ] as const,
                    ],
              ),
            ),
        }),
      ],
      { now: nowMs },
    );
    const feed: UsageFeedPort = new WatchedUsageFeed(inner, () => quota);
    const feedView = async (port: UsageFeedPort): Promise<UsageFeedView> => {
      let accounts: readonly import('../contract/index.ts').AccountUsage[] | undefined;
      try {
        accounts = await port.accounts();
      } catch {
        accounts = undefined;
      }
      const at = port.snapshotAt();
      const rows = accounts ?? [];
      return {
        ...(at === undefined ? {} : { at: instantFromEpochMs(at) }),
        stale: at === undefined,
        accounts: rows.map(({ ok: _ok, ...row }) => ({
          ...row,
          ...(row.retryAt === null ? { retryAt: undefined } : {}),
        })) as UsageAccountView[],
      };
    };
    const snapshotOf = async (port: UsageFeedPort) => {
      try {
        const accounts = await port.accounts();
        const at = port.snapshotAt();
        return at === undefined ? undefined : { at, accounts };
      } catch {
        return undefined;
      }
    };
    const scraped = unattendedUsageFeed(feed);

    // ── performance: a window onto the daemon's own counters ───────────────────────────────────────────────────────────────
    const recorder = new PerformanceRecorder();
    // The kernel's own quarter-second tick, heard for as long as the daemon runs: a window opened by a profile finds the lag
    // and stalls of exactly the seconds it spans, and with none open the observer returns at once.
    kernel.lifecycle.onStop(feedLoopToProbe(kernel.loop, recorder));
    // The routes served, programs run and host file calls the kernel sees, by name and duration only.
    kernel.lifecycle.onStop(feedWorkToProbe(kernel.loop, recorder));
    // "Hot functions": the runtime's own stack sampler, started by the first profile and drained for as long as the daemon runs.
    const stackSampling = new ProfileStackSampling({
      start: async () => await JscStackSampler.start(),
      probe: recorder,
      every: (intervalMs, tick) => kernel.clock.every(milliseconds(intervalMs), tick),
    });
    const startProfile = (seconds: number) => {
      void stackSampling.ensure();
      return profiler.start(seconds);
    };
    const profiler = new PerformanceProfiler({
      recorder,
      gauges: new ProcessGauges(kernel.selfCounters),
      workers: [],
      clock: { now: nowMs },
      timers: {
        every: (intervalMs, tick) => kernel.clock.every(milliseconds(intervalMs), tick),
        after: (delayMs, fire) => kernel.clock.after(milliseconds(delayMs), fire),
      },
      context: {
        daemon: { version: manifest.version, platform: platform(), arch: process.arch, runtime: 'bun' },
        uptimeSeconds: () => Math.round(process.uptime()),
        fleet: async () => {
          const all = await needs.ferrets.list().catch(() => undefined);
          return all === undefined
            ? undefined
            : { sessions: all.length, running: all.filter(ferret => ferret.state !== 'stopped').length };
        },
        limitations: () => [
          'File operations are the host filesystem seam’s calls by method, with no path; calls made through a held directory, and the state and config stores (which use their own filesystem adapter), are not counted.',
          ...(platform() === 'linux'
            ? []
            : ['System-call counts and children’s CPU are read from /proc and exist on Linux only.']),
          ...(stackSampling.available
            ? []
            : ['The runtime has no stack sampler, or it has not started, so the CPU profile is empty.']),
          ...polledDirectoryLimitations(
            kernel.fileEvents.polled(),
            { home: kernel.paths.home() },
            kernel.fileEvents.polled()[0]?.everyMs ?? 0,
          ),
        ],
      },
      budgets: IDLE_DAEMON_BUDGETS,
      newId: () => kernel.ids.mint('profile'),
    });
    const performance = performanceHandlers({
      start: startProfile,
      view: id => profiler.view(id),
    });
    const pricingRoutes = pricingHandlers(pricing);
    const budgetSaveRoute = budgetSave(kernel.config);

    // ── the view others read ───────────────────────────────────────────────────────────────────────────────────────────────
    const pauseOf = (login: string): LoginPause | undefined => {
      const pause = budget.holds()[login];
      const id = LoginIdSchema.safeParse(login);
      return pause === undefined || !id.success
        ? undefined
        : { login: id.data, pause, phrase: pausePhrase(pause, reminderZone.reportedNow()) };
    };
    const budgetsView = async (): Promise<BudgetsView> => {
      // What is IN EFFECT comes from the kernel (the version in effect of usage.yaml), with the etag of the text on disk; the
      // meter gives only spend and level. Read together, before the meter is asked anything.
      // The etag FIRST, then the version in effect with no await between: `etag()` may wait for the file's reload, and the limits
      // read before it would be the older version paired with the newer text's etag (a lowered limit could go back up).
      const etag = await kernel.config.etag(USAGE_CONFIG);
      const inEffect = kernel.config.file(USAGE_CONFIG);
      return {
        limits: (inEffect?.budgets ?? {}) as BudgetsView['limits'],
        ...(inEffect?.timeZone === undefined ? {} : { timeZone: inEffect.timeZone }),
        ...(inEffect?.publicFeed === undefined ? {} : { publicFeed: inEffect.publicFeed }),
        etag,
        budgets: Object.keys(inEffect?.budgets ?? {}).flatMap(name => {
          const standing = budget.view(name);
          const pause = pauseOf(name);
          const login = LoginIdSchema.safeParse(name);
          return standing === undefined || !login.success
            ? []
            : [{ login: login.data, budget: standing, ...(pause === undefined ? {} : { pause }) }];
        }),
      };
    };

    /**
     * What a FERRET may know of the budgets: for each budgeted login its own lineage (itself and its helpers) runs on,
     * whether it is paused. Every measured figure is a sum over all ferrets on the login, so none of them is returned.
     */
    const ferretBudgetsView = async (caller: FerretId): Promise<FerretBudgetsView> => {
      const used = new Set(
        (await needs.ferrets.list().catch(() => []))
          .filter(ferret => ferret.login !== undefined && needs.ferrets.mayTouch(caller, ferret.id))
          .map(ferret => ferret.login),
      );
      return {
        budgets: Object.keys(kernel.config.file(USAGE_CONFIG)?.budgets ?? {}).flatMap(name => {
          const login = LoginIdSchema.safeParse(name);
          return login.success && used.has(name) ? [{ login: login.data, paused: pauseOf(name) !== undefined }] : [];
        }),
      };
    };

    // ── jobs ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
    kernel.jobs.add({
      id: 'usage-restore',
      schedule: { onceAfterStart: true },
      run: async () => {
        try {
          budget.restore(await pauses.read());
        } catch {
          // A damaged record of pauses reads as "unknown", never "none": starts on a budgeted login wait for one measure.
          pauseRecordDamaged = true;
        }
      },
    });
    kernel.jobs.add({
      id: 'usage-budget',
      schedule: { every: BUDGET_TICK },
      after: ['usage-restore'],
      run: async () => await budget.tick(),
    });
    // A budget edit applies now, not at the next minute: the config loading is the trigger today too.
    kernel.config.watch(USAGE_CONFIG, () => kernel.jobs.kick('usage-budget'));
    kernel.jobs.add({
      id: 'usage-ingest',
      schedule: { every: INGEST_BACKSTOP },
      run: async () => {
        await ingestion.ingest();
        kernel.events.publish(InsightsChanged, {});
        // What a session's commands cost is read once it is in the index: the sessions this pass wrote are due now.
        kernel.jobs.kick(COMMAND_COSTS_JOB);
      },
    });
    ingestSoon = () => kernel.jobs.kick('usage-ingest');

    const context = buildContext({
      kernel,
      ferrets: needs.ferrets,
      conversation: needs.conversation,
      rates: effectiveRates,
      packs: indexedPacks(opened.store),
    });
    readSpendCells = context.spendCells;

    // A Context or Time page being read: the commands' filler gives way while one is, and for a moment after.
    let pagesReading = 0;
    let pageReadAt = Number.NEGATIVE_INFINITY;
    const watchingPages =
      (handler: RouteHandler): RouteHandler =>
      async call => {
        pagesReading += 1;
        try {
          return await handler(call);
        } finally {
          pagesReading -= 1;
          pageReadAt = nowMs();
        }
      };
    const commandFiller = new CommandCostFiller({
      store: opened.commands,
      // A walk of old sessions reads past the shared fold cache: it must never push a page somebody is looking at out of it.
      source: foldCommandSource(context.readsOver(new FillFoldStore()), effectiveRates, nowMs),
      clock: { nowMs },
      yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
      viewing: () => pagesReading > 0 || nowMs() - pageReadAt < PAGE_QUIET_MS,
    });
    commandCostJob(kernel, commandFiller, () => ingestion.idle);

    // The last hour of the machine, one row every 30 seconds, in memory only (gone at a restart).
    const systemHistory = new SystemHistory();
    systemHistoryJob(kernel, systemHistory);

    const time = buildTime({
      kernel,
      ferrets: needs.ferrets,
      conversation: needs.conversation,
      rates: effectiveRates,
      costs: context.reads,
      meter: () => uses.terminals.current()?.callMeter,
    });

    const publicFeed = (): boolean => kernel.config.file(USAGE_CONFIG)?.publicFeed === true;
    const unrouted = (method: string, path: string): ApiResponse =>
      errorResponse(404, `There is no ${method} ${path}.`, 'not_found');

    return {
      routes: {
        'GET /v1/ferrets/:ferretId/context': watchingPages(context.handler),
        'GET /v1/ferrets/:ferretId/time': watchingPages(time.time),
        'GET /v1/ferrets/:ferretId/time/pack': watchingPages(time.pack),
        'GET /v1/ferrets/:ferretId/time/calls': watchingPages(time.calls),
        'GET /v1/ferrets/:ferretId/time/pack/calls': watchingPages(time.packCalls),
        'GET /v1/usage/cost': context.cost,
        'GET /v1/usage/system': systemHandler({
          nowMs,
          loop: kernel.loop,
          terminals: () => uses.terminals.current(),
          ferrets: needs.ferrets,
          history: systemHistory,
        }),
        'POST /v1/usage/time-zone': deviceTimeZoneHandler(reminderZone),
        'GET /usage': async call =>
          publicFeed()
            ? jsonResponse(
                await (async () => {
                  const snapshot = await snapshotOf(scraped);
                  return { at: snapshot?.at ?? 0, ready: snapshot !== undefined, accounts: snapshot?.accounts ?? [] };
                })(),
              )
            : unrouted(call.request.method, call.request.path),
        'GET /metrics': async call =>
          publicFeed()
            ? textResponse(renderUsageMetrics(await snapshotOf(scraped), nowMs()), 200, PROMETHEUS_CONTENT_TYPE)
            : unrouted(call.request.method, call.request.path),
        // The app polls this while a quota is on screen: somebody is looking, so a due provider quota may be read.
        'GET /v1/usage': async () => jsonResponse(await feedView(feed)),
        // The owner and a person read every login's measured budget; a FERRET reads only whether its own logins are paused.
        'GET /v1/usage/budgets': async call => {
          const caller = ferretOf(call);
          return jsonResponse(caller === undefined ? await budgetsView() : await ferretBudgetsView(caller));
        },
        // The owner and a person read the whole fleet; a FERRET reads its own lineage only (itself and its helpers, the
        // same `mayTouch` rule Ferrets applies to every other per-ferret read). The caller is the standing Gate admitted,
        // never a header or a query value.
        'GET /v1/usage/insights': async call => {
          const caller = ferretOf(call);
          const lineage =
            caller === undefined
              ? undefined
              : { mayRead: (ferret: string) => needs.ferrets.mayTouch(caller, ferret as FerretId) };
          // A question that did not ask for running ferrets reads nothing of them. One that did reads the registry's list and the
          // figures Context already holds, and never a transcript. A malformed `running` is refused here, before any of it.
          const live = wantsRunning(call.request)
            ? await insightsLive(
                {
                  ferrets: async () => await needs.ferrets.list(),
                  peek: context.peekSpend,
                  catalog: effectiveRates,
                  candidateFrom,
                },
                lineage?.mayRead ?? (() => true),
              )
            : undefined;
          return insightsAnswer(
            { index: () => ingestion.read() },
            call.request,
            (await needs.logins.list().catch(() => undefined))?.machine ?? null,
            lineage,
            live,
            // The pack of a ferret is read from the registry's live list AND the index's rows (which keep `parent` after a helper is
            // archived), narrowed to what this caller may read; a ferret caller is in its own pack even when it has no row yet.
            // A question that neither groups nor filters by `tree` and lists no rows reads no list and walks no chain.
            !insightsUsesTree(call.request)
              ? undefined
              : {
                  // A registry that cannot list now: the rows alone still answer (they keep `parent`).
                  members: [
                    ...(await needs.ferrets.list().catch(() => [] as readonly FerretSummary[]))
                      .filter(ferret => lineage?.mayRead(ferret.id) ?? true)
                      .map(ferret => ({
                        id: ferret.id as string,
                        parent: (ferret.parent as string | undefined) ?? null,
                      })),
                    ...(caller === undefined ? [] : [{ id: caller as string, parent: null }]),
                  ],
                  canSee: (id: string) => lineage?.mayRead(id) ?? true,
                  touches: (ancestor: string, ferret: string) =>
                    (lineage?.mayRead(ancestor) ?? true) &&
                    needs.ferrets.mayTouch(ancestor as FerretId, ferret as FerretId),
                },
          );
        },
        'PATCH /v1/usage/budget': async call => await budgetSaveRoute(call.request),
        // The same sessions, days and reach as the overview above, and what each kind of command cost over them.
        'GET /v1/usage/insights/commands': async call => {
          const caller = ferretOf(call);
          return commandInsightsAnswer(
            { index: () => ingestion.read(), commands: opened.commands, rulesVersion: COMMAND_COST_RULES_VERSION },
            call.request,
            caller === undefined
              ? undefined
              : { mayRead: ferret => needs.ferrets.mayTouch(caller, ferret as FerretId) },
          );
        },
        'GET /v1/usage/pricing': async () => await pricingRoutes.view(),
        'PATCH /v1/usage/pricing': async call => await pricingRoutes.patch(call.request),
        'POST /v1/usage/pricing/sync/preview': async call => await pricingRoutes.preview(call.request),
        'POST /v1/usage/pricing/sync/apply': async call => await pricingRoutes.apply(call.request),
        'POST /v1/diagnostics/profile': async call => await performance.start(call.request),
        'GET /v1/diagnostics/profile/:id': async call => await performance.read(call.params),
      },
      provides: {
        usage: {
          reminderTimeZone: () => reminderZone.current(),
          reportedTimeZone: () => reminderZone.reportedNow(),
          headroomPercent: async login => headroomOf((await feedView(feed)).accounts.find(row => row.agent === login)),
          feed: async read => await feedView(read.watched ? feed : scraped),
          paneLimits,
          sessionCostUsd: async session => {
            const micros = ingestion.costUsdMicrosOf(session);
            return micros === undefined ? undefined : micros / 1_000_000;
          },
          pauses: () => Object.keys(budget.holds()).flatMap(login => pauseOf(login) ?? []),
          pauseOf: login => pauseOf(login),
          budgets: async () => budgetsView(),
          quota: async login => {
            const live = quota.peek(login);
            if (live !== undefined) return live;
            const stored = await kernel.state.read(QUOTAS_STATE, login);
            return stored.ok ? stored.value?.reading : undefined;
          },
          readings,
          insights: async request =>
            insightsForPort(
              { index: () => ingestion.read() },
              request,
              (await needs.logins.list().catch(() => undefined))?.machine ?? null,
            ),
          spentToday: async request => {
            const read = ingestion.read();
            return spentToday(read.rows, request, read.now);
          },
          sessionSpend: context.sessionSpend,
          pricing: async () => await pricing.view(),
          patchPricing: async patch => await pricing.patch(patch),
          previewPricing: async request => await pricing.preview(request),
          applyPricing: async request => await pricing.apply(request),
          startProfile,
          profile: id => profiler.view(id),
        },
      },
      subscribers: {
        'logins.changed': ({ loginId, change }) => {
          inner.invalidate();
          quota.keysChanged();
          // Its quota is known before anybody looks or works on it (docs/provider-quotas.md).
          if (change === 'added') void quota.readAdded(loginId);
        },
        'vault.secrets-changed': () => void quota.readNewKeys(),
        // A ferret stopped while idle starts no `turn.ended`, so the index would wait for the 15 minute backstop to take its row: its
        // end is the signal. A revive (state not stopped, row held) is owed a pass too, to drop the old row.
        'ferrets.changed': change => ingestion.ferretChanged(change.ferret, change.state === 'stopped'),
      },
      hooks: {
        // A pause refuses a NEW start on its login with the sentence that names the reset. A start naming no login is
        // allowed here: Ferrets picks the login and asks again. A damaged record of pauses refuses a budgeted login's
        // start until one tick has measured, never reads as "nothing paused".
        'start.decide': input => {
          const login = input.login;
          if (login === undefined) return { allow: true };
          const pause = budget.holds()[login];
          if (pause !== undefined)
            return {
              allow: false,
              reason: `login "${login}" is paused: ${pausePhrase(pause, reminderZone.reportedNow())}`,
            };
          if (pauseRecordDamaged && kernel.config.file(USAGE_CONFIG)?.budgets?.[login] !== undefined) {
            return {
              allow: false,
              reason: `login "${login}" has a budget and the record of pauses is damaged; it is measured again within a minute`,
            };
          }
          return { allow: true };
        },
        // Logins' list and check show each login's standing against its budget; Logins cannot see Usage (Usage
        // needs Logins), so it asks here, and gets the very standing `GET /v1/usage/budgets` answers.
        'logins.budget:usage': {
          view: login => budget.view(login),
          names: login => {
            const { state } = kernel.config.fileState(USAGE_CONFIG);
            if (state === 'absent') return false;
            return state === 'valid' ? kernel.config.file(USAGE_CONFIG)?.budgets?.[login] !== undefined : undefined;
          },
        },
        // The same for a login's provider quota: its last reading, and a look at the ones due, which a read of the
        // Sign-ins list makes (docs/provider-quotas.md: "a screen being read").
        'logins.quota:usage': { peek: login => quota.peek(login), watch: async () => await quota.watch() },
        // Ferrets' live readout estimates a running compaction from how long this daemon's finished ones took, and
        // keeps each finished one here: the history is Usage's file (RULING #27, Q6), the readout only asks.
        'ferrets.compaction-history:usage': compactionHistory,
        // A turn ended: its ferret may now be finished, so a pass is owed after the records settle.
        'turn.ended': payload => {
          outcomes.set(payload.ferret, payload.outcome);
          kernel.clock.after(milliseconds(INGEST_SETTLE_MS), () => ingestSoon?.());
        },
      },
    };
  },
});

const __walkRow = process.env.WALK_HANG_ROW;
const __walkSeen: Record<string, number> = {};
async function __walkGate(what: string, login: string): Promise<void> {
  if (__walkRow === undefined) return;
  const n = (__walkSeen[what] = (__walkSeen[what] ?? 0) + 1);
  if (__walkRow === 'H1' && what === 'raise' && n === 1) {
    console.log('[walk] H1: the FIRST raise of the notice (' + login + ') never answers');
    await new Promise<void>(() => undefined);
  }
  if (__walkRow === 'H2' && what === 'read' && n === 1) {
    console.log('[walk] H2: the FIRST read of the ferrets amounts never answers');
    await new Promise<void>(() => undefined);
  }
  if (__walkRow === 'H3b' && what === 'metered') {
    await new Promise<void>(resolve => setTimeout(resolve, 6000));
    console.log('[walk] H3b: metered no. ' + String(n) + ' answered after 6 s');
  }
  if (__walkRow === 'H3' && (what === 'live' || what === 'told')) {
    await new Promise<void>(resolve => setTimeout(resolve, 6000));
    console.log('[walk] H3: read ' + what + ' no. ' + String(n) + ' answered after 6 s');
  }
}
