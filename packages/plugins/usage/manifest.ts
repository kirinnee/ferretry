import {
  ACTIONS_ROW_SLOT,
  COMPACTION_HISTORY_KEY,
  CompactionHistoryHook,
  FerretsChanged,
  FerretsPort,
  StartDecide,
} from '@ferretry/core-ferrets/contract';
import { SecretsChanged } from '@ferretry/core-vault/contract';
import { definePlugin, panel, route, screen, settable, settingsTab, verb } from '@ferretry/kernel/manifest';
import { audit, cap } from '@ferretry/core-gate/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { ConversationPort, TurnEnded } from '@ferretry/plugin-conversation/contract';
import { LessonsPort } from '@ferretry/plugin-lessons/contract';
import { TerminalsPort } from '@ferretry/plugin-terminals/contract';
import {
  LOGIN_METER_SLOT,
  LoginChanged,
  LoginsBudget,
  LoginsPort,
  LoginsQuota,
} from '@ferretry/plugin-logins/contract';
import {
  BudgetReached,
  COMPACTION_HISTORY_STATE,
  INSIGHTS_STATE,
  InsightsChanged,
  LoginPaused,
  LoginResumed,
  PAUSE_TOLD_STATE,
  REMINDER_ZONE_STATE,
  PAUSES_STATE,
  PRICING_CHANGED_AUDIT,
  PRICING_STATE,
  PRICING_SYNCED_AUDIT,
  PROFILE_STARTED_AUDIT,
  QUOTAS_STATE,
  USAGE_CONFIG,
  USAGE_READ_MODELS,
  USAGE_WORDS,
  UsagePort,
} from './contract/index.ts';

const none = (why: string) => ({ none: why }) as const;

/**
 * Usage (§2.3): knows what each login spent and has left, and pauses spending at your budget.
 *
 * Routes are today's `usage` feed, `analytics`, `analytics-pricing` and `performance` mounts, descriptor fields
 * unchanged (`capability` stays absent: today's are ungoverned beyond their credential minimum). Paths holding the
 * replaced word `analytics` move under `/v1/usage/…` (route path rule, TEAM-RULES); each is one line in
 * `descriptor-parity-changes.tsv`. `GET /v1/usage/budgets` is new: it answers what the credentials list answered about a
 * login's budget standing, now that Logins cannot import Usage.
 *
 * `GET /usage` and `GET /metrics` were `available: publicFeed`; a pure-data manifest cannot hold that function, so both
 * are declared and the handler answers exactly what an unrouted path answers while `publicFeed` (usage.yaml) is off.
 *
 * Nothing here spends a ferret: a pause is read by `start.decide` (a refusal that names the reset), and the only
 * ferrets Usage ever stops are those on a login past its hard limit, after an interrupt, through Ferrets' own stop.
 */
