import { describe, expect, it } from 'bun:test';
import type { PluginCommandContext } from '@ferretry/app';
import type { WorkHit, WorkSearchResponse } from '../../../../contract/index.ts';
import {
  MAX_WORK_ROWS_PER_KIND,
  WORK_GROUPS,
  WORK_INCOMPLETE_LINE,
  WORK_INDEXING_LINE,
  WORK_SEARCH_LIMIT,
  WORK_SEARCH_RETRIES,
  WORK_SEARCH_RETRY_MS,
  workHitEntry,
  workHitHref,
  workSearchCommandSource,
} from '../../../../app/search/work-search-commands.ts';
import type { WorkSearchPort, WorkSearchRequest } from '../../../../app/search/work-search.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { testHref } from '../../../support/app/client.tsx';

/**
 * Today's palette asked the daemon's work search itself; in 5.0 Conversation hands the shell's command bar a source
 * (lead decision Q10). These cases hold today's rules on that source: words only, one request per pause, the newest
 * request wins, the last answer stays while the next loads, and each hit opens where its plugin draws it.
 */

const RELAY_PROJECT = '6f1c2f0e-3a4b-4c55-9d1e-0a7b8c9d1e2f';
const AT = '2026-10-30T10:00:00.000Z' as WorkHit['updatedAt'];

const task = (id: string, patch: Partial<Extract<WorkHit, { kind: 'card' }>> = {}): WorkHit => ({
  kind: 'card',
  id,
  project: RELAY_PROJECT,
  ferret: 'f1',
  title: `Card ${id}`,
  state: 'open',
  standing: 'Doing',
  updatedAt: AT,
  match: { field: 'brief', line: 'the relay handshake drops' },
  score: 3,
  ...patch,
});

const ask = (id: string, patch: Partial<Extract<WorkHit, { kind: 'ask' }>> = {}): WorkHit => ({
  kind: 'ask',
  id,
  ferret: 'f1',
  title: `Ask ${id}`,
  state: 'open',
  standing: 'open',
  updatedAt: AT,
  match: { field: 'body', line: 'which relay should we pick' },
  score: 2,
  ...patch,
});

const answer = (...hits: WorkHit[]): WorkSearchResponse => ({
  hits,
  total: hits.length,
  indexed: { cards: hits.length, asks: hits.length },
});

const RESTING = { kind: 'all', state: 'everything' } as const;

interface Pending {
  readonly request: WorkSearchRequest;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (response: WorkSearchResponse) => void;
  readonly reject: (error: Error) => void;
}

