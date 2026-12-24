/**
 * What the REAL `fy new` prints, for a ferret a fake daemon answers with.
 *
 * `fy new` is the Ferrets plugin's verb, and its words are the CLI half's to choose. A reader of those words that is only
 * ever given text somebody typed from memory goes on passing after the printer changes; this runs the printer.
 */
import cli from '@ferretry/core-ferrets/cli';
import {
  FerretIdSchema,
  type FerretResultRead,
  type FerretSummary,
  FerretSummarySchema,
} from '@ferretry/core-ferrets/contract';
import manifest from '@ferretry/core-ferrets/manifest';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import { InstantSchema } from '@ferretry/std';

/** What one run printed, on each stream, with its exit status. */
export interface Printed {
  readonly stdout: string;
  readonly stderr: string;
  readonly exit: number;
}

/** A helper's summary as the daemon answers it, with what a test varies laid over. */
export const ferretSummary = (overrides: Partial<Record<keyof FerretSummary, unknown>> = {}): FerretSummary =>
  FerretSummarySchema.parse({
    id: FerretIdSchema.parse('mvq1k2-7f3a'),
    name: 'nadia',
    parent: FerretIdSchema.parse('mvlead-0001'),
    role: 'helper',
    harness: 'claude-code',
    runner: 'tmux',
    runtime: 'claude-auto-work',
    folder: '/work/ferretry',
    state: 'working',
    createdAt: InstantSchema.parse('2026-10-20T00:00:00.000Z'),
    stateAt: InstantSchema.parse('2026-10-20T00:00:01.000Z'),
    ...overrides,
  });

/** The answer a fake daemon gives `fy new`: the ferret, the notice it started with, or the refusal it answered. */
export interface DaemonAnswer {
  readonly ferret?: FerretSummary;
  readonly notice?: string;
  readonly refused?: string;
}

/** Runs `fy new <argv>` against a fake daemon through the CLI half's own build. */
export async function printedNew(
  answer: DaemonAnswer,
  argv: readonly string[],
  json = false,
  extra: Readonly<Record<string, string | boolean>> = {},
): Promise<Printed> {
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async route => {
      if (answer.refused !== undefined) throw new Error(answer.refused);
      if (route === 'POST /v1/ferrets')
        return { id: answer.ferret?.id, ...(answer.notice === undefined ? {} : { notice: answer.notice }) } as never;
      return answer.ferret as never;
    },
    subscribe: () => () => undefined,
  };
  const half = cli.build?.({
    manifest,
    client,
    io: {
      out: text => out.push(text.replace(/\n$/u, '')),
      err: text => err.push(text.replace(/\n$/u, '')),
      isTty: false,
    },
    clock: { now: () => '2026-10-20T00:00:02.000Z' as never, nowMs: () => 0 },
    sleep: async () => undefined,
    env: { PWD: '/work/ferretry', FY_SESSION_ID: 'mvlead-0001' },
  });
  if (half === undefined) throw new Error('the ferrets cli half is real');
  const handler = (half.verbs as Readonly<Record<string, (invocation: VerbInvocation) => Promise<number>>>)[
    'new [words...]'
  ];
  if (handler === undefined) throw new Error('the ferrets cli half has no `new` verb');
  // A NAMED runtime: `fy new --auto` refuses today (nothing chooses a model yet), so a start that works names one.
  const exit = await handler({
    args: argv,
    options: { ...(json ? { json: true } : {}), runtime: 'claude-auto-work', ...extra },
  });
  return { stdout: out.join('\n'), stderr: err.join('\n'), exit };
}

/**
 * What the REAL `fy wait` prints, the same way: the Pack card reads its words, and the JSON form carries `state` (the ferret
 * summary), not `status`, which a typed fixture hid.
 */
/** What the fake daemon answers a wait with: the ferret, its journal, and its result (or a failure to read it). */
export interface WaitAnswer {
  readonly ferret: FerretSummary;
  readonly result?: FerretResultRead | Error;
}

/** Runs `fy wait <id> [--json]` against a fake daemon through the CLI half's own build. */
export async function printedWait(answer: WaitAnswer, json = false): Promise<Printed> {
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async route => {
      if (route === 'GET /v1/ferrets/:ferretId/events') return [] as never;
      if (route === 'GET /v1/ferrets/:ferretId/result') {
        if (answer.result === undefined || answer.result instanceof Error)
          throw answer.result ?? new Error('no such route');
        return answer.result as never;
      }
      return answer.ferret as never;
    },
    subscribe: () => () => undefined,
  };
  const half = cli.build?.({
    manifest,
    client,
    io: {
      out: text => out.push(text.replace(/\n$/u, '')),
      err: text => err.push(text.replace(/\n$/u, '')),
      isTty: false,
    },
    clock: { now: () => '2026-10-20T00:00:02.000Z' as never, nowMs: () => 0 },
    sleep: async () => undefined,
    env: { PWD: '/work/ferretry', FY_SESSION_ID: 'mvlead-0001' },
  });
  if (half === undefined) throw new Error('the ferrets cli half is real');
  const handler = (half.verbs as Readonly<Record<string, (invocation: VerbInvocation) => Promise<number>>>)[
    'wait <id>'
  ];
  if (handler === undefined) throw new Error('the ferrets cli half has no `wait` verb');
  const exit = await handler({ args: [answer.ferret.id], options: json ? { json: true } : {} });
  return { stdout: out.join('\n'), stderr: err.join('\n'), exit };
}
