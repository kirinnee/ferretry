import { createHash } from 'node:crypto';
import { PageLifetime } from '../../../daemon/pages/lifetime.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import type { BrowserChangeValues, BrowserLoginFacts } from '../../../contract/port.ts';
import {
  boundUrl,
  type ChangePage,
  machineChange,
  type MachineChangePorts,
  machineVerify,
} from '../../../daemon/tools/machine-change.ts';
import { changePageOf } from '../../../daemon/tools/change-page.ts';
import type { RecoveryControl, RecoverySnapshot } from '../../../daemon/tools/recovery-page.ts';

/**
 * W4-1b, THE MACHINE'S CHANGE WINDOW over a fake site. The site shows a change form on its settings page, takes the typed values and
 * signs in again only with the NEW password. The real Chrome journey is the owner's test; here the window, the host binding, the
 * stops and the "typed once" rules are proved.
 */
const HOST = 'site.example';
const URL_OK = `https://${HOST}/settings/password`;
const OLD = 'old-pass-OLD-1';
const NEW = 'new-pass-NEW-9';

const facts = (host: string, over: Partial<BrowserLoginFacts> = {}): BrowserLoginFacts => ({
  host,
  url: `https://${host}/x`,
  login: false,
  chooser: false,
  passwordForm: false,
  fields: [],
  buttons: [],
  verify: false,
  ...over,
});
const snapshot = (f: BrowserLoginFacts): RecoverySnapshot => ({ facts: f, document: 'doc', names: [] });
const FORM = facts(HOST, {
  accounts: [0],
  passwordForm: true,
  fields: [{ selector: '#old', role: 'password' }],
  change: { kind: 'form', current: '#old', next: '#new', confirm: '#again', limits: { maxLength: 20 } },
});
const LOGIN = facts(HOST, {
  login: true,
  passwordForm: true,
  fields: [
    { selector: '#user', role: 'username' },
    { selector: '#pw', role: 'password' },
  ],
  step: {
    kind: 'login',
    fields: [
      { selector: '#user', role: 'username' },
      { selector: '#pw', role: 'password' },
    ],
  },
});
const HOME = facts(HOST, { url: `https://${HOST}/home`, accounts: [0] });
const CURRENT_SIGN_IN = [
  { selector: '#user', text: 'octo', submit: true },
  { selector: '#pw', text: OLD, submit: true },
];

interface Site {
  readonly ports: MachineChangePorts;
  readonly typed: { selector: string; text: string; submit: boolean }[];
  readonly opened: { url: string; incognito?: true }[];
  readonly closed: string[];
  readonly leases: string[];
}

/** `shows` is what each read of the window answers, in order (the last repeats); `type` is what the page says to a write. */
function site(
  shows: (BrowserLoginFacts | undefined)[][],
  options: {
    type?: 'typed' | 'refused' | 'uncertain';
    off?: boolean;
    refuse?: string;
    open?: boolean;
    picture?: string;
  } = {},
): Site {
  const typed: Site['typed'] = [];
  const opened: Site['opened'] = [];
  const closed: string[] = [];
  const leases: string[] = [];
  let window = -1;
  const reads: (BrowserLoginFacts | undefined)[][] = shows.map(each => [...each]);
  const ports: MachineChangePorts = {
    allowed: async () => options.off !== true,
    open: async ask => {
      opened.push({ url: ask.url, ...(ask.incognito === true ? { incognito: true as const } : {}) });
      window += 1;
      return options.open === false ? undefined : { id: `win${String(window)}`, lifetime: undefined };
    },
    close: async (_ferret, page) => void closed.push(page),
    control: () => ({}) as RecoveryControl,
    pageOf: ask => {
      const at = Number(ask.page.slice(3));
      const page: ChangePage = {
        read: async () => {
          const queue = reads[at] ?? [];
          const next = queue.length > 1 ? queue.shift() : queue[0];
          return next === undefined ? undefined : snapshot(next);
        },
        type: async (_snapshot, values, submit) => {
          for (const value of values) typed.push({ ...value, submit });
          return options.type ?? 'typed';
        },
        navigate: async () => undefined,
        picture: async () => options.picture,
      };
      return page;
    },
    sleep: async () => undefined,
  };
  return { ports, typed, opened, closed, leases };
}

