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

describe('an old stands join, answered', () => {
  it('lead item A with the peer item joined into it as an older build did; peer stopped; owner answers A', async () => {
    const t = await fy('lead', 'topic', 'new', '--file', await file('t.yaml', 'title: Cold room\npremise: The cold room.\ntabs:\n  - { id: status, title: Status, type: status, body: ok }\n'));
    const topic = topicOf(t.out);
    const ids: Record<string, string> = {};
    for (const who of ['lead', 'peer', 'gone'] as const) {
      const r = await fy(who, 'agenda', 'add', '--file', await file(`${who}.yaml`, item(`Rent for ${who}`, topic, `What rent does ${who} ask about ${who}-rent?`)));
      ids[who] = idOf(r.out);
    }
    say('items', JSON.stringify(ids));
    const j = await fy('owner', 'agenda', 'merge', ids.peer as string, '--into', ids.lead as string, '--same', '--why', 'the same question');
    say('owner join ->', j.code);
    // what an older build wrote on top of the join (joined-by-an-older-build.ts)
    const d = new Database(join(daemon.home, 'state/asks/asks.sqlite'));
    d.exec('PRAGMA busy_timeout = 20000');
    const from = Number((ids.peer as string).slice(1));
    const into = Number((ids.lead as string).slice(1));
    const heard = (d.query('SELECT coalesce(max(seq), 0) AS n FROM ask_acts WHERE ask_id = ?').get(into) as { n: number }).n;
    d.query("UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.by', 'peer', '$.tidy.byName', 'Peer') WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)").run(from, from);
    const r1 = d.query("UPDATE ask_versions SET content_json = json_set(content_json, '$.tidy.stands', json(?)) WHERE ask_id = ? AND v = (SELECT max(v) FROM ask_versions WHERE ask_id = ?)").run(JSON.stringify({ heard }), from, from);
    const r2 = d.query("UPDATE ask_objects SET verify_pending = coalesce(verify_pending, '') || '+stands' WHERE ask_id = ?").run(from);
    say('stands written', r1.changes, r2.changes, 'heard', heard);
    d.close();
    expect((await daemon.call('POST', '/v1/ferrets/peer/stop', {})).status).toBe(200);
    await table('before the answer');
    await answer(ids.lead as string, 'ANSWER-STANDS take the near one');
    await table('after the owner answered the LEAD item that the PEER item stands with');
    await Bun.sleep(65_000);
    await table('a minute later');
    await answer(ids.gone as string, 'ANSWER-GONE-CONTROL take the near one');
    await table('control: the answer to an item that stands with nothing');
  });
});
