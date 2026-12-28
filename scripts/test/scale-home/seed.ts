/**
 * THE SEEDED SCALE HOME (CORE-8): a Ferretry home at the owner's size, built from nothing but this script, so every
 * scale acceptance of the core lane (page 1 of 10k ferrets, a boot that reads only live records, an index that never walks
 * 66k transcripts) runs against the same fixture instead of each making its own.
 *
 *   ferrets      10,000   `state/ferrets/<id>/ferret.json`      (a few live, the rest ended, a third of them autonomous)
 *   tasks         8,400   `state/board/cards/<id>.json`         (about one in 8.4 open, the rest closed)
 *   transcripts  66,000   `harness/claude/projects/…`, `harness/codex/sessions/…` (the conversation index bench's own generator)
 *
 * Every ferret and task record is checked against its owner's schema (`FerretRecordSchema`, `CardSchema`) as it is made, so
 * a change to either shape fails here instead of seeding a home no daemon would open. Everything is FAKE DATA under the
 * folder the caller names: nothing reads or names a real home (`~/.ferretry*`, `~/.claude`, `~/.codex`).
 *
 * Usage (a fresh or absent folder only; it refuses a non-empty one):
 *   bun scripts/test/scale-home/seed.ts <folder> [--ferrets N] [--cards N] [--transcripts N]
 * It prints one line of JSON: the counts, the folders and the seconds it took. The budget is 5 minutes at owner size.
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FerretRecordSchema } from '../../../packages/core/ferrets/contract/ids.ts';
import { CardSchema } from '../../../packages/plugins/board/contract/wire.ts';
import { writeStore } from '../../../packages/plugins/conversation/tests/support/synthetic-history.ts';

/** The owner's real size (docs/performance.md): the numbers every scale acceptance names. */
export const OWNER_SCALE = { ferrets: 10_000, cards: 8_400, transcripts: 66_000 } as const;
/** A budget the seeder is judged by at owner size. */
export const SEED_BUDGET_MS = 5 * 60_000;

export interface ScaleOptions {
  readonly home: string;
  readonly ferrets?: number;
  readonly cards?: number;
  readonly transcripts?: number;
  /** The clock every record is dated from; fixed by default so two homes are the same home. */
  readonly nowMs?: number;
}

export interface ScaleHome {
  readonly home: string;
  readonly ferrets: number;
  readonly cards: number;
  readonly transcripts: number;
  readonly ferretsDir: string;
  readonly cardsDir: string;
  readonly claudeHome: string;
  readonly codexHome: string;
  readonly tookMs: number;
}

const FIXED_NOW_MS = Date.parse('2026-12-08T12:00:00.000Z');
const MACHINE = 'machine-scale';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const WRITE_CONCURRENCY = 64;
/** The owner's board is 1,000 open of 8,400: about one task in 8.4. */
const OPEN_EVERY = 8.4;

const iso = (ms: number): string => new Date(ms).toISOString();
export const ferretIdOf = (n: number): string => `fer-${String(n).padStart(6, '0')}`;
const KINDS = ['feature', 'bug', 'infra', 'chore'] as const;
const PREFIX = { feature: 'F', bug: 'B', infra: 'I', chore: 'C' } as const;

/** Runs `work` over `0…count`, `WRITE_CONCURRENCY` at a time. */
async function each(count: number, work: (index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let at = next++; at < count; at = next++) await work(at);
  };
  await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, count) }, lane));
}

/** One ferret record, as `state/ferrets/<id>/ferret.json` holds it. The last 20 are live; every third is autonomous. */
export function ferretRecord(index: number, total: number, nowMs: number): unknown {
  const live = index >= total - 20;
  const createdAt = nowMs - (total - index) * 60_000 * 30;
  const record = {
    format: 1,
    id: ferretIdOf(index),
    name: `ferret ${String(index)}`,
    ...(index % 10 === 0 ? {} : { parent: ferretIdOf(index - (index % 10)) }),
    role: index % 10 === 0 ? 'lead' : 'helper',
    mode: index % 3 === 0 ? 'auto' : 'interactive',
    harness: index % 9 === 0 ? 'codex' : 'claude-code',
    runner: 'tmux',
    folder: `/work/p${String(index % 40)}`,
    state: live ? (index % 2 === 0 ? 'working' : 'idle') : 'stopped',
    createdAt: iso(createdAt),
    stateAt: iso(live ? nowMs - 60_000 : createdAt + 20 * 60_000),
    ...(live ? {} : { cause: { kind: 'completed' } }),
    birth: index % 3 === 0 ? 'agent' : 'person',
  };
  FerretRecordSchema.parse(record);
  return record;
}