const values = (over: Partial<BrowserChangeValues> = {}): BrowserChangeValues & { readonly seen: unknown[] } => {
  const seen: unknown[] = [];
  return {
    username: async () => 'octo',
    current: async () => OLD,
    next: async limits => {
      seen.push(limits);
      return NEW;
    },
    ...over,
    seen,
  };
};
const ask = (v: BrowserChangeValues, url = URL_OK) => ({ ferret: 'f1', profile: 'work', host: HOST, url, values: v });

describe('the change window', () => {
  it('should type the old, the new and the confirm into the boxes the page states, once, and press the form', async () => {
    const w = site([[LOGIN, HOME, FORM]]);
    const v = values();
    should(await machineChange(w.ports, ask(v))).eql({ status: 'submitted' });
    should(w.typed).eql([
      ...CURRENT_SIGN_IN,
      { selector: '#old', text: OLD, submit: true },
      { selector: '#new', text: NEW, submit: true },
      { selector: '#again', text: NEW, submit: true },
    ]);
    should(v.seen).eql([{ maxLength: 20 }]);
    should(w.opened).eql([{ url: URL_OK, incognito: true }]);
    should(w.closed).eql(['win0']);
    should(w.leases).eql([]);
  });

  it('should type only the new one when the page does not ask for the old', async () => {
    const w = site([[LOGIN, HOME, facts(HOST, { accounts: [0], change: { kind: 'form', next: '#new' } })]]);
    should((await machineChange(w.ports, ask(values()))).status).equal('submitted');
    should(w.typed.map(each => each.selector)).eql(['#user', '#pw', '#new']);
  });

  it("should refuse a page that is not https on the account's own host, opening nothing", async () => {
    for (const url of [
      'http://site.example/x',
      'https://evil.example/x',
      'https://site.example.evil.example/x',
      'https://u:p@site.example/x',
      'nonsense',
    ]) {
      const w = site([[FORM]]);
      const answer = await machineChange(w.ports, ask(values(), url));
      should(answer.status).equal('stopped');
      should(w.opened).eql([]);
    }
    should(boundUrl(URL_OK, HOST)?.host).equal(HOST);
  });

  it('should stop when the page moved to another host, typing nothing and asking for no password', async () => {
    const w = site([[facts('evil.example', { change: { kind: 'form', current: '#old', next: '#new' } })]], {
      picture: 'UElD',
    });
    const v = values({ current: async () => Promise.reject(new Error('must not be asked')) });
    const answer = await machineChange(w.ports, ask(v));
    should(answer).eql({
      status: 'stopped',
      step: 'host',
      why: 'the page moved to another site, so nothing was typed',
      typed: false,
      picture: 'UElD',
    });
    should(w.typed).eql([]);
    should(w.closed).eql(['win0']);
  });

  it("should stop at a page that is no change form, with the machine's picture, typing nothing", async () => {
    const w = site([[facts(HOST)]], { picture: 'UElD' });
    const answer = await machineChange(w.ports, ask(values()));
    should(answer.status === 'stopped' && answer.step).equal('unknown');
    should(answer.status === 'stopped' && answer.picture).equal('UElD');
    should(w.typed).eql([]);
  });

  it("should stop when the site's rules could not be read, making no password", async () => {
    const unreadable = facts(HOST, {
      accounts: [0],
      change: { kind: 'form', next: '#new', limits: { unreadable: true } },
    });
    const w = site([[LOGIN, HOME, unreadable]]);
    const v = values();
    const answer = await machineChange(w.ports, ask(v));
    should(answer.status === 'stopped' && answer.why).match(/rules could not be read/u);
    should(v.seen).eql([]);
    should(w.typed).eql(CURRENT_SIGN_IN);
  });

  it('should stop when no new password could be made, or the account holds no old one', async () => {
    const w = site([[LOGIN, HOME, FORM]]);
    should((await machineChange(w.ports, ask(values({ next: async () => undefined })))).status).equal('stopped');
    should(w.typed).eql(CURRENT_SIGN_IN);
    const none = site([[LOGIN, HOME, FORM]]);
    const answer = await machineChange(none.ports, ask(values({ current: async () => undefined })));
    should(answer.status === 'stopped' && answer.why).match(/holds nothing to type/u);
    should(none.typed).eql([]);
  });

  it('should say the new password may be typed when a write was only partly done', async () => {
    const w = site([[LOGIN, HOME, FORM]], { type: 'uncertain' });
    const answer = await machineChange(w.ports, ask(values()));
    should(answer.status === 'stopped' && answer.typed).be.true();
    should(w.closed).eql(['win0']);
  });

  it('should say nothing was typed when the write was refused', async () => {
    const w = site([[LOGIN, HOME, FORM]], { type: 'refused' });
    const answer = await machineChange(w.ports, ask(values()));
    should(answer.status === 'stopped' && answer.typed).be.false();
  });

  it("should stop with the owner's switch off, with no window, and when the profile's turn is refused", async () => {
    should((await machineChange(site([[FORM]], { off: true }).ports, ask(values()))).status).equal('stopped');
    const none = site([[FORM]], { open: false });
    should((await machineChange(none.ports, ask(values()))).status).equal('stopped');
  });

  it('should close the window and give the turn back when the page cannot be read at all', async () => {
    const w = site([[undefined]]);
    const answer = await machineChange(w.ports, ask(values()));
    should(answer.status).equal('stopped');
    should(w.closed).eql(['win0']);
    should(w.leases).eql([]);
  });
});

