import { describe, expect, test } from 'bun:test';
import type { AskThread, BoardCaller, BoardThreads } from '../../../daemon/lib/board/index.ts';
import { linkThread, requireThread } from '../../../daemon/lib/work/threads.ts';

const ferret: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const thread = (over: Partial<AskThread> = {}): AskThread => ({
  raisedBy: 'ferret',
  raisedByFerret: 'lead',
  gate: false,
  notice: false,
  card: null,
  ...over,
});
const threads = (
  item: AskThread | undefined,
  linked: { ok: true } | { ok: false; message: string } = { ok: true },
): BoardThreads & { links: string[] } => {
  const links: string[] = [];
  return {
    links,
    open: async () => item,
    link: async (_ferret, id) => {
      links.push(id);
      return linked;
    },
  };
};
const refusal = async (work: Promise<unknown>): Promise<string> =>
  await work.then(
    () => 'no refusal',
    (error: Error) => error.message,
  );

describe('the thread a new task carries out', () => {
  test('names none: nothing to judge', async () => {
    expect(await requireThread(threads(thread()), ferret, undefined)).toBeUndefined();
  });

  test('an ordinary thread is one the caller raised and no task carries yet', async () => {
    expect(await requireThread(threads(thread()), ferret, 'A4')).toEqual({ ref: { ferret: 'lead', id: 'A4' } });
    expect(await refusal(requireThread(threads(thread()), { kind: 'owner' }, 'A4'))).toContain('not yours to name');
    expect(await refusal(requireThread(threads(undefined), ferret, 'A4'))).toContain('not an open ask of yours');
    expect(await refusal(requireThread(undefined, ferret, 'A4'))).toContain('not an open ask of yours');
    expect(
      await refusal(
        requireThread(
          { open: async () => Promise.reject(new Error('x')), link: async () => ({ ok: true }) },
          ferret,
          'A4',
        ),
      ),
    ).toContain('not an open ask');
    expect(await refusal(requireThread(threads(thread({ raisedByFerret: 'other' })), ferret, 'A4'))).toContain(
      'not an ask you raised',
    );
    expect(await refusal(requireThread(threads(thread({ raisedBy: 'owner' })), ferret, 'A4'))).toContain(
      'not an ask you raised',
    );
    expect(await refusal(requireThread(threads(thread({ gate: true })), ferret, 'A4'))).toContain('not a thread');
    expect(await refusal(requireThread(threads(thread({ notice: true })), ferret, 'A4'))).toContain('not a thread');
  });

  test('an agenda of a topic carries that topic onto the claim: the new task is put on it', async () => {
    expect(await requireThread(threads(thread({ topicId: 'A12' })), ferret, 'A4')).toEqual({
      ref: { ferret: 'lead', id: 'A4' },
      topic: { ferret: 'lead', id: 'A12' },
    });
  });

  test('one thread, one task: a thread a task already carries is refused', async () => {
    expect(await refusal(requireThread(threads(thread({ card: { id: 'F9' } })), ferret, 'A4'))).toContain(
      'one thread, one task',
    );
  });

  test('a topic is refused BEFORE the task is made: a new task could never be linked to it', async () => {
    for (const card of [null, { id: 'F9' }]) {
      const said = await refusal(requireThread(threads(thread({ topic: true, card })), ferret, 'A4'));
      expect(said).toContain('is a topic');
      expect(said).toContain('Work block');
      expect(said).toContain('none is made');
    }
  });
});

describe('linking the thread to the task made for it', () => {
  test('an ordinary thread is linked, and a thread that cannot be linked says so', async () => {
    const world = threads(thread());
    await linkThread(world, { ref: { ferret: 'lead', id: 'A4' } }, { id: 'F1' });
    expect(world.links).toEqual(['A4']);
    expect(
      await refusal(
        linkThread(
          threads(thread(), { ok: false, message: 'taken' }),
          { ref: { ferret: 'lead', id: 'A4' } },
          { id: 'F1' },
        ),
      ),
    ).toContain('created without it: taken');
    const broken: BoardThreads = { open: async () => undefined, link: async () => Promise.reject(new Error('down')) };
    expect(await refusal(linkThread(broken, { ref: { ferret: 'lead', id: 'A4' } }, { id: 'F1' }))).toContain(
      'could not be read',
    );
  });

  test('nothing to link, or no asks: nothing happens', async () => {
    await linkThread(threads(thread()), undefined, { id: 'F1' });
    await linkThread(undefined, { ref: { ferret: 'lead', id: 'A4' } }, { id: 'F1' });
  });
});
