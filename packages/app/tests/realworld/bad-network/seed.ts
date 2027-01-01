/**
 * THE LEAD-SIZED BOARD (plan §4 "Seed"): one stopped lead ferret whose agenda is what a lead's is, over a megabyte on the
 * wire, built from repeated realistic synthetic items: authored ask text only, no pane, page or vault text, no secret.
 *
 * Nothing is faked on the answering side. The ferret is a record written into the daemon's home before its second boot
 * (`startDaemon`'s `seed`), and the items are raised through the daemon's own agenda route as that ferret, so the daemon
 * validates, stores and serves them as it serves any board.
 */
import { Database } from 'bun:sqlite';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The lead's id: the shape `fy` mints (`<time>-<random>`). */
export const LEAD_FERRET = 'mwbn0001-5e55c4ee';
/** A second, small ferret: the answer runs use its board, so each poll of the daemon is cheap and the lead's board stays the big one. */
export const ANSWER_FERRET = 'mwbn0002-5e55c4ee';
/** The first board item and the one the answer runs answer: a two-choice question, always open. */
export const ANSWER_CHOICES = ['Yes', 'No'] as const;

/** One of the archived ones of a crowd: its owner stopped it, and the line that says so is in its folder. */
export const ARCHIVED_FERRET = 'mwbna5c1-5e55c4ee';
/** Another archived one, which ran on Codex. */
export const ARCHIVED_CODEX = 'mwbna5c2-5e55c0de';

const AT = '2026-12-02T10:00:00.000Z';

/** Writes the two ferret records, as a daemon that had started them left them. */
export const plantFerrets = async (home: string): Promise<void> => {
  await plantFerret(home, LEAD_FERRET, 'Ada');
  await plantFerret(home, ANSWER_FERRET, 'Bea');
};

/**
 * A crowd of ferrets that ended, as a machine in daily use holds. Nine of ten are helpers that were archived: their folders are there and they stand
 * in no list. The tenth is a person's own, which is never archived.
 */
export const plantCrowd = async (home: string, count: number): Promise<void> => {
  // No two alike in id, name, folder or time, as on a real machine: a list of them is not smaller than it would be there.
  const next = stream(count);
  const letters = (length: number): string =>
    Array.from({ length }, () => Math.floor(next() * 36).toString(36)).join('');
  const ferrets = Array.from({ length: count }, () => ({
    id: `mw${letters(6)}-${letters(8).replaceAll(/[^0-9a-f]/gu, '7')}`,
    name: `${letters(1).toUpperCase()}${letters(4 + Math.floor(next() * 5))}`,
    folder: join(home, 'work', letters(7)),
    at: new Date(Date.parse(AT) - Math.floor(next() * 9e9)).toISOString(),
  }));
  if (ferrets[1] !== undefined) ferrets[1] = { ...ferrets[1], id: ARCHIVED_FERRET, name: 'Cleo' };
  if (ferrets[2] !== undefined) ferrets[2] = { ...ferrets[2], id: ARCHIVED_CODEX, name: 'Cody' };
  for (const each of ferrets)
    await plantFerret(home, each.id, each.name, each.folder, each.at, each.id === ARCHIVED_CODEX ? 'codex' : 'claude-code');
  if (ferrets[1] !== undefined)
    await writeFile(
      join(home, 'state', 'ferrets', ARCHIVED_FERRET, 'causes.jsonl'),
      `${JSON.stringify({ format: 1, at: ferrets[1].at, act: 'stop', actor: { kind: 'owner' }, reason: 'for the night', bootId: 'boot-1' })}\n`,
      { mode: 0o600 },
    );
  // The first boot made this file; who is archived is written there alone.
  const lineage = new Database(join(home, 'state', 'ferrets', 'lineage.sqlite'), { readwrite: true });
  try {
    const row = lineage.query(
      "INSERT INTO lineage (id, parent, mode, state, created_at, ended_at, archived) VALUES (?1, NULL, 'auto', 'stopped', ?2, ?2, 1)",
    );
    const info = lineage.query(
      'INSERT INTO archive_info (id, archived_at, name, config_created_at, config_updated_at, last_sequence, updated_at) VALUES (?1, ?2, ?3, ?4, ?4, 0, ?4)',
    );
    lineage.transaction(() => {
      for (const [index, each] of ferrets.entries()) {
        if (index % 10 === 0) continue;
        row.run(each.id, Date.parse(each.at));
        info.run(each.id, Date.parse(each.at), each.name, each.at);
      }
    })();
  } finally {
    lineage.close();
  }
  // Each was started once, so Lessons holds a record of it.
  await mkdir(join(home, 'state', 'lessons'), { recursive: true, mode: 0o700 });
  await writeFile(
    join(home, 'state', 'lessons', 'state.json'),
    `${JSON.stringify({ format: 1, ferrets: ferrets.map(({ id, name, at }) => ({ ferretId: id, name, passive: false, since: at, setBy: 'default' })) })}\n`,
    { mode: 0o600 },
  );
};