const verifyAsk = (over: { username?: string | undefined; password?: string | undefined } = {}) => ({
  ferret: 'f1',
  profile: 'work',
  host: HOST,
  url: `https://${HOST}/`,
  username: async () => ('username' in over ? over.username : 'octo'),
  password: async () => ('password' in over ? over.password : NEW),
});

describe('the fresh sign-in that proves it', () => {
  it('should sign in with the username and the new password in an incognito window, and verify only on a clear site', async () => {
    const w = site([[LOGIN, HOME]]);
    should(await machineVerify(w.ports, verifyAsk())).eql({ status: 'verified' });
    should(w.opened).eql([{ url: `https://${HOST}/`, incognito: true }]);
    should(w.typed).eql([
      { selector: '#user', text: 'octo', submit: true },
      { selector: '#pw', text: NEW, submit: true },
    ]);
    should(w.closed).eql(['win0']);
    // No profile turn is taken for a window that holds none of the profile's session.
    should(w.leases).eql([]);
  });

  it('should handle a split sign-in: the username page, then the password page', async () => {
    const userPage = facts(HOST, {
      login: true,
      fields: [{ selector: '#user', role: 'username' }],
      step: { kind: 'username', fields: [{ selector: '#user', role: 'username' }] },
    });
    const passPage = facts(HOST, {
      login: true,
      passwordForm: true,
      fields: [{ selector: '#pw', role: 'password' }],
      step: { kind: 'password', fields: [{ selector: '#pw', role: 'password' }] },
    });
    const w = site([[userPage, passPage, HOME]]);
    should(await machineVerify(w.ports, verifyAsk())).eql({ status: 'verified' });
    should(w.typed.map(each => each.text)).eql(['octo', NEW]);
  });

  it('should stop, never type the password again, when the site still asks for it', async () => {
    const w = site([[LOGIN, LOGIN]], { picture: 'UElD' });
    const answer = await machineVerify(w.ports, verifyAsk());
    should(answer.status).equal('stopped');
    should(answer.status === 'stopped' && answer.picture).equal('UElD');
    should(w.typed.filter(each => each.text === NEW)).have.length(1);
  });

  it('should stop at a code, a passkey or a screen it cannot read, typing nothing', async () => {
    const code = facts(HOST, {
      fields: [{ selector: '#c', role: 'code' }],
      step: { kind: 'code', fields: [{ selector: '#c', role: 'code' }] },
    });
    const w = site([[code]]);
    const answer = await machineVerify(w.ports, verifyAsk());
    should(answer.status === 'stopped' && answer.why).match(/more than a username and password/u);
    should(w.typed).eql([]);
    const unknown = site([[facts(HOST, { step: { kind: 'unknown', why: 'no-step' } })]]);
    should((await machineVerify(unknown.ports, verifyAsk())).status).equal('stopped');
  });

  it('should stop when the account holds nothing to type, and when the site is another host', async () => {
    const w = site([[LOGIN]]);
    should((await machineVerify(w.ports, verifyAsk({ password: undefined }))).status).equal('stopped');
    const elsewhere = site([[facts('evil.example', { step: LOGIN.step as never, fields: LOGIN.fields })]]);
    const answer = await machineVerify(elsewhere.ports, verifyAsk());
    should(answer.status === 'stopped' && answer.step).equal('host');
    should(elsewhere.typed).eql([]);
  });

  it("should refuse an address that is not https on the account's host", async () => {
    const w = site([[LOGIN]]);
    const answer = await machineVerify(w.ports, { ...verifyAsk(), url: 'https://evil.example/' });
    should(answer.status).equal('stopped');
    should(w.opened).eql([]);
  });
});

