import { implementCli, type VerbInvocation } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { type ScratchPlanView, type ScratchSweepView, TIDY_CODES, type TidyPlan } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { renderApplied, renderDryRun, renderScratchPlan, renderScratchSweep, type TidyOutcome } from './lib/render.ts';
import { ASK_REFERENCE_SIGIL, callOnce } from '@ferretry/core-asks/contract';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

const BINARY = 'fy';
const DEFAULT_REASON = 'tidy: the board is opt-in and this only tracked work';

const wantsJson = (invocation: VerbInvocation): boolean => invocation.options.json === true;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The shell's refusal (`DaemonRefusal`, by shape) for a ferret that named a ferret other than itself. */
const isNotYours = (error: unknown): boolean =>
  error instanceof Error &&
  error.name === 'DaemonRefusal' &&
  (error as { readonly code?: unknown }).code === TIDY_CODES.notYours;

/** The text of a value option, or `undefined` when it is absent or given as a bare switch. */
function textOf(invocation: VerbInvocation, name: string): string | undefined {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[value.length - 1] as string | undefined;
  return undefined;
}

/**
 * Tidy (cli half, §2.3): `fy gc` and `fy tidy`. `fy gc` asks the daemon for the scratch plan or sweep. `fy tidy` asks for
 * the calling ferret's plan (the daemon names the ferret from the credential; `--session` is gone with the header that
 * carried it) and, with `--yes`, applies it with the card drop and the ask close the ferret could have typed itself, one
 * by one, saying each failure without stopping. The OWNER, who has no ferret of their own, names one with
 * `--ferret <id>` (v4's `--session`, for the owner only): the daemon takes the target only from a caller that is not a
 * ferret and refuses a ferret credential naming anyone but itself. Write positionals before options.
 */
export default implementCli(manifest, {
  build: ({ client, io, sleep }) => ({
    verbs: {
      gc: async invocation => {
        const limitText = textOf(invocation, 'limit');
        if (invocation.options['dry-run'] !== true) {
          if (invocation.options.limit !== undefined) {
            io.err('--limit applies only to `gc --dry-run`');
            return USAGE;
          }
          const result = await client.call<ScratchSweepView>('POST /v1/gc', { body: { force: false } });
          io.out(wantsJson(invocation) ? JSON.stringify(result, null, 2) : renderScratchSweep(result));
          return OK;
        }
        const limit = limitText === undefined ? 20 : Number(limitText);
        if (!Number.isInteger(limit) || limit <= 0) {
          io.err('--limit must be a positive integer');
          return USAGE;
        }
        const plan = await client.call<readonly ScratchPlanView[]>('GET /v1/gc', { query: { limit: String(limit) } });
        io.out(wantsJson(invocation) ? JSON.stringify(plan, null, 2) : renderScratchPlan(plan));
        return OK;
      },

      tidy: async invocation => {
        if (invocation.options.session !== undefined) {
          io.err(
            `${BINARY} tidy tidies the ferret whose credential it carries; run it inside that ferret's own pane, or, as the owner, name one with --ferret <id>`,
          );
          return USAGE;
        }
        const ferret = textOf(invocation, 'ferret')?.trim();
        if (invocation.options.ferret !== undefined && (ferret === undefined || ferret === '')) {
          io.err('--ferret needs the id of the ferret to tidy');
          return USAGE;
        }
        const reason = textOf(invocation, 'reason')?.trim();
        if (invocation.options.reason !== undefined && (reason === undefined || reason === '')) {
          io.err('--reason needs words: why these are being tidied');
          return USAGE;
        }
        let plan: TidyPlan;
        try {
          plan = await client.call<TidyPlan>('POST /v1/tidy/plan', ferret === undefined ? {} : { body: { ferret } });
        } catch (error) {
          if (!isNotYours(error)) throw error;
          io.err(messageOf(error));
          return USAGE;
        }
        if (invocation.options.yes !== true) {
          io.out(
            wantsJson(invocation)
              ? JSON.stringify({ applied: false, plan }, null, 2)
              : renderDryRun(plan, BINARY, ferret),
          );
          return OK;
        }
        const why = reason ?? DEFAULT_REASON;
        const dropped: TidyOutcome[] = [];
        for (const each of plan.drop) {
          const outcome = { reference: `&${each.id}`, title: each.title };
          try {
            await client.call('POST /v1/board/tasks/:taskId', {
              params: { taskId: each.id },
              body: { action: 'drop', reason: why },
            });
            dropped.push(outcome);
          } catch (error) {
            dropped.push({ ...outcome, error: messageOf(error) });
          }
        }
        const closed: TidyOutcome[] = [];
        for (const each of plan.close) {
          const outcome = { reference: `${ASK_REFERENCE_SIGIL}${each.id}`, title: each.subject };
          try {
            // One id for every send of this close; a 409 outcome_unknown reads the board and says what it shows.
            const headers = { 'x-fy-request-id': crypto.randomUUID() };
            const sent = await callOnce(
              () =>
                client.call('POST /v1/ferrets/:ferretId/agenda', {
                  params: { ferretId: plan.ferret },
                  body: { action: 'resolve', id: each.id, note: why },
                  headers,
                }),
              () =>
                client.call<{ readonly items?: readonly { readonly id?: unknown }[] }>(
                  'GET /v1/ferrets/:ferretId/agenda',
                  { params: { ferretId: plan.ferret } },
                ),
              { pause: async ms => void (await sleep?.(milliseconds(ms))) },
            );
            if (sent.kind !== 'may-have-applied' || !(sent.reconciled.items ?? []).some(item => item.id === each.id))
              closed.push(outcome);
            else
              closed.push({
                ...outcome,
                error:
                  'the machine could not confirm this close and the board still lists it as open; nothing was sent twice',
              });
          } catch (error) {
            closed.push({ ...outcome, error: messageOf(error) });
          }
        }
        const result = { dropped, closed };
        io.out(
          wantsJson(invocation)
            ? JSON.stringify({ applied: true, plan, result }, null, 2)
            : renderApplied(plan, result),
        );
        const failed = [...dropped, ...closed].filter(outcome => outcome.error !== undefined).length;
        if (failed > 0) {
          io.err(`${String(failed)} change(s) failed; the rest were applied (see above)`);
          return FAILED;
        }
        return OK;
      },
    },
  }),
});