const plantFerret = async (
  home: string,
  id: string,
  name: string,
  // The ferret's working folder: an empty one inside the sandbox home, so no panel lists anything of the machine's.
  workFolder: string = join(home, 'work'),
  at: string = AT,
  harness: 'claude-code' | 'codex' = 'claude-code',
): Promise<void> => {
  const folder = join(home, 'state', 'ferrets', id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await mkdir(workFolder, { recursive: true, mode: 0o700 });
  const record = {
    format: 1,
    id,
    name,
    role: 'lead',
    harness,
    runner: 'tmux',
    runtime: harness === 'codex' ? 'codex-default' : 'claude-default',
    folder: workFolder,
    state: 'stopped',
    createdAt: at,
    stateAt: at,
  };
  await writeFile(join(folder, 'ferret.json'), `${JSON.stringify(record)}\n`, { mode: 0o600 });
};

const WORDS = (
  'the of and to in a is that for it as was with be by on not this are or from at which but have an had they you were ' +
  'their one all we can has there been if more when will would who so no release build canary region rollout deploy ' +
  'service owner budget error latency checkout payment queue worker retry backoff cluster node pod ingress cache ' +
  'database migration schema index replica primary failover alert dashboard metric threshold incident postmortem review ' +
  'approve merge branch commit pipeline artifact signed verified staging production traffic percent shift gradual hold ' +
  'wider narrower rollback revert flag toggle config rotate session device phone browser mobile network timeout ' +
  'deadline reconnect socket stream agenda answer question decision option risk impact customer support ticket before ' +
  'after during because although however therefore meanwhile still already again later today tomorrow friday weekend ' +
  'freeze window maintenance planned unplanned minor major critical blocked waiting ready pending approved'
).split(' ');
const REGIONS = ['us-west-2', 'eu-central-1', 'ap-southeast-1', 'us-east-1', 'sa-east-1'];

/** A fixed-seed stream, so the board is the same every run and its size is a fact, not luck. */
const stream = (seed: number): (() => number) => {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

/** About `chars` characters of varied English-like brief text: words from a vocabulary, region names and numbers. */
const brief = (n: number, chars: number): string => {
  const next = stream(n * 7919);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  let text = '';
  while (text.length < chars) {
    const count = 8 + Math.floor(next() * 14);
    const sentence = Array.from({ length: count }, () => {
      const roll = next();
      if (roll < 0.04) return pick(REGIONS);
      if (roll < 0.08) return String(Math.floor(next() * 900) + 10);
      return pick(WORDS);
    }).join(' ');
    text += `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}. `;
  }
  return text.slice(0, chars);
};

/** A daemon call as the owner at the machine, speaking as the lead ferret (the agenda routes' own `x-ferretry-session-id`). */
export type AsLead = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;

/** The lead's board: four long items (see the context line below for why not ten). */
const BIG_ITEMS = 4;

/** Raises long-brief asks on the lead; returns how many items the board holds. */
export const raiseLeadBoard = async (asLead: AsLead): Promise<number> => {
  const add = async (body: unknown, label: string): Promise<void> => {
    const answer = await asLead('POST', `/v1/ferrets/${LEAD_FERRET}/agenda`, body);
    if (answer.status !== 200)
      throw new Error(`seeding ${label} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
  };
  for (let n = 1; n <= BIG_ITEMS; n += 1)
    await add(
      {
        action: 'add',
        title: `Rollout order ${n}`,
        subject: `Which region goes next for release ${n}?`,
        why: brief(n + 10, 400),
        premise: brief(n + 20, 3_000),
        decided: brief(n + 30, 3_000),
        stillOpen: brief(n + 40, 3_000),
        impact: brief(n + 50, 3_000),
        // On this base an item is capped at 64,000 characters in all (its point segments and its context are one text), and the asks database refuses a fifth of them (`too-large`): the board is four items of about 58,000, ~0.23 MB, not the 1.2 MB the 4.x rig seeded.
        context: brief(n + 60, 46_000),
        howToResolve: 'Answer in words, or name a region.',
        ask: { kind: 'open-question' },
      },
      `item ${n}`,
    );
  return BIG_ITEMS;
};

/** A small two-choice question on the answer ferret; returns its agenda id. */
export const raiseQuestion = async (asAnswerFerret: AsLead, subject: string): Promise<string> => {
  const answer = await asAnswerFerret('POST', `/v1/ferrets/${ANSWER_FERRET}/agenda`, {
    action: 'add',
    title: subject,
    subject,
    why: 'The fix is ready.',
    premise: 'The checkout fix passed its checks.',
    context: 'Nothing else is waiting on it.',
    howToResolve: 'Pick one.',
    ask: { kind: 'multiple-choice', options: ANSWER_CHOICES.map(label => ({ label })) },
  });
  if (answer.status !== 200)
    throw new Error(`raising a question answered ${answer.status}: ${answer.text.slice(0, 200)}`);
  const items = (JSON.parse(answer.text) as { items: { id: string; subject: string }[] }).items;
  const found = items.find(item => item.subject === subject);
  if (found === undefined) throw new Error('the raised question is not on the board');
  return found.id;
};

/** How many times the owner's answer was applied to an item (the daemon's own history), and whether it is open. */
export const appliedAnswers = async (asAnswerFerret: AsLead, id: string): Promise<number> => {
  const board = await asAnswerFerret('GET', `/v1/ferrets/${ANSWER_FERRET}/agenda`);
  const all = JSON.parse(board.text) as {
    items: { id: string; history?: { kind: string }[] }[];
    resolved?: { id: string; history?: { kind: string }[] }[];
  };
  const item = [...all.items, ...(all.resolved ?? [])].find(entry => entry.id === id);
  return item?.history?.filter(entry => entry.kind === 'replied').length ?? 0;
};

/** Takes an item off the board (the owner's Skip), so the next run has room. */
export const dismissQuestion = async (asAnswerFerret: AsLead, id: string): Promise<void> => {
  await asAnswerFerret('POST', `/v1/ferrets/${ANSWER_FERRET}/agenda`, { action: 'dismiss', id });
};