/** One task, as `state/board/cards/<id>.json` holds it. About one in 8.4 is open; the rest are closed. */
export function cardRecord(
  index: number,
  total: number,
  nowMs: number,
): { readonly id: string; readonly json: unknown } {
  const kind = KINDS[index % KINDS.length] ?? 'feature';
  const id = `${PREFIX[kind]}${String(Math.floor(index / KINDS.length) + 1)}`;
  const open = Math.floor(index / OPEN_EVERY) !== Math.floor((index + 1) / OPEN_EVERY);
  // Every task has a work block (E18): an open one waits in Triage (triage) or Spec, a closed one is Done; the lane follows the stage.
  const stage = open ? (index % 2 === 0 ? 'triage' : 'spec') : 'done';
  const laneId = open ? (index % 2 === 0 ? 'new' : 'spec') : 'done';
  const at = iso(nowMs - (total - index) * 600_000);
  const owner = ferretIdOf(index % 10_000);
  const actor = { kind: 'ferret', name: `ferret ${String(index % 10_000)}`, ferret: owner } as const;
  const record = {
    format: 1,
    id,
    machineId: MACHINE,
    projectId: PROJECT,
    laneId,
    kind,
    title: `Seeded task ${String(index)}`,
    summary: '',
    ask: { text: `seeded work ${String(index)}`, source: 'owner' },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    howToTest: '',
    owner,
    assignee: null,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    work: { kind: 'make', stage },
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: at,
    createdBy: actor,
    history: [{ seq: 1, at, actor, type: 'created', laneId }],
  };
  CardSchema.parse(record);
  return { id, json: record };
}

/** Writes the home. The folder must be absent or empty: a seed never mixes into someone's files. */
export async function seedScaleHome(options: ScaleOptions): Promise<ScaleHome> {
  const started = Date.now();
  const home = resolve(options.home);
  const ferrets = options.ferrets ?? OWNER_SCALE.ferrets;
  const cards = options.cards ?? OWNER_SCALE.cards;
  const transcripts = options.transcripts ?? OWNER_SCALE.transcripts;
  const nowMs = options.nowMs ?? FIXED_NOW_MS;
  const present = await readdir(home).catch(() => [] as string[]);
  if (present.length > 0) throw new Error(`refusing to seed ${home}: it is not empty`);
  const ferretsDir = join(home, 'state', 'ferrets');
  const cardsDir = join(home, 'state', 'board', 'cards');
  await mkdir(ferretsDir, { recursive: true });
  await mkdir(cardsDir, { recursive: true });

  await each(ferrets, async index => {
    const dir = join(ferretsDir, ferretIdOf(index));
    await mkdir(dir);
    await writeFile(join(dir, 'ferret.json'), `${JSON.stringify(ferretRecord(index, ferrets, nowMs))}\n`);
  });

  const next = { bug: 1, feature: 1, infra: 1, chore: 1 };
  await each(cards, async index => {
    const card = cardRecord(index, cards, nowMs);
    await writeFile(join(cardsDir, `${card.id}.json`), `${JSON.stringify(card.json)}\n`);
  });
  for (let index = 0; index < cards; index += 1) {
    const kind = KINDS[index % KINDS.length] ?? 'feature';
    next[kind] = Math.floor(index / KINDS.length) + 2;
  }
  await writeFile(join(home, 'state', 'board', 'counters.json'), `${JSON.stringify({ format: 1, next })}\n`);

  const store = await writeStore(join(home, 'harness'), transcripts, nowMs);
  return {
    home,
    ferrets,
    cards,
    transcripts,
    ferretsDir,
    cardsDir,
    claudeHome: store.claudeHome,
    codexHome: store.codexHome,
    tookMs: Date.now() - started,
  };
}

/** `--ferrets 100` style numbers from an argument list; a missing flag is `undefined`. */
export function numberFlag(args: readonly string[], flag: string): number | undefined {
  const at = args.indexOf(flag);
  if (at < 0) return undefined;
  const value = Number(args[at + 1]);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${flag} wants a whole number`);
  return value;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const home = args[0];
  if (home === undefined || home.startsWith('--')) {
    console.error('usage: bun scripts/test/scale-home/seed.ts <folder> [--ferrets N] [--cards N] [--transcripts N]');
    process.exit(2);
  }
  const done = await seedScaleHome({
    home,
    ferrets: numberFlag(args, '--ferrets'),
    cards: numberFlag(args, '--cards'),
    transcripts: numberFlag(args, '--transcripts'),
  });
  console.log(
    JSON.stringify({ ...done, seconds: Math.round(done.tookMs / 100) / 10, budgetSeconds: SEED_BUDGET_MS / 1000 }),
  );
}
