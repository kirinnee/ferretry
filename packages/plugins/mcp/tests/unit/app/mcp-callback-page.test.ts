/**
 * `packages/app/public/oauth/mcp-callback/index.html` and `mcp-callback.js`: the page an MCP server's sign-in provider sends the browser back
 * to (docs/mcp-oauth.md).
 *
 * It is a static classic script served unbundled from `public/`, so nothing imports or typechecks it and
 * the coverage ledger never sees it. This suite is what holds it: it runs the REAL FILE, with the page's
 * globals supplied as parameters that shadow the real ones, and asserts what a person would see and what
 * crosses the channel. It also pins the two facts the script restates from `app/lib/sign-in-model.ts` and the contract — the channel name and
 * the callback path. (That Pages and the service worker answer the callback path with this page is the shell's, in
 * `packages/app/tests/unit/release/mcp-callback-route.test.ts`.)
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MCP_OAUTH_CALLBACK_PATH } from '../../../contract/index.ts';
import { MCP_OAUTH_CHANNEL } from '../../../app/lib/sign-in-model.ts';
import { checkCallback } from '../../../daemon/lib/oauth/callback.ts';

// The page is the shell's static file (`packages/app/public/oauth/`); MCP owns the facts it restates.
const publicDir = join(import.meta.dir, '../../../../../app/public');
const script = readFileSync(join(publicDir, 'oauth/mcp-callback.js'), 'utf8');
const page = readFileSync(join(publicDir, 'oauth/mcp-callback/index.html'), 'utf8');
const redirects = readFileSync(join(publicDir, '_redirects'), 'utf8');

const ORIGIN = 'https://ferretry.pages.dev';

class FakeElement {
  textContent = '';
  hidden = false;
  readonly attributes: Record<string, string> = {};
  readonly listeners: (() => void)[] = [];
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(_type: string, listener: () => void): void {
    this.listeners.push(listener);
  }
  click(): void {
    for (const listener of this.listeners) listener();
  }
}

interface Channel {
  readonly name: string;
  readonly posted: unknown[];
  closed: boolean;
  onmessage: ((event: { data: unknown }) => void) | null;
}

interface Run {
  readonly elements: Record<'callback' | 'title' | 'message' | 'copy' | 'note', FakeElement>;
  readonly channels: Channel[];
  readonly replaced: string[];
  readonly copied: string[];
  readonly timers: (() => void)[];
  /** Delivers a message to the page from "the Ferretry tab". */
  answer(data: unknown): void;
  state(): string | undefined;
}

interface Options {
  readonly search: string;
  readonly channel?: boolean;
  readonly clipboard?: 'ok' | 'refuse' | 'none';
  readonly replaceThrows?: boolean;
}

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

const run = ({ search, channel = true, clipboard = 'ok', replaceThrows = false }: Options): Run => {
  const elements = {
    callback: new FakeElement(),
    title: new FakeElement(),
    message: new FakeElement(),
    copy: new FakeElement(),
    note: new FakeElement(),
  };
  elements.copy.hidden = true;
  const channels: Channel[] = [];
  const replaced: string[] = [];
  const copied: string[] = [];
  const timers: (() => void)[] = [];
  const location = {
    origin: ORIGIN,
    href: `${ORIGIN}${MCP_OAUTH_CALLBACK_PATH}${search}`,
    search,
    pathname: MCP_OAUTH_CALLBACK_PATH,
  };
  class FakeBroadcastChannel implements Channel {
    readonly posted: unknown[] = [];
    closed = false;
    onmessage: Channel['onmessage'] = null;
    constructor(readonly name: string) {
      channels.push(this);
    }
    postMessage(message: unknown): void {
      this.posted.push(message);
    }
    close(): void {
      this.closed = true;
    }
  }
  const navigator =
    clipboard === 'none'
      ? {}
      : {
          clipboard: {
            writeText: (text: string) => {
              if (clipboard === 'refuse') return Promise.reject(new Error('denied'));
              copied.push(text);
              return Promise.resolve();
            },
          },
        };
  const history = {
    replaceState: (_state: unknown, _title: string, url: string) => {
      if (replaceThrows) throw new Error('refused');
      replaced.push(url);
    },
  };
  new Function('document', 'location', 'history', 'BroadcastChannel', 'navigator', 'crypto', 'setTimeout', script)(
    { getElementById: (id: keyof typeof elements) => elements[id] },
    location,
    history,
    channel ? FakeBroadcastChannel : undefined,
    navigator,
    { randomUUID: () => 'hand-over-id' },
    (callback: () => void) => timers.push(callback),
  );
  return {
    elements,
    channels,
    replaced,
    copied,
    timers,
    answer: data => channels[0]?.onmessage?.({ data }),
    state: () => elements.callback.attributes['data-state'],
  };
};

