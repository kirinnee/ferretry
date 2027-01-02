import { describe, expect, test } from 'bun:test';
import type { BrowserPlace, BrowsersPlaces } from '@ferretry/plugin-browsers/contract';
import type { RemoteEnd, RemoteOpen, RemotePageSpec } from '@ferretry/plugin-remotes/contract';
import { noPagesTold, type PageRequest } from '../../contract/index.ts';
import { WorkerPages } from '../../daemon/lib/pages.ts';
import { HELPER, LAB, OFFICE, OTHER, SECRET, settle, WILLOW, world } from '../support/world.ts';

/** Web pages over paper: Browsers and the worker's lane are this file's, the yes and the list of commands those of {@link world}. */
async function pagesWorld(allows: readonly ('run' | 'terminal' | 'page')[] | null = ['run', 'terminal', 'page']) {
  const base = world();
  base.linked[0] = { ...(base.linked[0] as (typeof base.linked)[number]), can: ['run', 'terminal', 'page'] };
  if (allows !== null) await base.allow(WILLOW, 'office-box', 240, { allows: [...allows] });
  const state = { off: false, refuse: undefined as string | undefined, starts: true, endFails: false };
  const asked: { ferret: string; place: BrowserPlace; name: string; url: string }[] = [];
  const sent: RemotePageSpec[] = [];
  const over: string[] = [];
  let end = (_end: RemoteEnd): void => undefined;
  const ends: ((end: RemoteEnd) => void)[] = [];
  const running = new Set<string>();
  const places: BrowsersPlaces = {
    open: async (ferret, place, ask) => {
      asked.push({ ferret, place, ...ask });
      if (state.starts && !running.has(place.key)) {
        const started = await place.start({ view: { width: 900, height: 700 }, prefix: 'p-' });
        if (!started.ok) return started;
        running.add(place.key);
      }
      return state.refuse === undefined ? { ok: true } : { ok: false, sentence: state.refuse };
    },
    end: async (key, sentence) => {
      over.push(`${key}: ${sentence}`);
      if (state.endFails) throw new Error('no browser');
    },
  };
  let ids = 0;
  const pages = new WorkerPages(
    {
      pages: {
        open: async (_worker, spec, allowed): Promise<RemoteOpen> => {
          base.state.beforeSend();
          if (!allowed()) return { ok: false, sentence: 'Nothing allows pages there any more.' };
          sent.push(spec);
          const ended = new Promise<RemoteEnd>(done => {
            end = done;
            ends.push(done);
          });
          return { ok: true, process: { ended } as never };
        },
      },
      places: () => (state.off ? undefined : places),
      ferretName: async ferret => base.names[ferret] ?? ferret,
      nowMs: () => base.clock.wall,
      once: () => {
        ids += 1;
        return `page00000000${String(ids).padStart(4, '0')}`;
      },
      warn: line => void base.warned.push(line),
    },
    base.access,
    base.log,
  );
  const open = async (more: Partial<PageRequest> = {}, ferret = WILLOW) =>
    await pages.open(ferret, { worker: 'office-box', url: 'https://wiki.office.example/a?k=1', name: 'wiki', ...more });
  const rows = async () => (await base.access.commandsOn(OFFICE)).rows;
  return {
    ...base,
    pages,
    pageState: state,
    asked,
    pagesSent: sent,
    over,
    open,
    rows,
    endsThere: (how: RemoteEnd) => end(how),
    ends,
    running,
  };
}

describe('a web page is opened only under a yes that names pages', () => {
  test('without a yes, with one for less, for another ferret, and on a worker where none opens', async () => {
    const none = await pagesWorld(null);
    expect(await none.open()).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('fy remote ask') });
    const less = await pagesWorld(['run', 'terminal']);
    expect(await less.open()).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('covers no web pages'),
    });
    const full = await pagesWorld();
    expect(await full.open({}, OTHER)).toMatchObject({ kind: 'refused' });
    expect(await full.open({ worker: 'lab' })).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('takes no web pages yet'),
    });
    none.linked[0] = { ...(none.linked[0] as (typeof none.linked)[number]), can: ['run', 'nopageroot'] };
    expect(await none.open()).toMatchObject({
      kind: 'refused',
      sentence: expect.stringContaining('Run fyw there as an ordinary user'),
    });
    for (const each of [none, less, full]) expect([each.asked, each.pagesSent]).toEqual([[], []]);
  });

  test('Browsers off, an address that is none of the web, and what can not be written down', async () => {
    const it = await pagesWorld();
    it.pageState.off = true;
    expect(await it.open()).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('off') });
    it.pageState.off = false;
    for (const url of [
      'file:///etc/passwd',
      'chrome://version',
      'wiki',
      'javascript:1',
      'data:text/html,x',
      'view-source:http://x',
    ])
      expect([url, await it.open({ url })]).toEqual([
        url,
        { kind: 'refused', sentence: expect.stringContaining('Only a web address') },
      ]);
    expect(it.asked).toEqual([]);
    it.state.logFails = true;
    expect(await it.open()).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('written down') });
    expect(it.asked).toEqual([]);
  });

  test('a helper’s page stands in the browser of the yes, under the ferret the yes was given to', async () => {
    const it = await pagesWorld();
    expect(await it.open()).toEqual({ kind: 'opened', name: 'wiki', worker: 'office-box' });
    await it.open({ name: 'more' }, HELPER);
    expect(it.asked.map(({ ferret, place }) => [ferret, place.key])).toEqual([
      [WILLOW, `${OFFICE}/${WILLOW}`],
      [HELPER, `${OFFICE}/${WILLOW}`],
    ]);
    expect(it.pagesSent.map(({ ferret }) => ferret)).toEqual([WILLOW]);
    expect(it.asked[0]?.place.name).toBe('office-box');
    expect(await it.asked[0]?.place.secretsIn([`x ${SECRET}`])).not.toEqual([]);
    expect(await it.asked[0]?.place.secretsIn(['plain'])).toEqual([]);
  });

  test('the yes ends while it opens: nothing is sent', async () => {
    const it = await pagesWorld();
    it.state.beforeSend = () => {
      it.clock.forward += 5 * 60 * 60_000;
    };
    expect(await it.open()).toMatchObject({ kind: 'refused', sentence: expect.stringContaining('Nothing allows') });
    expect(it.pagesSent).toEqual([]);
  });
});

