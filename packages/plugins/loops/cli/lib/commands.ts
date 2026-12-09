import type { PluginClient, TerminalIo, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  LoopHaltAnswerSchema,
  LoopRunNowAnswerSchema,
  LoopRowSchema,
  LoopSettingsAnswerSchema,
  LoopWriteAnswerSchema,
  type LoopEditRequest,
  type LoopNewRequest,
  type LoopTightenRequest,
  RunRowSchema,
} from '../../contract/index.ts';
import { renderHalt, renderList, renderSettings, renderShow, renderWrite } from './render.ts';

const OK = 0;
const USAGE = 2;

type LoopVerb =
  | 'loop list'
  | 'loop show'
  | 'loop new'
  | 'loop edit'
  | 'loop tighten'
  | 'loop pause'
  | 'loop run'
  | 'loop resume'
  | 'loop stop'
  | 'loop settings'
  | 'loop halt';

const ListAnswerSchema = z.object({
  rows: z.array(LoopRowSchema),
  nextCursor: z.string().nullable(),
  halted: LoopHaltAnswerSchema.shape.halted,
});
const RunsAnswerSchema = z.object({ rows: z.array(RunRowSchema) });

const textOf = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[value.length - 1] as string | undefined;
  return undefined;
};
const listOf = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  return typeof value === 'string' ? [value] : Array.isArray(value) ? [...(value as readonly string[])] : [];
};
const has = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;
const numberOf = (invocation: VerbInvocation, name: string): number | undefined => {
  const text = textOf(invocation, name);
  return text === undefined ? undefined : Number(text);
};

/** The one trigger a person named: `--every`, `--event` or `--after`; naming two is refused by the caller. */
const triggerOf = (
  invocation: VerbInvocation,
): { every: string } | { event: string } | { after: string } | undefined | 'many' => {
  const every = textOf(invocation, 'every');
  const event = textOf(invocation, 'event');
  const after = textOf(invocation, 'after');
  const named = [every, event, after].filter(value => value !== undefined).length;
  if (named > 1) return 'many';
  if (every !== undefined) return { every };
  if (event !== undefined) return { event };
  return after === undefined ? undefined : { after };
};

/**
 * `fy loop …`, the ONLY agent door to a loop (PLAN §5). Each verb mints one request id and sends it, so a retry is the same
 * request. The daemon decides who may do what; a refusal is its own sentence, printed by the shell with exit 1. Write the
 * loop id before the options (a switch followed by a word reads the word as its value).
 */
