import { describe, expect, test } from 'bun:test';
import type { BrowserPlace } from '../../../contract/index.ts';
import { IdentityBrowsers } from '../../../daemon/pages/identities.ts';
import { isBrowserPageId } from '../../../daemon/pages/page-id.ts';
import { pagePrefix, placeTag, wordsOf } from '../../../daemon/pages/places.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import type { BrowserWorkerClient, WorkerClientOptions } from '../../../daemon/worker/client.ts';
import { PlaceLauncher } from '../../../daemon/worker/place-launcher.ts';
import { Tabs } from '../../support/tabs.ts';

const SECRET = 'correct horse @ battery';

/** Browsers of this machine and of two yeses, each a stand-in, behind the one surface the tools use. */
function world() {
  const browsers = new Map<string, Tabs>();
  const starts: string[] = [];
  const told = { closed: (_sessionId: string, _pageId: string): void => undefined };
  const service = (identity: string, launched: () => void) =>
    new BrowserSessionService(
      { get: async () => ({}) },
      {
        launch: async () => {
          launched();
          const tabs = new Tabs();
          // As the program there makes its names: every browser counts from one, so only the beginning tells two apart.
          tabs.idSuffix = identity.startsWith('on-') ? `-${pagePrefix(identity.split('/')[0] ?? '')}` : `-${identity}`;
          browsers.set(identity, tabs);
          return tabs.automation;
        },
      },
      () => 0,
      undefined,
      undefined,
      { closed: (sessionId, pageId) => told.closed(sessionId, pageId) },
      identity,
    );
  const pages = new IdentityBrowsers({
    maxRunning: () => 1,
    configured: () => false,
    make: identity => service(identity, () => void starts.push(identity)),
    makeAt: (place, tag) => service(`${tag}/${place().key}`, () => void starts.push(place().key)),
  });
  const place = (key = 'w1/f1', over: Partial<BrowserPlace> = {}): BrowserPlace => ({
    key,
    name: 'Office Box',
    start: async () => ({ ok: false, sentence: 'not asked here' }),
    secretsIn: async words => (words.some(word => word.includes(SECRET)) ? ['WIKI'] : []),
    ...over,
  });
  return { pages, place, starts, browsers, told };
}
const WIKI = { url: 'https://wiki.office.example/' };

