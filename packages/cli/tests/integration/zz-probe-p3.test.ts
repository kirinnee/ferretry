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
const F = ['lead', 'peer', 'helper', 'gone'] as const;
let daemon: RealDaemon;
let scratch: string;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'lead', mode: 'auto', project: HARBOUR },
      { id: 'peer', mode: 'auto', project: HARBOUR },
      { id: 'helper', mode: 'auto', project: HARBOUR, parent: 'lead' },
      { id: 'gone', mode: 'auto', project: HARBOUR },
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

const FORMED: Readonly<Record<string, string>> = {
  '## Done when': '- G1: the shed is blue',
  '## Built check': '- run: look at it (proves G1)',
  '## Fits with the open work': 'nothing fits: a shed of its own',
};
const planOf = async (ferret: string, task: string): Promise<void> => {
  const lines = (await daemon.fy(ferret, ['task', 'spec', '--template', 'make'])).out.split('\n');
  const plan = lines.flatMap(line => (line.startsWith('## ') ? [line, FORMED[line] ?? 'said', ''] : [line])).join('\n');
  const sent = await daemon.fy(ferret, ['task', 'spec', task, '--file', '-'], daemon.home, plan);
  say('plan written ->', sent.code, sent.err.slice(0, 120));
};

describe('who hears: done, close, a task with two ferrets', () => {
  it('items done by their ferrets on one topic; then the topic', async () => {
    const t = await fy('lead', 'topic', 'new', '--file', await file('t.yaml', 'title: Cold room\npremise: The cold room.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n'));
    const topic = topicOf(t.out);
    const ids: Record<string, string> = {};
    for (const who of ['lead', 'peer'] as const) {
      const r = await fy(who, 'agenda', 'add', '--file', await file(`${who}.yaml`, item(`Rent for ${who}`, topic, `What rent does ${who} ask about ${who}-rent?`)));
      ids[who] = idOf(r.out);
    }
    await table('raised');
    await answer(ids.lead as string, 'ANSWER-LEAD near');
    await answer(ids.peer as string, 'ANSWER-PEER far', 'second');
    await table('both answered');
    await fy('lead', 'agenda', 'done', ids.lead as string, '--result', 'LEAD-RESULT rent fixed');
    await table('lead said done on its item');
    await fy('peer', 'agenda', 'done', ids.peer as string, '--result', 'PEER-RESULT rent fixed');
    await table('peer said done on its item: the last one on the topic');
    await Bun.sleep(65_000);
    await table('a minute later');
    const show = await fy('lead', 'topic', 'items', topic, '--state', 'closed');
    say('topic state read by lead:', show.out.replace(/\s+/g, ' ').slice(0, 300));
    const all = await fy('lead', 'topic', 'ls');
    say('topic ls lead:', all.out.replace(/\s+/g, ' ').slice(0, 300));
  });

  it('a task the owner gave peer and lead watches: its plan approved, its done', async () => {
    const flags = ['--kind', 'chore', '--ask', 'Paint the garden shed.', '--ask-source', 'the owner', '--assignee', 'peer', '--json'];
    const made = await fy('owner', 'task', 'new', 'Paint the garden shed', ...flags);
    const tid = ((made.json as { task?: { id: string } })?.task?.id) ?? '';
    say('task', tid);
    await fy('peer', 'task', 'triage', tid, '--kind', 'make', '--size', 'small', '--risk', 'low');
    await planOf('peer', tid);
    await table('plan written by peer (holder); the lead of the project is another ferret');
    const ap = await fy('owner', 'task', 'approve', tid);
    say('approve ->', ap.code);
    await table('the owner approved the plan');
    await Bun.sleep(20_000);
    await table('20 s later');
    const st = await fy('peer', 'task', 'stage', tid, 'done', '--reason', 'the shed is blue');
    say('done ->', st.code);
    await Bun.sleep(5000);
    await table('peer moved the task to done');
  });
});
