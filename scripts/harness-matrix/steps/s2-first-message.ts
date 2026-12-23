/**
 * Step 2 — the first message, N times, on a quiet machine and on a busy one. One start after the other, each with the first words
 * "hi". A start counts only when the program was typed the first task EXACTLY ONCE and its made-up model gave the answer.
 * A third round kills the daemon (kill -9, the pid this run started) the instant a start was accepted and before the program was told
 * anything, starts it again, and counts how often the first task was typed: exactly once is right.
 * Faults it would have caught: Codex 13 of 20 first messages lost (455d45ef19); Claude Code first task lost after a kill -9 (73293c8341).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import {
  type Ctx,
  type Facts,
  type StepDef,
  answered,
  burn,
  pointerCount,
  sleep,
  startFerret,
  stateOf,
  waitFor,
} from '../ctx.ts';

interface Row {
  readonly i: number;
  readonly started: boolean;
  readonly typedOnce: number;
  readonly answered: boolean;
  readonly ms: number;
  readonly note: string;
}

/** A known fault shows at once: after this many misses a round stops and the step is RED with the count so far (HM_MAX_MISSES, default 3). */
const MAX_MISSES = Number(process.env.HM_MAX_MISSES ?? 3);

/** How long a kill round waits for the first answer after the restart; the slowest green restart measured is in the table next to it. */
const KILL_WAIT_MS = Number(process.env.HM_KILL_WAIT_MS ?? 60_000);

const round = async (ctx: Ctx, label: string): Promise<Row[]> => {
  const rows: Row[] = [];
  let misses = 0;
  for (let i = 1; i <= ctx.n; i++) {
    if (misses >= MAX_MISSES) break;
    const t0 = Date.now();
    const s = await startFerret(ctx, { name: `${label}${String(i)}`, prompt: 'hi' });
    let ok = false;
    if (s.status < 300 && s.id !== '') ok = await waitFor('answered', () => answered(ctx, s.id, 1), 90_000, 250);
    const typedOnce = s.id === '' ? 0 : pointerCount(ctx, s.id, 1);
    rows.push({
      i,
      started: s.status < 300 && s.id !== '',
      typedOnce,
      answered: ok,
      ms: Date.now() - t0,
      note: s.status < 300 ? '' : `HTTP ${String(s.status)} ${s.text.slice(0, 120)}`,
    });
    if (!(ok && typedOnce === 1)) misses += 1;
    ctx.log(
      `${label} ${String(i)}/${String(ctx.n)}: ${ok && typedOnce === 1 ? 'ok' : `MISS (typed ${String(typedOnce)}x, answered ${String(ok)})`} ${String(Date.now() - t0)} ms`,
    );
    if (s.id !== '') {
      await ctx.world.api('POST', `/v1/ferrets/${s.id}/stop`, {});
      await waitFor('stopped', async () => (await stateOf(ctx, s.id)) !== 'running', 15_000, 300);
    }
  }
  return rows;
};

interface KillRow {
  readonly i: number;
  /** the program had already been told the first task when the daemon was killed: not a test of the restart */
  readonly late: boolean;
  readonly typedOnce: number;
  readonly answered: boolean;
  readonly note: string;
  /** From the daemon killed to the first answer after its restart, ms (the slowest green one tells how long a kill round may wait). */
  readonly restartMs: number;
}

/** The ferret ids the daemon has made so far (one folder each under state/ferrets/sessions). */
const sessionIds = (ctx: Ctx): string[] => {
  const dir = join(ctx.world.fyHome, 'state', 'ferrets', 'sessions');
  return existsSync(dir) ? readdirSync(dir) : [];
};

/** Recorded as working with its pane (the launch of a new conversation) and nothing of the first task admitted yet (no effects folder). */
const readyToKill = (ctx: Ctx, id: string): boolean => {
  try {
    const record = JSON.parse(readFileSync(join(ctx.world.fyHome, 'state', 'ferrets', id, 'ferret.json'), 'utf8')) as {
      state?: string;
      handle?: string;
    };
    return (
      record.state === 'working' &&
      typeof record.handle === 'string' &&
      record.handle !== '' &&
      !existsSync(join(ctx.world.fyHome, 'state', 'ferrets', 'sessions', id, 'effects'))
    );
  } catch {
    return false;
  }
};

const killRound = async (ctx: Ctx, rounds: number): Promise<KillRow[]> => {
  const rows: KillRow[] = [];
  let misses = 0;
  for (let i = 1; i <= rounds; i++) {
    if (misses >= MAX_MISSES) break;
    const before = new Set(sessionIds(ctx));
    // the start is sent and NOT waited for: it comes back only once the first task was typed, or fails when the daemon is killed
    void startFerret(ctx, { name: `K${String(i)}`, prompt: 'hi' }).catch(() => undefined);
    const from = Date.now();
    let id = '';
    let ready = false;
    while (Date.now() - from < 25_000 && !ready) {
      if (id === '') id = sessionIds(ctx).find(s => !before.has(s)) ?? '';
      if (id !== '' && readyToKill(ctx, id)) ready = true;
      else await sleep(3);
    }
    if (!ready) {
      rows.push({
        i,
        late: false,
        typedOnce: 0,
        answered: false,
        restartMs: 0,
        note: 'the kill moment was never reached',
      });
      ctx.log(`kill -9 ${String(i)}/${String(rounds)}: never reached the moment before the first task is typed`);
      if (id !== '') await ctx.world.api('POST', `/v1/ferrets/${id}/stop`, {}).catch(() => undefined);
      continue;
    }
    const late = ctx.model.of(id).length > 0;
    const killedAt = Date.now();
    const stopped = await ctx.world.stopDaemon('SIGKILL');
    await sleep(500);
    const up = await ctx.world.startDaemon(`k${String(i)}`);
    let ok = false;
    if (up.ready) ok = await waitFor('answered after restart', () => answered(ctx, id, 1), KILL_WAIT_MS, 300);
    const typedOnce = pointerCount(ctx, id, 1);
    rows.push({
      i,
      late,
      typedOnce,
      answered: ok,
      restartMs: Date.now() - killedAt,
      note: `${stopped ? '' : 'daemon did not end; '}${up.ready ? '' : 'daemon did not come back'}`,
    });
    if (!late && !(ok && typedOnce === 1)) misses += 1;
    ctx.log(
      `kill -9 ${String(i)}/${String(rounds)}: ${late ? 'too late (program already told)' : ok && typedOnce === 1 ? 'ok' : `MISS (typed ${String(typedOnce)}x, answered ${String(ok)})`}`,
    );
    await ctx.world.api('POST', `/v1/ferrets/${id}/stop`, {}).catch(() => undefined);
    await sleep(1500);
  }
  return rows;
};

export const s2: StepDef = {
  id: '2',
  name: 'First message, quiet and busy',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const quiet = await round(ctx, 'Q');
    const hogs = Number(process.env.HM_HOGS ?? cpus().length);
    const stop = burn(hogs);
    let busy: Row[] = [];
    try {
      busy = await round(ctx, 'B');
    } finally {
      stop();
    }
    const killed = await killRound(ctx, Number(process.env.HM_KILLS ?? Math.min(ctx.n, 10)));
    return { n: ctx.n, maxMisses: MAX_MISSES, hogs, quiet, busy, killed };
  },
};