describe('a browser on another computer, for one yes', () => {
  test('the pages of one yes share it, those of another have their own, and every page says where it is', async () => {
    const { pages, place, starts } = world();
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    await pages.openAt(place(), 'helper', 'wiki', WIKI);
    await pages.openAt(place('w1/f2'), 's2', 'wiki', WIKI);
    expect(starts).toEqual(['w1/f1', 'w1/f2']);
    expect((await pages.status('s1')).pages).toMatchObject([{ name: 'wiki', identity: 'on-office-box' }]);
    expect([pages.stoodOn('s1', 'wiki'), pages.stoodOn('s1', 'other'), pages.stoodOn('s9', 'wiki')]).toEqual([
      'Office Box',
      undefined,
      undefined,
    ]);
    // It counts as no browser of this machine, so it takes nobody's place and is no state of ours.
    expect(pages.runningIdentities()).toEqual([]);
    expect(pages.overview().state).toBe('stopped');
  });

  test('two computers that are called alike: what a ferret does by a page’s name lands on its own computer', async () => {
    const { pages, place, browsers } = world();
    await pages.openAt(place('w1/f1'), 's1', 'one', WIKI);
    await pages.openAt(place('w2/f1', { name: 'office-box' }), 's1', 'two', WIKI);
    const ids = (await pages.status('s1')).pages.map(({ id }) => id);
    expect(new Set(ids).size).toBe(2);
    const typed = (key: string) => browsers.get(`on-office-box/${key}`)?.typed.map(({ text }) => text);
    await pages.actOnPage('s1', 'two', { action: 'type', selector: '#q', text: 'for two' });
    expect([typed('w1/f1'), typed('w2/f1')]).toEqual([[], ['for two']]);
    await pages.actOnPage('s1', 'one', { action: 'type', selector: '#q', text: 'for one' });
    expect([typed('w1/f1'), typed('w2/f1')]).toEqual([['for one'], ['for two']]);
  });

  test('whoever reads the pages on the word that one closed finds it gone, while its browser there still ends', async () => {
    const { pages, place, browsers, told } = world();
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    await pages.openPage('s1', 'docs', WIKI);
    let ends = (): void => undefined;
    const tabs = browsers.get(`on-office-box/${place().key}`);
    if (tabs === undefined) throw new Error('no browser there');
    tabs.closes = new Promise(done => {
      ends = done;
    });
    const read: Promise<readonly (string | undefined)[]>[] = [];
    told.closed = sessionId =>
      void read.push(pages.status(sessionId).then(status => status.pages.map(({ name }) => name)));
    const over = pages.endAt(place().key, 'The yes is over.');
    for (let turn = 0; turn < 50 && read.length === 0; turn += 1) await Promise.resolve();
    expect(await read[0]).toEqual(['docs']);
    ends();
    await over;
    expect(read).toHaveLength(1);
  });

  test('a name that is used again on this computer no longer counts as one that stood on the other', async () => {
    const { pages, place } = world();
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    await pages.endAt(place().key, 'The yes is over.');
    expect(pages.stoodOn('s1', 'wiki')).toBe('Office Box');
    await pages.openPage('s1', 'wiki', WIKI);
    expect(pages.stoodOn('s1', 'wiki')).toBeUndefined();
  });

  test('a page without a named browser never opens there, and one there never here', async () => {
    const { pages, place, starts } = world();
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    const plain = await pages.openPage('s1', 'docs', { url: 'https://docs.example/' });
    expect(starts).toEqual(['w1/f1', 'agent']);
    expect((await pages.status('s1')).pages.find(({ id }) => id === plain.id)?.identity).toBe('agent');
    await pages.act('s1', { action: 'new-page' });
    await pages.openAt(place(), 's1', 'more', WIKI);
    const said = (await pages.status('s1')).pages.map(({ name, identity }) => [name ?? '', identity]);
    expect(said).toContainEqual(['more', 'on-office-box']);
    expect(said.filter(([, identity]) => identity === 'on-office-box')).toHaveLength(2);
    // Nor can anybody name it.
    for (const identity of ['on-office-box', '@w1/f1'])
      expect(await pages.openPage('s1', 'x', { identity }).catch(String)).toContain('no browser identity');
  });

  test('a name is one page’s, here and there', async () => {
    const { pages, place } = world();
    await pages.openPage('s1', 'wiki', WIKI);
    expect(await pages.openAt(place(), 's1', 'wiki', WIKI).catch(String)).toContain('already has a browser page');
  });

  test('it is nobody’s profile: no saved sign-in, no secure typing, paste or copy', async () => {
    const { pages, place } = world();
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    await pages.openPage('s1', 'docs', WIKI);
    expect(await pages.profileOf('s1', 'docs')).toBe('agent');
    expect(await pages.profileOf('s1', 'wiki')).toBeUndefined();
    expect([pages.standsAway('s1', 'docs'), pages.standsAway('s1', 'wiki'), pages.standsAway('s2', 'wiki')]).toEqual([
      false,
      true,
      false,
    ]);
    let reached = false;
    const work = async () => {
      reached = true;
    };
    expect(await pages.inputOnPage('s1', 'wiki', work).catch(String)).toContain('browser_ask_owner');
    expect(await pages.copyOnPage('s1', 'wiki', { work }).catch(String)).toContain('No stored secret');
    expect(reached).toBe(false);
    await pages.inputOnPage('s1', 'docs', work);
    expect(reached).toBe(true);
  });

  test('a stored secret in an address, a text or a script stays here, also as an address writes it', async () => {
    const { pages, place, starts } = world();
    const written = `https://wiki.office.example/?k=${encodeURIComponent(SECRET).replaceAll('%20', '+')}`;
    expect(await pages.openAt(place(), 's1', 'wiki', { url: written }).catch(String)).toContain('WIKI');
    expect(starts).toEqual([]);
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    for (const going of [
      pages.actOnPage('s1', 'wiki', { action: 'type', selector: '#q', text: `so ${SECRET}` }),
      pages.actOnPage('s1', 'wiki', { action: 'navigate', url: written }),
      pages.scriptOnPage('s1', 'wiki', { source: `() => '${SECRET}'` } as never),
      pages.lifecycleOnPage('s1', 'wiki', { op: 'dialog', accept: true, text: SECRET } as never),
    ])
      expect(await going.then(() => 'went', String)).toContain('holds the stored secret WIKI');
    // When nobody can say, it stays too.
    await pages.openAt(place('w1/f1', { secretsIn: async () => [] }), 's1', 'second', WIKI);
    const blind = world();
    const unread = blind.place('k', { secretsIn: async () => undefined });
    expect(await blind.pages.openAt(unread, 's1', 'wiki', WIKI).catch(String)).toContain('could not be read');
  });

  test('the yes is over: its browser ends with every page, and the next one begins anew', async () => {
    const { pages, place, starts, browsers } = world();
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    await pages.openPage('s1', 'docs', WIKI);
    await pages.endAt('w1/f1', 'The time was over.');
    expect((await pages.status('s1')).pages.map(({ name }) => name)).toEqual(['docs']);
    await pages.endAt('w1/f1', 'The time was over.');
    await pages.endAt('nobody', 'x');
    await pages.openAt(place(), 's1', 'wiki', WIKI);
    expect(starts).toEqual(['w1/f1', 'agent', 'w1/f1']);
    expect(browsers.size).toBe(2);
    // Clearing the clipboard is about this machine's browsers; there none of ours was ever in one.
    expect(await pages.clearClipboard()).toBe(true);
    await pages.closeAll();
    expect((await pages.status('s1')).pages).toEqual([]);
  });
});

