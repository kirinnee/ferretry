/** What every step is handed, and the few helpers they share. A step returns FACTS; `judge.ts` is the one place that judges them. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ModelServer, type Seen, newNonce } from './model.ts';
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

export { newNonce };

export { RigFault } from './world.ts';

/** The states a ferret can really be in (`FerretState`); anything else the API says is not a state. */
export const FERRET_STATES = ['starting', 'working', 'idle', 'stopped'] as const;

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

/** The state, but only when it is one a ferret can really be in (else 'unknown': the API said something else, or nothing). */
export const knownStateOf = async (ctx: Ctx, id: string): Promise<string> => {
  const state = await stateOf(ctx, id);
  return (FERRET_STATES as readonly string[]).includes(state) ? state : 'unknown';
};

/** Newest request of a ferret. */
export const lastSeen = (ctx: Ctx, id: string): Seen | undefined => ctx.model.of(id).at(-1);

/** How many user texts of the newest conversation of this ferret carry the nonce (directly, or through the file they point at). */
export const typedNonce = (ctx: Ctx, id: string, nonce: string): number => {
  const last = lastSeen(ctx, id);
  return last === undefined ? 0 : (last.typed[nonce] ?? 0);
};

/** The model's final answer to the task or message with this nonce was sent: it says `ACK <nonce>`. */
export const answeredNonce = (ctx: Ctx, id: string, nonce: string): boolean =>
  ctx.model.of(id).some(s => s.answered === 'text' && s.finalText.includes(`ACK ${nonce}`));

/** The time of the first final answer carrying the nonce (0 when none). */
export const answeredAt = (ctx: Ctx, id: string, nonce: string): number =>
  ctx.model.of(id).find(s => s.answered === 'text' && s.finalText.includes(`ACK ${nonce}`))?.at ?? 0;

// The program's own transcript files under this world's home: Claude Code `projects/<dir>/<id>.jsonl`, Codex `sessions/<date>/rollout-<id>.jsonl`.
const transcriptFiles = (home: string): string[] =>
  Bun.spawnSync(
    ['find', home, '-type', 'f', '(', '-path', '*/projects/*.jsonl', '-o', '-name', 'rollout-*.jsonl', ')'],
    { stdout: 'pipe', stderr: 'ignore' },
  )
    .stdout.toString()
    .split('\n')
    .filter(l => l !== '');

/**
 * The nonces the PROGRAM said: every `ACK <nonce> …` that stands as an assistant message in the program's own transcript. That is the
 * proof the program took the answer from the wire and kept it (not only that our server meant to send it).
 */
export const saidNonces = (ctx: Ctx): Set<string> => {
  const said = new Set<string>();
  for (const file of transcriptFiles(ctx.world.userHome)) {
    let body = '';
    try {
      body = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of body.split('\n')) {
      if (!line.includes('"assistant"')) continue;
      for (const m of line.matchAll(/ACK ((?:MXN-[0-9a-f]{12}[ ,]*)+)/gu))
        for (const nonce of (m[1] ?? '').match(/MXN-[0-9a-f]{12}/gu) ?? []) said.add(nonce);
    }
  }
  return said;
};

/** Waits (a transcript is written a moment after the answer) until the program's transcript holds every wanted answer, or the time is up. */
export const waitSaid = async (ctx: Ctx, wanted: readonly string[], ms = 20_000): Promise<Set<string>> => {
  let said = saidNonces(ctx);
  const from = now();
  while (wanted.some(n => !said.has(n)) && now() - from < ms) {
    await sleep(700);
    said = saidNonces(ctx);
  }
  return said;
};

/** The ferrets the daemon lists now (id, name, state). */
export const listFerrets = async (ctx: Ctx): Promise<{ id: string; name: string; state: string }[]> => {
  const res = await ctx.world.api('GET', '/v1/ferrets');
  // an answer that is not the list is a failure to read, never "no ferrets": an empty list that was really an error hid a fault once
  if (res.status !== 200 || !Array.isArray(res.json.items))
    throw new Error(`GET /v1/ferrets did not answer a list: status ${String(res.status)} ${res.text.slice(0, 120)}`);
  const items = res.json.items as Record<string, unknown>[];
  return items.map(i => ({ id: String(i.id ?? ''), name: String(i.name ?? ''), state: String(i.state ?? '') }));
};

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

/** What one task or message went through, from the made-up model's last request of it: the tools the program called after it, and what each answered. */
export interface Phase {
  readonly nonce: string;
  readonly answered: boolean;
  readonly typed: number;
  readonly said: boolean;
  readonly calls: readonly string[];
  readonly results: readonly { readonly text: string; readonly error: boolean }[];
}

export const phaseOf = (ctx: Ctx, id: string, nonce: string, said: ReadonlySet<string>): Phase => {
  const last = ctx.model.of(id).findLast(s => s.answered === 'text' && s.finalText.includes(`ACK ${nonce}`));
  return {
    nonce,
    answered: last !== undefined,
    typed: typedNonce(ctx, id, nonce),
    said: said.has(nonce),
    calls: last?.callNames ?? [],
    results: last?.results ?? [],
  };
};
