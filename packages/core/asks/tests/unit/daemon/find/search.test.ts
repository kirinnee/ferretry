/**
 * Work wiring E22, the agenda's full-text index on a real `asks.sqlite`: the index holds MASKED text only (the vault masks the whole
 * of every field before a job writes it), follows every write of an ask and its tabs, and a search reads what the CALLER may read,
 * finds by words in the title, body and tabs with its filters, judges NOTHING at read time, and answers `partial` instead of an error
 * when a read is late and `building` while the index cannot be trusted.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { deadlineIn } from '@ferretry/std';
import { AskUnavailableError } from '../../../../daemon/lib/store/ports.ts';
import { AskSearch } from '../../../../daemon/find/search.ts';
import { searchPlans } from '../../../../daemon/find/search.ts';
import { AskSearchQuerySchema } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { SECRET, seed, setState, write } from '../../../support/daemon/find-rig.ts';
import { vaultLikeRedaction } from '../../../support/daemon/vault-like-scope.ts';

const rig = await asksRig({ secrets: [SECRET] });
afterAll(async () => await rig.dispose());

/**
 * What a search rejected with. A test awaits the rejection itself: `expect(promise).rejects` waits for the promise by running the event
 * loop on its own, where a worker thread's answers are not delivered, so a search that reads the database would never finish there.
 */
const refused = async (promise: Promise<unknown>): Promise<unknown> =>
  await promise.then(
    () => undefined,
    (error: unknown) => error,
  );

const NOW = '2030-01-01T00:00:00.000Z';
const clock = {
  now: () => NOW,
  nowMs: () => Date.now(),
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
const make = (store = rig.store(), reach?: never, warn?: (message: string) => void): AskSearch =>
  new AskSearch({
    store,
    clock,
    redaction: vaultLikeRedaction(rig.secrets),
    ...(reach === undefined ? {} : { reach }),
    ...(warn === undefined ? {} : { warn }),
  });
/**
 * The index made current: every write so far masked and written under the values the vault holds now. A test that spent a tight
 * deadline can leave the worker restarting (the client's watchdog), so a job that found it down is run again.
 */
const indexed = async (): Promise<void> => {
  let warned: string[] = [];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    warned = [];
    const job = make(rig.store(), undefined, message => warned.push(message));
    job.kick();
    await job.settled();
    if (warned.length === 0) return;
  }
  // A job that failed must fail the test, never leave the index quietly behind.
  throw new Error(warned.join('; '));
};
/** A search over `store`, asked once the index is current (the job is never run by a search). */
const searcher = (store = rig.store(), reach?: never) => {
  const raw = make(store, reach);
  return {
    raw,
    search: async (...args: Parameters<AskSearch['search']>) => {
      await indexed();
      const out = await raw.search(...args);
      return out;
    },
  };
};
/** Runs `work` while the rig's vault knows exactly `secrets`. */
const withSecrets = async <T>(secrets: readonly string[], work: () => Promise<T>): Promise<T> => {
  const before = [...rig.secrets];
  rig.secrets.splice(0, rig.secrets.length, ...secrets);
  try {
    return await work();
  } finally {
    rig.secrets.splice(0, rig.secrets.length, ...before);
  }
};
const idsOf = async (q: string, more: Record<string, unknown> = {}): Promise<string[]> =>
  (await searcher().search({ q, ...more } as never)).hits.map(hit => hit.ask.id as string);
const idNumber = (ref: string): number => Number(ref.slice(1));
/** A value the vault knows that only the long-text cases write: the others search for `SECRET` and must not find these. */
const LONG_SECRET = 'ghp_Q7xZk2Lm9Rt4Vb8Nc1Hd6Jf3Wp5Ys0Ga7Ke';

