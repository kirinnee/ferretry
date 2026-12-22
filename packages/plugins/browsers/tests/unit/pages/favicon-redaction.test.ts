import { describe, expect, it } from 'bun:test';
import { LiveWindowLedger } from '@ferretry/std/live-window';
import { BrowserStatusSchema } from '../../../contract/wire/browser.ts';
import { mapStrings, withAddressRule } from '../../../daemon/address-rule.ts';
import { IconMemory, admittedBy, withRememberedIcons } from '../../../daemon/worker/icon-memory.ts';
import { type FerretBrowserGuard, pageRoutes } from '../../../daemon/pages/routes.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { protectionWindows } from '../../../daemon/protection/windows.ts';
import { callOf } from '../../support/call.ts';
import { browserKernel } from '../../support/kernel.ts';
import { slicedRedaction } from '../../support/sliced-redaction.ts';
import { Tabs } from '../../support/tabs.ts';

/**
 * A page's tab icon passes through the redaction every answer gets. The wire schema holds an icon to one exact shape, so a
 * mask that changed it would make the app refuse the WHOLE status: the icon is left out instead, and the rest survives.
 * FAKE material only: the "secret" is a base64-looking string a hostile page can put in its icon on purpose.
 */
const SECRET = 'QUJDREVGR0hJSktM';
const ICON_WITH_SECRET = `data:image/png;base64,iVBORw0KGgo${SECRET}AAAA`;
const ICON_PLAIN = 'data:image/png;base64,iVBORw0KGgoAAAA';

describe('an icon the redaction would change', () => {
  it('is left out by the string walk, and every other string is still masked', () => {
    const mask = (text: string): string => text.split(SECRET).join('*'.repeat(SECRET.length));
    const walked = mapStrings(
      {
        title: `key ${SECRET}`,
        favicon: ICON_WITH_SECRET,
        pages: [{ favicon: ICON_PLAIN, title: 'ok' }, { favicon: ICON_WITH_SECRET }],
      },
      mask,
    );
    expect(walked).toEqual({
      title: `key ${'*'.repeat(SECRET.length)}`,
      pages: [{ favicon: ICON_PLAIN, title: 'ok' }, {}],
    } as never);
  });
});

describe('a fallback reason the redaction would change', () => {
  it('is left out by the string walk like an icon, and a reason it leaves alone stays', () => {
    const mask = (text: string): string => text.split('unavailable').join('***********');
    const walked = mapStrings(
      {
        pages: [
          { title: 'a', faviconWhy: 'unavailable' },
          { title: 'b', faviconWhy: 'none' },
        ],
      },
      mask,
    );
    expect(walked).toEqual({ pages: [{ title: 'a' }, { title: 'b', faviconWhy: 'none' }] } as never);
  });
});

describe('the status route with an icon that carries a redacted string', () => {
  const OWNS_EVERY_PAGE: FerretBrowserGuard = {
    check: async () => undefined,
    owned: async (_ferret, _target, pages) => new Set(pages.map(each => each.id)),
  };

  let pageIds = { plain: '', hostile: '' };
  /** `hostileFields` is what the second page's reading carries; `secret` is the one value the redaction knows. */
  async function routes(secret: string, hostileFields: Record<string, string>) {
    const tabs = new Tabs();
    const clock = { at: Date.parse('2026-12-21T10:00:00.000Z') };
    const protection = protectionWindows({
      now: () => clock.at,
      connections: () =>
        ({
          advertisement: () => ({
            advertisement: { kind: 'none', refusal: {} },
            appOrigin: 'https://app.example.test',
            allowedOrigins: ['https://app.example.test'],
          }),
        }) as never,
      windows: [() => new LiveWindowLedger(() => clock.at)],
    });
    const browser = new BrowserSessionService(
      { get: async id => (id === 's1' ? {} : undefined) },
      { launch: async () => tabs.automation },
      () => clock.at,
    );
    const first = await browser.openPage('s1', 'app', { url: 'https://app.example.test/' });
    const second = await browser.openPage('s1', 'other', { url: 'https://other.example.test/' });
    await browser.act('s1', { action: 'activate-page', pageId: first.id });
    tabs.pages = tabs.pages.map(page =>
      page.id === first.id
        ? { ...page, title: 'Plain page', favicon: ICON_PLAIN }
        : page.id === second.id
          ? { ...page, title: 'Hostile page', ...hostileFields }
          : page,
    );
    pageIds = { plain: first.id, hostile: second.id };
    const kernel = {
      ...browserKernel().kernel,
      redaction: withAddressRule(slicedRedaction(secret, { sync: [], sliced: [] })),
    } as never;
    return pageRoutes(kernel, {} as never, browser, OWNS_EVERY_PAGE, protection);
  }

  for (const [what, secret, hostileFields] of [
    ['an icon', SECRET, { favicon: ICON_WITH_SECRET }],
    // A saved secret that happens to equal a reason word: the mask rewrites it, and the schema allows four exact words.
    ['a reason', 'unavailable', { faviconWhy: 'unavailable' }],
  ] as const)
    for (const kind of ['agent', 'host'] as const)
      it(`answers a ${kind} a status the app can read when ${what} would be masked: the page keeps its title and address and loses only that`, async () => {
        const handlers = await routes(secret, hostileFields);
        const { call } = callOf({ method: 'GET', path: '/v1/ferrets/s1/browser', kind });
        (call as { params: unknown }).params = new Map([['ferretId', 's1']]);

        const answer = await handlers['GET /v1/ferrets/:ferretId/browser'](call);

        const raw = (answer as { body?: unknown }).body ?? answer;
        const body = typeof raw === 'string' ? raw : JSON.stringify(raw);
        const parsed = BrowserStatusSchema.safeParse(JSON.parse(body));
        expect(parsed.success ? 'readable' : JSON.stringify(parsed.error.issues).slice(0, 400)).toBe('readable');
        const pages = parsed.success && 'pages' in parsed.data ? parsed.data.pages : [];
        const hostile = pages.find(item => item.id === pageIds.hostile);
        expect(hostile?.title).toBe('Hostile page');
        expect(hostile?.favicon).toBeUndefined();
        expect(hostile?.faviconWhy).toBeUndefined();
        expect(body).not.toContain(SECRET);
        // The person keeps the other page's picture; a ferret never had pictures at all.
        expect(pages.find(item => item.id === pageIds.plain)?.favicon).toBe(kind === 'host' ? ICON_PLAIN : undefined);
      });
});

