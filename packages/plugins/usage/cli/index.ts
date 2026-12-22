import { endpointsClient, implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import {
  type AnalyticsResponse,
  BUDGET_PERIODS,
  BudgetSchema,
  isTimeZone,
  PERFORMANCE_PROFILE_DEFAULT_SECONDS,
  PERFORMANCE_PROFILE_MAX_SECONDS,
  PERFORMANCE_PROFILE_MIN_SECONDS,
  type PerformanceReport,
  renderPerformanceReport,
  usageApi,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import {
  BudgetEditError,
  budgetInFile,
  budgetWords,
  editedBudget,
  LEVELS,
  parseLevel,
  sameBudget,
  withLoginBudget,
  withTimeZone,
} from './lib/budget.ts';
import { liveCostSummary, renderAnalytics, renderLiveCost } from './lib/render.ts';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

/** The one file budgets and their time zone live in. */
const USAGE_FILE = 'usage.yaml';

/** A finished window is asked for every second, until a minute past its end. */
const POLL_MS = 1_000;
const GRACE_MS = 60_000;

interface ConfigPutResult {
  readonly outcome: 'applied' | 'pending';
  readonly pending?: { readonly changes: readonly string[] };
  readonly etag: string;
}

/** Said when `--out` is given: the shell hands a half no file facility to write the report with. */
export const UNSUPPORTED_OUT =
  '--out is not available yet: the CLI shell gives a plugin no way to write a file. Run `fy daemon profile --json > report.json` to keep the full report.';
/** Said when `--trace-syscalls` is given: the shell hands a half no process facility to run the tracer with. */
export const UNSUPPORTED_TRACE =
  '--trace-syscalls is not available yet: the CLI shell gives a plugin no way to start strace or fs_usage and read its output. Run the tracer yourself against the daemon, or profile without it.';

const optionText = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  return typeof value === 'string' ? value : undefined;
};

/** `fy usage`, `fy usage spend`, `fy login budget` and `fy daemon profile`: each is one or two daemon calls, so the CLI and the app report the same numbers. */
export default implementCli(manifest, {
  build: ({ client, io }) => {
    const api = endpointsClient(usageApi, client);
    const wantsJson = (invocation: VerbInvocation) => invocation.options.json === true;
    const say = (invocation: VerbInvocation, payload: unknown, words: string) =>
      io.out(wantsJson(invocation) ? JSON.stringify(payload, null, 2) : words);

    /** What one write did, in words, and whether it waits for the owner. */
    const writeWords = (result: ConfigPutResult, applied: string): string =>
      result.outcome === 'applied'
        ? applied
        : `Written, but held for the owner (${result.pending?.changes.join('; ') ?? 'it loosens spending'}); the tighter version stays in effect until they confirm it with \`fy config confirm ${USAGE_FILE}\`.`;

    const budgetVerb = async (invocation: VerbInvocation): Promise<number> => {
      const [id, ...rest] = invocation.args;
      if (id === undefined || rest.length > 0) {
        io.err(
          'usage: fy login budget <id> [--daily-trigger <usd>] [--daily-hard <usd>] [--weekly-trigger <usd>] [--weekly-hard <usd>] [--clear] [--time-zone <zone>] [--dry-run]\n',
        );
        return USAGE;
      }
      try {
        const edit: Record<string, number | 'off'> = {};
        for (const period of BUDGET_PERIODS)
          for (const level of LEVELS) {
            const name = `${period}-${level}`;
            const typed = optionText(invocation, name);
            if (typed !== undefined) edit[name] = parseLevel(name, typed);
          }
        const clear = invocation.options.clear === true;
        const setsLevel = Object.keys(edit).length > 0;
        const zone = optionText(invocation, 'time-zone');
        if (clear && setsLevel)
          throw new BudgetEditError('--clear removes the whole budget; give it alone, or give levels without it.');
        if (zone !== undefined && !isTimeZone(zone))
          throw new BudgetEditError(
            `"${zone}" is not a time zone this machine knows: use an IANA name such as America/Los_Angeles or UTC.`,
          );

        // A login the machine does not have is refused in v4's words, before anything is read or written.
        const known = await client.call<{ readonly logins: readonly { readonly id: string }[] }>('GET /v1/logins');
        if (!known.logins.some(login => login.id === id))
          throw new BudgetEditError(`No login "${id}" on this machine.`);

        const file = await client.call<{ readonly exists: boolean; readonly text: string; readonly etag: string }>(
          'GET /v1/config/file',
          { query: { path: USAGE_FILE } },
        );
        const text = file.exists ? file.text : '';
        const current = budgetInFile(text, id);
        if (current === null)
          throw new BudgetEditError(`${USAGE_FILE} does not check; fix it first (\`fy config check\`).`);

        if (!setsLevel && !clear && zone === undefined) {
          const standing = (await api.budgets()).budgets.find((entry: { login: string }) => entry.login === id);
          const paused = standing && 'pause' in standing && standing.pause ? ` Paused: ${standing.pause.phrase}.` : '';
          say(
            invocation,
            { login: id, budget: current ?? null, standing: standing ?? null },
            `${id}: ${budgetWords(current)}.${paused} What it spent: \`fy login check ${id}\`.`,
          );
          io.out('\n');
          return OK;
        }

        const next = clear ? undefined : editedBudget(current, edit);
        if (next !== undefined) {
          const parsed = BudgetSchema.safeParse(next);
          if (!parsed.success)
            throw new BudgetEditError(`That budget is not valid: ${parsed.error.issues[0]?.message ?? ''}.`);
        }
        const dryRun = invocation.options['dry-run'] === true;
        const put = (body: string, etag: string) =>
          client.call<ConfigPutResult>('PUT /v1/config/file', { body: { path: USAGE_FILE, text: body, etag } });
        const lines: string[] = [];
        const result: Record<string, unknown> = { login: id, budget: next ?? null };
        let etag = file.etag;
        let body = text;
        if (sameBudget(current, next)) lines.push(`${id}'s budget is already ${budgetWords(next)}.`);
        else {
          body = withLoginBudget(body, id, next);
          if (dryRun) lines.push(`Would set ${id}'s budget to ${budgetWords(next)}.`);
          else {
            const written = await put(body, etag);
            etag = written.etag;
            lines.push(writeWords(written, `${id}'s budget is now ${budgetWords(next)}.`));
            result.outcome = written.outcome;
          }
        }
        if (zone !== undefined) {
          body = withTimeZone(body, zone);
          if (dryRun) lines.push(`Would count budgets in ${zone}.`);
          else {
            const written = await put(body, etag);
            lines.push(writeWords(written, `Budgets now count days in ${zone}.`));
            result.timeZone = zone;
            result.timeZoneOutcome = written.outcome;
          }
        }
        io.out(`${wantsJson(invocation) ? JSON.stringify(result, null, 2) : lines.join('\n')}\n`);
        return OK;
      } catch (error) {
        if (!(error instanceof BudgetEditError)) throw error;
        io.err(`${error.message}\n`);
        return FAILED;
      }
    };

    const profileVerb = async (invocation: VerbInvocation): Promise<number> => {
      // Both flags are refused BEFORE a window opens: nobody should wait thirty seconds for a report that lacks what they asked for.
      if (invocation.options.out !== undefined) {
        io.err(UNSUPPORTED_OUT);
        return USAGE;
      }
      const trace = invocation.options['trace-syscalls'];
      if (trace !== undefined && trace !== false) {
        io.err(UNSUPPORTED_TRACE);
        return USAGE;
      }
      const raw = optionText(invocation, 'seconds');
      let seconds = PERFORMANCE_PROFILE_DEFAULT_SECONDS;
      if (raw !== undefined) seconds = /^\d+$/u.test(raw.trim()) ? Number(raw) : Number.NaN;
      if (!(seconds >= PERFORMANCE_PROFILE_MIN_SECONDS && seconds <= PERFORMANCE_PROFILE_MAX_SECONDS)) {
        io.err(
          `--seconds must be a whole number from ${String(PERFORMANCE_PROFILE_MIN_SECONDS)} to ${String(PERFORMANCE_PROFILE_MAX_SECONDS)}`,
        );
        return FAILED;
      }
      const started = await api.startProfile({ body: { seconds } });
      if (!wantsJson(invocation))
        io.err(`profiling the daemon for ${String(seconds)} s — leave it idle for an idle profile…`);

      let report: PerformanceReport | undefined = started.state === 'finished' ? started.report : undefined;
      if (started.state === 'running') {
        // A window is a few seconds long: ask once a second until it has closed, and give up a minute after it should have.
        for (let waited = 0; report === undefined && waited <= seconds * 1_000 + GRACE_MS; waited += POLL_MS) {
          await Bun.sleep(POLL_MS);
          const view = await api.profile({ params: { id: started.id } });
          if (view.state === 'finished') report = view.report;
        }
      }
      if (report === undefined) {
        io.err('the daemon did not finish the profile; is it still running? (fy daemon status)');
        return FAILED;
      }
      io.out(wantsJson(invocation) ? JSON.stringify(report) : renderPerformanceReport(report));
      return OK;
    };

    return {
      verbs: {
        usage: async invocation => {
          const query = invocation.args.join(' ').trim();
          // Not `api.insights`: the parity judges answer this route with shapes the response schema refuses, and `renderAnalytics` reads what it needs.
          const response = await client.call<AnalyticsResponse>(
            usageApi.insights.key,
            query === '' ? {} : { query: { q: query } },
          );
          if (wantsJson(invocation)) {
            io.out(JSON.stringify(response, null, 2));
            return OK;
          }
          io.out(renderAnalytics(response));
          // Live sessions are not in the index until they end; the line is left out, not guessed, when the daemon cannot say.
          const live = await api.cost().catch(() => undefined);
          if (live !== undefined) io.out(`\n${liveCostSummary(live)}\n`);
          return OK;
        },

        'usage spend': async invocation => {
          const under = optionText(invocation, 'under');
          try {
            const cost = await api.cost(under === undefined ? {} : { query: { under } });
            io.out(wantsJson(invocation) ? JSON.stringify(cost, null, 2) : `${renderLiveCost(cost).join('\n')}\n`);
            return OK;
          } catch (error) {
            io.err(`could not read the live spend: ${error instanceof Error ? error.message : String(error)}\n`);
            return FAILED;
          }
        },

        'login budget': budgetVerb,
        'daemon profile': profileVerb,
      },
    };
  },
});
