/**
 * "FERRETS NOW" AS DECISIONS: the four counts (never twice), the ferrets that moved last (those that need the person first),
 * and the one line that says what each does.
 */
import { describe, expect, it } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import {
  type FerretNeedsYou,
  FerretIdSchema,
  FerretNameSchema,
  type ListedFerret,
} from '../../../../contract/index.ts';
import {
  HOME_ROWS,
  homeFerrets,
  lineOf,
  parkedOnPerson,
  restWords,
  sinceWords,
  STOPPED_WINDOW_MS,
  wantsDoingLine,
} from '../../../../app/features/home/home-ferrets-model.ts';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

/** What a test names of a ferret: the instants and ids as plain text, proved into the contract's own types below. */
type Over = Omit<Partial<ListedFerret>, 'id' | 'name' | 'stateAt' | 'finishedAt' | 'parent'> & {
  readonly stateAt?: string;
  readonly finishedAt?: string;
  readonly parent?: string;
};
const ferret = (id: string, over: Over = {}): ListedFerret => {
  const { stateAt, finishedAt, parent, ...rest } = over;
  return {
    id: FerretIdSchema.parse(id),
    name: FerretNameSchema.parse(id),
    state: 'working',
    stateAt: InstantSchema.parse(stateAt ?? ago(5 * MIN)),
    folder: '/work/ledger',
    ...(finishedAt === undefined ? {} : { finishedAt: InstantSchema.parse(finishedAt) }),
    ...(parent === undefined ? {} : { parent: FerretIdSchema.parse(parent) }),
    ...rest,
  };
};
const asks = (ask = 'Which branch?'): FerretNeedsYou => ({ count: 1, latestAt: ago(MIN), ask });
const nobody = new Map<string, FerretNeedsYou>();

describe('the counts', () => {
  it('counts working and starting as working, idle as idle, and only the last 24 hours of stopped', () => {
    const { counts } = homeFerrets(
      [
        ferret('a'),
        ferret('b', { state: 'starting' }),
        ferret('c', { state: 'idle' }),
        ferret('d', { state: 'stopped', stateAt: ago(STOPPED_WINDOW_MS - HOUR) }),
        ferret('e', { state: 'stopped', stateAt: ago(STOPPED_WINDOW_MS + HOUR) }),
      ],
      nobody,
      new Map(),
      NOW,
    );
    expect(counts).toEqual({ working: 2, needYou: 0, idle: 1, stopped: 1 });
  });

  it('counts a ferret that needs the person once, as Need you, whatever its state', () => {
    const { counts } = homeFerrets(
      [
        ferret('asking'),
        ferret('parked', { state: 'idle', waiting: { condition: 'you' } }),
        ferret('stopped-asking', { state: 'stopped', stateAt: ago(HOUR) }),
      ],
      new Map([
        ['asking', asks()],
        ['stopped-asking', asks()],
      ]),
      new Map(),
      NOW,
    );
    expect(counts).toEqual({ working: 0, needYou: 3, idle: 0, stopped: 0 });
  });

  it('counts agent-born ferrets like any other', () => {
    const { counts } = homeFerrets(
      [ferret('helper', { mode: 'auto', birth: 'agent', parent: 'lead' })],
      nobody,
      new Map(),
      NOW,
    );
    expect(counts.working).toBe(1);
  });

  it('is all zero for no ferrets', () => {
    expect(homeFerrets([], nobody, new Map(), NOW)).toEqual({
      counts: { working: 0, needYou: 0, idle: 0, stopped: 0 },
      rows: [],
      rest: undefined,
    });
  });
});