describe('the page seam (changePageOf)', () => {
  const ORIGIN = 'https://site.example';
  function seam(over: { observe?: unknown; type?: string; top?: string; facts?: BrowserLoginFacts } = {}) {
    const wrote: unknown[] = [];
    const ops: unknown[] = [];
    const lifetime = new PageLifetime();
    const liveFacts = over.facts ?? FORM;
    const guarded = {
      document: async () => 'doc',
      host: async () => HOST,
      origin: async () => over.top ?? ORIGIN,
      login: async () => liveFacts,
    };
    const browser = {
      pageLifetime: () => lifetime,
      status: async () => ({ pages: [{ id: 'win0', identity: 'work' }] }),
      actOnPage: async (
        _session: unknown,
        _page: unknown,
        _action: unknown,
        guard?: (page: typeof guarded) => Promise<unknown>,
      ) => {
        const after = await guard?.(guarded);
        if (typeof after === 'function') await after(guarded);
        return { result: {} };
      },
    };
    const adapter = {
      observe: async () =>
        over.observe ?? {
          ok: true,
          facts: {
            kind: 'page',
            pageId: 'win0',
            origin: ORIGIN,
            secure: true,
            navigationId: 'doc',
            fields: [0, 1, 2].map(index => ({
              fieldId: 'box' + String(index),
              frameOrigin: ORIGIN,
              field: { formActionOriginDigest: createHash('sha256').update(ORIGIN).digest('hex') },
            })),
          },
        },
      type: async (
        _ferret: unknown,
        _target: unknown,
        typedValues: unknown,
        submit: boolean,
        expected: { sessionAccount?: string },
      ) => {
        if (liveFacts.change?.kind === 'form') should(expected.sessionAccount).equal('octo');
        wrote.push({ typedValues, submit });
        return over.type ?? 'typed';
      },
    };
    const act = async (_target: unknown, op: unknown, work: () => Promise<unknown>) => {
      ops.push(op);
      return { ok: true, value: await work() };
    };
    const page = changePageOf({ browser: browser as never, act: act as never, adapter: adapter as never })(
      { ferret: 'f1', page: 'win0', identity: 'work', host: HOST, url: URL_OK },
      { lifetime, guard: () => undefined } as unknown as RecoveryControl,
    );
    return { page, wrote, ops };
  }
  it('binds the original read and writes its exact document and nodes through the input target', async () => {
    const w = seam();
    const original = await w.page.read(['octo']);
    should(original).not.be.undefined();
    should(
      await w.page.type(
        original as RecoverySnapshot,
        [
          { selector: '#old', text: OLD },
          { selector: '#new', text: NEW },
        ],
        true,
      ),
    ).equal('typed');
    should(w.wrote).eql([
      {
        typedValues: [
          { field: 'box0', text: OLD },
          { field: 'box1', text: NEW },
        ],
        submit: true,
      },
    ]);
    await w.page.navigate(URL_OK);
    should(w.ops.at(-1)).equal('navigate');
    should(await w.page.navigate('https://evil.example').catch(() => 'refused')).equal('refused');
  });
  it('refuses missing, foreign, unverified and replaced form destinations before typing', async () => {
    for (const observe of [
      { ok: false },
      { ok: true, facts: { kind: 'secret' } },
      { ok: true, facts: { kind: 'page', origin: 'https://evil.example' } },
      { ok: true, facts: { kind: 'page', origin: ORIGIN, navigationId: 'replacement' } },
      {
        ok: true,
        facts: {
          kind: 'page',
          origin: ORIGIN,
          navigationId: 'doc',
          secure: true,
          fields: [0, 1, 2].map(() => ({ frameOrigin: ORIGIN, field: {} })),
        },
      },
    ]) {
      const w = seam({ observe });
      should(await w.page.read(['octo'])).be.undefined();
      should(await w.page.type(snapshot(FORM), [{ selector: '#new', text: NEW }], true)).equal('refused');
      should(w.wrote).eql([]);
    }
    should(await seam({ top: 'https://evil.example' }).page.read()).be.undefined();
    should(await seam({ facts: HOME }).page.read()).not.be.undefined();
  });
  it('preserves uncertain outcomes and refuses stale selectors or a snapshot from another read', async () => {
    for (const type of ['uncertain', 'target_changed']) {
      const w = seam({ type });
      const original = await w.page.read(['octo']);
      should(await w.page.type(original as RecoverySnapshot, [{ selector: '#new', text: NEW }], true)).equal(
        type === 'uncertain' ? 'uncertain' : 'refused',
      );
      should(await w.page.type(original as RecoverySnapshot, [{ selector: '#unread', text: NEW }], true)).equal(
        'refused',
      );
      should(await w.page.type(original as RecoverySnapshot, [], true)).equal('refused');
    }
  });
});

