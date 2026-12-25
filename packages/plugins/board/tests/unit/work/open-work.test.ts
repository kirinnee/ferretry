/**
 * The open-work list (`contract/work/open-work.ts`): alike ones first over title, summary, the owner's words and shared files; the
 * owner's own before a ferret's when room is short; bounded, and it says how many it cut.
 */
import { describe, expect, it } from 'bun:test';
import { OPEN_WORK_LIMITS, type OpenWorkTask, openWorkLine, openWorkList, wordsOf } from '../../../contract/index.ts';

const task = (id: string, over: Partial<OpenWorkTask> = {}): OpenWorkTask => ({
  id,
  title: `Task ${id}`,
  summary: '',
  ask: '',
  byOwner: false,
  state: 'ready',
  files: [],
  waits: [],
  order: Number(id.slice(1)),
  ...over,
});
const subject = {
  title: 'Passkey sign in for the pairing page',
  summary: '',
  ask: 'let me use my fingerprint',
  files: [] as string[],
};

describe('wordsOf', () => {
  it('drops stop words and short words, folds a plural, and is the same for any case', () => {
    expect([...wordsOf('The Badges and a badge colour, with 2 ok buttons')].sort()).toEqual([
      'badge',
      'button',
      'colour',
    ]);
  });
});

describe('alike first', () => {
  it('puts the task about the same thing first, even in different words of the owner', () => {
    const list = openWorkList(subject, [
      task('F1', { title: 'Footer links' }),
      task('F2', { title: 'Login with fingerprint', ask: 'sign in by passkey please' }),
      task('F3', { title: 'Badge colour' }),
    ]);
    expect(list.lines[0]?.startsWith('&F2 ')).toBe(true);
    expect(list.cut).toBe(0);
    expect(list.total).toBe(3);
  });

  it('counts a shared claimed place, also a folder that holds a file', () => {
    const list = openWorkList({ ...subject, files: ['packages/pairing/app/page.tsx'] }, [
      task('F1'),
      task('F5', { files: ['packages/pairing/app'] }),
    ]);
    expect(list.lines[0]?.startsWith('&F5 ')).toBe(true);
  });

  it('puts the owner’s own task before a ferret’s, then the newest', () => {
    const list = openWorkList(subject, [
      task('F1', { title: 'Alpha one' }),
      task('F3', { title: 'Alpha three' }),
      task('F2', { title: 'Alpha two', byOwner: true }),
    ]);
    expect(list.lines.map(line => line.slice(0, 3))).toEqual(['&F2', '&F3', '&F1']);
  });

  it('is deterministic: the same board lists the same lines', () => {
    const tasks = [task('F1', { title: 'x passkey' }), task('F2', { title: 'y passkey' }), task('F3')];
    expect(openWorkList(subject, tasks)).toEqual(openWorkList(subject, [...tasks].reverse()));
  });
});

describe('the cut', () => {
  const many = (count: number): OpenWorkTask[] =>
    Array.from({ length: count }, (_, index) =>
      task(`F${String(index + 1)}`, {
        title: `Make the thing number ${String(index + 1)} behave when the network drops and comes back`,
        files: [
          `packages/plugins/area${String(index)}/daemon/lib/one.ts`,
          `packages/plugins/area${String(index)}/daemon/lib/two.ts`,
          'docs/board.md',
          'extra.ts',
        ],
        waits: ['F1', 'F2'],
        byOwner: index % 3 === 0,
      }),
    );

  it('stops at 40 lines and says how many it left out, with 200 open tasks', () => {
    const list = openWorkList(subject, many(200));
    expect(list.lines.length).toBeLessThanOrEqual(OPEN_WORK_LIMITS.maxLines);
    expect(list.cut).toBe(200 - list.lines.length);
    expect(list.total).toBe(200);
    const bytes = new TextEncoder().encode(list.lines.join('\n')).length;
    expect(bytes).toBeLessThanOrEqual(OPEN_WORK_LIMITS.maxBytes);
  });

  it('keeps the owner’s tasks when room is short', () => {
    const list = openWorkList(subject, many(200));
    expect(list.lines.every(line => line.includes("owner's ask"))).toBe(true);
  });

  it('stops at the byte limit before the line limit when lines are long', () => {
    const long = Array.from({ length: 30 }, (_, index) => task(`F${String(index + 1)}`, { title: 'w'.repeat(500) }));
    const list = openWorkList(subject, long, { maxLines: 40, maxBytes: 600 });
    expect(list.lines.length).toBeLessThan(30);
    expect(list.cut).toBe(30 - list.lines.length);
  });

  it('lifts the cut when asked for everything', () => {
    const list = openWorkList(subject, many(200), {
      maxLines: Number.MAX_SAFE_INTEGER,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(list.lines).toHaveLength(200);
    expect(list.cut).toBe(0);
  });

  it('measures what 200 tasks cost whole and cut (printed for the report)', () => {
    const whole = openWorkList(subject, many(200), { maxLines: 1000, maxBytes: 10_000_000 });
    const cut = openWorkList(subject, many(200));
    const size = (lines: readonly string[]): number => new TextEncoder().encode(lines.join('\n')).length;
    expect(size(whole.lines)).toBeGreaterThan(size(cut.lines) * 4);
  });
});

describe('openWorkLine', () => {
  it('is one short line: id, state, whose, goal, files and waits, each bounded', () => {
    const line = openWorkLine(
      task('F12', {
        title: 'Badge colour',
        state: 'being built',
        byOwner: true,
        files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
        waits: ['F7'],
      }),
    );
    expect(line).toBe("&F12 · being built · owner's ask · Badge colour · files: a.ts, b.ts, c.ts +1 · waits: &F7");
    expect(line.includes('\n')).toBe(false);
  });
});