describe('the agenda search', () => {
  test('finds an ask by its title, its why, its tabs and its id, and not by what it never said', async () => {
    const [one, two] = await seed(rig, 2, n => ({
      title: n === 1 ? 'Speed up file sync' : 'Other thing',
      why: n === 1 ? 'we want zebra caching' : 'plain',
      ...(n === 2 ? { tabs: [{ name: 'Notes', body: 'the quokka plan' }] } : {}),
    }));
    expect(await idsOf('sync')).toEqual([one as string]);
    expect(await idsOf('zebr')).toEqual([one as string]);
    expect(await idsOf('quokka')).toEqual([two as string]);
    expect(await idsOf(`^${two}`)).toEqual([two as string]);
    expect(await idsOf('wallaby')).toEqual([]);
  });

  test('finds a word anywhere in a valid agenda: far into a long tab, in any of its tabs, and far into a long context', async () => {
    // The reviewer's case: 'preflight' x200 is 2,000 characters, so 'marigoldtail' sits just past where the index once stopped.
    const [tail, many, deep] = await seed(rig, 3, n => ({
      title: `Agenda ${n}`,
      why: 'plain',
      ...(n === 1 ? { tabs: [{ name: 'Plan', body: `${'preflight '.repeat(200)}marigoldtail` }] } : {}),
      ...(n === 2
        ? {
            tabs: [
              ...[1, 2, 3, 4, 5].map(at => ({
                name: `Tab ${at}`,
                body: `${'filler '.repeat(5_000)}${at === 5 ? 'quillwort' : ''}`,
              })),
              { name: 'Last', body: 'sixthtabword' },
            ],
          }
        : {}),
      ...(n === 3 ? { context: `${'padding '.repeat(2_000)}needlecontext` } : {}),
    }));
    expect(await idsOf('preflight')).toEqual([tail as string]);
    expect(await idsOf('marigoldtail')).toEqual([tail as string]);
    expect(await idsOf('quillwort')).toEqual([many as string]);
    expect(await idsOf('sixthtabword')).toEqual([many as string]);
    expect(await idsOf('needlecontext')).toEqual([deep as string]);
  });

  test('finds a word far into a long tab and shows the stretch around it, cut from the index, whole and bounded', async () => {
    const [ref] = await seed(rig, 1, () => ({
      title: 'Whole tab',
      why: 'plain',
      tabs: [{ name: 'Big', body: `${'cooldown '.repeat(10_000)}zephyrtail ${'cooldown '.repeat(10_000)}` }],
    }));
    const answer = await searcher().search({ q: 'zephyrtail' });
    expect(answer.hits.map(hit => hit.ask.id as string)).toEqual([ref as string]);
    expect(answer).toMatchObject({ partial: false, more: false });
    // The page asks for its excerpts: a stretch of the masked index around the word, never the whole tab.
    const read = await searcher().search({ q: 'zephyrtail', excerpts: [ref as string], limit: 1 });
    const tabs = read.hits[0]?.tabs ?? '';
    expect(tabs).toContain('zephyrtail');
    expect(tabs.length).toBeLessThanOrEqual(300);
  });

  test('a tab with a 70,000-character inline image answers and never fails the search', async () => {
    const image = `data:image/png;base64,${'QUJD'.repeat(17_500)}`;
    const [ref] = await seed(rig, 1, () => ({
      title: 'Diagram',
      why: 'plain',
      tabs: [{ name: 'Plan', body: `sunflowerdiagram ![x](${image})` }],
    }));
    const found = await searcher().search({ q: 'sunflowerdiagram' });
    expect(found).toMatchObject({ partial: false });
    expect(found.hits.map(hit => hit.ask.id as string)).toEqual([ref as string]);
    const read = await searcher().search({ q: 'sunflowerdiagram', excerpts: [ref as string], limit: 1 });
    expect(read.partial).toBe(false);
    const tabs = read.hits[0]?.tabs ?? '';
    expect(tabs).toContain('sunflowerdiagram');
    expect(tabs.length).toBeLessThanOrEqual(300);
  });

  test('a secret never enters the index: a word only the secret held finds nothing, a word beside it still does (the 100,000-character tab probe)', async () => {
    // The reviewer's probe: a valid tab of 100,000 characters with a key in it, over the worker's page cap for one row in UTF-8.
    const [ref] = await seed(rig, 1, () => ({
      title: 'Probe r8',
      why: 'plain',
      tabs: [{ name: 'Plan', body: `the key is ${LONG_SECRET} ${'漢'.repeat(100_000)} marigoldbeside` }],
    }));
    await withSecrets([LONG_SECRET], async () => {
      const probe = async (q: string) => await searcher().search({ q });
      // A word only the secret held reads exactly like a word nobody wrote: hits, count, more and partial alike.
      expect(await probe(LONG_SECRET)).toEqual(await probe('zzzzabsent'));
      expect(await probe(LONG_SECRET.slice(0, 10))).toEqual(await probe('zzzzabsent'));
      expect((await probe(LONG_SECRET)).hits).toEqual([]);
      // The words around it are found, the whole of the tab was indexed (it did not fit one worker page and was read in slices).
      expect((await probe('marigoldbeside')).hits.map(hit => hit.ask.id as string)).toEqual([ref as string]);
      expect((await probe('key')).hits.map(hit => hit.ask.id as string)).toEqual([ref as string]);
      const shown = await searcher().search({ q: 'marigoldbeside', excerpts: [ref as string], limit: 1 });
      expect(JSON.stringify(shown)).not.toContain(LONG_SECRET.slice(0, 8));
    });
  });

  test('a valid wide tab (90,000 three-byte characters) is indexed whole and masked whole, its last line found', async () => {
    const [ref] = await seed(rig, 1, () => ({
      title: 'Wide plan',
      why: 'plain',
      tabs: [{ name: 'Plan', body: `${'界'.repeat(90_000)}\nvisiblejunipertail ${LONG_SECRET}` }],
    }));
    await withSecrets([LONG_SECRET], async () => {
      const found = await searcher().search({ q: 'visiblejunipertail', excerpts: [ref as string], limit: 1 });
      expect(found).toMatchObject({ partial: false });
      expect(found.hits.map(hit => hit.ask.id as string)).toEqual([ref as string]);
      const tabs = found.hits[0]?.tabs ?? '';
      expect(tabs).toContain('visiblejunipertail');
      expect(tabs).not.toContain(LONG_SECRET.slice(0, 8));
    });
  });

  test('masks the WHOLE text before it is indexed: a secret at the old cut point is never shown in part', async () => {
    const [ref] = await seed(rig, 1, () => ({
      title: 'Cut point',
      why: 'plain',
      // The value starts at character 980 of the tab: the point a head of 1,000 characters once cut it.
      tabs: [{ name: 'T', body: `${'padding '.repeat(122)}marigoldcut ${LONG_SECRET} ${'padding '.repeat(2_000)}` }],
    }));
    await withSecrets([LONG_SECRET], async () => {
      const read = await searcher().search({ q: 'marigoldcut', excerpts: [ref as string], limit: 1 });
      const tabs = read.hits[0]?.tabs ?? '';
      expect(tabs).toContain('marigoldcut');
      expect(tabs).not.toContain(LONG_SECRET.slice(0, 10));
      expect(tabs).not.toContain(LONG_SECRET.slice(-10));
    });
  });

  test('an unrelated secret takes nothing away from a hit that matched on public words', async () => {
    const [ref] = await seed(rig, 1, () => ({
      title: 'Probe',
      why: `the key is ${LONG_SECRET}`,
      tabs: [{ name: 'T', body: `${'padding '.repeat(160)}marigoldalpha ${'padding '.repeat(700)}marigoldbeta` }],
    }));
    await withSecrets([LONG_SECRET], async () => {
      const probe = async (q: string): Promise<string[]> =>
        (await searcher().search({ q })).hits.map(hit => hit.ask.id as string);
      expect(await probe('marigoldalpha')).toEqual([ref as string]);
      expect(await probe('marigoldbeta')).toEqual([ref as string]);
      expect(await probe('marigoldalpha marigoldbeta')).toEqual([ref as string]);
    });
  });

  test('a greek final sigma still finds its word whatever the vault masks elsewhere in the text (one matcher, the index)', async () => {
    const [ref] = await seed(rig, 1, () => ({
      title: 'Greek',
      why: 'plain',
      tabs: [{ name: 'T', body: `μέσος ${'filler '.repeat(650)}${LONG_SECRET}` }],
    }));
    await withSecrets([LONG_SECRET], async () => {
      expect((await searcher().search({ q: 'μέσοσ' })).hits.map(hit => hit.ask.id as string)).toEqual([ref as string]);
    });
  });

  test('an excerpts read is authorized like a search: a ferret reads only the asks of its own board, and the owner any', async () => {
    const reach = {
      mayTouch: async (caller: string, target: string) => caller === target,
      startedByWarden: async () => false,
    } as never;
    const [mine, theirs] = await seed(rig, 2, n => ({
      title: `Excerpt read ${n}`,
      why: 'plain',
      raisedBy: 'agent',
      from: n === 1 ? 'wholer' : 'other-wholer',
      tabs: [{ name: 'T', body: `${'padding '.repeat(900)}wholeprobe` }],
    }));
    const ask = { q: 'wholeprobe', excerpts: [mine as string, theirs as string], limit: 2 };
    const ferret = await searcher(rig.store(), reach).search({ ...ask, caller: 'wholer' });
    expect(ferret.hits.map(hit => hit.ask.id as string)).toEqual([mine as string]);
    expect(ferret.hits[0]?.tabs).toContain('wholeprobe');
    const owner = await searcher().search(ask);
    expect(owner.hits.map(hit => hit.ask.id as string).sort()).toEqual([mine, theirs].sort() as string[]);
    expect(AskSearchQuerySchema.safeParse({ q: 'xx', excerpts: ['nope'] }).success).toBe(false);
  });

  test('folds a plural the way the final ranking does: "alert staging" finds "Alerts staging"', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'Alerts staging', why: 'plain' }));
    expect(await idsOf('alert staging')).toEqual([ref as string]);
    expect(await idsOf('alerts staging')).toEqual([ref as string]);
  });

  test('the index is the one matcher: a word in Hangul, and a first word that is the start of a longer one, find what the index holds', async () => {
    const [korean] = await seed(rig, 1, () => ({ title: '배포', why: 'plain' }));
    expect(await idsOf('배포')).toEqual([korean as string]);
    // One longer title that starts `art relay` and 305 short ones whose first word only STARTS with `art`: all are matches, none is lost.
    await seed(rig, 1, () => ({ title: 'art relay one', why: 'plain' }));
    await seed(rig, 305, () => ({ title: 'artifact artifact artifact relay', why: 'plain' }));
    const answer = await searcher().search({ q: 'art relay', limit: 300 });
    expect(answer.hits).toHaveLength(300);
    expect(answer.more).toBe(true);
  });

  test('follows an update of an ask, a change of one of its tabs, and its deletion', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'pangolin', tabs: [{ name: 'T', body: 'ibex' }] }));
    const id = idNumber(ref as string);
    expect(await idsOf('pangolin')).toEqual([ref as string]);
    await write(rig, [{ sql: "UPDATE asks SET title = 'aardvark' WHERE id = ?", params: [id] }]);
    expect(await idsOf('pangolin')).toEqual([]);
    expect(await idsOf('aardvark')).toEqual([ref as string]);
    await write(rig, [{ sql: "UPDATE ask_tabs SET body = 'okapi' WHERE ask_id = ?", params: [id] }]);
    expect(await idsOf('ibex')).toEqual([]);
    expect(await idsOf('okapi')).toEqual([ref as string]);
    await write(rig, [{ sql: 'DELETE FROM ask_tabs WHERE ask_id = ?', params: [id] }]);
    expect(await idsOf('okapi')).toEqual([]);
    await write(rig, [
      { sql: "INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, 'N', 9, 'gnu')", params: [id] },
    ]);
    expect(await idsOf('gnu')).toEqual([ref as string]);
    await write(rig, [{ sql: 'DELETE FROM asks WHERE id = ?', params: [id] }]);
    expect(await idsOf('aardvark')).toEqual([]);
  });

  test('filters by state: open, closed or both', async () => {
    const [openRef, closedRef] = await seed(rig, 2, () => ({ title: 'lemur shared' }));
    await setState(rig, closedRef as string, 'answered');
    expect((await idsOf('lemur')).sort()).toEqual([openRef, closedRef].sort() as string[]);
    expect(await idsOf('lemur', { state: 'open' })).toEqual([openRef as string]);
    expect(await idsOf('lemur', { state: 'closed' })).toEqual([closedRef as string]);
  });

  test('keeps the window of closed asks, its other side, and the one instant both use', async () => {
    const [recent, old, open] = await seed(rig, 3, () => ({ title: 'dugong window' }));
    const at = (days: number): string => new Date(Date.parse(NOW) - days * 86_400_000).toISOString();
    const close = (ref: string, raised: string, closed: string) =>
      write(rig, [
        {
          sql: "UPDATE asks SET state = 'answered', raised_at = ?, closed_at = ? WHERE id = ?",
          params: [raised, closed, idNumber(ref)],
        },
      ]);
    // Raised long ago, answered two days ago: the window counts the answer, not the raising.
    await close(recent as string, at(90), at(2));
    await close(old as string, at(90), at(60));
    const since = at(30);
    expect((await idsOf('dugong', { closedSince: since })).sort()).toEqual([recent, open].sort() as string[]);
    expect(await idsOf('dugong', { closedSince: since, olderOnly: true })).toEqual([old as string]);
    const hit = (await searcher().search({ q: 'dugong', closedSince: since })).hits.find(
      found => found.ask.id === recent,
    );
    expect(hit?.updatedAt).toBe(at(2));
  });

  test('finds an ask by its id whatever its age, state or window, and by nothing else outside the window', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'quagga ancient' }));
    const longAgo = new Date(Date.parse(NOW) - 400 * 86_400_000).toISOString();
    await write(rig, [
      {
        sql: "UPDATE asks SET state = 'answered', raised_at = ?, closed_at = ? WHERE id = ?",
        params: [longAgo, longAgo, idNumber(ref as string)],
      },
    ]);
    const since = new Date(Date.parse(NOW) - 30 * 86_400_000).toISOString();
    expect(await idsOf('quagga', { closedSince: since })).toEqual([]);
    expect(await idsOf(String(ref), { closedSince: since, named: ref })).toEqual([ref as string]);
    expect(await idsOf(`^${String(ref)}`, { closedSince: since, named: ref })).toEqual([ref as string]);
    // The id names an item, not a state: a filter that excludes it still does.
    expect(await idsOf(String(ref), { closedSince: since, named: ref, state: 'open' })).toEqual([]);
  });

  test('filters by a qualified topic: the ask, standing on that ferret’s board', async () => {
    const [mine, theirs] = await seed(rig, 2, n => ({
      title: 'okapi board',
      kind: 'yesno',
      raisedBy: 'agent',
      from: n === 1 ? 'lead' : 'other',
    }));
    expect(await idsOf('okapi', { topic: `lead/${String(mine)}` })).toEqual([mine as string]);
    expect(await idsOf('okapi', { topic: `other/${String(mine)}` })).toEqual([]);
    expect(await idsOf('okapi', { topic: `other/${String(theirs)}` })).toEqual([theirs as string]);
    expect(await idsOf('okapi', { topic: 'lead/A999999' })).toEqual([]);
  });

  test('ranks a title match above a match in the body, in one order for every window size', async () => {
    const refs = await seed(rig, 3, n => ({
      title: n === 3 ? 'marmot first' : 'unrelated',
      why: n === 3 ? 'plain' : 'a marmot is mentioned',
    }));
    const page = await searcher().search({ q: 'marmot', limit: 2 });
    expect(page.hits[0]?.ask.id as string).toBe(refs[2] as string);
    expect(page.hits).toHaveLength(2);
    expect(page.more).toBe(true);
    // A bigger window only appends: the first hit is the same, and equal hits keep one order (the newest id first).
    expect((await idsOf('marmot', { limit: 1 }))[0]).toBe(refs[2] as string);
    expect(await idsOf('marmot', { limit: 3 })).toEqual([refs[2], refs[1], refs[0]] as string[]);
    expect(await idsOf('marmot', { limit: 3 })).toEqual(await idsOf('marmot', { limit: 3 }));
    expect((await searcher().search({ q: 'marmot', limit: 3 })).more).toBe(false);
  });

  test('judges every candidate on MASKED text: a secret is no way to find an ask, a word beside it still is', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'login', why: `the key is ${SECRET} for the gateway` }));
    expect(await idsOf(SECRET)).toEqual([]);
    expect(await idsOf('gateway')).toEqual([ref as string]);
    const hit = (await searcher().search({ q: 'gateway', excerpts: [ref as string], limit: 1 })).hits[0];
    expect(hit?.body).not.toContain(SECRET);
    expect(hit?.body).toContain('[masked]');
  });

  test('says "more" only when something survived the masking: a redacted word reads like an absent one', async () => {
    await seed(rig, 3, () => ({ title: 'rare', why: `${SECRET} marker` }));
    const redacted = await searcher().search({ q: SECRET, limit: 1 });
    const absent = await searcher().search({ q: 'zzzzabsent', limit: 1 });
    expect(redacted).toEqual(absent);
  });

  test('answers nothing, without reading, for a query with no words', async () => {
    expect(await searcher().search({ q: ' -- ' })).toEqual({ hits: [], more: false, partial: false });
  });

  test('refuses a query that is not usable', async () => {
    expect(await refused(searcher().search({ q: '' }))).toBeInstanceOf(Error);
    expect(await refused(searcher().search({ q: 'xx', topic: 'A0' } as never))).toBeInstanceOf(Error);
    expect(await refused(searcher().search({ q: 'xx', named: 'F1' } as never))).toBeInstanceOf(Error);
  });

  test('names the full-text index in every statement, and never scans the asks table', async () => {
    for (const query of [
      {},
      { state: 'open' },
      { closedSince: NOW },
      { closedSince: NOW, olderOnly: true },
      { named: 'A3' },
      { topic: 'lead/A3' },
      { caller: 'sub' },
      { caller: 'sub', named: 'A3', closedSince: NOW },
    ]) {
      const caller = 'caller' in query;
      const plans = searchPlans(
        AskSearchQuerySchema.parse({ q: 'xx', ...query }),
        ['x'],
        caller ? { boards: ['sub'], wardens: ['warden-one'] } : undefined,
      );
      for (const plan of [plans.page, ...(plans.named === undefined ? [] : [plans.named])]) {
        const rows = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${plan.sql}`, plan.params);
        const text = rows.ok ? rows.value.map(row => row.detail).join('\n') : '';
        expect(text).toContain('VIRTUAL TABLE INDEX');
        expect(text).not.toMatch(/SCAN asks\b/u);
      }
    }
  });
});

describe('who may read an ask: the index is asked for the caller’s audience', () => {
  const reach = {
    // The ferret itself, or its lead: the rule of `mayTouch` in the agenda context.
    mayTouch: async (caller: string, target: string) => caller === target || (caller === 'lead' && target === 'sub'),
    startedByWarden: async () => false,
  } as never;
  const WARDEN_SECRET = 'FIXTURE investigator says the stranger spent $987.654';
  let flag: string;
  let plain: string;
  let machine: string;

  test('is arranged: a Warden flag about `sub`, an ask of its own, and a machine ask', async () => {
    const warden = rig.service().view('warden');
    flag = await warden.raise(
      {
        kind: 'notice',
        title: 'Warden flag for sub',
        why: `${WARDEN_SECRET} narwhal`,
        howToResolve: 'FIXTURE remedy narwhal',
        context: 'FIXTURE context narwhal',
        about: { kind: 'ferret', ref: 'sub' },
        raisedBy: 'daemon',
      },
      { requestId: 'visibility-w1' },
    );
    [plain, machine] = (await seed(rig, 2, n => ({
      title: 'narwhal own',
      ...(n === 1 ? { raisedBy: 'agent', from: 'sub' } : {}),
    }))) as [string, string];
    expect(flag).toMatch(/^A/u);
  });

  const as = async (caller: string | undefined, q = 'narwhal') =>
    (await searcher(rig.store(), reach).search({ q, ...(caller === undefined ? {} : { caller }) })).hits;

  test('the owner and a device (no caller) read every ask whole, the machine ask and the Warden flag included', async () => {
    const hits = await as(undefined);
    expect(hits.map(hit => hit.ask.id as string).sort()).toEqual([flag, plain, machine].sort());
    const read = await searcher(rig.store(), reach).search({ q: 'narwhal', excerpts: [flag], limit: 1 });
    expect(read.hits.find(hit => hit.ask.id === flag)?.body).toContain('987.654');
  });

  test('the ferret itself reads its own ask, and the Warden flag about it by the words it is shown: the Warden’s own words find nothing', async () => {
    expect((await as('sub')).map(hit => hit.ask.id as string)).toEqual([plain]);
    // The notice is found by what a ferret reads of it: its fixed words and its id, and by nothing else.
    for (const word of ['warden', 'flag', 'work', 'owner decides'])
      expect((await as('sub', word)).map(hit => hit.ask.id as string)).toEqual([flag]);
    expect((await as('sub', flag)).map(hit => hit.ask.id as string)).toEqual([flag]);
    const flagged = await as('sub', 'flag');
    expect(flagged[0]?.ask.title).toBe('The Warden has a flag on your work.');
    expect(JSON.stringify(flagged)).not.toMatch(/987\.654|FIXTURE|Warden flag for sub|narwhal/u);
    expect(await as('sub', 'FIXTURE')).toEqual([]);
    expect(await as('sub', 'investigator')).toEqual([]);
    expect(await as('sub', 'unusual')).toEqual([]);
  });

  test('its lead reads the same; a stranger reads neither, and nothing says there was something to read', async () => {
    expect((await as('lead')).map(hit => hit.ask.id as string)).toEqual([plain]);
    expect((await as('lead', 'flag')).map(hit => hit.ask.id as string)).toEqual([flag]);
    const stranger = await searcher(rig.store(), reach).search({ q: 'narwhal', caller: 'other' });
    const absent = await searcher(rig.store(), reach).search({ q: 'zzzzabsent', caller: 'other' });
    expect(stranger).toEqual(absent);
    expect(await as('other', 'flag')).toEqual([]);
  });

  test('a Warden lookup that cannot answer counts the raiser as the Warden’s: its own words find nothing', async () => {
    const broken = {
      mayTouch: async (caller: string, target: string) => caller === target,
      startedByWarden: async () => {
        throw new Error('down');
      },
    } as never;
    const answer = await searcher(rig.store(), broken).search({ q: 'narwhal', caller: 'sub' });
    expect(answer.hits).toEqual([]);
  });

  test('a ferret with no reach to judge by reads nothing', async () => {
    const blind = await searcher().search({ q: 'narwhal', caller: 'sub' });
    expect(blind.hits).toEqual([]);
  });

  test('a reach that cannot answer is no lineage', async () => {
    const broken = {
      mayTouch: async () => {
        throw new Error('down');
      },
      startedByWarden: async () => false,
    } as never;
    const answer = await searcher(rig.store(), broken).search({ q: 'narwhal', caller: 'sub' });
    expect(answer.hits).toEqual([]);
  });

  test('an ask a ferret the Warden started raised is a notice to its lead: found by the notice words, never by its own', async () => {
    const lineage = {
      mayTouch: async (caller: string, target: string) =>
        caller === target || (caller === 'lead' && (target === 'inv' || target === 'peer')),
      startedByWarden: async (ferret: string) => ferret === 'inv',
    } as never;
    const [invAsk, peerAsk] = await seed(rig, 2, n => ({
      title: n === 1 ? 'osprey from the investigator' : 'osprey from a peer',
      raisedBy: 'agent',
      from: n === 1 ? 'inv' : 'peer',
    }));
    const lead = (q: string) =>
      searcher(rig.store(), lineage)
        .search({ q, caller: 'lead' })
        .then(answer => answer.hits.map(hit => hit.ask.id as string));
    expect(await lead('osprey')).toEqual([peerAsk as string]);
    expect(await lead('investigator')).toEqual([]);
    expect(await lead('flag')).toEqual([invAsk as string]);
    const shown = (await searcher(rig.store(), lineage).search({ q: 'flag', caller: 'lead' })).hits[0];
    expect(shown?.ask.title).toBe('The Warden has a flag on your work.');
    expect(shown?.body).not.toContain('osprey');
  });
});

describe('a ferret finds its own ask however many asks it may not read rank above it', () => {
  // The ferret itself reads its own board; nobody else's.
  const reach = {
    mayTouch: async (caller: string, target: string) => caller === target,
    startedByWarden: async () => false,
  } as never;
  const as = (caller: string | undefined, more: Record<string, unknown> = {}) =>
    searcher(rig.store(), reach).search({
      q: 'zibeline',
      ...(caller === undefined ? {} : { caller }),
      ...more,
    });
  const ids = (answer: { hits: readonly { ask: { id: unknown } }[] }): string[] =>
    answer.hits.map(hit => hit.ask.id as string);
  const own: string[] = [];

  test('is arranged: 305 machine asks and 505 asks of other ferrets (20 open each at most) that rank first, three asks of `sub` that rank last', async () => {
    await seed(rig, 305, () => ({ title: 'zibeline zibeline zibeline' }));
    await seed(rig, 505, n => ({
      title: 'zibeline zibeline zibeline',
      raisedBy: 'agent',
      from: `crowd${Math.floor(n / 10)}`,
    }));
    own.push(
      ...(await seed(rig, 3, n => ({
        title: `other words ${n}`,
        why: 'the zibeline of mine and many more words here to pad it',
        raisedBy: 'agent',
        from: 'sub',
      }))),
    );
    expect(own).toHaveLength(3);
  }, 30_000);

  test('finds its own asks past every ask it may not read, at the limit the service sends', async () => {
    const answer = await as('sub', { limit: 300 });
    expect(ids(answer).sort()).toEqual([...own].sort());
    expect(answer).toMatchObject({ more: false, partial: false });
    // The owner reads the whole agenda: the window is full and says there is more.
    const owner = await as(undefined, { limit: 300 });
    expect(owner.hits).toHaveLength(300);
    expect(owner.more).toBe(true);
  });

  test('a small page holds the asks the ferret reads, and says more only when there is more', async () => {
    const two = await as('sub', { limit: 2 });
    expect(two.hits).toHaveLength(2);
    expect(two).toMatchObject({ more: true, partial: false });
    expect(ids(await as('sub', { limit: 3 }))).toHaveLength(3);
    expect((await as('sub', { limit: 3 })).more).toBe(false);
    // A stranger reads none of them and is told exactly what an absent word is told.
    expect(await as('stranger', { limit: 2 })).toEqual(await searcher().search({ q: 'zzzzabsent' }));
  });

  test('an ask the query names is read first and once, whichever way the index ranks it', async () => {
    const last = own[2] as string;
    const answer = await as('sub', { limit: 5, named: last });
    expect(ids(answer)[0]).toBe(last);
    expect(answer.hits[0]?.named).toBe(true);
    expect(ids(answer).sort()).toEqual([...own].sort());
  });

  /** A store that records every statement it is asked and the columns each answer carries. */
  const watched = (): {
    readonly store: never;
    readonly asked: { sql: string; params: readonly unknown[]; keys: string[] }[];
  } => {
    const store = rig.store();
    const asked: { sql: string; params: readonly unknown[]; keys: string[] }[] = [];
    const proxy = new Proxy(store, {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async (plan: { sql: string; params: readonly unknown[] }) => {
              const rows = (await target.rows(plan as never)) as Record<string, unknown>[];
              asked.push({
                sql: plan.sql,
                params: plan.params,
                keys: [...new Set(rows.flatMap(row => Object.keys(row)))],
              });
              return rows;
            }
          : Reflect.get(target, key, receiver),
    }) as never;
    return { store: proxy, asked };
  };

  test('the window answers ids and ranks only, and a candidate is read for the window’s asks and no others, without any text', async () => {
    const { store, asked } = watched();
    const answer = await searcher(store, reach).search({ q: 'zibeline', caller: 'sub', limit: 300 });
    expect(ids(answer).sort()).toEqual([...own].sort());
    const windows = asked.filter(statement => statement.sql.includes('asks_fts MATCH'));
    expect(windows.length).toBeGreaterThan(0);
    for (const window of windows)
      expect(window.keys.filter(key => !['id', 'rank', 'notice'].includes(key))).toEqual([]);
    // The candidates were read for the asks of `sub` and for no other ask: 810 matched, three are `sub`'s. No statement reads a
    // field's text from the table: what a hit shows comes from the masked index.
    const reads = asked.filter(statement => statement.sql.includes('FROM asks WHERE id IN'));
    expect(
      reads
        .flatMap(statement => statement.params)
        .map(Number)
        .sort((x, y) => x - y),
    ).toEqual(own.map(idNumber).sort((x, y) => x - y));
    for (const read of reads) expect(read.sql).not.toMatch(/\bftabs\b|\bflong\b|\bfbody\b/u);
  });

  test('asks the reach once per board of one search, never once per ask', async () => {
    const touched: string[] = [];
    const counting = {
      mayTouch: async (caller: string, target: string) => {
        touched.push(target);
        return caller === target;
      },
      startedByWarden: async () => false,
    } as never;
    const answer = await searcher(rig.store(), counting).search({
      q: 'zibeline',
      caller: 'sub',
      limit: 300,
    });
    expect(answer.hits).toHaveLength(3);
    expect(new Set(touched).size).toBe(touched.length);
    expect(touched).toContain('sub');
    expect(touched.length).toBeGreaterThanOrEqual(52);
    expect(touched.length).toBeLessThan(80);
    // The owner is judged by no reach at all.
    touched.length = 0;
    await searcher(rig.store(), counting).search({ q: 'zibeline', limit: 300 });
    expect(touched).toEqual([]);
  });

  test('a topic on another ferret’s board reads no text, and the topic’s own board finds it', async () => {
    const number = idNumber(own[0] as string);
    const { store, asked } = watched();
    const elsewhere = await searcher(store, reach).search({
      q: 'zibeline',
      caller: 'sub',
      topic: `crowd0/A${number}`,
      limit: 300,
    });
    expect(elsewhere.hits).toEqual([]);
    expect(asked.filter(statement => statement.sql.includes('ftabs'))).toEqual([]);
    const own0 = await as('sub', { topic: `sub/A${number}`, limit: 300 });
    expect(ids(own0)).toEqual([own[0] as string]);
  });

  test('lineage lookups complete in order inside the call bounded by the service', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow = {
      mayTouch: async (caller: string, target: string) => {
        if (target.startsWith('crowd')) {
          entered.resolve();
          await release.promise;
        }
        return caller === target;
      },
      startedByWarden: async () => false,
    } as never;
    const response = searcher(rig.store(), slow).search({ q: 'zibeline', caller: 'sub', limit: 300 });
    await entered.promise;
    release.resolve();
    const answer = await response;
    expect(ids(answer).sort()).toEqual([...own].sort());
    expect(answer.partial).toBe(false);
  });

  const failing = (match: string, error: Error): never =>
    new Proxy(rig.store(), {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async (plan: { sql: string }) => {
              if (plan.sql.includes(match)) throw error;
              return await target.rows(plan as never);
            }
          : Reflect.get(target, key, receiver),
    }) as never;

  test('a board listing that finds the worker late is partial, one that fails fails the search', async () => {
    const late = await searcher(
      failing('UNION SELECT about_ref', new AskUnavailableError({ kind: 'timeout' })),
      reach,
    ).search({
      q: 'zibeline',
      caller: 'sub',
    });
    expect(late).toEqual({ hits: [], more: true, partial: true });
    const failed = await searcher(failing('UNION SELECT about_ref', new Error('disk')), reach)
      .search({ q: 'zibeline', caller: 'sub' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failed).toEqual(new Error('disk'));
  });

  test('a raiser listing that finds the worker late makes every ferret’s ask a notice, never plain: the notice words find, the ask’s own do not', async () => {
    const store = failing("raised_by = 'agent' AND raiser", new AskUnavailableError({ kind: 'busy' }));
    const own1 = await searcher(store, reach).search({ q: 'zibeline', caller: 'sub', limit: 300 });
    expect(own1).toMatchObject({ hits: [], partial: true, more: true });
    const notices = await searcher(store, reach).search({ q: 'flag', caller: 'sub', limit: 300 });
    expect(ids(notices)).toEqual(expect.arrayContaining([...own]));
    expect(notices.hits.every(hit => hit.ask.title === 'The Warden has a flag on your work.')).toBe(true);
  });

  test('the Warden lookup completes before the store returns the caller’s hits', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow = {
      mayTouch: async (caller: string, target: string) => caller === target,
      startedByWarden: async () => {
        entered.resolve();
        await release.promise;
        return true;
      },
    } as never;
    const response = searcher(rig.store(), slow).search({ q: 'zibeline', caller: 'sub', limit: 300 });
    await entered.promise;
    release.resolve();
    expect(await response).toMatchObject({ hits: [], partial: false });
  });
});

describe('a ferret with schema-long ids at the 2,000-ask bound', () => {
  // 200 ferrets of 36 characters (a UUID), ten asks each, each ask about its own ferret: the shape that made a window of board columns too large.
  const boards = Array.from(
    { length: 200 },
    (_, n) => `0000000${String(n).padStart(3, '0')}-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`,
  );
  const reach = {
    mayTouch: async (caller: string, target: string) => caller === target,
    startedByWarden: async () => false,
  } as never;

  test('is arranged: 2,000 asks', async () => {
    const statements = boards.flatMap((board, b) =>
      Array.from({ length: 10 }, (_, n) => ({
        sql: `INSERT INTO asks (kind, title, why, about_kind, about_ref, from_ferret, raised_by, raiser, raised_at, summary, wording)
              VALUES ('yesno', ?, 'plain', 'ferret', ?, ?, 'agent', ?, '2029-12-31T00:00:00.000Z', 's', 'w')`,
        params: [`numbat ${b} ${n}`, board, board, board],
      })),
    );
    for (let at = 0; at < statements.length; at += 250) await write(rig, statements.slice(at, at + 250));
    // The asks were written under ids of their own: the counter the service allocates from moves past them.
    await write(rig, [{ sql: "UPDATE counters SET value = (SELECT max(id) FROM asks) WHERE name = 'ask-id'" }]);
  });

  test('finds its ten asks, not partial, and a window of all of them stays far under the worker page cap', async () => {
    const answer = await searcher(rig.store(), reach).search({
      q: 'numb',
      caller: boards[4] as string,
      limit: 300,
    });
    expect(answer.hits).toHaveLength(10);
    expect(answer).toMatchObject({ partial: false, more: false });
    const owner = await searcher().search({ q: 'numb', limit: 300 });
    expect(owner.hits).toHaveLength(300);
    const plans = searchPlans(AskSearchQuerySchema.parse({ q: 'numb', limit: 300 }), ['numb']);
    const rows = await rig.store().rows<Record<string, unknown>>({ ...plans.page, deadlineMs: 5_000 });
    expect(rows).toHaveLength(301);
    // 301 rows of {id, rank, notice}: well under the 262,144-byte page cap, with the arithmetic in `search.ts`.
    expect(JSON.stringify(rows).length).toBeLessThan(40_000);
  });
});

describe('a search that runs out of time', () => {
  const delegating = (over: Partial<ReturnType<typeof rig.store>>): never =>
    new Proxy(rig.store(), {
      get: (target, key, receiver) =>
        key in over ? (over as Record<PropertyKey, unknown>)[key] : Reflect.get(target, key, receiver),
    }) as never;
  const late = (kind: 'timeout' | 'busy'): never =>
    delegating({
      rows: async () => {
        throw new AskUnavailableError({ kind });
      },
    });

  test('answers partial and nothing else when the first read is late or the worker busy, and fails closed on the rest', async () => {
    expect(await searcher(late('timeout')).search({ q: 'xx' })).toEqual({
      hits: [],
      more: true,
      partial: true,
    });
    expect(await searcher(late('busy')).search({ q: 'xx' })).toEqual({ hits: [], more: true, partial: true });
    const failing = delegating({
      rows: async () => {
        throw new AskUnavailableError({ kind: 'failed', message: 'disk' });
      },
    });
    expect(await refused(searcher(failing).search({ q: 'xx' }))).toBeInstanceOf(AskUnavailableError);
  });

  test('keeps what an earlier read gave when a later read is late, and says partial', async () => {
    const refs = await seed(rig, 120, n => ({ title: `gharial batch ${n}` }));
    const store = rig.store();
    let reads = 0;
    const flaky = delegating({
      rows: async plan => {
        reads += 1;
        // The state and the window answer; of the candidate chunks, only the first one does.
        if (reads > 3) throw new AskUnavailableError({ kind: 'timeout' });
        return await store.rows(plan);
      },
    });
    const answer = await searcher(flaky).search({ q: 'gharial', limit: 120 });
    expect(answer.partial).toBe(true);
    expect(answer.hits.length).toBeGreaterThan(0);
    expect(answer.hits.length).toBeLessThan(refs.length);
  });

  test('halves a candidate read that comes back too large for the worker, and loses nothing', async () => {
    const refs = await seed(rig, 6, n => ({ title: `tarsier halves ${n}` }));
    const store = rig.store();
    const small = delegating({
      rows: async plan => {
        if (plan.params.length > 4 && plan.sql.includes('FROM asks WHERE id IN'))
          throw new AskUnavailableError({ kind: 'too-large', bytes: 9, cap: 1 });
        return await store.rows(plan);
      },
    });
    const answer = await searcher(small).search({ q: 'tarsier' });
    expect(answer.hits.map(hit => hit.ask.id as string).sort()).toEqual([...refs].sort());
    expect(answer.partial).toBe(false);
  });

  test('a candidate read that fails for any other reason fails the search: nothing is guessed', async () => {
    await seed(rig, 1, () => ({ title: 'dugong failing' }));
    const store = rig.store();
    const failing = delegating({
      rows: async plan => {
        if (plan.sql.includes('FROM asks WHERE id IN')) throw new Error('disk');
        return await store.rows(plan);
      },
    });
    const answer = await searcher(failing)
      .search({ q: 'dugong' })
      .catch((error: unknown) => error);
    expect(answer).toBeInstanceOf(Error);
    expect((answer as Error).message).toBe('disk');
  });

  test('a window read that fails for any other reason fails the search: nothing is guessed', async () => {
    await seed(rig, 1, () => ({ title: 'binturong window' }));
    const store = rig.store();
    const failing = delegating({
      rows: async plan => {
        if (plan.sql.includes('asks_fts MATCH')) throw new Error('disk');
        return await store.rows(plan);
      },
    });
    expect(await refused(searcher(failing).search({ q: 'binturong' }))).toEqual(new Error('disk'));
  });

  test('a single candidate too large to read is skipped, not an error', async () => {
    await seed(rig, 1, () => ({ title: 'pika single' }));
    const store = rig.store();
    const tooBig = delegating({
      rows: async plan => {
        if (plan.sql.includes('FROM asks WHERE id IN'))
          throw new AskUnavailableError({ kind: 'too-large', bytes: 9, cap: 1 });
        return await store.rows(plan);
      },
    });
    expect(await searcher(tooBig).search({ q: 'pika' })).toEqual({ hits: [], more: true, partial: true });
  });

  test('reads nothing once the shared deadline is spent', async () => {
    await seed(rig, 1, () => ({ title: 'ocelot spent' }));
    const spent = { remainingMs: () => 0 };
    expect(await searcher().search({ q: 'ocelot' }, { deadline: spent })).toEqual({
      hits: [],
      more: true,
      partial: true,
    });
    // The index answers, then the budget is gone before the candidates are read.
    let left = 1;
    const dying = { remainingMs: () => left-- };
    const answer = await searcher().search({ q: 'ocelot' }, { deadline: dying });
    expect(answer.partial).toBe(true);
    expect(answer.hits).toEqual([]);
    // However many readings the version, the window and the masks take first, the budget can end before the candidates are
    // read: every spot it can end at answers partial, and none reads on.
    let partials = 0;
    for (let ok = 0; ok < 12; ok += 1) {
      let calls = 0;
      const ending = { remainingMs: () => (calls++ < ok ? 1_000 : 0) };
      const result = await searcher().search({ q: 'ocelot' }, { deadline: ending });
      // Either the budget outlived every read (the one hit, whole) or it answered partial with nothing guessed.
      if (result.partial === true) {
        partials += 1;
        expect(result.hits).toEqual([]);
      } else expect(result.hits).toHaveLength(1);
    }
    expect(partials).toBeGreaterThanOrEqual(3);
  });

  test('a read with less than the least a read may be given is not started: partial, nothing guessed', async () => {
    await seed(rig, 1, () => ({ title: 'civet floor' }));
    // The deadline has plenty for the first `ok` readings and 5 ms after: the window, then the candidates, are late.
    for (const ok of [1, 2]) {
      let calls = 0;
      const floor = { remainingMs: () => (calls++ < ok ? 1_000 : 5) };
      const answer = await searcher().search({ q: 'civet' }, { deadline: floor });
      expect(answer).toMatchObject({ hits: [], more: true, partial: true });
    }
  });

  test('hands the remaining time to every read, not a fresh budget to each', async () => {
    await seed(rig, 1, () => ({ title: 'dhole shared' }));
    const store = rig.store();
    const seen: (number | undefined)[] = [];
    const spy = delegating({
      rows: async plan => {
        seen.push(plan.deadlineMs);
        return await store.rows(plan);
      },
    });
    await searcher(spy).search({ q: 'dhole' }, { deadline: deadlineIn(1_000) });
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const ms of seen) expect(ms).toBeLessThanOrEqual(1_000);
    expect(seen.every(ms => ms !== undefined && ms > 0)).toBe(true);
  });

  test('a version that changes between the first read and the last is building', async () => {
    await seed(rig, 1, () => ({ title: 'ibis gate' }));
    await indexed();
    const base = vaultLikeRedaction(rig.secrets);
    let reads = 0;
    const moving = {
      ...base,
      saved: { ...base.saved, version: async () => (reads++ === 0 ? await base.saved.version() : 'another-version') },
    };
    const moved = new AskSearch({ store: rig.store(), clock, redaction: moving as never });
    expect(await moved.search({ q: 'ibis' })).toEqual({ hits: [], more: false, partial: true, building: true });
    // The job it started made the index under the version it saw: the vault's own version brings the index back for the tests that follow.
    await moved.settled();
    await indexed();
  });

  test('fails closed when the vault cannot open, and passes on an error of its own', async () => {
    await seed(rig, 1, () => ({ title: 'tapir' }));
    await indexed();
    const closed = new AskSearch({
      store: rig.store(),
      clock,
      redaction: {
        ...vaultLikeRedaction(rig.secrets),
        read: async () => {
          throw new Error('locked');
        },
      },
    });
    expect(await closed.search({ q: 'tapir' }).catch((error: unknown) => error)).toBeInstanceOf(AskUnavailableError);
    const unnamed = new AskSearch({
      store: rig.store(),
      clock,
      redaction: {
        ...vaultLikeRedaction(rig.secrets),
        saved: {
          ...vaultLikeRedaction(rig.secrets).saved,
          version: async () => {
            throw new Error('vault.json is damaged');
          },
        },
      },
    });
    expect(await unnamed.search({ q: 'tapir' })).toEqual({ hits: [], more: false, partial: true, building: true });
    await unnamed.settled();
    const base = vaultLikeRedaction(rig.secrets);
    let versions = 0;
    const lost = new AskSearch({
      store: rig.store(),
      clock,
      redaction: {
        ...base,
        saved: {
          ...base.saved,
          version: async () => {
            if (++versions === 2) throw new Error('declared source unavailable');
            return await base.saved.version();
          },
        },
      },
    });
    expect(await lost.search({ q: 'tapir' })).toEqual({ hits: [], more: false, partial: true, building: true });
    await lost.settled();
    const silent = new AskSearch({
      store: rig.store(),
      clock,
      redaction: { ...vaultLikeRedaction(rig.secrets), read: (async () => undefined) as never },
    });
    expect(await silent.search({ q: 'tapir' }).catch((error: unknown) => error)).toBeInstanceOf(AskUnavailableError);
    const broken = new AskSearch({
      store: rig.store(),
      clock,
      redaction: {
        ...vaultLikeRedaction(rig.secrets),
        read: async fn =>
          await fn({
            text: () => {
              throw new RangeError('too large');
            },
          } as never),
      },
    });
    expect(await broken.search({ q: 'tapir' }).catch((error: unknown) => error)).toBeInstanceOf(RangeError);
  });
});

describe('the agenda search as the service offers it', () => {
  test('is part of every caller’s view, and finds what that view raised', async () => {
    const view = rig.service().view('plugin-a');
    const ref = await view.raise(
      { kind: 'yesno', title: 'Hyrax rollout', why: 'plain', raisedBy: 'daemon' },
      { requestId: 'view-search-1' },
    );
    // The service's own index job runs after the raise (never waited for): the first answers do not have the ask yet.
    let answer = await view.search?.({ q: 'hyrax' });
    for (let tries = 0; answer?.hits.length === 0 && tries < 100; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, 20));
      answer = await view.search?.({ q: 'hyrax' });
    }
    expect(answer?.hits.map(hit => hit.ask.id as string)).toEqual([ref]);
  });
});

describe('what a caller reads is resolved once per query', () => {
  /** A store whose board listing is `boards` (served in keyset pages as the statement asks), counting its pages; every other read is the real one's. */
  const listing = (boards: readonly string[]) => {
    const pages: string[] = [];
    const store = new Proxy(rig.store(), {
      get: (target, key, receiver) =>
        key === 'rows'
          ? async (call: { sql: string; params: readonly unknown[] }) => {
              if (!call.sql.startsWith('SELECT value FROM (SELECT from_ferret AS value'))
                return await target.rows(call as never);
              pages.push(String(call.params[0]));
              return boards
                .filter(board => board > String(call.params[0]))
                .slice(0, 201)
                .map(value => ({ value }));
            }
          : Reflect.get(target, key, receiver),
    });
    return { store: store as never, pages };
  };
  const names = (count: number): string[] =>
    Array.from({ length: count }, (_, n) => `board-${String(n).padStart(4, '0')}`);

  test('a listing of exactly one page is one worker trip, and every board of a longer one is asked about once', async () => {
    for (const [count, trips] of [
      [199, 1],
      [200, 1],
      [201, 2],
      [450, 3],
    ] as const) {
      const touched: string[] = [];
      const { store, pages } = listing(names(count));
      const reach = {
        mayTouch: async (_caller: string, target: string) => {
          touched.push(target);
          return false;
        },
        startedByWarden: async () => false,
      } as never;
      expect(await make(store, reach).search({ q: 'zibeline', caller: 'sub', limit: 5 })).toEqual({
        hits: [],
        more: false,
        partial: false,
      });
      expect(pages).toHaveLength(trips);
      expect([...touched].sort()).toEqual(names(count));
    }
  });

  test('a search, its excerpts and its older window share one lookup of the caller’s boards; the next query looks again', async () => {
    let touched = 0;
    const reach = {
      mayTouch: async (caller: string, target: string) => {
        touched += 1;
        return caller === target;
      },
      startedByWarden: async () => false,
    } as never;
    const search = make(rig.store(), reach);
    const deadline = deadlineIn(5_000);
    const first = await search.search({ q: 'zibeline', caller: 'sub', limit: 5 }, { deadline });
    expect(first.hits.length).toBeGreaterThan(0);
    const boards = touched;
    expect(boards).toBeGreaterThan(0);
    const asked = first.hits.map(hit => hit.ask.id as string);
    await search.search({ q: 'zibeline', caller: 'sub', excerpts: asked, limit: asked.length }, { deadline });
    await search.search({ q: 'zibeline', caller: 'sub', olderOnly: true, limit: 5 }, { deadline });
    expect(touched).toBe(boards);
    // Another caller, or another topic, is another question; so is the next query (its own deadline).
    await search.search({ q: 'zibeline', caller: 'other', limit: 5 }, { deadline });
    expect(touched).toBe(boards * 2);
    await search.search({ q: 'zibeline', caller: 'sub', limit: 5 });
    expect(touched).toBe(boards * 3);
  });
});