describe('the rows', () => {
  it('lists at most six, the ones that wait on the person only in the places left over, and reads newest first', () => {
    const many = Array.from({ length: 30 }, (_, at) =>
      ferret(`f${String(at).padStart(2, '0')}`, { stateAt: ago((at + 1) * MIN) }),
    );
    const { rows } = homeFerrets(many, new Map([['f20', asks()]]), new Map(), NOW);
    expect(rows).toHaveLength(HOME_ROWS);
    expect(rows.map(row => String(row.ferret.id))).toEqual(['f00', 'f01', 'f02', 'f03', 'f04', 'f05']);
    const few = homeFerrets(many.slice(0, 4), new Map([['f01', asks()]]), new Map(), NOW);
    expect(few.rows.map(row => String(row.ferret.id))).toEqual(['f00', 'f01', 'f02', 'f03']);
    expect(few.rows.map(row => row.needs)).toEqual([false, true, false, false]);
    expect(few.counts.needYou).toBe(1);
  });

  it('leaves out a ferret that stopped more than a day ago', () => {
    const { rows } = homeFerrets(
      [ferret('old', { state: 'stopped', stateAt: ago(3 * 24 * HOUR) })],
      nobody,
      new Map(),
      NOW,
    );
    expect(rows).toEqual([]);
  });
});

describe('a list that is cut', () => {
  it('says how many are shown of how many, and where the ones that ask stand', () => {
    const many = Array.from({ length: 9 }, (_, at) => ferret(`f${String(at)}`));
    const needing = new Map([['f0', asks('Which branch?')]]);
    const { rest } = homeFerrets(many, needing, new Map(), NOW);
    expect(rest).toEqual({ shown: 6, all: 9, asking: true });
    if (rest === undefined) throw new Error('no rest');
    expect(restWords(rest, false)).toBe('6 of 9 shown. The ones that ask you are under Needs you.');
    expect(restWords({ ...rest, asking: false }, true)).toBe('6 of 9+ shown.');
    expect(homeFerrets(many, nobody, new Map(), NOW).rest).toMatchObject({ asking: false });
    expect(homeFerrets(many.slice(0, 6), needing, new Map(), NOW).rest).toBeUndefined();
  });
});