export function buildLoopVerbs(client: PluginClient, io: TerminalIo): Record<LoopVerb, VerbHandler> {
  const asJson = (invocation: VerbInvocation): boolean => has(invocation, 'json');
  const idOf = (invocation: VerbInvocation): string | undefined => invocation.args[0];
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const headers = () => ({ 'x-fy-request-id': crypto.randomUUID() });
  const write =
    (route: string, what: string, body: (invocation: VerbInvocation) => unknown | string): VerbHandler =>
    async invocation => {
      const id = idOf(invocation);
      if (id === undefined || id === '') return usage('name the loop (for example ~L12)');
      const sent = body(invocation);
      if (typeof sent === 'string') return usage(sent);
      const answer = LoopWriteAnswerSchema.parse(
        await client.call(route, { params: { loopId: id }, body: sent ?? {}, headers: headers() }),
      );
      io.out(asJson(invocation) ? JSON.stringify(answer) : renderWrite(answer, what));
      return OK;
    };

  return {
    'loop list': async invocation => {
      const project = textOf(invocation, 'project');
      const answer = ListAnswerSchema.parse(
        await client.call('GET /v1/loops', { query: { ...(project === undefined ? {} : { project }), limit: '100' } }),
      );
      io.out(asJson(invocation) ? JSON.stringify(answer) : renderList(answer.rows, answer.halted));
      return OK;
    },
    'loop show': async invocation => {
      const id = idOf(invocation);
      if (id === undefined || id === '') return usage('name the loop (for example ~L12)');
      const row = LoopRowSchema.parse(await client.call('GET /v1/loops/:loopId', { params: { loopId: id } }));
      const runs = RunsAnswerSchema.parse(
        await client.call('GET /v1/loops/:loopId/runs', { params: { loopId: id }, query: { limit: '5' } }),
      );
      io.out(asJson(invocation) ? JSON.stringify({ loop: row, runs: runs.rows }) : renderShow(row, runs.rows));
      return OK;
    },
    'loop new': async invocation => {
      const trigger = triggerOf(invocation);
      if (trigger === 'many') return usage('name one trigger: --every, --event or --after');
      const project = textOf(invocation, 'project');
      const runtime = textOf(invocation, 'runtime');
      if (project === undefined || runtime === undefined) return usage('--project and --runtime are required');
      const body: LoopNewRequest = {
        project,
        runtime,
        ...(textOf(invocation, 'from') === undefined ? {} : { template: textOf(invocation, 'from') as never }),
        ...(textOf(invocation, 'title') === undefined ? {} : { title: textOf(invocation, 'title') as string }),
        ...(textOf(invocation, 'goal') === undefined ? {} : { goal: textOf(invocation, 'goal') as string }),
        ...(textOf(invocation, 'brief') === undefined ? {} : { brief: textOf(invocation, 'brief') as string }),
        ...(trigger === undefined ? {} : { on: trigger }),
        ...(textOf(invocation, 'tz') === undefined ? {} : { tz: textOf(invocation, 'tz') as string }),
        ...(textOf(invocation, 'card') === undefined ? {} : { card: textOf(invocation, 'card') as string }),
        ...(textOf(invocation, 'slug') === undefined ? {} : { slug: textOf(invocation, 'slug') as string }),
      } as LoopNewRequest;
      const answer = LoopWriteAnswerSchema.parse(await client.call('POST /v1/loops', { body, headers: headers() }));
      io.out(asJson(invocation) ? JSON.stringify(answer) : renderWrite(answer, 'made'));
      return OK;
    },
    'loop edit': write('POST /v1/loops/:loopId/edit', 'changed', invocation => {
      const trigger = triggerOf(invocation);
      if (trigger === 'many') return 'name one trigger: --every, --event or --after';
      if (has(invocation, 'enable') && has(invocation, 'disable')) return 'choose --enable or --disable';
      const edit: Record<string, unknown> = {};
      for (const key of ['title', 'goal', 'brief', 'runtime', 'tz', 'card'] as const) {
        const value = textOf(invocation, key);
        if (value !== undefined) edit[key] = value;
      }
      if (trigger !== undefined) edit.on = trigger;
      if (has(invocation, 'enable')) edit.enabled = true;
      if (has(invocation, 'disable')) edit.enabled = false;
      return Object.keys(edit).length === 0 ? 'name at least one thing to change' : (edit as LoopEditRequest);
    }),
    'loop tighten': write('POST /v1/loops/:loopId/tighten', 'tightened', invocation => {
      const budget: Record<string, number> = {};
      const stop: Record<string, unknown> = {};
      const numbers: readonly (readonly [string, string, Record<string, unknown>])[] = [
        ['minutes', 'minutes', budget],
        ['runs-per-day', 'runsPerDay', budget],
        ['usd-per-day', 'usdPerDay', budget],
        ['usd-per-run', 'usdPerRun', budget],
        ['concurrent', 'concurrent', budget],
        ['max-runs', 'maxRuns', stop],
        ['halt-after', 'haltAfter', stop],
      ];
      for (const [flag, key, into] of numbers) {
        const value = numberOf(invocation, flag);
        if (value === undefined) continue;
        if (!Number.isFinite(value)) return `--${flag} wants a number`;
        into[key] = value;
      }
      const until = textOf(invocation, 'until');
      if (until !== undefined) stop.until = until;
      return Object.keys(budget).length + Object.keys(stop).length === 0
        ? 'name at least one value to lower'
        : ({
            ...(Object.keys(budget).length === 0 ? {} : { budget }),
            ...(Object.keys(stop).length === 0 ? {} : { stop }),
          } as LoopTightenRequest);
    }),
    'loop pause': write('POST /v1/loops/:loopId/pause', 'paused', () => ({})),
    'loop run': async invocation => {
      const id = idOf(invocation);
      if (id === undefined || id === '') return usage('name the loop to run, e.g. ~L12');
      const answer = LoopRunNowAnswerSchema.parse(
        await client.call('POST /v1/loops/:loopId/run', { params: { loopId: id }, headers: headers() }),
      );
      io.out(asJson(invocation) ? JSON.stringify(answer) : `${answer.id}: queued ${answer.runId}\n`);
      return OK;
    },
    'loop resume': write('POST /v1/loops/:loopId/resume', 'resumed', () => ({})),
    'loop stop': write('POST /v1/loops/:loopId/stop', 'stopped', () => ({})),
    'loop settings': async invocation => {
      const scope = idOf(invocation);
      if (scope === undefined || scope === '') return usage('name a project id, `unfiled`, or `machine`');
      const sets = listOf(invocation, 'set');
      const unset = listOf(invocation, 'unset');
      if (sets.length + unset.length === 0) {
        const view = LoopSettingsAnswerSchema.parse(
          await client.call('GET /v1/loop-settings/:scope', { params: { scope } }),
        );
        io.out(asJson(invocation) ? JSON.stringify(view) : renderSettings(view));
        return OK;
      }
      const set: Record<string, number> = {};
      for (const pair of sets) {
        const at = pair.indexOf('=');
        const value = at < 1 ? Number.NaN : Number(pair.slice(at + 1));
        if (!Number.isFinite(value)) return usage(`--set wants key=number, not "${pair}"`);
        set[pair.slice(0, at)] = value;
      }
      const answer = LoopSettingsAnswerSchema.parse(
        await client.call('PATCH /v1/loop-settings/:scope', {
          params: { scope },
          body: { set, unset },
          headers: headers(),
        }),
      );
      io.out(asJson(invocation) ? JSON.stringify(answer) : renderSettings(answer));
      return OK;
    },
    'loop halt': async invocation => {
      if (has(invocation, 'all') === has(invocation, 'clear')) return usage('choose --all (halt) or --clear (lift it)');
      const answer = LoopHaltAnswerSchema.parse(
        await client.call('POST /v1/loop-halt', {
          body: { action: has(invocation, 'all') ? 'halt' : 'clear' },
          headers: headers(),
        }),
      );
      io.out(asJson(invocation) ? JSON.stringify(answer) : renderHalt(answer.halted));
      return OK;
    },
  };
}
