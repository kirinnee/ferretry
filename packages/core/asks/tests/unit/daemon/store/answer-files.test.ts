import { afterAll, describe, expect, test } from 'bun:test';
import { AnswerInputSchema, type RaiseInput } from '../../../../contract/v2/index.ts';
import { failure } from '../../../../contract/testing/v2.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { sameReply } from '../../../../daemon/lib/agenda-answers.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const A = `att_${'a'.repeat(64)}`;
const B = `att_${'b'.repeat(64)}`;
const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});
/** A rig whose ferret `s1` holds the files named in `held`. */
const fresh = async (held: Record<string, string> = { [A]: 'a.png', [B]: 'b.pdf' }, applyDeadlineMs?: number) => {
  const asked: string[][] = [];
  const rig = await asksRig({
    ...(applyDeadlineMs === undefined ? {} : { applyDeadlineMs }),
    files: async (ferret, ids) => {
      asked.push([ferret, ...ids]);
      return ids.filter(id => held[id] !== undefined).map(id => ({ id, name: held[id] as string }));
    },
  });
  rigs.push(rig);
  return { rig, asked };
};
const ask = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'yesno',
  title: `Ask ${n}`,
  why: `why ${n}`,
  raisedBy: 'agent',
  from: 's1',
  ...extra,
});
const OWNER = { by: 'host' } as const;
const queued = async (rig: AsksRig) => {
  const read = await rig
    .db()
    .read<{ effect_id: string; payload: string }>('SELECT effect_id, payload FROM outbox ORDER BY effect_id LIMIT 10');
  if (!read.ok) throw new Error('outbox unreadable');
  return read.value.map(row => ({
    id: row.effect_id,
    ...(JSON.parse(row.payload) as { ferret: string; text: string; files?: { id: string; name: string }[] }),
  }));
};

