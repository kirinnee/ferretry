import { describe, expect, test } from 'bun:test';
import { FerretSummarySchema, type FerretSummary, type LinkChip } from '../../../../contract/index.ts';
import { chainMarks, linkMark, unbuiltNeighbours } from '../../../../daemon/lib/remote/index.ts';

const summary = (name: string, machine?: string): FerretSummary =>
  FerretSummarySchema.parse({
    id: name,
    name,
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work',
    state: 'idle',
    createdAt: '2026-11-06T09:00:00.000Z',
    stateAt: '2026-11-06T09:00:00.000Z',
    ...(machine === undefined ? {} : { machine }),
  });

const down = (held: number): LinkChip => ({ show: 'unreachable', since: '2026-11-06T09:00:00.000Z' as never, held });

describe('the link chip on a row', () => {
  test('a ferret on this machine, or on a reachable one, comes back as the very same object', async () => {
    let chip: LinkChip = { show: 'none' };
    const marks = linkMark({ chip: () => chip });
    const here = summary('here');
    const there = summary('there', 'h1');
    expect(await marks.one(here)).toBe(here);
    expect(await marks.one(there)).toBe(there);
    expect(await marks.list([here, there])).toEqual([here, there]);
    chip = down(0);
    expect(await marks.one(here)).toBe(here);
  });

  test('the same mark answered at once is the one the reads make, identity kept per ferret and chip', async () => {
    const marks = linkMark({ chip: () => down(1) });
    const there = summary('there', 'h1');
    const here = summary('here');
    expect(marks.mark(here)).toBe(here);
    expect(marks.mark(there).link).toEqual(down(1));
    expect(marks.mark(there)).toBe(marks.mark(there));
    expect(marks.mark(there)).toBe(await marks.one(there));
  });

  test('an unreachable machine marks its ferrets with since and how many sends wait', async () => {
    const marks = linkMark({ chip: () => down(2) });
    const marked = await marks.one(summary('there', 'h1'));
    expect(marked.link).toEqual(down(2));
    expect(FerretSummarySchema.safeParse(marked).success).toBe(true);
  });

  test('the same input with the same chip answers the same object; a changed chip answers a new one', async () => {
    let chip = down(1);
    const marks = linkMark({ chip: () => chip });
    const input = summary('there', 'h1');
    const first = await marks.one(input);
    expect(await marks.one(input)).toBe(first);
    chip = down(2);
    const second = await marks.one(input);
    expect(second).not.toBe(first);
    expect(second.link).toEqual(down(2));
    chip = { show: 'none' };
    expect(await marks.one(input)).toBe(input);
    chip = down(2);
    expect(await marks.one(input)).toBe(second);
  });

  test('a chip that moved to a different instant is a different mark', async () => {
    let chip = down(1);
    const marks = linkMark({ chip: () => chip });
    const input = summary('there', 'h1');
    const first = await marks.one(input);
    chip = { show: 'unreachable', since: '2026-11-06T10:00:00.000Z' as never, held: 1 };
    expect(await marks.one(input)).not.toBe(first);
  });
});

describe('two marks over one read', () => {
  test('the second sees what the first made', async () => {
    const first = {
      list: async (items: readonly FerretSummary[]) => items.map(item => ({ ...item, notice: 'first' })),
      one: async (item: FerretSummary) => ({ ...item, notice: 'first' }),
    };
    const second = linkMark({ chip: () => down(0) });
    const chained = chainMarks(first, () => second);
    const [listed] = await chained.list([summary('there', 'h1')]);
    expect(listed?.notice).toBe('first');
    expect(listed?.link).toEqual(down(0));
    const one = await chained.one(summary('there', 'h1'));
    expect(one.notice).toBe('first');
    expect(one.link).toEqual(down(0));
  });
});

describe('a second mark that is not bound yet', () => {
  test('is simply not applied, and applies once it is bound', async () => {
    const first = {
      list: async (items: readonly FerretSummary[]) => items,
      one: async (item: FerretSummary) => item,
    };
    let second: ReturnType<typeof linkMark> | undefined;
    const chained = chainMarks(first, () => second);
    const input = summary('there', 'h1');
    expect(await chained.one(input)).toBe(input);
    expect(await chained.list([input])).toEqual([input]);
    second = linkMark({ chip: () => down(1) });
    expect((await chained.one(input)).link).toEqual(down(1));
    expect((await chained.list([input]))[0]?.link).toEqual(down(1));
  });
});

describe('the neighbours that are not built', () => {
  test('say what they could not do, and want every held send', async () => {
    const said: string[] = [];
    const { attempts, approvals, mirror } = unbuiltNeighbours(line => said.push(line));
    const request = {
      sendId: 's1',
      attempt: { n: 2, channel: 'typed', phase: 'prepared', at: '2026-11-06T09:00:00.000Z' },
      text: 'hello',
    } as never;
    expect(await attempts.wanted(request)).toBe(true);
    await attempts.dropped('h1');
    await attempts.returned('h1', { boot: 'b', resume: [] });
    await attempts.failed(request, 'link closed');
    await attempts.refused(request, 'that machine was removed');
    await approvals.raiseAgain('h1');
    await mirror.resume('h1', { boot: 'b', resume: [] }, true);
    expect(said).toEqual([
      'link-state: send s1 #2 could not be handed over: link closed',
      'link-state: send s1 #2 refused: that machine was removed',
    ]);
  });
});