describe('what is written down of a page', () => {
  test('its host alone, before it opens, and its end', async () => {
    const it = await pagesWorld();
    await it.open({ url: 'https://me:pass@wiki.office.example:8443/reset?token=abc' });
    const [row] = await it.rows();
    expect(row).toMatchObject({ ferretName: 'willow', command: [], page: 'wiki.office.example:8443' });
    expect(row?.end).toBeUndefined();
    expect(JSON.stringify(await it.rows())).not.toContain('token');
    expect(JSON.stringify(await it.rows())).not.toContain('pass@');
    await it.open({ name: 'two' });
    it.endsThere({ code: 0, sentence: 'The browser there has ended.' });
    await settle();
    expect((await it.rows()).map(({ end }) => end?.kind)).toEqual(['ended', 'ended']);
  });

  test('a page that opens while the browser before it still closes has an end of its own', async () => {
    const it = await pagesWorld();
    await it.open();
    // Browsers has let go of the first; its end is not here yet.
    it.running.clear();
    await it.open({ name: 'two' }, HELPER);
    it.ends[0]?.({ code: 0, sentence: 'The first has ended.' });
    await settle();
    expect((await it.rows()).map(({ end }) => end?.kind)).toEqual([undefined, 'ended']);
    it.ends[1]?.({ code: 0, sentence: 'The second has ended.' });
    await settle();
    expect((await it.rows())[0]?.end).toMatchObject({ because: 'The second has ended.' });
  });

  test('one that did not open is refused there, and its link lost is said as that', async () => {
    const it = await pagesWorld();
    it.pageState.refuse = 'There is no page of that kind.';
    await it.open();
    await settle();
    expect((await it.rows())[0]?.end).toEqual({ kind: 'refused', sentence: 'There is no page of that kind.' });
    it.pageState.refuse = undefined;
    await it.open();
    it.endsThere({ code: null, sentence: 'The link was lost.', linkLost: true });
    await settle();
    expect((await it.rows())[0]?.end).toMatchObject({ kind: 'lost', started: true });
  });

  test('when the yes ends, its browser ends with the reason', async () => {
    const it = await pagesWorld();
    await it.open();
    it.pageState.endFails = true;
    await it.access.endFor(OFFICE, WILLOW, { kind: 'host' });
    await settle();
    // Said at the press, and once more in its turn for what came in between.
    expect([...new Set(it.over)]).toEqual([`${OFFICE}/${WILLOW}: The owner ended it.`]);
    expect((await it.rows())[0]?.end).toMatchObject({ kind: 'ended', code: null, because: expect.any(String) });
    expect(it.warned.join()).toContain('could not be closed');
  });
});

test('why no page opens there is said before anybody gives a yes', async () => {
  const it = await pagesWorld(null);
  expect((await it.access.view()).noPages).toEqual({});
  it.linked[0] = { ...(it.linked[0] as (typeof it.linked)[number]), can: ['run', 'nopagepackage'] };
  expect((await it.access.view()).noPages).toEqual({
    [OFFICE]: expect.stringContaining('Install Google Chrome from its package'),
  });
  expect(Object.keys((await it.access.view()).noPages)).not.toContain(LAB);
  for (const why of ['root', 'old', 'package', 'system', 'none', 'program', 'update'])
    expect(noPagesTold(['run', `nopage${why}`])).toStartWith('Web pages do not open there. ');
  expect(noPagesTold(['nopagesomething'])).toContain('tries again');
  expect(noPagesTold(['run', 'page'])).toBeUndefined();
});
