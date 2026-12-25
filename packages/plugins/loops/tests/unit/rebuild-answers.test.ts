import { describe, expect, it } from 'bun:test';
import { isDeepStrictEqual } from 'node:util';
import {
  type Book,
  type CheckpointRequest,
  EMPTY_BOOK,
  type Finding,
  type WeighRequest,
} from '../../contract/index.ts';
import {
  type AnswerPorts,
  type SeatOfCaller,
  takeCheckpoint,
  takeRedesign,
  takeWeighing,
} from '../../daemon/lib/rebuild/answers.ts';

const SHA = 'a'.repeat(40);
const finding = (id: number, over: Partial<Finding> = {}): Finding => ({
  id: `fnd-${String(id)}`,
  issue: `issue-${String(id)}`,
  reviewer: 'nova',
  lens: 'edge-cases',
  severity: 'medium',
  text: 'fault',
  evidence: [{ kind: 'input', detail: 'limit -3 is accepted' }],
  outsideDiff: false,
  ...over,
});
const seat = (role: string, over: Partial<SeatOfCaller> = {}): SeatOfCaller => ({
  role,
  generation: 1,
  round: 2,
  open: true,
  ...over,
});
const weighing = (over: Partial<WeighRequest> = {}): WeighRequest => ({
  sha: SHA,
  places: [{ place: 'need', finding: 'fnd-1', why: 'a guest sees it', mustHold: 'refused' }],
  earlier: [],
  keep: [],
  ...over,
});

/** In-memory stand-ins for the engine's stores: one seat per ferret, one book whose one write keeps the first answer. */
const world = (seats: Record<string, SeatOfCaller>, findings: Finding[] = [finding(1)], unsettled: string[] = []) => {
  let book: Book = EMPTY_BOOK;
  const ports: AnswerPorts = {
    seatOf: async (_task, ferret) => seats[ferret],
    weighContext: async () => ({ head: SHA, findings, unsettled }),
    readBook: async () => book,
    nowMs: () => 7,
    sink: {
      record: async (_task, at, answer) => {
        const row = { generation: at.generation, round: at.round, at: at.at, by: answer.by ?? 'program' };
        const held = [...book.weighings, ...book.checkpoints, ...book.redesigns].find(
          each => each.generation === at.generation && each.round === at.round,
        );
        const kept = answer.kind === 'weighing' ? 'weighing' : 'answer';
        const mine = held as unknown as Record<string, unknown> | undefined;
        if (mine !== undefined && kept in mine)
          return mine.by === answer.by && isDeepStrictEqual(mine[kept], answer.answer) ? 'same' : 'other';
        if (answer.kind === 'weighing')
          book = { ...book, weighings: [...book.weighings, { ...row, weighing: answer.answer }] };
        else if (answer.kind === 'checkpoint')
          book = { ...book, checkpoints: [...book.checkpoints, { ...row, answer: answer.answer }] };
        else book = { ...book, redesigns: [...book.redesigns, { ...row, answer: answer.answer }] };
        return 'first';
      },
    },
  };
  return { ports, rows: () => book.weighings.length + book.checkpoints.length + book.redesigns.length };
};
const ferret = (id: string) => ({ kind: 'ferret', ferret: id }) as const;

describe('a weighing', () => {
  it('is taken from the dampener of the open round, once', async () => {
    const { ports, rows } = world({ d1: seat('dampener') });
    expect(await takeWeighing(ports, ferret('d1'), 'F1', weighing())).toEqual({ ok: true, round: 2, same: false });
    expect(rows()).toBe(1);
  });

  it('refuses the owner, another seat and a ferret with no seat', async () => {
    const { ports, rows } = world({ r1: seat('reviewer'), c1: seat('checkpointer') });
    for (const caller of [{ kind: 'owner' } as const, ferret('r1'), ferret('c1'), ferret('nobody')])
      expect(await takeWeighing(ports, caller, 'F1', weighing())).toMatchObject({ ok: false, status: 403 });
    expect(rows()).toBe(0);
  });

  it('refuses a seat of an older round that never answered, and keeps nothing', async () => {
    const { ports, rows } = world({ d1: seat('dampener', { open: false }) });
    expect(await takeWeighing(ports, ferret('d1'), 'F1', weighing())).toMatchObject({ ok: false, status: 409 });
    expect(rows()).toBe(0);
  });

  it('answers the same for the same words again, even after the round is over, and refuses other words', async () => {
    const seats = { d1: seat('dampener') };
    const { ports } = world(seats);
    await takeWeighing(ports, ferret('d1'), 'F1', weighing());
    seats.d1 = seat('dampener', { open: false });
    expect(await takeWeighing(ports, ferret('d1'), 'F1', weighing())).toEqual({ ok: true, round: 2, same: true });
    const other = weighing({ keep: ['it stays fast'] });
    expect(await takeWeighing(ports, ferret('d1'), 'F1', other)).toMatchObject({ ok: false, status: 409 });
  });

  it('comes back whole: every problem at once, and nothing is kept', async () => {
    const { ports, rows } = world({ d1: seat('dampener') }, [finding(1), finding(2)], ['fnd-9']);
    const out = await takeWeighing(ports, ferret('d1'), 'F1', weighing({ places: [] }));
    expect(out).toMatchObject({ ok: false, status: 422 });
    for (const id of ['fnd-1', 'fnd-2', 'fnd-9']) expect(JSON.stringify(out)).toContain(id);
    expect(rows()).toBe(0);
  });

  it('refuses a weighing of another commit', async () => {
    const { ports } = world({ d1: seat('dampener') });
    const out = await takeWeighing(ports, ferret('d1'), 'F1', weighing({ sha: 'b'.repeat(40) }));
    expect(out).toMatchObject({ ok: false, status: 422 });
  });
});

describe('the two checks', () => {
  const stop: CheckpointRequest = { answer: 'not-worth-it', why: 'the goal costs more than it gives' };

  it('take a checkpoint only from the checkpointer and a redesign only from the redesign seat', async () => {
    const { ports } = world({ c1: seat('checkpointer'), x1: seat('redesign', { round: 3 }) });
    expect(await takeCheckpoint(ports, ferret('x1'), 'F1', stop)).toMatchObject({ ok: false, status: 403 });
    expect(await takeCheckpoint(ports, ferret('c1'), 'F1', stop)).toMatchObject({ ok: true, same: false });
    expect(await takeRedesign(ports, ferret('c1'), 'F1', { answer: 'keep', why: 'fine' })).toMatchObject({ ok: false });
    expect(await takeRedesign(ports, ferret('x1'), 'F1', { answer: 'new', why: 'w', page: 'p' })).toMatchObject({
      ok: true,
    });
  });

  it('count the first answer only', async () => {
    const { ports } = world({ c1: seat('checkpointer') });
    await takeCheckpoint(ports, ferret('c1'), 'F1', stop);
    expect(await takeCheckpoint(ports, ferret('c1'), 'F1', stop)).toMatchObject({ ok: true, same: true });
    expect(await takeCheckpoint(ports, ferret('c1'), 'F1', { answer: 'go-on', why: 'x' })).toMatchObject({
      ok: false,
      status: 409,
    });
  });
});
