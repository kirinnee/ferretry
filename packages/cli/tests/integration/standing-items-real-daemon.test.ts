import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * TWO LEADS OF ONE PROJECT ASK THE OWNER THE SAME, through the real `fy` on a real daemon: the second gives its question up for the first, the owner
 * answers once and both are sent the answer once, over a restart too; closed without an answer, the second question is open again by itself. The
 * ferrets are as every start writes them: a folder, no project.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'mara', mode: 'auto', folder: 'garden' },
      { id: 'theo', mode: 'auto', folder: 'garden' },
      { id: 'ivo', mode: 'auto', folder: 'field' },
    ],
    {},
    { workOn: true, background: true, restartable: true },
  );
  for (const folder of ['garden', 'field']) {
    const path = join(daemon.home, '..', folder);
    expect((await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path })).status).toBe(200);
  }
});
afterAll(async () => await daemon?.dispose());

const add = async (ferret: string, bed: string): Promise<string> => {
  const file = `newTopic: Garden ${bed}
title: Which plants for the ${bed}
type: choice
overview:
  - {label: You wanted, text: "Plants for the ${bed}."}
now: |
  You asked for plants for the ${bed} in the garden. It was dug last week and stands empty now, and the shop holds two plants that fit it until Friday.

  Pick the one you want.
tabs: not-needed
options:
  - label: Beans
  - label: Peas
recommended: Beans
why: They grow faster.
after: Then they are planted.
`;
  const added = await daemon.fy(
    ferret,
    ['agenda', 'add', '--new', '--reason', 'another bed', '--file', '-'],
    undefined,
    file,
  );
  expect([ferret, added.code, added.code === 0 ? '' : added.err]).toEqual([ferret, 0, '']);
  return (/item (A\d+) created/u.exec(added.out) as RegExpExecArray)[1] as string;
};
const all = async (ferret: string, beds: readonly [string, string, string]): Promise<[string, string, string]> => [
  await add(ferret, beds[0]),
  await add(ferret, beds[1]),
  await add(ferret, beds[2]),
];
const read = async (id: string) =>
  JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as {
    readonly etag: string;
    readonly state: string;
    readonly joinedInto?: string;
    readonly page?: { readonly tabs: readonly { readonly title: string; readonly body: string }[] };
  };
const merge = async (who: string, mine: string, into: string, ...more: string[]) => {
  const ran = await daemon.fy(who, ['agenda', 'merge', mine, '--into', into, '--why', 'the same question', ...more]);
  return { went: ran.code === 0, said: ran.out + ran.err };
};
const answer = async (id: string, etag: string, text: string) =>
  await daemon.call(
    'POST',
    `/v1/agendas/${id}/answer`,
    { etag, reply: { type: 'choice', choice: 'peas', text } },
    { 'x-fy-request-id': crypto.randomUUID() },
  );
/** Every message the daemon wrote for these ferrets that holds the words: who gets it, and whether it starts one that is stopped. */
const sent = (words: string): string[] => {
  const db = new Database(join(daemon.home, 'state/asks/asks.sqlite'), { readonly: true });
  try {
    return db
      .query<{ payload: string }, []>("SELECT payload FROM outbox WHERE kind = 'deliver'")
      .all()
      .map(each => JSON.parse(each.payload) as { ferret: string; text: string; hold?: true; wake?: string })
      .filter(each => each.text.includes(words))
      .map(each => `${each.ferret}${each.wake !== undefined ? ' wakes' : each.hold === true ? ' held' : ''}`)
      .sort();
  } finally {
    db.close();
  }
};
const until = async (check: () => Promise<boolean>): Promise<void> => {
  const end = Date.now() + 60_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`it never came: ${await daemon.warnings()}`);
    await Bun.sleep(200);
  }
};

describe('a question of one lead stands with the question of another', () => {
  it('is refused across projects and without --same, is asked once, and the answer reaches both once, over a restart too', async () => {
    const [[mine, second, again], [theirs, other, gone], far] = await Promise.all([
      all('mara', ['long bed', 'herb box', 'fig corner']),
      all('theo', ['round pot', 'stone step', 'tin roof']),
      add('ivo', 'old wall'),
    ]);
    expect(await merge('mara', mine, far, '--same')).toEqual({
      went: false,
      said: expect.stringContaining('one project'),
    });
    expect(await merge('mara', mine, theirs)).toEqual({
      went: false,
      said: expect.stringContaining('again with --same'),
    });
    expect((await read(mine)).state).toBe('open');

    const { etag } = await read(theirs);
    const done = await merge('mara', mine, theirs, '--same');
    expect([done.went, done.said]).toEqual([true, expect.stringContaining('comes to you too')]);
    expect(await read(mine)).toMatchObject({ state: 'archived', joinedInto: theirs });
    expect((await read(theirs)).page?.tabs[0]?.title).toContain('Which plants for the long bed');
    // A page that stands open at the version of before reads again: nothing is taken for a question the owner did not see whole.
    expect((await answer(theirs, etag, 'too early')).status).toBe(409);
    const given = await answer(theirs, (await read(theirs)).etag, 'the sweet ones');
    expect(given.status, given.text).toBe(200);
    expect(sent('the sweet ones')).toEqual(['mara wakes', 'theo']);
    // What the waking line names is there for its reader.
    const shown = await daemon.fy('mara', ['topic', 'agenda', 'show', theirs]);
    expect([shown.code, shown.out + shown.err]).toEqual([0, expect.stringContaining('the sweet ones')]);

    // The second pair stands over a restart; its answer comes after it, and the passes of the start say nothing twice. The third is closed by its ferret
    // without an answer: the pass at the start opens the other again, once.
    expect((await merge('mara', second, other, '--same')).went).toBe(true);
    expect((await merge('mara', again, gone, '--same')).went).toBe(true);
    const closed = await daemon.fy('theo', ['agenda', 'dismiss', gone, '--note', 'the roof goes']);
    expect([closed.code, closed.code === 0 ? '' : closed.err]).toEqual([0, '']);
    const restarted = await daemon.fy('owner', ['daemon', 'restart']);
    expect([restarted.code, restarted.code === 0 ? '' : restarted.err]).toEqual([0, '']);
    expect(sent('the sweet ones')).toEqual(['mara wakes', 'theo']);
    const late = await answer(other, (await read(other)).etag, 'after the start');
    expect(late.status, late.text).toBe(200);
    expect(sent('after the start')).toEqual(['mara wakes', 'theo']);

    await until(async () => (await read(again)).state === 'open');
    expect(sent(`^${again} is open again`)).toEqual(['mara held']);
  });
});
