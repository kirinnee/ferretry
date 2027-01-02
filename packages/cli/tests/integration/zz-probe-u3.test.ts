import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/** PROBE, NOT FOR GIT: who hears an answer on an item, with four ferrets of one project. Prints a table. */
setDefaultTimeout(300_000);
const HARBOUR = '44444444-4444-4444-8444-444444444444';
const F = ['lead', 'other', 'h1', 'h2'] as const;
let daemon: RealDaemon;
let scratch: string;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'lead', mode: 'interactive', project: HARBOUR },
      { id: 'other', mode: 'interactive', project: HARBOUR },
      { id: 'h1', mode: 'auto', project: HARBOUR, parent: 'lead' },
      { id: 'h2', mode: 'auto', project: HARBOUR, parent: 'lead' },
    ],
    {},
    { workOn: true },
  );
  scratch = await mkdtemp(join(tmpdir(), 'fy-probe-heard-'));
});
afterAll(async () => {
  await daemon?.dispose();
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});
const file = async (name: string, text: string): Promise<string> => {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
};
const say = (...a: unknown[]) => console.log('PROBE', ...a);
const fy = async (who: string, ...args: string[]) => {
  const r = await daemon.fy(who, args);
  say(`${who}$ fy ${args.join(' ').slice(0, 90)} -> ${r.code} ${(r.code === 0 ? r.out : r.err).replace(/\s+/g, ' ').slice(0, 160)}`);
  return r;
};
const idOf = (out: string): string => /\b(A[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';
const topicOf = (out: string): string => /#(T[1-9][0-9]*)\b/u.exec(out)?.[1] ?? '';
const item = (title: string, topic: string, words: string): string =>
  [
    'type: choice',
    `topic: ${topic}`,
    `title: ${title}`,
    'overview:',
    '  - { label: Context, text: "The shop has none now." }',
    `now: "> ${words}\\n\\nThe shop has none now. We looked at two of them last week, and both are kept for us until Friday.\\n\\nPick one of the two, then I order it."`,
    'options:',
    '  - { label: First, detail: It is near. }',
    '  - { label: Second, detail: It is far. }',
    'recommended: First',
    'why: It is nearer.',
    'tabs: not-needed',
    'after: Nothing more.',
    '',
  ].join('\n');
const db = <R>(sql: string): R[] => {
  const d = new Database(join(daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
  try {
    return d.query<R, []>(sql).all();
  } finally {
    d.close();
  }
};
let seen = new Set<string>();
/** What every ferret was handed since the last table: the outbox deliver rows, and each ferret's sends.jsonl. */
const table = async (label: string) => {
  await Bun.sleep(4000);
  say(`==== ${label}`);
  for (const row of db<Record<string, unknown>>("SELECT * FROM outbox WHERE kind = 'deliver'")) {
    const key = JSON.stringify(row);
    if (seen.has(key)) continue;
    seen.add(key);
    const p = JSON.parse(String(row.payload)) as { ferret?: string; text?: string; hold?: boolean; wake?: string; from?: string };
    say(
      `OUTBOX to=${p.ferret} id=${String(row.effect_id ?? row.id ?? '?')} hold=${p.hold === true} wake=${p.wake !== undefined} from=${p.from ?? '-'} words=${String(p.text).replace(/\s+/g, ' ').slice(0, 110)}`,
    );
  }
  for (const f of F) {
    const path = join(daemon.home, 'state/conversation', f, 'sends.jsonl');
    if (!existsSync(path)) {
      say(`SENDS ${f}: no file`);
      continue;
    }
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    const byId = new Map<string, string>();
    for (const l of lines) {
      try {
        const j = JSON.parse(l) as { sendId?: string; text?: string; state?: string };
        byId.set(j.sendId ?? '?', `${j.state ?? ''} ${String(j.text ?? l).replace(/\s+/g, ' ').slice(0, 110)}`);
      } catch {
        /* a line */
      }
    }
    for (const [k, v] of byId) {
      const key = `S ${f} ${k} ${v}`;
      if (seen.has(key)) continue;
      seen.add(key);
      say(`SENDS ${f} id=${k.slice(0, 40)} ${v}`);
    }
  }
};
const answer = async (id: string, words: string, choice = 'first') => {
  const { etag } = JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as { etag: string };
  const r = await daemon.call('POST', `/v1/agendas/${id}/answer`, { etag, reply: { type: 'choice', choice, text: words } }, { 'x-fy-request-id': crypto.randomUUID() });
  say(`owner answers ${id} "${words}" -> ${r.status} ${r.status === 200 ? '' : r.text.slice(0, 200)}`);
};

const tid = (r: { json?: unknown }): string => ((r.json as { task?: { id: string } } | undefined)?.task?.id) ?? '';
const newTask = async (who: string, title: string, assignee: string, extra: string[] = []) =>
  tid(await fy(who, 'task', 'new', title, '--kind', 'chore', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', assignee, ...extra, '--json'));
const settle = async (label: string) => {
  await Bun.sleep(7000);
  await table(label);
};

describe('who hears a change: one interactive lead, two automatic helpers, a second interactive ferret, one topic', () => {
  it('topics', async () => {
    const t = await fy('lead', 'topic', 'new', '--file', await file('t.yaml', 'title: Cold room\npremise: The cold room.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n'));
    const topic = topicOf(t.out);
    const ids: Record<string, string> = {};
    for (const who of ['lead', 'other'] as const) {
      const r = await fy(who, 'agenda', 'add', '--file', await file(`${who}.yaml`, item(`Rent for ${who}`, topic, `What rent does ${who} ask about ${who}-rent?`)));
      ids[who] = idOf(r.out);
    }
    await fy('h1', 'agenda', 'add', '--file', await file('h1.yaml', item('Rent for h1', topic, 'What rent does h1 ask about h1-rent?')));
    await settle('T1 two items raised, and a helper tried to raise one');
    await answer(ids.lead as string, 'ANSWER-LEAD near');
    await settle('T2 the owner answered the lead item');
    await fy('lead', 'agenda', 'done', ids.lead as string, '--result', 'LEAD-RESULT rent fixed');
    await settle('T3 the lead said done on its answered item');
    await fy('owner', 'agenda', 'merge', ids.other as string, '--into', ids.lead as string, '--same', '--why', 'the same question');
    await settle('T4 the owner joined the other ferret item into the lead item');
    await fy('lead', 'topic', 'ls');
  });

  it('board', async () => {
    const c1 = await newTask('owner', 'Paint the hall walls', 'lead');
    await fy('lead', 'task', 'triage', c1, '--kind', 'act', '--size', 'small', '--risk', 'low');
    const c2 = await newTask('lead', 'Sand oak planks', 'h1', ['--parent', c1]);
    const c3 = await newTask('lead', 'Mount brass hinges', 'h2', ['--parent', c1]);
    const c4 = await newTask('owner', 'Mend broken lamp', 'other');
    say('tasks', c1, c2, c3, c4);
    await settle('B1 tasks made: parent of the lead, two children for helpers, one of the other ferret');
    await fy('other', 'task', 'triage', c4, '--kind', 'act', '--size', 'tiny', '--risk', 'low');
    await settle('B2 other triaged its own task');
    await fy('owner', 'task', 'stage', c2, 'work');
    await settle('B3 the owner moved the helper task h1 to work');
    await fy('h2', 'task', 'block', c3, 'no hinges in stock');
    await settle('B4 helper h2 blocked its task');
    await fy('owner', 'task', 'stage', c3, 'work');
    await settle('B5 the owner moved the blocked helper task');
    await fy('owner', 'task', 'drop', c3, '--reason', 'not needed');
    await settle('B6 the owner dropped the helper task');
    await fy('owner', 'task', 'assign', c4, 'h1');
    await settle('B7 the owner handed the task of the other ferret to helper h1');
    await fy('owner', 'task', 'note', c1, 'the owner says: use white paint');
    await settle('B8 the owner wrote a note on the parent task of the lead');
    await fy('owner', 'task', 'stage', c1, 'done');
    await settle('B9 the owner moved the parent task to done');
    await fy('h1', 'task', 'stage', c4, 'done', '--reason', 'done');
    await settle('B10 helper h1 moved its (handed) task to done');
  });
});
