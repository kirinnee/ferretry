/**
 * FILL THE HOME (geary, topics walk): the OLD build writes a throwaway home through its OWN routes, then stops. Nothing is written by hand
 * except the dates of T2's own items (daemon stopped). Made-up values only; loopback only.
 *
 *   bun scripts/test/topics-walk/fill-home.ts <old-root> <out-dir> [--stage=N]
 *
 * Output: <out-dir>/gen/{fy-home,user-home} (the home), <out-dir>/fill-ids.json (what is where), <out-dir>/fill.log.
 * Every step is PASS or FAIL with its words; a FAIL never stops the fill (the table says what is missing), a boot failure does.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boot, call, makeRig, seedFerret, type Reply, type Running } from './lib.ts';

const OLD = resolve(process.argv[2] ?? '');
const OUT = resolve(process.argv[3] ?? '');
if (process.argv[2] === undefined || process.argv[3] === undefined)
  throw new Error('usage: fill-home.ts <old-root> <out-dir>');
await mkdir(OUT, { recursive: true });

const ids: Record<string, unknown> = {};
const lines: string[] = [];
const say = (text: string): void => {
  lines.push(text);
  console.log(text);
};
const step = async <T>(name: string, run: () => Promise<T>): Promise<T | undefined> => {
  try {
    const value = await run();
    say(`PASS  ${name}`);
    return value;
  } catch (error) {
    say(`FAIL  ${name}  ${error instanceof Error ? error.message : String(error)}`.slice(0, 700));
    return undefined;
  }
};
const need = (reply: Reply, what: string): any => {
  if (reply.status !== 200) throw new Error(`${what}: ${String(reply.status)} ${reply.text.slice(0, 400)}`);
  return reply.json;
};

const rig = await makeRig(join(OUT, 'gen'));
const asFerret = { authorization: `Bearer ${rig.token}` };
await seedFerret(rig, OLD);
let d: Running = await boot(rig, OLD);
say(`# old build ${OLD}, home ${rig.home}`);
// Board (and the agenda) are on a home only when the OWNER switched them on: through the switch route, as the owner does (a hand edit is held),
// then the daemon starts again, because it picks its plugins at boot.
await step('the owner switches the work plugins on (switch route), restart', async () => {
  for (const id of ['board']) {
    const r = await call(d, 'POST', '/v1/plugins/switch', { id, to: 'on', withNeeds: true });
    ids[`switch.${id}`] = `${String(r.status)} ${r.text.slice(0, 300)}`;
    if (r.status !== 200) throw new Error(ids[`switch.${id}`] as string);
  }
  await d.stop();
  d = await boot(rig, OLD);
  const board = await call(d, 'GET', '/v1/board/ids');
  ids['board.ids'] = `${String(board.status)} ${board.text.slice(0, 200)}`;
  if (board.status !== 200) throw new Error(`Board still not there: ${ids['board.ids'] as string}`);
});

// ─── topics ───────────────────────────────────────────────────────────────────────────────────────────────────
const topicBody = (title: string, premise: string, extra: Record<string, unknown> = {}) => ({
  title,
  premise,
  context: '',
  tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: `${title}: frame first, roof second.` }],
  pinned: [],
  ...extra,
});
const makeTopic = async (
  key: string,
  title: string,
  premise: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) => {
  const made = need(
    await call(d, 'POST', '/v1/topics', { topic: topicBody(title, premise, extra) }, headers),
    `make ${key}`,
  );
  ids[key] = made.id;
  return made as { id: string };
};
await step('T1 (made by lead1, so lead1 leads it; 2 tabs)', () =>
  makeTopic(
    'T1',
    'Garden shed rebuild',
    'A made-up shed for the topics walk.',
    {
      tabs: [
        { id: 'plan', title: 'Plan', type: 'status', body: 'Frame first, roof second.' },
        { id: 'notes', title: 'Notes', type: 'notes', body: 'The saw is in the blue box.' },
      ],
    },
    asFerret,
  ),
);
await step('T2 (to be archived)', () =>
  makeTopic('T2', 'Window box planting', 'A made-up planter, finished long ago.'),
);
await step('T3 (open and empty)', () =>
  makeTopic('T3', 'Bicycle shelter sketch', 'A made-up shelter, nothing on it yet.'),
);
await step('T4 (the word will be asked)', () =>
  makeTopic('T4', 'Compost bin layout', 'A made-up bin, its word is still being asked.', {}, asFerret),
);
await step('T5 (the word set on the topic itself)', async () => {
  const made = await makeTopic('T5', 'Tool wall plan', 'A made-up wall of tools.');
  const read = need(await call(d, 'GET', `/v1/topics/${made.id}`), 'read T5');
  ids.T5read = JSON.stringify(read).slice(0, 300);
  const put = need(
    await call(
      d,
      'PUT',
      `/v1/topics/${made.id}`,
      {
        etag: read.etag,
        topic: {
          ...(read.topic ?? read.page ?? topicBody('Tool wall plan', 'A made-up wall of tools.')),
          autonomy: 'own',
        },
      },
      { 'x-fy-topic-owner-write': '1' },
    ),
    'T5 word own',
  );
  ids.T5put = JSON.stringify(put).slice(0, 200);
});

// T1: two more versions
await step('T1 versions 2 and 3', async () => {
  for (const n of [2, 3]) {
    const read = need(await call(d, 'GET', `/v1/topics/${ids.T1}`), 'read T1');
    const body = read.topic ?? read.page;
    need(
      await call(
        d,
        'PUT',
        `/v1/topics/${ids.T1}`,
        {
          etag: read.etag,
          topic: {
            ...body,
            premise: `${body.premise} (v${n})`,
            ...(n === 2
              ? {
                  pinned: [
                    { id: 'pin-one', text: 'Order the roof boards' },
                    { id: 'pin-two', text: 'Ask the neighbour about the fence' },
                  ],
                }
              : {}),
          },
        },
        { 'x-fy-topic-owner-write': '1' },
      ),
      `T1 v${n}`,
    );
  }
});

// ─── items ────────────────────────────────────────────────────────────────────────────────────────────────────
const common = (topic: string) => ({
  topic,
  about: 'The shed frame needs three small jobs before the roof goes on.',
  where: 'The base is level and the frame boards are cut.',
  need: 'Tick the jobs as you finish them.',
  tabs: [{ id: 'notes', title: 'Notes', body: 'The saw is in the blue box.' }],
  after: 'Then the roof boards are ordered.',
});
const item = async (key: string, topic: string, body: Record<string, unknown>) => {
  const made = need(await call(d, 'POST', '/v1/agendas', { item: { ...common(topic), ...body } }), `item ${key}`);
  ids[key] = made.id;
  return made as { id: string };
};
await step('T1: a to-do with a tick and a from-topic tab', async () => {
  const made = await item('T1.todo', String(ids.T1), {
    title: 'Three jobs on the shed frame',
    type: 'todo',
    tabs: [
      { id: 'notes', title: 'Notes', body: 'The saw is in the blue box.' },
      { id: 'plan-ref', 'from-topic': 'plan' },
    ],
    steps: [
      { id: 'level', text: 'Check the base is level', detail: 'Use the long spirit level.' },
      { id: 'brace', text: 'Fit the corner braces' },
      { id: 'paint', text: 'Paint the lower boards' },
    ],
  });
  const read = need(await call(d, 'GET', `/v1/agendas/${made.id}`), 'read todo');
  const text =
    (read.page?.steps ?? []).find((s: { id: string }) => s.id === 'level')?.text ?? 'Check the base is level';
  need(await call(d, 'PUT', `/v1/agendas/${made.id}/ticks`, { round: 1, step: 'level', text, done: true }), 'tick');
});
await step('T1: an open choice', () =>
  item('T1.choice', String(ids.T1), {
    title: 'Roof colour',
    type: 'choice',
    options: [{ label: 'Green', detail: 'Matches the fence.' }, { label: 'Grey' }, { label: 'Red' }],
    recommended: 'Green',
    why: 'It hides the moss best.',
  }),
);
const answerChoice = async (key: string) => {
  const read = need(await call(d, 'GET', `/v1/agendas/${ids[key]}`), `read ${key}`);
  const option = (read.page?.options ?? read.agenda?.rounds?.at(-1)?.action?.options ?? [])[0];
  ids[`${key}.read`] = JSON.stringify(read).slice(0, 400);
  need(
    await call(d, 'POST', `/v1/agendas/${ids[key]}/answer`, {
      etag: read.etag,
      reply: { type: 'choice', choice: option?.id ?? 'green' },
    }),
    `answer ${key}`,
  );
};
await step('T1: an answered choice', async () => {
  await item('T1.answered', String(ids.T1), {
    title: 'Door side',
    type: 'choice',
    options: [{ label: 'Left' }, { label: 'Right' }],
    recommended: 'Left',
    why: 'The path comes from the left.',
  });
  await answerChoice('T1.answered');
});
// What a FERRET (lead1, by its own token) raises: the dismissed item and the threads that tasks carry out.
const ferretItem = async (key: string, topic: string, body: Record<string, unknown>) => {
  const made = need(
    await call(
      d,
      'POST',
      '/v1/agendas',
      { item: { ...common(topic), ...body }, newItem: { reason: 'a different job on the same topic' } },
      asFerret,
    ),
    `ferret item ${key}`,
  );
  ids[key] = made.id;
  return made as { id: string };
};
await step('T1: a dismissed item (raised by a ferret, dismissed by it)', async () => {
  await ferretItem('T1.dismissed', String(ids.T1), { title: 'Delivery on Friday', type: 'got-it' });
  const r = await call(d, 'POST', '/v1/ferrets/lead1/agenda', { action: 'dismiss', id: ids['T1.dismissed'] }, asFerret);
  ids['T1.dismissed.reply'] = `${String(r.status)} ${r.text.slice(0, 300)}`;
  if (r.status !== 200) throw new Error(`dismiss: ${ids['T1.dismissed.reply']}`);
});
await step('T2: one item, answered (closed)', async () => {
  await item('T2.choice', String(ids.T2), {
    title: 'Planter colour',
    type: 'choice',
    options: [{ label: 'White' }, { label: 'Blue' }],
    recommended: 'White',
    why: 'Goes with the wall.',
  });
  await answerChoice('T2.choice');
});
await step('T4: an item for the word question to sit beside', () =>
  item('T4.todo', String(ids.T4), {
    title: 'Bin base',
    type: 'todo',
    steps: [{ id: 'dig', text: 'Dig the bin base' }],
  }),
);

// ─── tasks (Board): the REAL path to the owner's word `own` on T1 ────────────────────────────────────────────────
const CLEAR = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
};
const REQUIRED = ['Goal', 'Done when', 'Approach', 'Decisions', 'Not doing', 'Risk', 'Built check'];
const FORM: Readonly<Record<string, string>> = {
  'Done when': '- G1: a name not in use comes back unchanged',
  'Built check': '- run: bun test packages/x (proves G1)',
  Decisions: '- as it was [rule]',
};
const SPEC = (names: readonly string[]): string =>
  [
    '# Spec',
    ...names.flatMap(n => [`## ${n}`, FORM[n] ?? 'said', '']),
    '## Fits with the open work',
    '- nothing fits: made up',
    '',
  ].join('\n');
const writeSpec = async (id: string): Promise<void> => {
  // the required sections are named by the daemon in its refusal when ours is short: take them from there
  let names: readonly string[] = REQUIRED;
  for (let tries = 0; tries < 3; tries += 1) {
    const w = await call(d, 'PUT', `/v1/board/tasks/${id}/spec`, { markdown: SPEC(names) });
    if (w.status === 200) return;
    ids[`${id}.specrefusal`] = w.text.slice(0, 500);
    const found = [...String(w.json?.error ?? '').matchAll(/"([A-Z][A-Za-z ]+)"/gu)].map(m => m[1] ?? '');
    if (found.length === 0) throw new Error(`spec ${id}: ${String(w.status)} ${w.text.slice(0, 500)}`);
    names = [...new Set([...names, ...found])];
  }
  throw new Error(`spec ${id}: never accepted: ${String(ids[`${id}.specrefusal`])}`);
};
const toSpec = async (id: string): Promise<void> => {
  const t = await call(d, 'POST', `/v1/board/tasks/${id}/triage`, {
    triage: CLEAR,
    loop: { answer: 'no', why: 'a small made-up job, no loop needed' },
  });
  if (t.status !== 200) throw new Error(`triage ${id}: ${String(t.status)} ${t.text.slice(0, 400)}`);
  const s = await call(d, 'POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec' });
  if (s.status !== 200) throw new Error(`stage ${id}: ${String(s.status)} ${s.text.slice(0, 400)}`);
};
/** The owner makes a task (no topic: it lands on the project's standing approvals topic when a plan needs a yes). */
const ownerTask = async (key: string, title: string, extra: Record<string, unknown> = {}): Promise<string> => {
  const made = need(
    await call(d, 'POST', '/v1/board/tasks', {
      kind: 'feature',
      title,
      assignee: 'lead1',
      ask: { text: `${title} (made up).`, source: 'owner' },
      ...extra,
    }),
    `task ${key}`,
  );
  ids[key] = made.task.id;
  return made.task.id as string;
};
await step('the owner switches the project board on (so lead1 may make tasks)', async () => {
  const idsReply = await call(d, 'GET', '/v1/board/ids');
  ids['board.ids'] = idsReply.text.slice(0, 300);
  const projects = (idsReply.json?.projects ?? idsReply.json?.boards ?? []) as { id: string }[];
  const project = projects[0]?.id ?? 'unfiled';
  const r = await call(d, 'PUT', `/v1/board/projects/${project}/switch`, { on: true });
  ids['board.switch'] = `${project} ${String(r.status)} ${r.text.slice(0, 200)}`;
  if (r.status !== 200) throw new Error(ids['board.switch'] as string);
});
/** lead1 makes a task that carries out a thread of its own on T1 (a task on a topic is made no other way). */
const topicTask = async (key: string, title: string, topic = 'T1'): Promise<string> => {
  const thread = await ferretItem(`${key}.thread`, String(ids[topic]), {
    title: `Carry out: ${title}`,
    type: 'got-it',
    about: `The job "${title}" is next on the list and one ferret takes it.`,
    need: `Nothing yet: ${title} is being planned.`,
  });
  const made = need(
    await call(
      d,
      'POST',
      '/v1/board/tasks',
      { kind: 'feature', title, ask: { text: `${title} (made up).`, source: 'agent' }, thread: thread.id },
      asFerret,
    ),
    `task ${key}`,
  );
  ids[key] = made.task.id;
  return made.task.id as string;
};
/** Two tasks on a topic, a plan for each, the owner's yes to both: Board then raises the topic's question ("how should this topic run?"). */
const twoPlans = async (key: string, topic: string): Promise<void> => {
  for (const n of [1, 2]) {
    const titles =
      key === 'T1'
        ? ['Fit the corner braces', 'Paint the lower boards']
        : ['Dig the compost bin base', 'Line the bin with mesh'];
    const id = await topicTask(`${key}.task${String(n)}`, titles[n - 1] ?? 'A job', key);
    await toSpec(id);
    await writeSpec(id);
  }
  for (const n of [1, 2]) {
    const a = await call(d, 'POST', `/v1/board/tasks/${ids[`${key}.task${String(n)}`]}/spec/approve`, {});
    if (a.status !== 200) throw new Error(`approve ${String(n)}: ${String(a.status)} ${a.text.slice(0, 400)}`);
  }
  void topic;
};
/** The question Board raised on a topic (the agenda whose options are own and ask), as { id, etag }. */
const questionOf = async (key: string): Promise<{ id: string; etag: string }> => {
  const list = need(await call(d, 'GET', `/v1/agendas?topic=${String(ids[key])}&limit=100`), `list agendas of ${key}`);
  const rows = (list.agendas ?? []) as { id: string; title: string }[];
  ids[`${key}.agendas`] = JSON.stringify(rows.map(r => `${r.id}:${r.title}`)).slice(0, 700);
  for (const row of rows) {
    const read = need(await call(d, 'GET', `/v1/agendas/${row.id}`), `read ${row.id}`);
    const options = read.agenda?.rounds?.at(-1)?.action?.options ?? [];
    if (options.some((o: { id: string }) => o.id === 'own') && options.some((o: { id: string }) => o.id === 'ask'))
      return { id: row.id, etag: read.etag };
  }
  throw new Error(`no autonomy question among ${String(ids[`${key}.agendas`])}`);
};
await step('T1: two tasks, two plans, the owner says yes to both', () => twoPlans('T1', String(ids.T1)));
await step('T1: the owner answers the topic question: own (the real path)', async () => {
  const asked = await questionOf('T1');
  ids['T1.question'] = asked.id;
  need(
    await call(d, 'POST', `/v1/agendas/${asked.id}/answer`, {
      etag: asked.etag,
      reply: { type: 'choice', choice: 'own' },
    }),
    'answer own',
  );
  for (let i = 0; i < 40; i += 1) {
    const read = need(await call(d, 'GET', `/v1/topics/${String(ids.T1)}`), 'read T1');
    if ((read.topic ?? {}).autonomy === 'own') return;
    await Bun.sleep(500);
  }
  throw new Error('Board never applied the word (T1 still has no autonomy after 20 s)');
});
await step('T4: two tasks, two plans, yes to both: the word question stays OPEN (unanswered)', async () => {
  await twoPlans('T4', String(ids.T4));
  ids['T4.question'] = (await questionOf('T4')).id;
});
await step('T1: a child task under one of its tasks', async () => {
  ids['T1.child.id'] = await ownerTask('T1.child', 'Shed job 1, sub-job', { parent: { id: String(ids['T1.task1']) } });
});
await step('no topic: a task with a plan written (the approvals topic gets a plan waiting)', async () => {
  const id = await ownerTask('N1', 'Tidy the tool list');
  await toSpec(id);
  await writeSpec(id);
});
await step('no topic: a task whose plan is not written yet', async () => {
  const id = await ownerTask('N2', 'Label the paint tins');
  await toSpec(id);
});
say('# fill done; stopping to read what the old build wrote');
const seconds = await d.stop();
say(`# daemon stood ${String(seconds)} s`);
await writeFile(join(OUT, 'fill-ids.json'), JSON.stringify(ids, null, 2));
await writeFile(join(OUT, 'fill.log'), lines.join('\n'));
// what the old build wrote, from a copy of its file (the daemon is stopped): who raised what, to read the dismiss and the Board rows
const { Database } = await import('bun:sqlite');
const { copyFileSync, mkdtempSync } = await import('node:fs');
const scratch = mkdtempSync('/tmp/tw-fill-');
const asksFile = join(rig.home, 'state/asks/asks.sqlite');
for (const suffix of ['', '-wal', '-shm']) {
  try {
    copyFileSync(asksFile + suffix, join(scratch, `a.sqlite${suffix}`));
  } catch {
    /* no such part */
  }
}
const rowsDb = new Database(join(scratch, 'a.sqlite'));
for (const row of rowsDb
  .query('SELECT id, kind, state, from_ferret, raised_by, raiser, about_kind, raise_key FROM asks ORDER BY id')
  .all() as Record<string, unknown>[])
  say(`ROW ${JSON.stringify(row)}`);
rowsDb.close();
await writeFile(join(OUT, 'fill.log'), lines.join('\n'));