describe('the line under the title', () => {
  const line = (f: ListedFerret, needing = nobody, doing?: string): string => {
    const title = 'T';
    return lineOf(f, title, needing, doing);
  };

  it('says that a ferret waits for an answer, never its question: that stands in Needs you', () => {
    expect(line(ferret('a'), new Map([['a', asks('Which branch?')]]))).toBe('Waits for your answer');
    expect(line(ferret('a'), new Map([['a', asks('')]]))).toBe('Waits for your answer');
  });

  it('says what a parked ferret waits for', () => {
    expect(line(ferret('a', { state: 'idle', waiting: { condition: 'CI', peerName: 'Freddie' } }))).toBe(
      'Waiting for Freddie: CI',
    );
    expect(line(ferret('a', { state: 'idle', waiting: { condition: 'you' } }))).toBe('Waits for you: you');
  });

  it('says what a working ferret does when that was read, else its state and folder', () => {
    expect(line(ferret('a'), nobody, 'Edited the ledger export')).toBe('Edited the ledger export');
    expect(line(ferret('a'))).toBe('Working · ledger');
    expect(line(ferret('a', { state: 'idle' }), nobody, 'ignored')).toBe('Idle · ledger');
  });

  it('says why a stopped ferret stopped when that is known, else that it stopped', () => {
    expect(line(ferret('a', { state: 'stopped', finishedAt: ago(HOUR) }))).toBe('Finished · ledger');
    expect(line(ferret('a', { state: 'stopped' }))).toBe('Stopped · ledger');
  });

  it('names no folder twice when the title already is the folder', () => {
    expect(lineOf(ferret('a'), 'ledger', nobody, undefined)).toBe('Working');
  });

  it('knows a person-wait from a peer-wait', () => {
    expect(parkedOnPerson(ferret('a', { waiting: { condition: 'the owner to approve' } }))).toBe(true);
    expect(parkedOnPerson(ferret('a', { waiting: { condition: 'you', peerName: 'Zoe' } }))).toBe(false);
    // Stopped with its old wait still written down: it waits for nobody, so it is counted as stopped, not under Ask you.
    const stopped = ferret('a', { state: 'stopped', stateAt: ago(HOUR), waiting: { condition: 'you' } });
    expect(parkedOnPerson(stopped)).toBe(false);
    expect(homeFerrets([stopped], nobody, new Map(), NOW).counts).toMatchObject({ needYou: 0, stopped: 1 });
    expect(parkedOnPerson(ferret('a', { waiting: { condition: 'CI' } }))).toBe(false);
  });

  it('does not count a helper that waits in the start line as waiting for the person, whatever number or reason it shows', () => {
    // The line's words speak about the helper ("2 ahead of it"); an old "ahead of you" / "you are next" read as a wait for the person.
    for (const condition of [
      'waits for memory, 2 ahead of it, starts by itself',
      'waits for memory, it is next, starts by itself',
      'waits for disk space, 200 ahead of it, starts by itself',
      'waits for the machine to be less busy, it is next, starts by itself',
      'waits for Ferretry to free its memory, 1 ahead of it, starts by itself',
      'waits for the machine to catch up, 4 ahead of it, starts by itself',
    ]) {
      const queued = ferret('q', { state: 'starting', parent: 'lead', waiting: { condition } });
      expect(parkedOnPerson(queued), condition).toBe(false);
      expect(homeFerrets([queued], nobody, new Map(), NOW).counts, condition).toMatchObject({ needYou: 0 });
      // its own words, first letter large, never "Waiting: waits …"
      expect(lineOf(queued, 'nova', nobody, undefined), condition).toBe(condition.replace(/^w/u, 'W'));
    }
    // The words it had before, which this row would have counted as a wait for the owner.
    expect(
      parkedOnPerson(ferret('q', { state: 'starting', waiting: { condition: 'waiting for memory: 2 ahead of you' } })),
    ).toBe(true);
  });

  it('keeps "Waiting: …" for a DECLARED wait, which says nothing of itself', () => {
    const declared = ferret('d', { waiting: { peerName: 'freddie', condition: 'CI to go green' } });
    expect(lineOf(declared, 'ledger', nobody, undefined)).toBe('Waiting for freddie: CI to go green');
    expect(lineOf(ferret('d', { waiting: { condition: 'CI to go green' } }), 'ledger', nobody, undefined)).toBe(
      'Waiting: CI to go green',
    );
  });

  it('wants a doing line for a working ferret, lead or helper, that does not need the person', () => {
    expect(wantsDoingLine(ferret('a', { parent: 'lead' }), nobody)).toBe(true);
    expect(wantsDoingLine(ferret('a'), nobody)).toBe(true);
    expect(wantsDoingLine(ferret('a', { parent: 'lead' }), new Map([['a', asks()]]))).toBe(false);
    expect(wantsDoingLine(ferret('a', { parent: 'lead', state: 'idle' }), nobody)).toBe(false);
  });
});

describe('the time since', () => {
  it('says now, minutes, hours and days; unreadable is nothing', () => {
    expect(sinceWords(ago(10_000), NOW, 'idle')).toBe('now');
    expect(sinceWords(ago(4 * MIN), NOW, 'idle')).toBe('4 min ago');
    expect(sinceWords(ago(3 * HOUR), NOW, 'idle')).toBe('3 h ago');
    expect(sinceWords(ago(50 * HOUR), NOW, 'idle')).toBe('2 d ago');
    expect(sinceWords('not a time', NOW, 'idle')).toBe('');
    // One that works began then and is still at it: "3 h ago" beside this minute's step would read as if it stood still.
    expect(sinceWords(ago(3 * HOUR), NOW, 'working')).toBe('for 3 h');
    expect(sinceWords(ago(4 * MIN), NOW, 'starting')).toBe('for 4 min');
    expect(sinceWords(ago(10_000), NOW, 'working')).toBe('now');
  });
});
