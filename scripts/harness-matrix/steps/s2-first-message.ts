/**
 * Step 2 — the first message, N times, on a quiet machine and on a busy one. One start after the other, each first task carrying a
 * nonce of its own. A start counts only when the program was typed that task EXACTLY ONCE, the made-up model answered it (`ACK <nonce>`)
 * AND the program's own transcript holds that answer.
 * A third round kills the daemon (kill -9, the pid this run started) the instant a start was accepted and before the program was told
 * anything, starts it again, and counts how often the first task was typed: exactly once is right. Every kill asked for must have landed
 * before the first task was typed (a late one is tried again, never dropped), and its answer must have come AFTER the restart.
 * Faults it would have caught: Codex 13 of 20 first messages lost (455d45ef19); Claude Code first task lost after a kill -9 (73293c8341).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import {
  type Ctx,
  type Facts,
  type StepDef,
  answeredAt,
  answeredNonce,
  burn,
  knownStateOf,
  newNonce,
  sleep,
  startFerret,
  typedNonce,
  waitFor,
  waitSaid,
} from '../ctx.ts';

interface Row {
  readonly i: number;
  readonly nonce: string;
  readonly started: boolean;
  readonly typed: number;
  readonly answered: boolean;
  /** the program's own transcript holds the answer (filled in once, after the rounds) */
  said: boolean;
  readonly ms: number;
  readonly note: string;
}

/** A known fault shows at once: after this many misses a round stops and the step is RED with the count so far (HM_MAX_MISSES, default 3). */
const MAX_MISSES = Number(process.env.HM_MAX_MISSES ?? 3);

/** How long a kill round waits for the first answer after the restart; the slowest green restart measured is in the table next to it. */
const KILL_WAIT_MS = Number(process.env.HM_KILL_WAIT_MS ?? 60_000);

const stopFerret = async (ctx: Ctx, id: string): Promise<void> => {
  await ctx.world.api('POST', `/v1/ferrets/${id}/stop`, {}).catch(() => undefined);
  await waitFor('stopped', async () => (await knownStateOf(ctx, id)) === 'stopped', 15_000, 300);
};

const round = async (ctx: Ctx, label: string): Promise<Row[]> => {
  const rows: Row[] = [];
  let misses = 0;
  for (let i = 1; i <= ctx.n; i++) {
    if (misses >= MAX_MISSES) break;
    const t0 = Date.now();
    const nonce = newNonce();
    const s = await startFerret(ctx, { name: `${label}${String(i)}`, prompt: `${nonce} hi` });
    const started = s.status < 300 && s.id !== '';
    let ok = false;
    if (started) ok = await waitFor('answered', () => answeredNonce(ctx, s.id, nonce), 90_000, 250);
    const typed = started ? typedNonce(ctx, s.id, nonce) : 0;
    rows.push({
      i,
      nonce,
      started,
      typed,
      answered: ok,
      said: false,
      ms: Date.now() - t0,
      note: s.status < 300 ? '' : `HTTP ${String(s.status)} ${s.text.slice(0, 120)}`,
    });
    if (!(ok && typed === 1)) misses += 1;
    ctx.log(
      `${label} ${String(i)}/${String(ctx.n)}: ${ok && typed === 1 ? 'ok' : `MISS (typed ${String(typed)}x, answered ${String(ok)})`} ${String(Date.now() - t0)} ms`,
    );
    if (s.id !== '') await stopFerret(ctx, s.id);
  }
  return rows;
};

