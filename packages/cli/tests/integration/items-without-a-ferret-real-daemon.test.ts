import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * EVERY OPEN ITEM HAS A FERRET, on a real daemon with the real `fy`. What a hand wrote that names none gets its ferret at the next start, once: the lead of
 * its topic. Where nobody is sure it stays as it is. Made-up titles only.
 */
setDefaultTimeout(120_000);

let scratch: string;
let daemon: RealDaemon;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-no-ferret-'));
  daemon = await bootRealDaemon(
    [
      { id: 'nf-birch', mode: 'interactive' },
      { id: 'nf-cedar', mode: 'interactive' },
    ],
    {},
    { workOn: true, background: true },
  );
});
afterAll(async () => {
  await daemon?.dispose();
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

let files = 0;
const add = async (who: string, kind: 'topic' | 'agenda', text: string): Promise<string> => {
  files += 1;
  const path = join(scratch, `${String(files)}.yaml`);
  await writeFile(path, text);
  const made = await daemon.fy(
    who,
    kind === 'topic' ? ['topic', 'new', '--file', path] : ['agenda', 'add', '--file', path],
  );
  expect([made.code, made.err]).toEqual([0, '']);
  return (kind === 'topic' ? /#(T\d+)\b/u : /\b(A\d+)\b/u).exec(made.out)?.[1] ?? '';
};
const topic = async (who: string, title: string) =>
  await add(who, 'topic', `title: ${title}\npremise: What goes on at the shed.\ntabs: []\n`);
const item = async (who: string, title: string, on?: string) =>
  await add(
    who,
    'agenda',
    `type: got-it\n${on === undefined ? '' : `topic: ${on}\n`}title: "${title}"\nnow: |\n  It is done since this morning.\ntabs: not-needed\nafter: "Nothing more."\n`,
  );
const read = async (path: string) =>
  JSON.parse((await daemon.call('GET', path)).text) as {
    lead?: string;
    etag?: string;
    reply?: { ferret: string };
    action?: { options?: { id: string }[] };
  };
const itemOf = async (id: string) => await read(`/v1/agendas/${id}`);
/** Read again until it has a ferret: the look runs right after the start. */
const withLead = async (look: () => Promise<{ lead?: string }>): Promise<string | undefined> => {
  for (let n = 0; n < 60; n += 1) {
    const { lead } = await look();
    if (lead !== undefined) return lead;
    await Bun.sleep(100);
  }
  return undefined;
};

it('each goes to its ferret at the start, once, and the one nobody is sure of stays nobody’s', async () => {
  const shed = await topic('nf-birch', 'The shed');
  const gate = await item('owner', 'The gate is mended', shed);
  const alone = await item('owner', 'The path is swept');
  // Answered while it had no ferret: nobody was told, and nobody could finish it.
  const wood = await add(
    'owner',
    'agenda',
    `type: choice\ntopic: ${shed}\ntitle: "Which wood for the gate?"\nnow: |\n  The old gate is rotten.\n\n  Which wood do you want?\noptions:\n  - { label: Oak, detail: "It is hard." }\n  - { label: Ash, detail: "It bends." }\nrecommended: Oak\nwhy: "It lasts longer."\ntabs: not-needed\nafter: "The gate is built."\n`,
  );
  const asked = await itemOf(wood);
  const oak = asked.action?.options?.[0]?.id;
  const pressed = await daemon.call(
    'POST',
    `/v1/agendas/${wood}/answer`,
    {
      etag: asked.etag,
      reply: { type: 'choice', choice: oak },
    },
    { 'x-fy-request-id': 'which-wood' },
  );
  expect([pressed.status, pressed.text.includes('"told":"')]).toEqual([200, false]);
  expect((await daemon.fy('nf-birch', ['agenda', 'done', wood, '--result', 'Oak it is.'])).code).not.toBe(0);

  await daemon.again();
  expect(await withLead(async () => await itemOf(gate))).toBe('nf-birch');
  const listed = await daemon.fy('nf-birch', ['agenda', 'all']);
  expect(listed.out).toContain('The gate is mended');
  // Its ferret can read and write the open one …
  const shown = await daemon.fy('nf-birch', ['agenda', 'show', gate, '--yaml']);
  expect([shown.code, shown.err]).toEqual([0, '']);
  const rewritten = join(scratch, 'rewritten.yaml');
  await writeFile(rewritten, shown.out.replace('since this morning', 'since noon'));
  const put = await daemon.fy('nf-birch', ['agenda', 'put', gate, '--file', rewritten]);
  expect([put.code, put.err]).toEqual([0, '']);
  const first = await itemOf(gate);

  // … and read and finish the answered one.
  expect(await withLead(async () => await itemOf(wood))).toBe('nf-birch');
  const answered = await daemon.fy('nf-birch', ['agenda', 'show', wood]);
  expect([answered.code, answered.err]).toEqual([0, '']);
  const done = await daemon.fy('nf-birch', ['agenda', 'done', wood, '--result', 'The gate is built of oak.']);
  expect([done.code, done.err]).toEqual([0, '']);

  await daemon.again();
  expect(await itemOf(gate)).toEqual(first);
  expect((await itemOf(alone)).lead).toBeUndefined();
  const refused = await daemon.fy('nf-birch', ['agenda', 'done', alone, '--result', 'Swept.']);
  expect(refused.code).not.toBe(0);

  const give = async (ferret: string) =>
    await daemon.call(
      'POST',
      `/v1/ferrets/${ferret}/agenda`,
      { action: 'give', id: alone },
      { 'x-fy-request-id': `give-${ferret}` },
    );
  const given = await give('nf-cedar');
  expect([given.status, given.status === 200 ? '' : given.text]).toEqual([200, '']);
  // These ferrets have no name of their own.
  expect(await itemOf(alone)).toMatchObject({ lead: 'nf-cedar', given: 'Given to another ferret: it had no ferret.' });
  expect((await give('nf-birch')).text).toContain('that item has its ferret');
  expect((await daemon.fy('nf-cedar', ['agenda', 'done', alone, '--result', 'Swept.'])).code).toBe(0);
});

it('what the owner answered is with its ferret until that is stopped, also after a start', async () => {
  const wood = await add(
    'nf-birch',
    'agenda',
    `type: choice\ntitle: "Which wood for the bench?"\nnow: |\n  The old bench is rotten.\n\n  Which wood do you want?\noptions:\n  - { label: Oak, detail: "It is hard." }\n  - { label: Ash, detail: "It bends." }\nrecommended: Oak\nwhy: "It lasts longer."\ntabs: not-needed\nafter: "The bench is built."\n`,
  );
  const { etag, action } = await itemOf(wood);
  const reply = { type: 'choice', choice: action?.options?.[0]?.id };
  const pressed = await daemon.call(
    'POST',
    `/v1/agendas/${wood}/answer`,
    { etag, reply },
    { 'x-fy-request-id': 'bench' },
  );
  expect(pressed.status).toBe(200);
  expect((await itemOf(wood)).reply?.ferret).toBe('nf-birch');

  expect((await daemon.call('POST', '/v1/ferrets/nf-birch/stop', {})).status).toBe(200);
  let still = (await itemOf(wood)).reply;
  for (let n = 0; n < 60 && still !== undefined; n += 1) {
    await Bun.sleep(100);
    still = (await itemOf(wood)).reply;
  }
  expect(still).toBeUndefined();
  await daemon.again();
  expect((await itemOf(wood)).reply).toBeUndefined();
});
