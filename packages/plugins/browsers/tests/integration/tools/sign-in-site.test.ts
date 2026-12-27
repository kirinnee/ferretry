import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SignInEnd, SignInEndDetail, SignInPageStep } from '@ferretry/core-vault/contract';
import { recogniseLogin } from '../../../daemon/challenges/recognise.ts';
import type { DriveTab } from '../../../daemon/tools/sign-in-drive.ts';
import { SignInDoors, TabActs } from '../../../daemon/tools/sign-in-doors.ts';
import type { RecoverySnapshot } from '../../../daemon/tools/recovery-page.ts';
import { FakeRun } from '../../support/sign-in-run.ts';

/**
 * A MADE-UP SITE OF THREE PAGES (username, password, code, then a welcome page) on a local server, signed in to through BOTH
 * DOORS by the real drive and the real page reader. Only the browser and the Vault are stand-ins: the tab fetches the page and
 * hands the reader the boxes it finds; the run types a made-up value by posting the form, as the Vault would through the page.
 * The site answers only to the right value on the right page, in order.
 */

const ORIGIN = 'https://login.example.com';
const VALUES = { username: 'ada@example.com', password: 'made-up-pass', code: '123456' } as const;

const PAGES: Record<string, string> = {
  '/login': `<form method="post" action="/login"><input id="u" type="email" autocomplete="username" aria-label="Email" name="username"><button id="go">Sign in</button></form>`,
  '/password': `<form method="post" action="/password"><input id="p" type="password" autocomplete="current-password" aria-label="Password" name="password"><button id="go">Sign in</button></form>`,
  '/code': `<form method="post" action="/code"><input id="c" autocomplete="one-time-code" inputmode="numeric" maxlength="6" aria-label="Enter the code" name="code"><button id="go">Verify</button></form>`,
  '/home': `<h1>Welcome</h1><p>Nothing to sign in to here.</p>`,
};
const NEXT: Record<string, string> = { '/login': '/password', '/password': '/code', '/code': '/home' };
const FIELD: Record<string, keyof typeof VALUES> = { '/login': 'username', '/password': 'password', '/code': 'code' };

let server: ReturnType<typeof Bun.serve>;
/** What the site was sent, in order: the page and the field, never the value. */
const received: string[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: async request => {
      const path = new URL(request.url).pathname;
      if (request.method === 'POST') {
        const form = await request.formData();
        const field = FIELD[path];
        const right = field !== undefined && form.get(field) === VALUES[field];
        received.push(`${path}:${field ?? '?'}:${right ? 'right' : 'wrong'}`);
        return new Response(null, { status: 303, headers: { location: right ? (NEXT[path] ?? '/home') : path } });
      }
      const body = PAGES[path];
      return body === undefined
        ? new Response('not found', { status: 404 })
        : new Response(`<html><body>${body}</body></html>`, { headers: { 'content-type': 'text/html' } });
    },
  });
});
afterAll(async () => {
  await server.stop(true);
});

/** The attribute of one tag, as the page's own markup says it. */
const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1];

/** A browser tab over the site: it fetches the page, finds its boxes and buttons, and says what the reader would. */
class SiteTab implements DriveTab {
  path = '/login';
  navigation = 0;
  lifetimeId: string | undefined = 'life';

  go(path: string): void {
    this.path = path;
    this.navigation += 1;
  }

  async read(): Promise<RecoverySnapshot | undefined> {
    const html = await (await fetch(`http://127.0.0.1:${String(server.port)}${this.path}`)).text();
    const inputs = [...html.matchAll(/<input\b[^>]*>/gu)].map(([tag]) => ({
      selector: `#${attribute(tag, 'id') ?? ''}`,
      type: attribute(tag, 'type') ?? 'text',
      ...(attribute(tag, 'autocomplete') === undefined ? {} : { autocomplete: attribute(tag, 'autocomplete') }),
      ...(attribute(tag, 'aria-label') === undefined ? {} : { label: attribute(tag, 'aria-label') }),
      ...(attribute(tag, 'inputmode') === undefined ? {} : { inputmode: attribute(tag, 'inputmode') }),
      ...(attribute(tag, 'maxlength') === undefined ? {} : { maxlength: attribute(tag, 'maxlength') }),
    }));
    const fields = inputs.map(input => ({
      selector: input.selector,
      role: input.type === 'password' ? 'password' : input.autocomplete === 'one-time-code' ? 'code' : 'username',
    }));
    const buttons = [...html.matchAll(/<button\b[^>]*>([^<]*)<\/button>/gu)].map(([, label]) => ({
      selector: '#go',
      label: label ?? '',
    }));
    const facts = recogniseLogin({
      url: `${ORIGIN}${this.path}`,
      host: 'login.example.com',
      inputs,
      fields,
      buttons,
      text: html.replaceAll(/<[^>]*>/gu, ' '),
    });
    if (facts === undefined) return undefined;
    return { facts, document: `doc-${String(this.navigation)}`, names: [], top: ORIGIN };
  }

  async handOver(): Promise<undefined> {
    return undefined;
  }
}

/** The Vault's half, as far as the page goes: it types the made-up value by posting the form, and the tab follows the site. */
class SiteRun extends FakeRun {
  constructor(private readonly tab: SiteTab) {
    super();
  }