interface KillRow {
  readonly attempt: number;
  readonly nonce: string;
  /** the program had already been told the first task when the daemon was killed: not a test of the restart */
  readonly late: boolean;
  /** the kill moment was never reached (no ferret ready to be killed within 25 s) */
  readonly never: boolean;
  /** the daemon really ended, and a daemon with another pid came up from the installed program */
  readonly stopped: boolean;
  readonly newDaemon: boolean;
  readonly typed: number;
  readonly answered: boolean;
  /** the answer came after the daemon was killed */
  readonly answeredAfter: boolean;
  said: boolean;
  /** From the daemon killed to the first answer after its restart, ms (the slowest green one tells how long a kill round may wait). */
  readonly restartMs: number;
  readonly note: string;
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

/** `asked` kills that each landed BEFORE the program was told the first task; a late or missed one is tried again (up to three times as many tries). */
const killRound = async (ctx: Ctx, asked: number): Promise<KillRow[]> => {
  const rows: KillRow[] = [];
  let misses = 0;
  let eligible = 0;
  for (let attempt = 1; attempt <= asked * 3 && eligible < asked; attempt++) {
    if (misses >= MAX_MISSES) break;
    const nonce = newNonce();
    const before = new Set(sessionIds(ctx));
    // the start is sent and NOT waited for: it comes back only once the first task was typed, or fails when the daemon is killed
    void startFerret(ctx, { name: `K${String(attempt)}`, prompt: `${nonce} hi` }).catch(() => undefined);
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
        attempt,
        nonce,
        late: false,
        never: true,
        stopped: false,
        newDaemon: false,
        typed: 0,
        answered: false,
        answeredAfter: false,
        said: false,
        restartMs: 0,
        note: 'the kill moment was never reached',
      });
      ctx.log(`kill -9 try ${String(attempt)}: never reached the moment before the first task is typed`);
      if (id !== '') await stopFerret(ctx, id);
      continue;
    }
    const oldPid = ctx.world.pid();
    const askedBefore = ctx.model.of(id).length;
    const killedAt = Date.now();
    const stopped = await ctx.world.stopDaemon('SIGKILL');
    // the program may have been told between the check and the kill: look again once the daemon is gone
    const late = askedBefore > 0 || ctx.model.of(id).length > 0;
    await sleep(500);
    const up = await ctx.world.startDaemon(`k${String(attempt)}`);
    const newDaemon = up.ready && up.pid !== oldPid && up.exeSha256 !== '';
    let ok = false;
    if (up.ready) ok = await waitFor('answered after restart', () => answeredNonce(ctx, id, nonce), KILL_WAIT_MS, 300);
    const typed = typedNonce(ctx, id, nonce);
    const answeredAfter = ok && answeredAt(ctx, id, nonce) > killedAt;
    rows.push({
      attempt,
      nonce,
      late,
      never: false,
      stopped,
      newDaemon,
      typed,
      answered: ok,
      answeredAfter,
      said: false,
      restartMs: Date.now() - killedAt,
      note: `${stopped ? '' : 'daemon did not end; '}${up.ready ? '' : 'daemon did not come back'}`,
    });
    if (!late) {
      eligible += 1;
      if (!(ok && answeredAfter && typed === 1 && newDaemon && stopped)) misses += 1;
    }
    ctx.log(
      `kill -9 try ${String(attempt)} (${String(eligible)}/${String(asked)} landed): ${late ? 'too late (program already told), tried again' : ok && typed === 1 && answeredAfter ? 'ok' : `MISS (typed ${String(typed)}x, answered ${String(ok)}, after the restart ${String(answeredAfter)})`}`,
    );
    await stopFerret(ctx, id);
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
    const killsAsked = Number(process.env.HM_KILLS ?? Math.min(ctx.n, 10));
    const killed = await killRound(ctx, killsAsked);
    // the program's own transcripts, once: every answer the judge counts must stand in one
    const said = await waitSaid(ctx, [
      ...quiet.filter(r => r.answered).map(r => r.nonce),
      ...busy.filter(r => r.answered).map(r => r.nonce),
      ...killed.filter(r => r.answered).map(r => r.nonce),
    ]);
    for (const r of [...quiet, ...busy]) r.said = said.has(r.nonce);
    for (const r of killed) r.said = said.has(r.nonce);
    return { n: ctx.n, maxMisses: MAX_MISSES, hogs, killsAsked, quiet, busy, killed };
  },
};