describe('a window that breaks under the machine', () => {
  it("should stop with the machine's own words, closing nothing it did not open", async () => {
    const w = site([[FORM]]);
    const broken: MachineChangePorts = { ...w.ports, open: async () => Promise.reject(new Error('no browser')) };
    const answer = await machineChange(broken, ask(values()));
    should(answer.status).equal('stopped');
    should(w.typed).eql([]);
  });
});

describe('the page behind the well-known address', () => {
  const NOT_A_FORM = facts(HOST, { url: `https://${HOST}/.well-known/change-password` });
  const withFallback = (w: Site, fallback?: string) =>
    machineChange(w.ports, {
      ...ask(values(), `https://${HOST}/.well-known/change-password`),
      ...(fallback === undefined ? {} : { fallback }),
    });

  it('should try the recorded page in a second window when the first is no change form, typing nothing in the first', async () => {
    const w = site([[NOT_A_FORM], [LOGIN, HOME, FORM]]);
    should(await withFallback(w, URL_OK)).eql({ status: 'submitted' });
    should(w.opened.map(each => each.url)).eql([`https://${HOST}/.well-known/change-password`, URL_OK]);
    should(w.closed).eql(['win0', 'win1']);
    should(w.typed.map(each => each.selector)).eql(['#user', '#pw', '#old', '#new', '#again']);
  });

  it('should say no form was found, and try nothing more, when none is recorded', async () => {
    const w = site([[NOT_A_FORM]]);
    const answer = await withFallback(w);
    should(answer.status === 'stopped' && answer.noForm).be.true();
    should(w.opened).have.length(1);
    should(w.typed).eql([]);
  });

  it('should try the recorded page when the well-known one leaves the site, and give up when that fails too', async () => {
    const away = site([[facts('evil.example', { change: FORM.change })], [NOT_A_FORM]]);
    const answer = await withFallback(away, URL_OK);
    should(answer.status).equal('stopped');
    should(away.opened).have.length(1);
    should(away.typed).eql([]);
  });

  it('should not try another page after a stop that is not about the form', async () => {
    const w = site([[FORM]], { type: 'refused' });
    const answer = await withFallback(w, URL_OK);
    should(answer.status === 'stopped' && answer.noForm).be.undefined();
    should(w.opened).have.length(1);
  });
});

