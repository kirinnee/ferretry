import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * JOINING AGENDA ITEMS through the real `fy` on a real daemon: a lead joins two of its own, reads where the old number leads, writes on it and is told
 * where to go, and takes the join back; another lead and a helper of its own are told no in one sentence, and nothing is written.
 */

setDefaultTimeout(240_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [
      { id: 'j1', mode: 'auto' },
      { id: 'j2', mode: 'auto' },
      { id: 'j3', mode: 'auto', parent: 'j1' },
    ],
    {},
    { workOn: true, restartable: true },
  );
});
afterAll(async () => await daemon?.dispose());

const FILE = (bed: string): string => `newTopic: Garden ${bed}
title: Which plants for the ${bed}
type: choice
overview:
  - {label: You wanted, text: "Plants for the ${bed}."}
now: |
  You asked for plants for the ${bed} in the garden. It was dug last week and stands empty now, and the shop holds two plants that fit it until Friday.

  Beans grow fast and need a pole. Peas need a net and taste sweeter.

  Pick the one you want.
tabs: not-needed
options:
  - label: Beans
  - label: Peas
recommended: Beans
why: They grow faster.
after: Then they are bought.
`;
const add = async (ferret: string, bed: string): Promise<string> => {
  const added = await daemon.run(
    ferret,
    [
      process.execPath,
      `${import.meta.dir}/../../bin/fy.ts`,
      'agenda',
      'add',
      '--new',
      '--reason',
      'another bed',
      '--file',
      '-',
    ],
    daemon.home,
    {},
    FILE(bed),
  );
  expect(added.code, added.err).toBe(0);
  return (/item (A\d+) created/u.exec(added.out) as RegExpExecArray)[1] as string;
};
const read = async (id: string) =>
  JSON.parse((await daemon.call('GET', `/v1/agendas/${id}`)).text) as {
    readonly etag: string;
    readonly state: string;
    readonly joinedInto?: string;
    readonly page?: { readonly tabs: readonly { readonly title: string; readonly body: string }[] };
  };

describe('fy agenda merge, as two leads, a helper and the owner', () => {
  it('joins an answered item into another, leads there, tells the ferret where to write, and gives it back', async () => {
    const [into, from, theirs] = [
      await add('j1', 'long bed'),
      await add('j1', 'round pot'),
      await add('j2', 'old wall'),
    ];
    const answered = await daemon.call(
      'POST',
      `/v1/agendas/${from}/answer`,
      { etag: (await read(from)).etag, reply: { type: 'choice', choice: 'peas', text: 'the sweet ones' } },
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(answered.status, answered.text).toBe(200);

    for (const [who, args, said] of [
      ['j2', [from, '--into', into, '--why', 'one garden'], 'belongs to another lead'],
      ['j1', [theirs, '--into', into, '--why', 'one garden'], 'belongs to another lead'],
      ['j3', [from, '--into', into, '--why', 'one garden'], 'ask your lead'],
      ['j1', [from, '--into', into], 'say why'],
      ['j1', ['A999', '--into', into, '--why', 'one garden'], 'not found'],
    ] as const) {
      const no = await daemon.fy(who, ['agenda', 'merge', ...args]);
      expect(no.code, no.out).toBe(1);
      expect(no.err).toContain(said);
    }
    expect((await read(from)).state).toBe('answered');

    const done = await daemon.fy('j1', ['agenda', 'merge', from, '--into', into, '--why', 'one garden']);
    expect(done.code, done.err).toBe(0);
    expect(done.out).toContain(`^${from} joined into ^${into}`);
    expect(done.out).toContain(`fy agenda merge --undo ${from}`);
    expect(await read(from)).toMatchObject({ state: 'archived', joinedInto: into });
    const tab = (await read(into)).page?.tabs[0];
    expect(tab?.title).toContain(`^${from} · Which plants for the round pot`);
    expect(tab?.body).toContain('the sweet ones');

    const shown = await daemon.fy('j1', ['agenda', 'show', from, '--yaml']);
    expect(shown.out).toContain(`^${from} was joined into ^${into}`);
    const late = await daemon.fy('j1', ['agenda', 'done', from, '--result', 'The peas are bought.']);
    expect(late.code).toBe(1);
    expect(late.err).toContain(`write there`);
    expect((await daemon.call('GET', '/v1/tidy')).text).toContain(`"into":"${into}"`);

    const back = await daemon.fy('j1', ['agenda', 'merge', '--undo', from]);
    expect(back.code, back.err).toBe(0);
    expect(back.out).toContain(`^${from} stands on its own again`);
    expect((await read(from)).joinedInto).toBeUndefined();
    expect((await read(from)).state).toBe('answered');
    expect((await read(into)).page?.tabs).toEqual([]);
  });

  it('a question that waits stays open and both name each other; the owner joins across two leads', async () => {
    const [mine, theirs] = [await add('j1', 'herb box'), await add('j2', 'roof tray')];
    const done = await daemon.fy('owner', ['agenda', 'merge', theirs, '--into', mine]);
    expect(done.code, done.err).toBe(0);
    expect(done.out).toContain(`^${theirs} and ^${mine} name each other now`);
    expect(await read(theirs)).toMatchObject({ state: 'open', beside: [mine] });
    const no = await daemon.fy('j2', ['agenda', 'merge', '--undo', theirs]);
    expect(no.code).toBe(1);
    expect(no.err).toContain('only the owner takes it back');
    expect((await daemon.fy('owner', ['agenda', 'merge', '--undo', theirs])).code).toBe(0);
  });

  it('with the Agenda off the command says so in one sentence, the old number still leads to the other, and once it is on again Undo works', async () => {
    const [into, from] = [await add('j1', 'mint box'), await add('j1', 'fig tub')];
    const answered = await daemon.call(
      'POST',
      `/v1/agendas/${from}/answer`,
      { etag: (await read(from)).etag, reply: { type: 'choice', choice: 'beans', text: 'the quick ones' } },
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    expect(answered.status, answered.text).toBe(200);
    const join = ['agenda', 'merge', from, '--into', into, '--why', 'one garden'];
    expect((await daemon.fy('j1', join)).code).toBe(0);

    const off = await daemon.fy('owner', ['plugin', 'off', 'agenda']);
    expect(off.code, off.err).toBe(0);
    const undo = ['agenda', 'merge', '--undo', from];
    for (const [who, args] of [
      ['owner', join],
      ['owner', undo],
      ['j1', undo],
    ] as const) {
      const no = await daemon.fy(who, [...args]);
      expect(no.code, no.out).not.toBe(0);
      expect(no.out).toBe('');
      expect(no.err).toContain('Agenda is turned off');
      expect(no.err.trim().split('\n')).toHaveLength(1);
    }
    expect(await read(from)).toMatchObject({ state: 'archived', joinedInto: into });
    expect((await read(into)).page?.tabs[0]?.body).toContain('the quick ones');

    const on = await daemon.fy('owner', ['plugin', 'on', 'agenda']);
    expect(on.code, on.err).toBe(0);
    expect(await read(from)).toMatchObject({ state: 'archived', joinedInto: into });
    const back = await daemon.fy('j1', undo);
    expect(back.code, back.err).toBe(0);
    expect((await read(from)).state).toBe('answered');
    expect((await read(from)).joinedInto).toBeUndefined();
  });
});