export default definePlugin({
  id: 'usage',
  title: 'Usage',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],
  words: USAGE_WORDS,

  needs: { ferrets: FerretsPort, conversation: ConversationPort, logins: LoginsPort },
  // The Context view's "Suggest lesson" files a suggestion through Lessons' own route; without Lessons the call is refused.
  // Calls (Time) reads the call meter of Terminals; without Terminals, or on a daemon with no meter, CPU and memory are not shown.
  uses: { lessons: LessonsPort, terminals: TerminalsPort, asks: AsksPortV2 },
  provides: { usage: UsagePort },

  actions: {
    routes: [
      // A reminder fact only: budget timeZone never moves. Normal fleet.use/unlock, no extra step-up.
      route('POST /v1/usage/time-zone', {
        naturallyIdempotent:
          'sets only the reported reminder zone in runtime state; repeating the same report writes nothing',
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a device reports its own IANA time zone; no grant, config or budget moves' },
        guard: none('an IANA time-zone name only'),
      }),
      route('GET /usage', {
        minimum: 'none',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the feed, served only while the machine opted in' },
        guard: none('account labels and quota percentages only'),
      }),
      route('GET /metrics', {
        minimum: 'none',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the feed, served only while the machine opted in' },
        guard: none('account labels and quota percentages only'),
      }),
      route('GET /v1/usage', {
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the feed' },
        guard: none('account labels and quota percentages only'),
      }),
      route('GET /v1/usage/budgets', {
        minimum: 'authenticated',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of budget standing' },
        guard: none(
          'a ferret reads whether its own logins are paused; the owner reads login ids, dollars and reset times',
        ),
      }),
      route('GET /v1/usage/insights', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the index' },
        guard: none('rows carry labels and working directories of ferrets, never pane or page text'),
      }),
      route('GET /v1/usage/insights/commands', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the index' },
        guard: none(
          'counts, milliseconds, dollar estimates and fixed group words per period; no command, path or tool name, and a ferret reads its own lineage only',
        ),
      }),
      route('GET /v1/ferrets/:ferretId/context', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: "a read of a ferret's own token numbers" },
        guard: none(
          "token counts, sizes, prices and short item names; every name was cut and masked by Conversation's reader before it left",
        ),
      }),
      route('GET /v1/ferrets/:ferretId/time', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: "a read of a ferret's own times and token cost" },
        guard: none(
          "milliseconds, fixed kind words and the short names Context already shows; no command line, message text or path ever left Conversation's reader",
        ),
      }),
      route('GET /v1/ferrets/:ferretId/time/pack', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: "a read of a lead's and its helpers' times and token cost" },
        guard: none(
          'milliseconds, fixed kind words and the names Ferrets already shows; a ferret reads its own lineage only, no command line, message text or path',
        ),
      }),
      route('GET /v1/ferrets/:ferretId/time/pack/calls', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: "a read of a lead's and its helpers' command times and machine numbers" },
        guard: none(
          "milliseconds, the call meter's closed program words and CPU and memory numbers (at least) added up over the pack; no command line, argument, path or name; a ferret reads its own lineage only",
        ),
      }),
      route('GET /v1/ferrets/:ferretId/time/calls', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: "a read of a ferret's own call times and machine numbers" },
        guard: none(
          "milliseconds, fixed group words, the tool names Time already shows, and the call meter's CPU and memory numbers (at least); no command line, argument or path; a ferret reads its own lineage only",
        ),
      }),
      route('GET /v1/usage/cost', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read of token counts and estimated prices, from figures already held in memory' },
        guard: none('ferret names, login names and dollar estimates; no transcript text'),
      }),
      // A PERSON's read, and a ferret gets 403: the answer names every ferret and the machine's totals.
      route('GET /v1/usage/system', {
        minimum: 'operator',
        caller: 'person',
        capability: cap('fleet', 'use'),
        noStore: true,
        audit: { skip: 'a read of numbers the daemon already holds in memory; nothing changes' },
        guard: none(
          'the kernel’s last machine reading, ferret names and memory numbers; no command, path or process name',
        ),
      }),
      route('GET /v1/usage/pricing', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the rate catalog' },
        guard: none('rates only'),
      }),
      route('PATCH /v1/usage/pricing', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { record: PRICING_CHANGED_AUDIT },
        guard: none('rates only'),
      }),
      route('PATCH /v1/usage/budget', {
        naturallyIdempotent:
          "it sets the named login's budget (or the time zone) to the value given, so the same save again leaves it as it is; a repeat that carries `from` is answered 409 the second time (what it began from is no longer what is in effect), which is harmless: nothing is written",
        minimum: 'operator',
        // A person's: a ferret and a warden are refused `owner_only` by Gate before the body is read, and the writer holds
        // anything that loosens. The same grant `PUT /v1/config/file` asks of `usage.yaml` (`fleet.configure`).
        caller: 'person',
        capability: cap('fleet', 'configure'),
        noStore: true,
        audit: audit('fleet.configured'),
        guard: none('the answer names logins, dollar limits, an etag and sentences about what waits; never a secret'),
      }),
      route('POST /v1/usage/pricing/sync/preview', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a preview changes nothing; it is held in memory for ten minutes' },
        guard: none('rates only'),
      }),
      route('POST /v1/usage/pricing/sync/apply', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { record: PRICING_SYNCED_AUDIT },
        guard: none('rates only'),
      }),
      route('POST /v1/diagnostics/profile', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { record: PROFILE_STARTED_AUDIT },
        guard: none('the report names no content: paths and commands are reduced to their shape'),
      }),
      route('GET /v1/diagnostics/profile/:id', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of a report' },
        guard: none('the report names no content: paths and commands are reduced to their shape'),
      }),
    ],
    cli: [
      verb('usage', {
        summary: 'query the insights index: spend, tokens, duration and outcome rates',
        args: [
          {
            name: 'query',
            help: 'the analytics query; omit it for every session, ungrouped',
            optional: true,
            variadic: true,
          },
        ],
        options: [{ flag: '--json', help: 'print the protocol response instead of the terminal table' }],
      }),
      verb('usage spend', {
        summary:
          'what live sessions spent over the last hour, day and week, per session, lead (with its helpers), sign-in and model: an API-equivalent estimate at list prices',
        options: [
          { flag: '--under <ferret>', help: 'only this ferret and everything below it' },
          { flag: '--json', help: 'print the protocol response instead of the terminal table' },
        ],
      }),
      verb('login budget', {
        summary:
          "show or set a sign-in's daily and weekly spend budget: past the trigger nothing new starts on it, past the hard limit its ferrets are stopped",
        args: [{ name: 'id', help: 'the login' }],
        options: [
          { flag: '--daily-trigger <usd>', help: 'stop routing to it once it spends this much today (or "off")' },
          { flag: '--daily-hard <usd>', help: 'also stop its ferrets once it spends this much today (or "off")' },
          { flag: '--weekly-trigger <usd>', help: 'stop routing to it once it spends this much this week (or "off")' },
          { flag: '--weekly-hard <usd>', help: 'also stop its ferrets once it spends this much this week (or "off")' },
          { flag: '--clear', help: 'remove the whole budget' },
          {
            flag: '--time-zone <zone>',
            help: 'the IANA zone days and weeks are counted in, for every budget on this machine',
          },
          { flag: '--dry-run', help: 'show what would change, and change nothing' },
          { flag: '--json', help: 'print the outcome as JSON' },
        ],
      }),
      verb('daemon profile', {
        summary:
          'measure what the daemon spends its time on for a few seconds: CPU, event-loop stalls, hot code, child processes, timers, routes and files',
        args: [],
        options: [
          { flag: '--seconds <n>', help: 'how long to measure (5 to 300; default 30)' },
          {
            flag: '--trace-syscalls',
            help: "also trace the daemon's system calls from outside (strace on Linux, sudo fs_usage on macOS)",
          },
          { flag: '--out <file>', help: 'also write the full report as JSON to this file, to send' },
          { flag: '--json', help: 'print the protocol document instead of the readable report' },
        ],
      }),
    ],
  },

  ui: {
    screens: [
      screen('insights', { path: 'insights', nav: { label: 'Insights', icon: 'chart', order: 70 } }),
      screen('insights-query', { path: 'insights/query' }),
      screen('insights-system', { path: 'insights/system' }),
    ],
    panels: [
      // The account's quota on a ferret's row in the list (v4 shows no quota in a top bar), and a ferret's own insights.
      panel('ferrets.list-row-mark', { id: 'quota', order: 70 }),
      panel('ferret.side', { id: 'insights', order: 70 }),
      // Info › Usage (context, turns, tokens, cost and the login's quota), and, on a computer's first page, its Usage places.
      panel('ferret.side', { id: 'usage', order: 65 }),
      // Context: where a ferret's, or its pack's, tokens went, turn by turn; an instance tab from "+" and the ferret menu's "Open Context".
      panel('ferret.side', { id: 'context', order: 66 }),
      panel(ACTIONS_ROW_SLOT, { id: 'context-row', order: 66 }),
      // Time: where one ferret's time and token cost went, as a timeline; opened like Context (from "+" and the ferret menu's "Open Time").
      panel('ferret.side', { id: 'time', order: 67 }),
      panel(ACTIONS_ROW_SLOT, { id: 'time-row', order: 67 }),
      // A computer's first page (HOME_SLOTS): what was spent and how the computer is. (The logins held by their budget are Logins’ line.)
      panel('home.today', { id: 'spent', order: 10 }),
      panel('home.today', { id: 'computer', order: 20 }),
      // Why a ferret a budget stopped is stopped (login, limit, spent, when it ends), right after the Warden's "who stopped it" (21).
      panel('ferret.toolbar', { id: 'budget-stop', order: 22 }),
      // Under a login's quota bars in Logins' Sign-ins tab: where it stands against its spend budget (`logins.login-meter`).
      panel(LOGIN_METER_SLOT, { id: 'login-budget', order: 10 }),
      // The account's quota on the composer's context row.
      panel('composer.tools', { id: 'composer-quota', order: 90 }),
    ],
    // What a person can change by asking a ferret (`fy setting`): a key of `usage.yaml`. Any change of it waits for the owner.
    settables: [
      settable('usage.time-zone', {
        where: 'computer',
        title: 'Time zone of budgets',
        says: ['time', 'zone', 'timezone', 'budget', 'midnight', 'day', 'reset'],
        value: { kind: 'named', maxLength: 64 },
        note: 'Write it like America/Los_Angeles. A day and a week of a budget begin in it.',
        stored: { file: 'usage.yaml', key: ['timeZone'] },
        page: { tab: 'budgets' },
      }),
    ],
    settings: [
      settingsTab('budgets', { icon: 'wallet', group: 'agents', label: 'Budgets', order: 70 }),
      settingsTab('model-pricing', { icon: 'coins', group: 'advanced', label: 'Model pricing', order: 71 }),
      settingsTab('performance', { icon: 'activity', group: 'health', label: 'Performance', order: 72 }),
    ],
  },

  data: {
    state: [
      PAUSES_STATE,
      PAUSE_TOLD_STATE,
      REMINDER_ZONE_STATE,
      PRICING_STATE,
      QUOTAS_STATE,
      INSIGHTS_STATE,
      COMPACTION_HISTORY_STATE,
    ],
    config: [USAGE_CONFIG],
    readModels: USAGE_READ_MODELS,
    publishes: [LoginPaused, LoginResumed, InsightsChanged, BudgetReached],
    // A login added, removed, signed in or out, or switched: the feed's next read probes again rather than serving the old accounts (J-0028).
    // `ferrets.changed`: a ferret that stopped is owed an index pass within the settle time, whatever it was doing when it stopped.
    // `vault.secrets-changed`: a login's key may be a new one, so a refusal of the old one is asked again at once.
    subscribes: [LoginChanged, FerretsChanged, SecretsChanged],
  },

  // `ferrets.compaction-history` is the one taker: Usage keeps how long compactions take (F-0130) and fills the hook.
  hooks: {
    takes: [
      { hook: StartDecide },
      { hook: TurnEnded },
      { hook: LoginsBudget, key: 'usage' },
      { hook: LoginsQuota, key: 'usage' },
      { hook: CompactionHistoryHook, key: COMPACTION_HISTORY_KEY },
    ],
  },

  doctor: ['usage-meter'],

  // Provider quota endpoints, each read with the login's own key (never the harness's sign-in files) and only when
  // somebody watches. The owner-configured pricing sources, a LiteLLM key-info host and a Moonshot mainland host are
  // addressed by the owner's own config, not by this list: a declared GAP until the kernel resolves dynamic entries
  // (as it does for Connections' relay host), recorded in the port's report.
  permissions: {
    roots: [],
    network: [
      'api.anthropic.com',
      'chatgpt.com',
      'api.z.ai',
      'www.minimax.io',
      'api.deepseek.com',
      'api.moonshot.ai',
      'openrouter.ai',
      'ai-gateway.vercel.sh',
    ],
    spawn: [],
    secrets: [],
    // The daemon's own system-call count and reaped children's CPU, for `fy daemon profile`: `/proc/self/{io,stat}` only.
    selfCounters: true,
    // The directories the host polls instead of watching, so a report says what a platform watcher could not do.
    fileEvents: true,
  },
});