const CODE = '?code=fixture-code&state=fixture-state';

describe('the MCP callback page — handing the address over', () => {
  it('posts its address on the channel the sheet listens on, and nothing else', () => {
    const page = run({ search: CODE });
    expect(page.channels.map(channel => channel.name)).toEqual([MCP_OAUTH_CHANNEL]);
    expect(page.channels[0]?.posted).toEqual([
      { type: 'callback', id: 'hand-over-id', href: `${ORIGIN}${MCP_OAUTH_CALLBACK_PATH}${CODE}` },
    ]);
    // The page keeps the words it was served with — "Finishing sign-in" — until somebody answers.
    expect(page.state()).toBeUndefined();
    expect(page.elements.copy.hidden).toBe(true);
    expect(page.replaced).toEqual([]);
  });

  it('wipes the code once Ferretry has it, then says how the sign-in ended', () => {
    const page = run({ search: CODE });
    page.answer({ type: 'received', id: 'someone-else' });
    page.answer(null);
    expect(page.replaced).toEqual([]);
    page.answer({ type: 'received', id: 'hand-over-id' });
    expect(page.replaced).toEqual([MCP_OAUTH_CALLBACK_PATH]);
    expect(page.state()).toBe('received');
    // The no-answer timer that fires later changes nothing.
    for (const timer of page.timers) timer();
    expect(page.state()).toBe('received');
    page.answer({ type: 'finished', id: 'hand-over-id', ok: true });
    expect(page.state()).toBe('done');
    expect(page.elements.title.textContent).toBe('Signed in');
    expect(page.elements.message.textContent).toBe('You can close this tab and go back to Ferretry.');
    expect(page.channels[0]?.closed).toBe(true);
  });

  it('says so when Ferretry could not finish', () => {
    const page = run({ search: CODE });
    page.answer({ type: 'received', id: 'hand-over-id' });
    page.answer({ type: 'finished', id: 'hand-over-id', ok: false });
    expect(page.state()).toBe('failed');
    expect(page.elements.message.textContent).toBe(
      'Ferretry couldn’t finish the sign-in. Go back to Ferretry to see why.',
    );
  });

  it('ignores a message of a kind it does not know', () => {
    const page = run({ search: CODE });
    page.answer({ type: 'mystery', id: 'hand-over-id' });
    expect(page.state()).toBeUndefined();
  });
});

describe('the MCP callback page — nobody answered', () => {
  it('asks for the address by hand, keeps it until it is copied, then wipes it', async () => {
    const page = run({ search: CODE });
    expect(page.elements.copy.hidden).toBe(true);
    for (const timer of page.timers) timer();
    expect(page.state()).toBe('fallback');
    expect(page.elements.message.textContent).toBe(
      'Ferretry isn’t open in this browser. Copy this page’s address and paste it into the sign-in sheet.',
    );
    expect(page.elements.copy.hidden).toBe(false);
    expect(page.replaced).toEqual([]);
    page.elements.copy.click();
    await settle();
    expect(page.copied).toEqual([`${ORIGIN}${MCP_OAUTH_CALLBACK_PATH}${CODE}`]);
    expect(page.replaced).toEqual([MCP_OAUTH_CALLBACK_PATH]);
    expect(page.elements.note.textContent).toBe('Copied. Paste it into the sign-in sheet in Ferretry.');
    // A Ferretry tab that answers late still takes it.
    page.answer({ type: 'received', id: 'hand-over-id' });
    expect(page.elements.copy.hidden).toBe(true);
  });

  it('says how to copy it by hand when the clipboard refuses or is missing, and keeps the address', async () => {
    const refused = run({ search: CODE, clipboard: 'refuse' });
    for (const timer of refused.timers) timer();
    refused.elements.copy.click();
    await settle();
    expect(refused.elements.note.textContent).toBe('Couldn’t copy. Select the address in the address bar and copy it.');
    expect(refused.replaced).toEqual([]);

    const missing = run({ search: CODE, clipboard: 'none' });
    missing.elements.copy.click();
    expect(missing.elements.note.textContent).toBe('Couldn’t copy. Select the address in the address bar and copy it.');
  });

  it('asks at once where the browser has no channel', () => {
    const page = run({ search: CODE, channel: false });
    expect(page.state()).toBe('fallback');
    expect(page.timers).toEqual([]);
  });
});

