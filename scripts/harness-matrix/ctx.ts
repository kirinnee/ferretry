/** What every step is handed, and the few helpers they share. A step returns FACTS; `judge.ts` is the one place that judges them. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ModelServer, type Seen, pointerPaths } from './model.ts';
import type { Program } from './programs/program.ts';
import { now, sleep, type World } from './world.ts';

export interface Ctx {
  readonly program: Program;
  readonly world: World;
  readonly model: ModelServer;
  readonly runtime: string;
  /** Where this step may write evidence. */
  readonly out: string;
  /** Count for the repeated steps (first messages). */
  readonly n: number;
  /** The build of the update (step 9): the one before, and the one the machine is updated to. */
  readonly buildBefore: string | undefined;
  readonly buildAfter: string;
  readonly log: (line: string) => void;
}

export type Facts = Record<string, unknown>;

export interface StepDef {
  readonly id: string;
  readonly name: string;
  /** Which build the step's machine starts on: the build under test, or the one before it (an update starts on the old one). */
  readonly startsOn: 'build' | 'before';
  /** Why a step cannot run in this setup (no build before, a program that cannot, …); undefined = it can. */
  readonly cannot?: (ctx: Pick<Ctx, 'buildBefore' | 'program'>) => string | undefined;
  readonly run: (ctx: Ctx) => Promise<Facts>;
}

export { now, sleep };

export const waitFor = async (
  what: string,
  test: () => boolean | Promise<boolean>,
  ms: number,
  every = 300,
): Promise<boolean> => {
  const from = now();
  while (now() - from < ms) {
    if (await test()) return true;
    await sleep(every);
  }
  // a wait that ran out is said once, so a red can be told from a slow machine
  console.log(`waited ${String(ms)} ms for: ${what}`);
  return false;
};

export interface Started {
  readonly id: string;
  readonly status: number;
  readonly ms: number;
  readonly text: string;
}

/** The start the owner's click makes: `POST /v1/ferrets`. */
export const startFerret = async (
  ctx: Ctx,
  options: { readonly name: string; readonly prompt: string; readonly mode?: string; readonly folder?: string },
): Promise<Started> => {
  const from = now();
  const res = await ctx.world.api('POST', '/v1/ferrets', {
    folder: options.folder ?? ctx.world.project,
    harness: ctx.program.harness,
    mode: options.mode ?? 'auto',
    runtime: ctx.runtime,
    name: options.name,
    prompt: options.prompt,
  });
  return {
    id: typeof res.json.id === 'string' ? res.json.id : '',
    status: res.status,
    ms: now() - from,
    text: res.text.slice(0, 300),
  };
};

export const stateOf = async (ctx: Ctx, id: string): Promise<string> => {
  const res = await ctx.world.api('GET', `/v1/ferrets/${id}`);
  return typeof res.json.state === 'string' ? res.json.state : '-';
};

/** Newest request of a ferret. */
export const lastSeen = (ctx: Ctx, id: string): Seen | undefined => ctx.model.of(id).at(-1);

/** How many user messages of the newest conversation point at turn `n` of this ferret. */
export const pointerCount = (ctx: Ctx, id: string, n: number): number => {
  const last = lastSeen(ctx, id);
  if (last === undefined) return 0;
  const path = pointerPaths(last.userTexts)[n - 1];
  return path === undefined ? 0 : last.userTexts.filter(t => t.includes(path)).length;
};

/** The model has given its final answer to turn `n` of this ferret. */
export const answered = (ctx: Ctx, id: string, n: number): boolean =>
  ctx.model.of(id).some(s => s.turn === n && s.answered === 'text');

/** Writes a text into a ferret's queue as the owner does. */
export const send = (ctx: Ctx, id: string, text: string): { code: number; out: string } => {
  const ran = ctx.world.fy(['send', id, text]);
  return { code: ran.code, out: `${ran.out}${ran.err}`.replace(/\s+/gu, ' ').trim().slice(0, 300) };
};

/** One busy loop per handle; ended by their own handles only. */
export const burn = (count: number): (() => void) => {
  const handles = Array.from({ length: count }, () =>
    Bun.spawn(['sh', '-c', 'while :; do :; done'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }),
  );
  return () => {
    for (const h of handles) h.kill('SIGTERM');
  };
};

/** Processes whose environment names this world's made-up user home (what a run left behind), as pids. */
export const leftovers = (userHome: string): number[] => {
  const mine: number[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue;
    try {
      const env = readFileSync(join('/proc', entry, 'environ'), 'utf8').split('\0');
      if (env.includes(`HOME=${userHome}`)) mine.push(Number(entry));
    } catch {
      /* not ours or gone */
    }
  }
  return mine.filter(pid => pid !== process.pid);
};

/** Ends the tmux servers under this home, then any process still carrying its FY_HOME, by pid. */
export const cleanup = async (world: World): Promise<number> => {
  const socks = Bun.spawnSync(
    ['find', world.fyHome, '-maxdepth', '5', '-name', '*.sock', '-not', '-name', 'fyd.sock'],
    { stdout: 'pipe', stderr: 'ignore' },
  )
    .stdout.toString()
    .split('\n')
    .filter(l => l !== '');
  for (const sock of socks) Bun.spawnSync(['tmux', '-S', sock, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' });
  await sleep(1500);
  for (const pid of leftovers(world.userHome)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* gone */
    }
  }
  await sleep(1500);
  return leftovers(world.userHome).length;
};

export const exists = existsSync;
