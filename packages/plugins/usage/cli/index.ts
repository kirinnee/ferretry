import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import {
  fileProblemInTerminal,
  terminalLine,
  heldSaveInTerminal,
  replacedWaitingWords,
  savedBesideWaitingInTerminal,
  waitingInTerminal,
} from '@ferretry/kernel/contract';
import {
  type AnalyticsResponse,
  type BudgetSaveAnswer,
  BudgetSaveAnswerSchema,
  type BudgetsView,
  type LiveCost,
  isTimeZone,
  PERFORMANCE_PROFILE_DEFAULT_SECONDS,
  PERFORMANCE_PROFILE_MAX_SECONDS,
  PERFORMANCE_PROFILE_MIN_SECONDS,
  type PerformanceProfileView,
  PerformanceProfileViewSchema,
  type PerformanceReport,
  renderPerformanceReport,
  BudgetSchema,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { BudgetEditError, budgetOfStanding, budgetWords, editedBudget, parseLevel, sameBudget } from './lib/budget.ts';
import { liveCostSummary, renderLiveCost } from './lib/cost-render.ts';
import { renderAnalytics } from './lib/render.ts';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

/** The one file budgets and their time zone live in. */
const USAGE_FILE = 'usage.yaml';

/** How often a finished window is asked for, and how long past its end before giving up. */
const POLL_MS = 1_000;
const GRACE_MS = 60_000;

/**
 * GAP(app-shell): `CliContext` does not carry the binary name (single-sourced in `packages/cli/package.json`), as the other
 * plugin halves say; every sentence below names the program through this one constant, never in its own text.
 */
const BINARY_NAME = 'fy';

/** Said when `--out` is given: the shell hands a half no file facility to write the report with. */
export const UNSUPPORTED_OUT =
  '--out is not available yet: the CLI shell gives a plugin no way to write a file. Run `fy daemon profile --json > report.json` to keep the full report.';
/** Said when `--trace-syscalls` is given: the shell hands a half no process facility to run the tracer with. */
export const UNSUPPORTED_TRACE =
  '--trace-syscalls is not available yet: the CLI shell gives a plugin no way to start strace or fs_usage and read its output. Run the tracer yourself against the daemon, or profile without it.';

const wantsJson = (invocation: VerbInvocation): boolean => invocation.options.json === true;
const optionText = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  return typeof value === 'string' ? value : undefined;
};

/**
 * Usage (cli half): `fy usage`, `fy login budget` and `fy daemon profile`. Each verb is one or two daemon calls; the query
 * language, the pricing and the measurement all live in the daemon, so the CLI and the app report the same numbers.
 */