describe('the MCP callback page — nothing to hand over', () => {
  it('says the provider did not finish, and wipes the address, on an error it has nothing to say about', () => {
    const page = run({ search: '?error=server_error&error_description=The+user+said+no&state=fixture-state' });
    expect(page.state()).toBe('error');
    expect(page.elements.message.textContent).toBe(
      'The provider did not finish the sign-in. Go back to Ferretry and start again.',
    );
    expect(page.replaced).toEqual([MCP_OAUTH_CALLBACK_PATH]);
    expect(page.channels).toEqual([]);
  });

  it('says there is nothing to finish when opened without a code', () => {
    const page = run({ search: '' });
    expect(page.state()).toBe('empty');
    expect(page.channels).toEqual([]);
  });

  it('carries on when the browser refuses to rewrite its address', () => {
    const page = run({ search: '?error=server_error', replaceThrows: true });
    expect(page.state()).toBe('error');
  });
});

describe('the MCP callback page — a provider error the sheet has a sentence for', () => {
  const ERROR =
    '?error=unauthorized_client&error_description=secret+words&iss=https%3A%2F%2Fauth.example&state=fixture-state';

  it('hands the tab the error code and the flow’s state alone, never another value, and wipes its own address', () => {
    const page = run({ search: ERROR });
    expect(page.channels[0]?.posted).toEqual([
      {
        type: 'callback',
        id: 'hand-over-id',
        href: `${ORIGIN}${MCP_OAUTH_CALLBACK_PATH}?error=unauthorized_client&state=fixture-state`,
      },
    ]);
    expect(page.replaced).toEqual([MCP_OAUTH_CALLBACK_PATH]);
    expect(JSON.stringify(page.channels[0]?.posted)).not.toMatch(/secret|auth\.example/u);
    // The page itself still says the provider did not finish, and never asks for an address to paste.
    expect(page.state()).toBe('error');
    for (const timer of page.timers) timer();
    expect(page.state()).toBe('error');
    expect(page.elements.copy.hidden).toBe(true);
  });

  it('hands over each of the codes the daemon has a sentence for, and only those', () => {
    const listed = /var KNOWN_ERRORS = \[([^\]]*)\]/u.exec(script)?.[1] ?? '';
    const codes = [...listed.matchAll(/'([a-z_]+)'/gu)].map(match => match[1] ?? '');
    expect(codes.length).toBeGreaterThan(0);
    const expected = {
      mode: 'pwa' as const,
      redirectUri: `${ORIGIN}${MCP_OAUTH_CALLBACK_PATH}/0123456789abcdef`,
      state: 'fixture-state',
      issuer: 'https://auth.example',
      requireIss: false,
      serverUrl: 'https://mcp.example/mcp',
      authorizeUrl: 'https://auth.example/authorize',
    };
    const generic = 'The provider says that sign-in did not finish. Start again.';
    const said = (code: string): string => {
      const check = checkCallback(`${expected.redirectUri}?error=${code}&state=fixture-state`, expected);
      return check.kind === 'refused' ? check.reason : '';
    };
    for (const code of codes) expect([code, said(code)]).not.toEqual([code, generic]);
    for (const code of ['server_error', 'invalid_request', 'temporarily_unavailable'])
      expect(codes).not.toContain(code);
    // …and the list is complete: the three codes the daemon names are exactly the ones handed over.
    expect([...codes].sort()).toEqual(['access_denied', 'invalid_scope', 'unauthorized_client']);
  });

  it('keeps the page’s words when the tab answers, and ends on “see why” once the daemon refused', () => {
    const page = run({ search: ERROR });
    page.answer({ type: 'received', id: 'hand-over-id' });
    expect(page.state()).toBe('error');
    expect(page.replaced).toEqual([MCP_OAUTH_CALLBACK_PATH]);
    page.answer({ type: 'finished', id: 'hand-over-id', ok: false });
    expect(page.state()).toBe('failed');
    expect(page.elements.message.textContent).toBe(
      'Ferretry couldn’t finish the sign-in. Go back to Ferretry to see why.',
    );
  });

  const PASTE_LINE =
    'The provider does not let Ferretry sign in from this app address. Go back to the Ferretry sheet and choose “Use the paste method instead”.';

  it('when no sheet answers, says on the page itself to go back and use the paste method', () => {
    const page = run({ search: ERROR });
    expect(page.state()).toBe('error');
    expect(page.elements.message.textContent).not.toBe(PASTE_LINE);
    for (const timer of page.timers) timer();
    expect(page.state()).toBe('error');
    expect(page.elements.message.textContent).toBe(PASTE_LINE);
    // Static words only: no code, state or provider text, and no address to copy.
    expect(JSON.stringify(page.elements)).not.toMatch(/fixture-state|secret/u);
    expect(page.elements.copy.hidden).toBe(true);
  });

  it('says it at once where the browser has no channel to a sheet', () => {
    const page = run({ search: ERROR, channel: false });
    expect(page.state()).toBe('error');
    expect(page.elements.message.textContent).toBe(PASTE_LINE);
  });

  it('keeps the same-origin handoff: a sheet that answers shows its own sentence, so the page adds nothing', () => {
    const page = run({ search: ERROR });
    page.answer({ type: 'finished', id: 'hand-over-id', ok: false });
    expect(page.state()).toBe('failed');
    for (const timer of page.timers) timer();
    expect(page.state()).toBe('failed');
    expect(page.elements.message.textContent).not.toBe(PASTE_LINE);
  });

  it('adds no paste-method line for the other known errors, which the paste way does not answer', () => {
    const page = run({ search: '?error=access_denied&state=fixture-state' });
    for (const timer of page.timers) timer();
    expect(page.elements.message.textContent).toBe(
      'The provider did not finish the sign-in. Go back to Ferretry and start again.',
    );
  });

  it('hands over nothing without a state to match, and copes with a browser that has no channel', () => {
    expect(run({ search: '?error=access_denied' }).channels).toEqual([]);
    const page = run({ search: ERROR, channel: false });
    expect(page.state()).toBe('error');
    expect(page.timers).toEqual([]);
  });
});

describe('the MCP callback page — how it is served', () => {
  it('runs same-origin scripts and no inline one, as the site policy requires', () => {
    const scripts = [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gu)];
    // 88bdc8946a: the pairing strip (/arrival.js) is the first script of every HTML page; the page's own comes last.
    expect(scripts).toHaveLength(2);
    expect(scripts[0]?.[1]).toBe(' src="/arrival.js" data-drop');
    expect(scripts[1]?.[1]).toBe(` src="${MCP_OAUTH_CALLBACK_PATH}.js"`);
    for (const each of scripts) expect(each[2]).toBe('');
    expect(script).not.toContain('innerHTML');
  });

  it('is what Pages answers MCP’s callback path with: the shell’s redirects are pinned to the contract’s path', () => {
    // If the contract's path moves, this fails, rather than every provider redirect landing on the app's fallback.
    expect(redirects.split('\n')).toContain(`${MCP_OAUTH_CALLBACK_PATH}/* ${MCP_OAUTH_CALLBACK_PATH}/ 200`);
  });
});
