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

describe('who hears an answer', () => {
  it('items on one topic of four ferrets', async () => {
    const t = await fy('lead', 'topic', 'new', '--file', await file('t.yaml', 'title: Cold room\npremise: The cold room.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n'));
    const topic = topicOf(t.out);
    say('topic', topic);
    const ids: Record<string, string> = {};
    for (const who of F) {
      const r = await fy(who, 'agenda', 'add', '--file', await file(`${who}.yaml`, item(`Rent for ${who}`, topic, `What rent does ${who} ask about ${who}-rent?`)));
      ids[who] = idOf(r.out);
    }
    say('items', JSON.stringify(ids));
    expect((await daemon.call('POST', '/v1/ferrets/gone/stop', {})).status).toBe(200);
    await table('after raising (nobody answered)');
    await fy('lead', 'topic', 'items', topic);
    if (ids.lead !== '') {
      await answer(ids.lead, 'ANSWER-LEAD take the near one');
      await table('after the owner answered the LEAD item');
    }
    if (ids.peer !== '') {
      await answer(ids.peer, 'ANSWER-PEER take the far one', 'second');
      await table('after the owner answered the PEER item');
    }
    if (ids.gone !== '') {
      await answer(ids.gone, 'ANSWER-GONE near');
      await table('after the owner answered the STOPPED ferret item');
    }
    if (ids.helper !== '') {
      await answer(ids.helper, 'ANSWER-HELPER near');
      await table('after the owner answered the HELPER item');
    }
  });

  it('a task with an item: done', async () => {
    const mk = async (who: string, title: string, extra: string[]) =>
      await fy('owner', 'task', 'new', title, '--kind', 'chore', '--ask', `${title}.`, '--ask-source', 'the owner', '--assignee', who, ...extra, '--json');
    const a = await mk('lead', 'Count the chairs', []);
    const tid = ((a.json as { task?: { id: string } })?.task?.id) ?? '';
    say('task', tid);
    if (tid !== '') {
      const b = await mk('helper', 'Carry the chairs', ['--parent', tid]);
      say('child', JSON.stringify((b.json as { task?: { id: string } })?.task?.id));
      await fy('lead', 'task', 'triage', tid, '--kind', 'act', '--size', 'small', '--risk', 'low');
      await Bun.sleep(3000);
      await fy('lead', 'task', 'stage', tid, 'done', '--reason', 'chairs counted');
      await table('after the lead moved its task to done');
      const sent = (await fy('owner', 'task', 'show', tid, '--json')).out.slice(0, 0);
      expect(sent).toBe('');
    }
  });
});