export default implementCli(manifest, {
  build: ({ client, io }) => {
    const usage = (line: string): number => {
      io.err(`usage: ${line}\n`);
      return USAGE;
    };

    /** What waits in `usage.yaml`, from the daemon's status; empty when it cannot say. */
    const waitingSentences = async (): Promise<readonly string[]> =>
      await client
        .call<{ readonly pending: readonly { readonly path: string; readonly changes: readonly string[] }[] }>(
          'GET /v1/config/status',
          {},
        )
        .then(status => status.pending.find(item => item.path === USAGE_FILE)?.changes ?? [])
        .catch(() => []);

    return {
      verbs: {
        usage: async invocation => {
          const query = invocation.args.join(' ').trim();
          const response = await client.call<AnalyticsResponse>('GET /v1/usage/insights', {
            ...(query === '' ? {} : { query: { q: query } }),
          });
          if (wantsJson(invocation)) {
            io.out(JSON.stringify(response, null, 2));
            return OK;
          }
          io.out(renderAnalytics(response));
          // Live sessions are not in the index until they end: one more line, from the same folds the Context view reads. It
          // is left out, not guessed, when the daemon cannot say.
          const live = await client.call<LiveCost>('GET /v1/usage/cost').catch(() => undefined);
          if (live !== undefined) io.out(`\n${liveCostSummary(live)}\n`);
          return OK;
        },

        'usage spend': async invocation => {
          const under = optionText(invocation, 'under');
          try {
            const cost = await client.call<LiveCost>('GET /v1/usage/cost', {
              ...(under === undefined ? {} : { query: { under } }),
            });
            io.out(wantsJson(invocation) ? JSON.stringify(cost, null, 2) : `${renderLiveCost(cost).join('\n')}\n`);
            return OK;
          } catch (error) {
            io.err(`could not read the live spend: ${error instanceof Error ? error.message : String(error)}\n`);
            return FAILED;
          }
        },

        'login budget': async invocation => {
          const [id, ...rest] = invocation.args;
          if (id === undefined || rest.length > 0)
            return usage(
              `${BINARY_NAME} login budget <id> [--daily-trigger <usd>] [--daily-hard <usd>] [--weekly-trigger <usd>] [--weekly-hard <usd>] [--clear] [--time-zone <zone>] [--dry-run]`,
            );
          try {
            const flag = (name: string): number | 'off' | undefined => {
              const text = optionText(invocation, name);
              return text === undefined ? undefined : parseLevel(name, text);
            };
            const edit = {
              dailyTrigger: flag('daily-trigger'),
              dailyHard: flag('daily-hard'),
              weeklyTrigger: flag('weekly-trigger'),
              weeklyHard: flag('weekly-hard'),
              clear: invocation.options.clear === true,
            };
            const setsLevel = [edit.dailyTrigger, edit.dailyHard, edit.weeklyTrigger, edit.weeklyHard].some(
              value => value !== undefined,
            );
            const zone = optionText(invocation, 'time-zone');
            if (edit.clear && setsLevel)
              throw new BudgetEditError('--clear removes the whole budget; give it alone, or give levels without it.');
            if (zone !== undefined && !isTimeZone(zone))
              throw new BudgetEditError(
                `"${zone}" is not a time zone this machine knows: use an IANA name such as America/Los_Angeles or UTC.`,
              );

            // A login the machine does not have is refused in v4's words, before anything is read or written. The list is
            // the daemon's own (Logins' port, the same one Usage reads), not a file.
            const known = await client.call<{ readonly logins: readonly { readonly id: string }[] }>('GET /v1/logins');
            if (!known.logins.some(login => login.id === id))
              throw new BudgetEditError(`No login "${id}" on this machine.`);

            // IN EFFECT: the standing the daemon meters by, never the text on disk (a waiting raise would look like today's value).
            const view = await client.call<BudgetsView>('GET /v1/usage/budgets');
            const standing = view.budgets.find(entry => entry.login === id);
            const current = budgetOfStanding(standing?.budget);

            if (!setsLevel && !edit.clear && zone === undefined) {
              const waitingNow = await waitingSentences();
              io.out(
                wantsJson(invocation)
                  ? JSON.stringify(
                      { login: id, budget: current ?? null, standing: standing ?? null, waiting: waitingNow },
                      null,
                      2,
                    )
                  : `${id}: ${budgetWords(current)}.${standing?.pause === undefined ? '' : ` Paused: ${standing.pause.phrase}.`} What it spent: \`${BINARY_NAME} login check ${id}\`.${
                      waitingNow.length === 0
                        ? ''
                        : `\n${waitingInTerminal({ file: USAGE_FILE, binary: BINARY_NAME, sentences: waitingNow })}`
                    }`,
              );
              io.out('\n');
              return OK;
            }

            const next = editedBudget(current, edit);
            if (next !== undefined) {
              const parsed = BudgetSchema.safeParse(next);
              if (!parsed.success)
                throw new BudgetEditError(`That budget is not valid: ${parsed.error.issues[0]?.message ?? ''}.`);
            }
            const zoneNow = standing?.budget?.timeZoneSet === true ? standing.budget.timeZone : "the host's own zone";
            const dryRun = invocation.options['dry-run'] === true;
            const lines: string[] = [];
            const result: Record<string, unknown> = { login: id, budget: current ?? null };
            let waits = false;
            let problem = false;

            /** One call of the route, or the sentence that says it was not made and where the login STILL stands. */
            const save = async (
              body: Record<string, unknown>,
              what: string,
              isZone: boolean,
            ): Promise<BudgetSaveAnswer | undefined> => {
              try {
                return BudgetSaveAnswerSchema.parse(await client.call('PATCH /v1/usage/budget', { body }));
              } catch (error) {
                if (error instanceof BudgetEditError) throw error;
                lines.push(
                  // The daemon's words are made safe for one line first: nothing a file or a ferret wrote may move the cursor.
                  `${what} was NOT saved: ${terminalLine(error instanceof Error ? error.message : String(error))}\n${isZone ? `Budgets still count days in ${zoneNow}.` : `${id}'s budget is STILL ${budgetWords(current)}.`}`,
                );
                if (isZone) result.timeZoneOutcome = 'failed';
                else {
                  result.outcome = 'failed';
                  result.waiting = [];
                  result.replaced = [];
                  result.problem = false;
                }
                waits = true;
                return undefined;
              }
            };
            /** What one answer says beyond "saved": what still waits, what it replaced, whether the file has a problem. */
            const around = (answer: BudgetSaveAnswer): void => {
              if (answer.outcome === 'applied' && answer.waiting.length > 0)
                lines.push(
                  savedBesideWaitingInTerminal({ file: USAGE_FILE, binary: BINARY_NAME, sentences: answer.waiting }),
                );
              const replaced = replacedWaitingWords(answer.replaced);
              if (replaced !== '') lines.push(replaced);
              if (answer.problem) lines.push(fileProblemInTerminal({ file: USAGE_FILE, binary: BINARY_NAME }));
              waits ||= answer.outcome === 'pending';
              problem ||= answer.problem;
            };

            if (setsLevel || edit.clear) {
              if (dryRun) {
                lines.push(
                  sameBudget(current, next)
                    ? `${id}'s budget is already ${budgetWords(next)}.`
                    : `Would set ${id}'s budget to ${budgetWords(next)}.`,
                );
                result.outcome = 'dry-run';
                result.waiting = [];
                result.replaced = [];
                result.problem = false;
              } else {
                // ONE call, the login's whole entry made from what is in effect. Even when it equals what is in effect it is sent:
                // the person's own word replaces whatever waits for this login.
                const answer = await save({ login: id, budget: next ?? null }, `${id}'s budget`, false);
                if (answer !== undefined) {
                  const effective = answer.budgets[id];
                  result.budget = effective ?? null;
                  result.outcome = answer.outcome;
                  result.waiting = answer.waiting;
                  result.replaced = answer.replaced;
                  result.problem = answer.problem;
                  lines.push(
                    answer.outcome === 'applied'
                      ? sameBudget(current, effective) && answer.replaced.length === 0
                        ? `${id}'s budget is already ${budgetWords(effective)}.`
                        : `${id}'s budget is now ${budgetWords(effective)}.`
                      : `${id}'s budget is NOT in effect yet: it is still ${budgetWords(effective)}.\n${heldSaveInTerminal({ file: USAGE_FILE, binary: BINARY_NAME, sentences: answer.waiting })}`,
                  );
                  around(answer);
                }
              }
            }

            if (zone !== undefined) {
              if (dryRun) lines.push(`Would count budgets in ${zone}.`);
              else {
                // The zone is its OWN, second call: any change of it loosens, so riding with a lowered budget it would hold that budget too.
                const answer = await save({ timeZone: zone }, 'The time zone', true);
                if (answer !== undefined) {
                  result.timeZone = answer.timeZone ?? null;
                  result.timeZoneOutcome = answer.outcome;
                  if (!('outcome' in result)) {
                    result.outcome = answer.outcome;
                    result.waiting = answer.waiting;
                    result.replaced = answer.replaced;
                    result.problem = answer.problem;
                  }
                  lines.push(
                    answer.outcome === 'applied'
                      ? `Budgets now count days in ${answer.timeZone ?? "the host's own zone"}.`
                      : `The time zone is NOT in effect yet: budgets still count days in ${answer.timeZone ?? "the host's own zone"}.\n${heldSaveInTerminal({ file: USAGE_FILE, binary: BINARY_NAME, sentences: answer.waiting })}`,
                  );
                  around(answer);
                }
              }
            }
            io.out(`${wantsJson(invocation) ? JSON.stringify(result, null, 2) : lines.join('\n')}\n`);
            // A budget that waits for the owner is not in effect, and a file with a problem leaves nothing newer in effect: the exit code says so.
            return waits || problem ? FAILED : OK;
          } catch (error) {
            if (!(error instanceof BudgetEditError)) throw error;
            io.err(`${error.message}\n`);
            return FAILED;
          }
        },

        'daemon profile': async invocation => {
          // TWO FLAGS THE SHELL CANNOT YET CARRY, REFUSED RATHER THAN IGNORED. A half is handed a daemon client and
          // the terminal (`CliContext`: `client`, `io`) and nothing else: no way to write a file (`--out`) and none to
          // start a program and read its output (`--trace-syscalls`: strace, or sudo fs_usage). Both are refused BEFORE a
          // window opens, so a person never waits thirty seconds for a report that then lacks what they asked for.
          if (invocation.options.out !== undefined) {
            io.err(UNSUPPORTED_OUT);
            return USAGE;
          }
          if (invocation.options['trace-syscalls'] !== undefined && invocation.options['trace-syscalls'] !== false) {
            io.err(UNSUPPORTED_TRACE);
            return USAGE;
          }
          const raw = optionText(invocation, 'seconds');
          const seconds =
            raw === undefined ? PERFORMANCE_PROFILE_DEFAULT_SECONDS : /^\d+$/u.test(raw.trim()) ? Number(raw) : NaN;
          if (!(seconds >= PERFORMANCE_PROFILE_MIN_SECONDS && seconds <= PERFORMANCE_PROFILE_MAX_SECONDS)) {
            io.err(
              `--seconds must be a whole number from ${String(PERFORMANCE_PROFILE_MIN_SECONDS)} to ${String(PERFORMANCE_PROFILE_MAX_SECONDS)}`,
            );
            return FAILED;
          }
          const started = PerformanceProfileViewSchema.parse(
            await client.call<PerformanceProfileView>('POST /v1/diagnostics/profile', { body: { seconds } }),
          );
          if (!wantsJson(invocation))
            io.err(`profiling the daemon for ${String(seconds)} s — leave it idle for an idle profile…`);

          let report: PerformanceReport | undefined = started.state === 'finished' ? started.report : undefined;
          if (report === undefined && started.state === 'running') {
            // A window is a few seconds long: ask once a second until it has closed, and give up a minute after it should have.
            for (let waited = 0; waited <= seconds * 1_000 + GRACE_MS; waited += POLL_MS) {
              await Bun.sleep(POLL_MS);
              const view = PerformanceProfileViewSchema.parse(
                await client.call<PerformanceProfileView>('GET /v1/diagnostics/profile/:id', {
                  params: { id: started.id },
                }),
              );
              if (view.state === 'finished') {
                report = view.report;
                break;
              }
            }
          }
          if (report === undefined) {
            io.err('the daemon did not finish the profile; is it still running? (fy daemon status)');
            return FAILED;
          }
          io.out(wantsJson(invocation) ? JSON.stringify(report) : renderPerformanceReport(report));
          return OK;
        },
      },
    };
  },
});
