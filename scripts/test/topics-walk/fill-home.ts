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
await seedFerret(rig, OLD);
let d: Running = await boot(rig, OLD);
say(`# old build ${OLD}, home ${rig.home}`);

// ─── topics ───────────────────────────────────────────────────────────────────────────────────────────────────
const topicBody = (title: string, premise: string, extra: Record<string, unknown> = {}) => ({
  title,
  premise,
  context: '',
  tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: `${title}: frame first, roof second.` }],
  pinned: [],
  ...extra,
});
const makeTopic = async (key: string, title: string, premise: string, extra: Record<string, unknown> = {}) => {
  const made = need(await call(d, 'POST', '/v1/topics', { topic: topicBody(title, premise, extra) }), `make ${key}`);
  ids[key] = made.id;
  return made as { id: string };
};
await step('T1 (pins, 2 tabs)', () =>
  makeTopic('T1', 'Garden shed rebuild', 'A made-up shed for the topics walk.', {
    tabs: [
      { id: 'plan', title: 'Plan', type: 'status', body: 'Frame first, roof second.' },
      { id: 'notes', title: 'Notes', type: 'notes', body: 'The saw is in the blue box.' },
    ],
    pinned: [
      { id: 'pin-one', text: 'Order the roof boards' },
      { id: 'pin-two', text: 'Ask the neighbour about the fence' },
    ],
  }),
);
await step('T2 (to be archived)', () =>
  makeTopic('T2', 'Window box planting', 'A made-up planter, finished long ago.'),
);
await step('T3 (open and empty)', () =>
  makeTopic('T3', 'Bicycle shelter sketch', 'A made-up shelter, nothing on it yet.'),
);
await step('T4 (the word will be asked)', () =>
  makeTopic('T4', 'Compost bin layout', 'A made-up bin, its word is still being asked.'),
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
      await call(d, 'PUT', `/v1/topics/${ids.T1}`, {
        etag: read.etag,
        topic: { ...body, premise: `${body.premise} (v${n})` },
      }),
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
await step('T1: a dismissed item', async () => {
  await item('T1.dismissed', String(ids.T1), { title: 'Delivery on Friday', type: 'got-it' });
  const ferret = String((await call(d, 'GET', `/v1/agendas/${ids['T1.dismissed']}`)).json?.ferret ?? 'lead1');
  const r = await call(d, 'POST', `/v1/ferrets/${ferret}/agenda`, { action: 'dismiss', id: ids['T1.dismissed'] });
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
await step('old kind: a one-off', async () => {
  const r = await call(d, 'POST', '/v1/agendas', {
    item: { ...common(String(ids.T3)), title: 'Shelter roof', type: 'got-it', 'one-off': true },
  });
  ids.oneoff = `${String(r.status)} ${r.text.slice(0, 200)}`;
});

say('# fill stage 1 (topics and items) done; stopping to read what the old build wrote');
const seconds = await d.stop();
say(`# daemon stood ${String(seconds)} s`);
await writeFile(join(OUT, 'fill-ids.json'), JSON.stringify(ids, null, 2));
await writeFile(join(OUT, 'fill.log'), lines.join('\n'));