/** A source over a port whose answers a case hands out, and a clock a case turns by hand. */
const harness = (
  screenHref: PluginCommandContext['screenHref'] = testHref,
  appHook?: PluginCommandContext['appHook'],
) => {
  const pending: Pending[] = [];
  const port: WorkSearchPort = {
    search: (request, signal) =>
      new Promise<WorkSearchResponse>((resolve, reject) => {
        pending.push({ request, signal, resolve, reject });
      }),
  };
  const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = [];
  const schedule = (run: () => void, delayMs: number) => {
    const timer = { run, delayMs, cancelled: false };
    timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  /** The pause in typing elapses: every timer still set fires. */
  const pause = () => {
    for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run();
  };
  const navigated: string[] = [];
  let changes = 0;
  const context: PluginCommandContext = {
    client: fakeClient(),
    daemon: 'alpha',
    navigate: href => navigated.push(href),
    screenHref,
    changed: () => {
      changes += 1;
    },
    ...(appHook === undefined ? {} : { appHook }),
  };
  const built = workSearchCommandSource(context, { port, schedule, debounceMs: 7 });
  /** The entries the source lists for the words, with the chips at `filters` (resting: everything). */
  const source = (query: string, filters: Readonly<Record<string, string>> = RESTING) => {
    return built.list(query, filters).entries;
  };
  /** The whole answer, the pending line included. */
  const answered = (query: string, filters: Readonly<Record<string, string>> = RESTING) => built.list(query, filters);
  /** Lets a resolved answer's `then` run. */
  const land = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  return { source, answered, built, pending, timers, pause, navigated, context, land, changes: () => changes };
};

describe('the work search command source', () => {
  it('asks nothing for fewer than two characters, and nothing until typing pauses', () => {
    const { source, pending, timers, pause } = harness();
    expect(source('')).toEqual([]);
    expect(source(' r ')).toEqual([]);
    expect(timers).toEqual([]);

    expect(source('relay')).toEqual([]);
    expect(timers.map(timer => timer.delayMs)).toEqual([7]);
    expect(pending).toEqual([]);
    pause();
    expect(pending.map(each => each.request)).toEqual([
      { q: 'relay', all: true, open: false, limit: WORK_SEARCH_LIMIT },
    ]);
  });

  it('asks once per pause in typing, for the words last typed, and not again for the same words', () => {
    const { source, pending, pause } = harness();
    source('re');
    source('rel');
    source('relay ');
    source(' relay');
    pause();
    expect(pending.map(each => each.request.q)).toEqual(['relay']);
  });

  it('lists the cards and asks found, under their own headings, written the reference way, and says when it has them', async () => {
    const { source, pending, pause, land, changes } = harness();
    source('relay');
    pause();
    pending[0]?.resolve(
      answer(task('F10', { title: 'Harden the relay' }), ask('A3', { title: 'Pick a relay region' })),
    );
    await land();
    expect(changes()).toBe(1);

    const entries = source('relay');
    expect(entries.map(entry => [entry.group, entry.label, entry.description])).toEqual([
      [WORK_GROUPS.card, '&F10 Harden the relay', 'Doing · brief: the relay handshake drops'],
      [WORK_GROUPS.ask, '^A3 Pick a relay region', 'open · text: which relay should we pick'],
    ]);
    expect(entries.map(entry => entry.id)).toEqual(['work-card:F10', 'work-ask:f1:A3']);
  });

  it('keeps the words it answered among the keywords, so a hit found in the body text is not ranked away', async () => {
    const { source, pending, pause, land } = harness();
    source('handshake');
    pause();
    pending[0]?.resolve(answer(task('F10', { title: 'Harden the relay' })));
    await land();
    expect(source('handshake')[0]?.keywords).toEqual(['handshake', 'F10']);
  });

  it('keeps the last answer on screen while the next one loads', async () => {
    const { source, pending, pause, land } = harness();
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10')));
    await land();

    expect(source('relay handshake').map(entry => entry.id)).toEqual(['work-card:F10']);
    pause();
    pending[1]?.resolve(answer(task('F11')));
    await land();
    expect(source('relay handshake').map(entry => entry.id)).toEqual(['work-card:F11']);
  });

  it('abandons the request in flight when the words change, and never lets its late answer land', async () => {
    const { source, pending, pause, land, changes } = harness();
    source('relay');
    pause();
    source('relay handshake');
    expect(pending[0]?.signal?.aborted).toBe(true);

    pending[0]?.resolve(answer(task('F9')));
    await land();
    expect(changes()).toBe(0);
    expect(source('relay handshake')).toEqual([]);
  });

  it('cancels a search not yet asked when the words fall below two characters', () => {
    const { source, timers, pause, pending } = harness();
    source('relay');
    expect(source('r')).toEqual([]);
    expect(timers.every(timer => timer.cancelled)).toBe(true);
    pause();
    expect(pending).toEqual([]);
  });

  it('keeps the last good answer when a later search fails', async () => {
    const { source, pending, pause, land, changes } = harness();
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10')));
    await land();
    source('relay handshake');
    pause();
    pending[1]?.reject(new Error('offline'));
    await land();
    // the failure also asks the bar to list again, so the "Searching…" line goes
    expect(changes()).toBe(2);
    expect(source('relay handshake').map(entry => entry.id)).toEqual(['work-card:F10']);
  });

  it("asks for everything, so a closed card or ask older than the daemon's 30-day window is still found", () => {
    const { source, pending, pause } = harness();
    source('relay');
    pause();
    expect(pending[0]?.request.all).toBe(true);
  });

  it('lists at most six of each kind, as the palette did while both kinds were listed', async () => {
    const { source, pending, pause, land } = harness();
    source('relay');
    pause();
    const tasks = Array.from({ length: 9 }, (_, index) => task(`F${index + 1}`));
    const asks = Array.from({ length: 8 }, (_, index) => ask(`A${index + 1}`));
    pending[0]?.resolve(answer(...tasks, ...asks));
    await land();
    const entries = source('relay');
    expect(MAX_WORK_ROWS_PER_KIND).toBe(6);
    expect(entries.filter(entry => entry.group === WORK_GROUPS.card)).toHaveLength(6);
    expect(entries.filter(entry => entry.group === WORK_GROUPS.ask)).toHaveLength(6);
    expect(entries.map(entry => entry.id).slice(0, 2)).toEqual(['work-card:F1', 'work-card:F2']);
  });

  it("names a card's project under it, says Unfiled for the unfiled board, and never shows an id", async () => {
    const { source, pending, pause, land } = harness();
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F11', { project: 'unfiled' }), task('F12', { title: 'Orphan relay card' })));
    await land();
    const [unfiled, orphan] = source('relay');
    // The project is the row's second line (S11), not part of its description.
    expect(unfiled?.description).toBe('Doing · brief: the relay handshake drops');
    expect(unfiled?.detail).toBe('Unfiled');
    expect(orphan?.description).toBe('Doing · brief: the relay handshake drops');
    expect(orphan?.detail).toBeUndefined();
    for (const entry of [unfiled, orphan]) {
      expect(entry?.description).not.toContain(RELAY_PROJECT);
      expect(entry?.detail ?? '').not.toContain(RELAY_PROJECT);
      expect(entry?.detail ?? '').not.toContain('unfiled');
    }
  });

  it('opens a card on the board and an ask in the Agenda, on the same daemon', async () => {
    const { source, pending, pause, land, navigated } = harness();
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10'), ask('A3')));
    await land();
    for (const entry of source('relay')) entry.run();
    expect(navigated).toEqual(['/alpha/board/card?id=F10', '/alpha/agenda/agenda-ask?ferret=f1&ask=A3']);
  });
});

describe('where a hit opens', () => {
  const context = { daemon: 'alpha', screenHref: testHref, navigate: () => undefined };

  it("asks the shell for the card's screen and the ask's, never a hard-coded address", () => {
    expect(workHitHref(task('F10'), context)).toBe('/alpha/board/card?id=F10');
    expect(workHitHref(ask('A3', { ferret: 'f2' }), context)).toBe('/alpha/agenda/agenda-ask?ferret=f2&ask=A3');
  });

  it('lists no entry for a hit no plugin on this machine draws', async () => {
    const asked: string[] = [];
    const screenHref: PluginCommandContext['screenHref'] = (daemon, plugin, screen, params) => {
      asked.push(plugin);
      return plugin === 'board' ? testHref(daemon, plugin, screen, params) : undefined;
    };
    expect(workHitEntry(ask('A3'), 'relay', { ...context, screenHref })).toBeUndefined();

    const { source, pending, pause, land } = harness(screenHref);
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10'), ask('A3')));
    await land();
    expect(source('relay').map(entry => entry.id)).toEqual(['work-card:F10']);
    expect(asked).toContain('agenda');
  });

  it('says only its standing when the hit matched by title', () => {
    const entry = workHitEntry(task('F10', { match: { field: 'title', line: 'Card F10' } }), 'card', context);
    expect(entry?.description).toBe('Doing');
  });
});

describe('S11 the work search chips, pending line and muted rows', () => {
  it('S11 offers the Tasks/Agenda and Everything/Open chips, everything first', () => {
    const { built } = harness();
    expect(built.filters?.map(filter => [filter.id, filter.options.map(option => option.label)])).toEqual([
      ['kind', ['All', 'Tasks', 'Agenda']],
      ['state', ['Everything', 'Open']],
    ]);
  });

  it('S11 chips change what the daemon is asked: a kind, and open work only without the 30-day lift', () => {
    const { source, pending, pause } = harness();
    source('relay');
    pause();
    source('relay', { kind: 'card', state: 'everything' });
    pause();
    source('relay', { kind: 'ask', state: 'open' });
    pause();
    expect(pending.map(each => each.request)).toEqual([
      { q: 'relay', open: false, all: true, limit: WORK_SEARCH_LIMIT },
      { q: 'relay', kind: 'card', open: false, all: true, limit: WORK_SEARCH_LIMIT },
      { q: 'relay', kind: 'ask', open: true, all: false, limit: WORK_SEARCH_LIMIT },
    ]);
    expect(pending[0]?.signal?.aborted).toBe(true);
    expect(pending[1]?.signal?.aborted).toBe(true);
  });

  it('S11 says "Searching tasks and agenda…" until the answer for these words and chips lands, then not', async () => {
    const { answered, pending, pause, land } = harness();
    expect(answered('relay')).toEqual({ entries: [], pending: 'Searching tasks and agenda…' });
    pause();
    pending[0]?.resolve(answer(task('F10')));
    await land();
    expect('pending' in (answered('relay') as object)).toBe(false);
    // a chip is a new question: the rows stay, the line is back
    const again = answered('relay', { kind: 'card', state: 'everything' }) as { entries: unknown[]; pending?: string };
    expect(again.pending).toBe('Searching tasks and agenda…');
    expect(again.entries).toHaveLength(1);
    // nothing asked below two characters: no line
    expect(answered('r')).toEqual({ entries: [] });
  });

  describe('an answer that says the index is still being filled, or ran out of time, is never a finished empty result', () => {
    const building: WorkSearchResponse = { ...answer(), partial: true, building: true };

    it('says "still indexing", keeps what is ready, asks again after a pause, and lists the finished answer when it lands', async () => {
      const { answered, pending, timers, pause, land } = harness();
      answered('relay');
      pause();
      pending[0]?.resolve(building);
      await land();
      // The line stands where the answer is: the search is not "out" any more, it is being asked again.
      expect(answered('relay')).toEqual({ entries: [], notice: WORK_INDEXING_LINE });
      // The retry is for the SAME words and chips, after its own pause, and says nothing new to the bar's other rows.
      expect(timers.at(-1)?.delayMs).toBe(WORK_SEARCH_RETRY_MS);
      pause();
      expect(pending).toHaveLength(2);
      expect(pending[1]?.request).toEqual(pending[0]?.request);
      pending[1]?.resolve(answer(task('F10')));
      await land();
      const done = answered('relay');
      expect(done.entries.map(entry => entry.id)).toEqual(['work-card:F10']);
      expect(done).not.toHaveProperty('pending');
      expect(done).not.toHaveProperty('notice');
      expect(pending).toHaveLength(2);
    });

    it('keeps the rows of a partial answer while it says so, and asks again', async () => {
      const { answered, pending, pause, land } = harness();
      answered('relay');
      pause();
      pending[0]?.resolve({ ...answer(task('F10')), partial: true });
      await land();
      const shown = answered('relay') as { entries: unknown[]; pending?: string; notice?: string };
      expect(shown.entries).toHaveLength(1);
      // BESIDE the ready rows, not instead of them.
      expect(shown.notice).toBe(WORK_INDEXING_LINE);
      expect(shown).not.toHaveProperty('pending');
      pause();
      expect(pending).toHaveLength(2);
    });

    it('asks again a bounded number of times, then says the search is incomplete: an empty list is never a finished search', async () => {
      const { answered, pending, pause, land } = harness();
      answered('relay');
      for (let attempt = 0; attempt <= WORK_SEARCH_RETRIES; attempt += 1) {
        pause();
        pending[attempt]?.resolve(building);
        await land();
        // While it still asks again it says it is indexing; once it will not ask again it says it is incomplete.
        expect(answered('relay')).toEqual({
          entries: [],
          notice: attempt < WORK_SEARCH_RETRIES ? WORK_INDEXING_LINE : WORK_INCOMPLETE_LINE,
        });
      }
      pause();
      expect(pending).toHaveLength(WORK_SEARCH_RETRIES + 1);
      expect(answered('relay')).toEqual({ entries: [], notice: WORK_INCOMPLETE_LINE });
    });

    it('keeps the ready rows and says incomplete beside them once it asks no more, and says nothing of a whole answer after', async () => {
      const { answered, pending, pause, land } = harness();
      answered('relay');
      for (let attempt = 0; attempt <= WORK_SEARCH_RETRIES; attempt += 1) {
        pause();
        pending[attempt]?.resolve({ ...answer(task('F10')), partial: true });
        await land();
      }
      const shown = answered('relay');
      expect(shown.entries.map(entry => entry.id)).toEqual(['work-card:F10']);
      expect(shown.notice).toBe(WORK_INCOMPLETE_LINE);
    });

    it('says incomplete, not indexing, once the new ask of an answer that was not whole is refused: nothing is being retried', async () => {
      const { answered, pending, pause, land } = harness();
      answered('relay');
      pause();
      pending[0]?.resolve(building);
      await land();
      expect(answered('relay')).toEqual({ entries: [], notice: WORK_INDEXING_LINE });
      pause();
      pending[1]?.reject(new Error('offline'));
      await land();
      // The retry failed: no line says "searching" or "indexing" for a search nobody is asking any more.
      expect(answered('relay')).toEqual({ entries: [], notice: WORK_INCOMPLETE_LINE });
    });

    it('stops asking when the words change: the retry belongs to the search that owns the bar, and no other', async () => {
      const { answered, pending, pause, land } = harness();
      answered('relay');
      pause();
      pending[0]?.resolve(building);
      await land();
      answered('quokka');
      pause();
      expect(pending.map(request => request.request.q)).toEqual(['relay', 'quokka']);
      expect(pending[1]?.request.q).toBe('quokka');
      // The old words' retry never fires: nothing else is asked.
      pause();
      expect(pending).toHaveLength(2);
    });
  });

  it('S11 a search that fails is no longer "searching": the line goes and the last rows stay', async () => {
    const { answered, pending, pause, land } = harness();
    answered('relay');
    pause();
    pending[0]?.reject(new Error('offline'));
    await land();
    expect(answered('relay')).toEqual({ entries: [] });
  });

  it('S11 closed and dropped work is muted, not hidden; open work is not', async () => {
    const { source, pending, pause, land } = harness();
    source('relay');
    pause();
    pending[0]?.resolve(
      answer(task('F1'), task('F2', { state: 'closed' }), ask('A1', { state: 'dropped' }), ask('A2')),
    );
    await land();
    expect(source('relay').map(entry => [entry.id, entry.muted === true])).toEqual([
      ['work-card:F1', false],
      ['work-card:F2', true],
      ['work-ask:f1:A1', true],
      ['work-ask:f1:A2', false],
    ]);
  });

  it('S11 one kind alone shows everything the daemon returned; both kinds together are capped at six each', async () => {
    const { source, pending, pause, land } = harness();
    const tasks = Array.from({ length: 9 }, (_, index) => task(`F${index + 1}`));
    source('relay', { kind: 'card', state: 'everything' });
    pause();
    pending[0]?.resolve(answer(...tasks));
    await land();
    expect(source('relay', { kind: 'card', state: 'everything' })).toHaveLength(9);
    expect(source('relay', RESTING)).toHaveLength(6);
  });
});

/** A name list as a provider gives it: read once on the first ask, kept, and told to its listeners when it lands. */
const nameList = (initial: ReadonlyMap<string, string> = new Map()) => {
  let known = initial;
  let settled = false;
  const listeners = new Set<() => void>();
  const asked = { names: 0, subscribed: 0 };
  return {
    asked,
    listeners,
    value: {
      subscribe: (listener: () => void) => {
        asked.subscribed += 1;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      settled: () => settled,
      names: () => {
        asked.names += 1;
        return known;
      },
    },
    arrive: (next: ReadonlyMap<string, string>) => {
      known = next;
      settled = true;
      for (const listener of [...listeners]) listener();
    },
  };
};

const hooksOf =
  (given: Readonly<Record<string, unknown>>): NonNullable<PluginCommandContext['appHook']> =>
  name =>
    given[name];

describe('+handle narrows the work search to one project', () => {
  const handles = () =>
    hooksOf({ 'conversation.work-project-handles': nameList(new Map([['relay', RELAY_PROJECT]])).value });

  it("asks with the project and without the handle, keeps what was typed as the rows' keyword, and says agenda items are not filtered", async () => {
    const { answered, pending, pause, land } = harness(testHref, handles());
    answered('handshake +relay');
    pause();
    expect(pending[0]?.request).toEqual({
      q: 'handshake',
      project: RELAY_PROJECT,
      all: true,
      open: false,
      limit: WORK_SEARCH_LIMIT,
    });
    pending[0]?.resolve(answer(task('F10'), ask('A3')));
    await land();
    const shown = answered('handshake +relay');
    expect(shown.entries.map(entry => entry.keywords?.[0])).toEqual(['handshake +relay', 'handshake +relay']);
    expect(shown.notice).toBe('Tasks narrowed to +relay; agenda items are not filtered by project.');
  });

  it('asks nothing for +handle alone, and says what to add', () => {
    const { answered, pending, pause, timers } = harness(testHref, handles());
    const shown = answered('+relay');
    pause();
    expect(shown.entries).toEqual([]);
    expect(shown.notice).toBe('Add a word to search the tasks of +relay.');
    expect(timers).toEqual([]);
    expect(pending).toEqual([]);
  });

  it('searches an unknown handle as an ordinary word, with no project', () => {
    const { answered, pending, pause } = harness(testHref, handles());
    answered('handshake +nothing');
    pause();
    expect(pending[0]?.request).toEqual({ q: 'handshake +nothing', all: true, open: false, limit: WORK_SEARCH_LIMIT });
  });
});

describe('S11 the work search rows are named by Projects and Ferrets', () => {
  it("names a card's project from Projects' list and an ask's owner from Ferrets', each under its row", async () => {
    const projects = nameList(new Map([[RELAY_PROJECT, 'Relay']]));
    const owners = nameList(new Map([['f1', 'Hayden']]));
    const { source, pending, pause, land } = harness(
      testHref,
      hooksOf({ 'conversation.work-project-names': projects.value, 'conversation.ask-owners': owners.value }),
    );
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10'), ask('A3', { ferret: 'f1' }), ask('A4', { ferret: 'stranger' })));
    await land();
    const [named, owned, unowned] = source('relay');
    expect(named?.detail).toBe('Relay');
    expect(owned?.detail).toBe('Hayden');
    // An ask whose ferret is not listed shows no owner, never the id.
    expect(unowned?.detail).toBeUndefined();
    expect(unowned?.description).not.toContain('stranger');
  });

  it('lists again when a list lands after the rows, and shows the names then', async () => {
    const projects = nameList();
    const { source, pending, pause, land, changes } = harness(
      testHref,
      hooksOf({ 'conversation.work-project-names': projects.value }),
    );
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10')));
    await land();
    expect(source('relay')[0]?.detail).toBeUndefined();
    const before = changes();

    projects.arrive(new Map([[RELAY_PROJECT, 'Relay']]));

    expect(changes()).toBe(before + 1);
    expect(source('relay')[0]?.detail).toBe('Relay');
  });

  it('listens to a list once however often the bar lists, and stops when the list has spoken', async () => {
    const projects = nameList();
    const { source, pending, pause, land } = harness(
      testHref,
      hooksOf({ 'conversation.work-project-names': projects.value }),
    );
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10')));
    await land();
    source('relay');
    source('relay');
    expect(projects.asked.subscribed).toBe(1);
    expect(projects.listeners.size).toBe(1);

    projects.arrive(new Map());

    expect(projects.listeners.size).toBe(0);
  });

  it('asks only for the lists the hits need: no ferrets for cards, no projects for asks', async () => {
    const projects = nameList();
    const owners = nameList();
    const { source, pending, pause, land } = harness(
      testHref,
      hooksOf({ 'conversation.work-project-names': projects.value, 'conversation.ask-owners': owners.value }),
    );
    source('relay');
    pause();
    pending[0]?.resolve(answer(task('F10')));
    await land();
    source('relay');
    expect(projects.asked.names).toBeGreaterThan(0);
    expect(owners.asked.names).toBe(0);

    const asks = harness(
      testHref,
      hooksOf({ 'conversation.work-project-names': projects.value, 'conversation.ask-owners': owners.value }),
    );
    const projectReads = projects.asked.names;
    asks.source('relay');
    asks.pause();
    asks.pending[0]?.resolve(answer(ask('A3')));
    await asks.land();
    asks.source('relay');
    expect(owners.asked.names).toBeGreaterThan(0);
    expect(projects.asked.names).toBe(projectReads);
  });

  it('draws the rows as it did without a provider when the hook is missing, of the wrong shape or throws', async () => {
    const wrong = { subscribe: () => () => undefined, settled: () => false, names: 'not a function' };
    const brokenNames = {
      subscribe: () => () => undefined,
      settled: () => false,
      names: () => {
        throw new Error('broken');
      },
    };
    const notAMap = { subscribe: () => () => undefined, settled: () => false, names: () => ['x'] };
    const noSettled = { subscribe: () => () => undefined, names: () => new Map([['f1', 'Hayden']]) };
    const cases: readonly PluginCommandContext['appHook'][] = [
      undefined,
      () => undefined,
      hooksOf({ 'conversation.work-project-names': wrong, 'conversation.ask-owners': wrong }),
      () => {
        throw new Error('the shell broke');
      },
      hooksOf({ 'conversation.work-project-names': brokenNames, 'conversation.ask-owners': brokenNames }),
      hooksOf({ 'conversation.work-project-names': notAMap, 'conversation.ask-owners': notAMap }),
      // A list that cannot say whether its read is over is not the contract's shape.
      hooksOf({ 'conversation.work-project-names': noSettled, 'conversation.ask-owners': noSettled }),
    ];
    for (const appHook of cases) {
      const { source, pending, pause, land } = harness(testHref, appHook);
      source('relay');
      pause();
      pending[0]?.resolve(answer(task('F10'), task('F11', { project: 'unfiled' }), ask('A3')));
      await land();
      const [orphan, unfiled, owned] = source('relay');
      expect(orphan?.detail).toBeUndefined();
      expect(unfiled?.detail).toBe('Unfiled');
      expect(owned?.detail).toBeUndefined();
      expect(orphan?.label).toContain('Card F10');
    }
  });
});

describe('L253 the work search follows what is installed: Board for tasks, Agenda for asks', () => {
  const without =
    (...off: readonly string[]): PluginCommandContext['screenHref'] =>
    (daemon, plugin, screen, params) =>
      off.includes(plugin) ? undefined : testHref(daemon, plugin, screen, params);
  const labels = (filters: readonly { readonly id: string }[] | undefined) => filters?.map(filter => filter.id);

  it('offers the Tasks/Agenda chip only while both Board and Agenda are on', () => {
    expect(labels(harness().built.filters)).toEqual(['kind', 'state']);
  });

  it('with the Agenda off, offers no Tasks/Agenda chip and asks the daemon for tasks alone, whatever chip was left set', () => {
    const { built, pending, pause } = harness(without('agenda'));
    expect(labels(built.filters)).toEqual(['state']);
    built.list('relay', { kind: 'ask', state: 'everything' });
    pause();
    expect(pending.map(each => each.request.kind)).toEqual(['card']);
  });

  it('with the Board off, offers no Tasks/Agenda chip and asks the daemon for asks alone', () => {
    const { built, pending, pause } = harness(without('board'));
    expect(labels(built.filters)).toEqual(['state']);
    built.list('relay', RESTING);
    pause();
    expect(pending.map(each => each.request.kind)).toEqual(['ask']);
  });

  it('with both off, offers no chips and searches nothing', () => {
    const { built, pending, pause, timers } = harness(without('board', 'agenda'));
    expect(built.filters).toEqual([]);
    expect(built.list('relay', RESTING)).toEqual({ entries: [] });
    pause();
    expect(pending).toEqual([]);
    expect(timers).toEqual([]);
  });
});