describe('an answer that carries files', () => {
  test('the files are named by the ferret that holds them, kept with the answer as data, and ride the SAME effect as the words', async () => {
    const { rig, asked } = await fresh();
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const ref = await own.raise(ask(1), { requestId: 'r1' });
    await owner.answer(
      ref,
      { effect: 'choose', choice: 'Blue', text: 'the photo shows it', attachmentIds: [A, B] },
      { requestId: 'a1', ...OWNER },
    );
    expect(asked).toEqual([['s1', A, B]]);
    const [one, ...rest] = await queued(rig);
    expect(rest).toEqual([]);
    expect(one?.files).toEqual([
      { id: A, name: 'a.png' },
      { id: B, name: 'b.pdf' },
    ]);
    // The words the ferret reads are the owner's own, never lengthened by the files.
    expect(one?.text).toContain('the photo shows it');
    expect(one?.text).not.toContain('a.png');
    const stored = (await own.answers({})).rows.at(-1)?.answer;
    expect(stored).toMatchObject({ attachmentIds: [A, B], fileNames: ['a.png', 'b.pdf'] });
  });

  test('the same request id twice is ONE effect; a client cannot set the names', async () => {
    const { rig } = await fresh();
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const ref = await own.raise(ask(1), { requestId: 'r1' });
    const body = { effect: 'choose' as const, choice: 'Blue', attachmentIds: [A], fileNames: ['liar.exe'] };
    await owner.answer(ref, body, { requestId: 'same', ...OWNER });
    await owner.answer(ref, body, { requestId: 'same', ...OWNER });
    const rows = await queued(rig);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.files).toEqual([{ id: A, name: 'a.png' }]);
  });

  test('an id this ferret does not hold is refused with a sentence, and nothing is stored or queued', async () => {
    const { rig } = await fresh({ [A]: 'a.png' });
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const ref = await own.raise(ask(1), { requestId: 'r1' });
    expect(
      await failure(
        owner.answer(ref, { effect: 'choose', choice: 'Blue', attachmentIds: [A, B] }, { requestId: 'a1', ...OWNER }),
      ),
    ).toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('does not hold one of those files'),
    });
    expect(await queued(rig)).toEqual([]);
    expect((await own.show(ref))?.state).toBe('open');
  });

  test('an ask with no ferret behind it has no one to send files to; without a way to check them they are refused too', async () => {
    const { rig } = await fresh();
    const daemon = rig.service().view('plugin-a');
    const owner = rig.service().view('agenda');
    const machine = await daemon.raise(
      { kind: 'yesno', title: 'M', why: 'w', raisedBy: 'daemon' },
      { requestId: 'r1' },
    );
    expect(
      await failure(owner.answer(machine, { effect: 'approve', attachmentIds: [A] }, { requestId: 'a1', ...OWNER })),
    ).toMatchObject({ code: 'invalid' });
    const bare = await asksRig();
    rigs.push(bare);
    const ref = await bare.service().view('s1').raise(ask(2), { requestId: 'r2' });
    expect(
      await failure(
        bare
          .service()
          .view('agenda')
          .answer(ref, { effect: 'choose', choice: 'Blue', attachmentIds: [A] }, { requestId: 'a2', ...OWNER }),
      ),
    ).toMatchObject({ code: 'invalid' });
  });

  test('it is exactly once across a restart between the answer and the delivery', async () => {
    const { rig } = await fresh();
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const ref = await own.raise(ask(1), { requestId: 'r1' });
    await owner.answer(ref, { effect: 'choose', choice: 'Blue', attachmentIds: [A] }, { requestId: 'a1', ...OWNER });
    await rig.restart();
    // The retry of the same request after the restart finds its answer and queues nothing more.
    await rig
      .service()
      .view('agenda')
      .answer(ref, { effect: 'choose', choice: 'Blue', attachmentIds: [A] }, { requestId: 'a1', ...OWNER });
    const rows = await queued(rig);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.files).toEqual([{ id: A, name: 'a.png' }]);
  });

  test('the same words with OTHER files are another answer; the same files in another order are the same one', () => {
    const base = { effect: 'choose' as const, choice: 'Blue', text: 'words' };
    expect(sameReply(base, { ...base, attachmentIds: [A] })).toBe(false);
    expect(sameReply({ ...base, attachmentIds: [A] }, { ...base, attachmentIds: [B] })).toBe(false);
    expect(sameReply({ ...base, attachmentIds: [A, B] }, { ...base, attachmentIds: [B, A] })).toBe(true);
    expect(sameReply(base, { ...base })).toBe(true);
  });

  test('an eligible agent raiser: its apply is slow, the same request id settles the SAME answer once, and exactly one effect carries the words and the files', async () => {
    const { rig } = await fresh({ [A]: 'a.png', [B]: 'b.pdf' }, 60);
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    own.registerSource({ apply: async () => (await held, 'applied' as const) } as never);
    const ref = await own.raise(ask(1), { requestId: 'r1' });
    const reply = { effect: 'choose' as const, choice: 'Blue', text: 'words', attachmentIds: [B, A] };
    await owner.answer(ref, reply, { requestId: 'a1', ...OWNER }).catch(() => undefined);
    release();
    for (let tries = 0; tries < 5000 && (await queued(rig)).length === 0; tries += 1)
      await new Promise(resolve => setImmediate(resolve));
    // The same press again (a retry of the same request id, ids in another order): the same answer, no second effect.
    await owner.answer(ref, { ...reply, attachmentIds: [A, B] }, { requestId: 'a1', ...OWNER }).catch(() => undefined);
    const effects = await queued(rig);
    expect(effects).toHaveLength(1);
    // the ids are kept sorted, so the same set in another order is the same answer
    expect(effects[0]?.files).toEqual([
      { id: A, name: 'a.png' },
      { id: B, name: 'b.pdf' },
    ]);
    expect(effects[0]?.text).toContain('words');
  });

  test('answer, restart, then delivery: the durable effect is delivered ONCE with the words and the files in the same send, however often it is drained', async () => {
    const { rig } = await fresh();
    const own = rig.service().view('s1');
    const owner = rig.service().view('agenda');
    const ref = await own.raise(ask(1), { requestId: 'r1' });
    await owner.answer(
      ref,
      { effect: 'choose', choice: 'Blue', text: 'words', attachmentIds: [A, B] },
      { requestId: 'a1', ...OWNER },
    );
    await rig.restart();
    const sends: { ferret: string; text: string; sendId: string; files: unknown }[] = [];
    const drainer = new OutboxDrainer({
      store: rig.store(),
      nowMs: () => Date.now(),
      warn: () => undefined,
      delivery: () => ({
        send: async (ferret, text, sendId, files) => void sends.push({ ferret, text, sendId, files }),
      }),
    });
    await drainer.drain();
    await drainer.drain();
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      ferret: 's1',
      files: [
        { id: A, name: 'a.png' },
        { id: B, name: 'b.pdf' },
      ],
    });
    expect(sends[0]?.text).toContain('words');
    expect(sends[0]?.sendId.startsWith('deliver:an_')).toBe(true);
  });

  test('an answer stored by today’s version (no files at all) still opens and carries none', () => {
    const old = { effect: 'choose' as const, choice: 'Blue', text: 'made-up words', version: 3 };
    expect(AnswerInputSchema.parse(old)).toEqual(old);
    expect(AnswerInputSchema.safeParse({ ...old, attachmentIds: ['not-an-id'] }).success).toBe(false);
  });
});