describe('a refused body', () => {
  it('is masked like every other failure: a secret sent as a field name never comes back', async () => {
    const kernel = {
      ...browserKernel().kernel,
      redaction: withAddressRule(slicedRedaction(SECRET, { sync: [], sliced: [] })),
    } as never;
    const handlers = pageRoutes(kernel, {} as never, {} as never, {} as never, {} as never);
    const { call } = callOf({ method: 'POST', path: '/v1/browser/login', body: { action: 'start', [SECRET]: 1 } });
    const refused = await handlers['POST /v1/browser/login'](call).then(
      () => undefined,
      (error: unknown) => error as { message: string; status: number; extra?: unknown },
    );
    expect(refused?.status).toBe(400);
    expect(`${refused?.message} ${JSON.stringify(refused?.extra ?? {})}`).not.toContain(SECRET);
  });
});

describe('the icon memory (RAM only)', () => {
  // A real, checked icon (the memory keeps nothing else) whose address carries a string the redaction knows.
  const PNG16 = Buffer.from(
    Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8,
      6, 0, 0, 0, 0, 0, 0, 0,
    ]),
  );
  const CHECKED = `data:image/png;base64,${PNG16.toString('base64')}`;
  const KNOWN = CHECKED.slice(30, 42);
  /** The same decision the daemon wires (`admittedBy(kernel.redaction)`) over the same redaction the status route uses. */
  async function memoryAfter(secret: string, favicon: string, url = 'https://a.test/') {
    const memory = new IconMemory(admittedBy(withAddressRule(slicedRedaction(secret, { sync: [], sliced: [] }))));
    await withRememberedIcons({ pages: [{ id: '1', url, incognito: false, favicon }] }, memory);
    return { memory, shown: memory.recall(new URL(url).origin) };
  }

  it('never holds an icon the status would leave out', async () => {
    expect((await memoryAfter(KNOWN, CHECKED)).shown).toBeUndefined();
  });

  it('never holds an ordinary icon under an origin the status would mask (the hostname is a known string)', async () => {
    expect((await memoryAfter('secret-host', CHECKED, 'https://secret-host.test/page')).shown).toBeUndefined();
  });

  it('forgets what it held once the redaction knows a value in it', async () => {
    let secret = 'never-matches-anything';
    const memory = new IconMemory(
      async (origin, icon) =>
        await admittedBy(withAddressRule(slicedRedaction(secret, { sync: [], sliced: [] })))(origin, icon),
    );
    await withRememberedIcons(
      { pages: [{ id: '1', url: 'https://a.test/', incognito: false, favicon: CHECKED }] },
      memory,
    );
    expect(memory.recall('https://a.test')).toBe(CHECKED);
    secret = KNOWN;
    // The page keeps supplying the same icon: it is denied now, and what was remembered for it goes.
    await withRememberedIcons(
      { pages: [{ id: '2', url: 'https://a.test/again', incognito: false, favicon: CHECKED }] },
      memory,
    );
    expect(memory.recall('https://a.test')).toBeUndefined();
  });

  it('still remembers an icon nothing would change', async () => {
    expect((await memoryAfter(SECRET, CHECKED)).shown).toBe(CHECKED);
  });
});