test('the label of a computer is short, plain and never empty of its name', () => {
  expect(placeTag({ name: 'Office Box' })).toBe('on-office-box');
  expect(placeTag({ name: 'büro (…x1y2)' })).toBe('on-b-ro-x1y2');
  expect(placeTag({ name: 'a'.repeat(60) })).toHaveLength(32);
});

test('no two browsers give their pages one beginning, and a page id stays one the tools know', () => {
  for (const name of ['office-box', '東京', `${'a'.repeat(60)} x1y2`]) {
    const made = Array.from({ length: 50 }, () => pagePrefix(placeTag({ name })));
    expect(new Set(made).size).toBe(50);
    for (const prefix of made) expect([prefix, isBrowserPageId(`${prefix}pg-1`)]).toEqual([prefix, true]);
  }
});

test('every text of an act is looked at, and a broken writing of an address as it is', () => {
  expect(wordsOf({ a: 'x%40y', list: [1, 'z+1', null], deep: { b: '100%' } })).toEqual([
    'x%40y',
    'x@y',
    'z+1',
    'z 1',
    '100%',
  ]);
});

describe('starting one', () => {
  const clock = { after: () => () => undefined } as never;
  const process = () => {
    const seen = { closed: 0 };
    return {
      seen,
      process: {
        output: new ReadableStream<Uint8Array>(),
        ended: new Promise<never>(() => undefined),
        write: () => undefined,
        close: () => {
          seen.closed += 1;
        },
      },
    };
  };
  const at = (start: BrowserPlace['start'], connect: (options: WorkerClientOptions) => Promise<BrowserWorkerClient>) =>
    new PlaceLauncher(
      () => ({ key: 'k', name: 'office-box', start, secretsIn: async () => [] }),
      'on-office-box',
      clock,
      connect,
    );

  test('a size and the beginning of the page names go there, another beginning each time', async () => {
    const asked: { readonly prefix: string }[] = [];
    const far = process();
    const launcher = at(
      async ask => {
        asked.push(ask);
        return { ok: true, process: far.process } as never;
      },
      async () => ({ unexpectedExit: new Promise(() => undefined), close: async () => undefined }) as never,
    );
    const browser = await launcher.launch({ width: 900, height: 700 });
    await launcher.launch({ width: 900, height: 700 });
    const prefix = expect.stringMatching(/^on-office-box-[a-z0-9]{8}-$/u);
    expect(asked).toEqual([1, 2].map(() => ({ view: { width: 900, height: 700 }, prefix })));
    expect(asked[0]?.prefix).not.toBe(asked[1]?.prefix as string);
    expect(await browser.pdf('p1').catch(String)).toContain('office-box');
  });

  test('a refusal there is said as it came, and a browser that does not answer is closed', async () => {
    const no = at(async () => ({ ok: false, sentence: 'The yes is over.' }), undefined as never);
    expect(await no.launch({ width: 9, height: 9 }).catch(String)).toContain('The yes is over.');
    const far = process();
    const dumb = at(
      async () => ({ ok: true, process: far.process }) as never,
      async () => {
        throw new Error('no word came');
      },
    );
    expect(await dumb.launch({ width: 9, height: 9 }).catch(String)).toContain('no word came');
    expect(far.seen.closed).toBe(1);
  });
});