describe('a page that breaks under the machine', () => {
  it("should stop with the machine's own words and still close the window and give the turn back", async () => {
    const w = site([[FORM]]);
    const broken: MachineChangePorts = {
      ...w.ports,
      pageOf: () => {
        throw new Error('the page is gone');
      },
    };
    const answer = await machineChange(broken, ask(values()));
    should(answer.status).equal('stopped');
    should(w.closed).eql(['win0']);
    should(w.leases).eql([]);
  });
});

describe('password change security regressions', () => {
  it('does not accept account markup on a change form before this fresh context has submitted the current password', async () => {
    const w = site([[FORM]]);
    const v = values();
    const stopped = await machineChange(w.ports, ask(v));
    should(stopped.status).equal('stopped');
    should(stopped.status === 'stopped' && stopped.why).match(
      /change the password on the site yourself, then update the account/u,
    );
    should(w.typed).eql([]);
    should(v.seen).eql([]);
  });
  it('leaves a public or error landing pending after password submission', async () => {
    const w = site([[LOGIN, facts(HOST)]]);
    should((await machineVerify(w.ports, verifyAsk())).status).equal('stopped');
  });
  it('never verifies a username-only step that lands on a clear public page', async () => {
    const user = facts(HOST, {
      login: true,
      fields: [{ selector: '#user', role: 'username' }],
      step: { kind: 'username', fields: [{ selector: '#user', role: 'username' }] },
    });
    const w = site([[user, HOME]]);
    should((await machineVerify(w.ports, verifyAsk())).status).equal('stopped');
    should(w.typed.some(value => value.text === NEW)).be.false();
  });
  it('refuses a change form without proof of the approved signed-in account', async () => {
    const w = site([[LOGIN, HOME, { ...FORM, accounts: [] }]]);
    should((await machineChange(w.ports, ask(values()))).status).equal('stopped');
    should(w.typed).eql(CURRENT_SIGN_IN);
  });
  it('stops entirely after an off-origin redirect instead of opening a fallback', async () => {
    const w = site([[facts('evil.example', { change: FORM.change })], [FORM]]);
    await machineChange(w.ports, { ...ask(values()), fallback: URL_OK });
    should(w.opened).have.length(1);
    should(w.typed).eql([]);
  });
  it('refuses a re-observed form from a different document', async () => {
    let wrote = false;
    const a = {
      observe: async () => ({
        ok: true,
        facts: { kind: 'page', origin: 'https://site.example', navigationId: 'replacement', fields: [] },
      }),
      type: async () => {
        wrote = true;
        return 'typed';
      },
    };
    const page = changePageOf({
      browser: {} as never,
      act: (async () => ({ ok: true })) as never,
      adapter: a as never,
    })({ ferret: 'f1', page: 'win0', identity: 'work', host: HOST, url: URL_OK }, {} as RecoveryControl);
    should(await page.type(snapshot(FORM), [{ selector: '#new', text: NEW }], true)).equal('refused');
    should(wrote).be.false();
  });
});

it('establishes the approved account with its current password in the fresh change context before changing it', async () => {
  const w = site([[LOGIN, HOME, FORM]]);
  should(await machineChange(w.ports, ask(values()))).eql({ status: 'submitted' });
  should(w.opened[0]?.incognito).be.true();
  should(w.typed.map(value => value.text)).eql(['octo', OLD, OLD, NEW, NEW]);
});

it('rejects missing account names and an authenticated landing for another account', async () => {
  const missing = site([[LOGIN, HOME]]);
  should((await machineVerify(missing.ports, verifyAsk({ username: undefined }))).status).equal('stopped');
  should(missing.opened).eql([]);
  const other = site([[LOGIN, { ...HOME, accounts: [1] }]]);
  should((await machineVerify(other.ports, verifyAsk())).status).equal('stopped');
});

it('stops when the change form cannot be read safely instead of trying a fallback', async () => {
  const w = site([[undefined], [FORM]]);
  const answer = await machineChange(w.ports, { ...ask(values()), fallback: URL_OK });
  should(answer.status).equal('stopped');
  should(w.opened).have.length(1);
  should(w.typed).eql([]);
});