  override async step(at: SignInPageStep): Promise<'typed' | 'moved' | 'over'> {
    this.steps.push(at);
    const field = FIELD[this.tab.path];
    const response = await fetch(`http://127.0.0.1:${String(server.port)}${this.tab.path}`, {
      method: 'POST',
      body: new URLSearchParams(field === undefined ? {} : { [field]: VALUES[field] }),
      redirect: 'manual',
    });
    this.tab.go(response.headers.get('location') ?? this.tab.path);
    return 'typed';
  }
}

/** The clock moves only when the drive sleeps, and the real server gets its turn each time. */
function clock() {
  let t = 0;
  return {
    sleep: async (ms: number): Promise<void> => {
      t += ms;
      await new Promise<void>(resolve => setImmediate(resolve));
    },
    nowMs: () => t,
  };
}

function doors(tab: SiteTab, run: SiteRun) {
  const log = { released: 0, opened: [] as unknown[], windows: [] as string[], closed: [] as string[] };
  let released: () => void = () => undefined;
  const done = new Promise<void>(resolve => {
    released = resolve;
  });
  const time = clock();
  const world = new SignInDoors({
    vault: () =>
      ({
        openSignIn: async (_ferret: unknown, ask: unknown) => {
          log.opened.push(ask);
          return { ok: true, value: run };
        },
      }) as never,
    guide: () =>
      ({
        beginSignIn: async () => ({
          release: () => {
            log.released += 1;
            released();
          },
        }),
      }) as never,
    profileOf: async () => 'agent',
    secure: async () => false,
    acts: new TabActs(),
    // This site's boxes are named by id: the same text is the same box.
    boxes: async (_ferret, _page, named) => ({
      lifetime: 'life',
      navigationId: `n${String(tab.navigation)}`,
      boxes: named.map(box => ({
        frameId: 'main',
        backendNodeId: [...JSON.stringify(box)].reduce((sum, ch) => sum + ch.charCodeAt(0), 1),
      })),
    }),
    why: () => undefined,
    tabOf: () => tab,
    sleep: time.sleep,
    nowMs: time.nowMs,
    window: {
      allowed: async () => true,
      open: async ask => {
        log.windows.push(ask.url);
        tab.path = new URL(ask.url).pathname;
        return { id: 'win', lifetime: undefined };
      },
      close: async (_ferret, page) => void log.closed.push(page),
    },
  });
  return { world, log, done };
}

const ended = (run: SiteRun): { how: SignInEnd; detail?: SignInEndDetail }[] => run.ended;

describe('a made-up site of three pages, signed in to through both doors', () => {
  test('door 1: a ferret asks for the password box of a page the reader proved, and the run goes through all three pages', async () => {
    received.length = 0;
    const tab = new SiteTab();
    const run = new SiteRun(tab);
    const { world, log, done } = doors(tab, run);

    const offered = await world.offer({
      ferret: 'f1',
      page: { id: 'page1' },
      boxes: [{ kind: 'selector', selector: '#u' }],
    });
    expect(offered?.request).toBe('req_fake');
    expect(world.holds('page1')).toBe(true);
    await done;

    expect(run.steps.map(step => step.kind)).toEqual(['username', 'password', 'code']);
    expect(received).toEqual(['/login:username:right', '/password:password:right', '/code:code:right']);
    expect(ended(run)).toEqual([{ how: 'worked', detail: { oneSite: true } }]);
    expect(log.opened).toEqual([
      {
        page: 'page1',
        start: ORIGIN,
        first: { kind: 'username', origin: ORIGIN, fields: [{ role: 'username', selector: '#u' }] },
      },
    ]);
    expect(world.holds('page1')).toBe(false);
    expect(log.released).toBe(1);
  });

  test("door 1: a call that names another box than the reader proved is today's request, and nothing is typed", async () => {
    received.length = 0;
    const tab = new SiteTab();
    const run = new SiteRun(tab);
    const { world, log } = doors(tab, run);

    const offered = await world.offer({
      ferret: 'f1',
      page: { id: 'page1' },
      boxes: [{ kind: 'selector', selector: '#somewhere-else' }],
    });

    expect(offered).toBeUndefined();
    expect(received).toEqual([]);
    expect(log.opened).toEqual([]);
  });

  test('door 2: sign_in with no saved account opens the window at the address, goes through all three pages and closes the window', async () => {
    received.length = 0;
    const tab = new SiteTab();
    const run = new SiteRun(tab);
    const { world, log, done } = doors(tab, run);

    const answer = await world.fresh({ ferret: 'f1', profile: 'agent', url: `${ORIGIN}/login` });
    expect(answer).toEqual({ status: 'waiting', request: 'req_fake' });
    await done;
    // The window closes in the same place the turn is given back; let that settle.
    await new Promise<void>(resolve => setImmediate(resolve));

    expect(log.windows).toEqual([`${ORIGIN}/login`]);
    expect(run.steps.map(step => step.kind)).toEqual(['username', 'password', 'code']);
    expect(received).toEqual(['/login:username:right', '/password:password:right', '/code:code:right']);
    expect(ended(run)).toEqual([{ how: 'worked', detail: { oneSite: true } }]);
    expect(log.closed).toEqual(['win']);
  });

  test('door 2: an address that shows no sign-in step stops, asking for the login page itself', async () => {
    received.length = 0;
    const tab = new SiteTab();
    const run = new SiteRun(tab);
    const { world, log } = doors(tab, run);

    const answer = await world.fresh({ ferret: 'f1', profile: 'agent', url: `${ORIGIN}/home` });

    expect(answer.status).toBe('stopped');
    expect(received).toEqual([]);
    expect(log.closed).toEqual(['win']);
  });
});
