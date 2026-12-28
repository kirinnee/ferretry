import { afterEach, describe, expect, it } from 'bun:test';
import { harnessPromptCardsOf } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { goOnId } from '../../../app/lib/ferret-login.ts';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { FerretSignInPanel, needsInputOf } from '../../../app/views/ferret-sign-in-panel.tsx';
import { ShowSignInPanel } from '../../../app/views/show-sign-in-panel.tsx';
import { LoginChanged, LoginSignedIn } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, type Mounted, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { claudeFlow } from './support/harness-login.ts';
import { typeInto } from './support/typing.ts';

const FERRET = 'GET /v1/ferrets/:ferretId';
const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';
const LIST = 'GET /v1/logins';
const START = 'POST /v1/logins/sign-in';
const FLOW = 'GET /v1/logins/sign-in/:flowId';
const CODE = 'POST /v1/logins/sign-in/:flowId';
const SEND = 'POST /v1/ferrets/:ferretId/send';
const RESUME = 'POST /v1/ferrets/:ferretId/resume';
const RESTART = 'POST /v1/restarts';
const QUEUE = 'GET /v1/restarts';
const FIRST = '2026-11-01T10:00:00.000Z';
const LATER = '2026-11-01T12:00:00.000Z';
const SECRETS = 'POST /v1/secrets';
const GRANTS = 'GET /v1/grants';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const SHUT = { capabilities: [{ capability: 'fleet', use: true, configure: false, configureRefusal: 'not-granted' }] };

const ENDED = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'refresh_expired',
  explanation: 'The sign-in ended.',
  lastCheckInconclusive: false,
};
const CHECKING = { ...ENDED, word: 'checking', label: 'Checking', reason: 'check_in_flight' };
const good = (extra: Record<string, unknown> = {}) =>
  login({ id: 'claude-work', label: 'work', email: undefined, usedBy: ['work'], ...extra });
const ended = (extra: Record<string, unknown> = {}) => good({ status: ENDED, ...extra });

const refusal = (message: string, status: number, code: string): Error =>
  Object.assign(new Error(message), { status, code });

/** The daemon of one computer: what it answers now, the writes it got, and its two wake-ups. */
const world = (ferret: Record<string, unknown> = {}, first = ended()) => {
  const calls: Call[] = [];
  const listeners = new Set<{ readonly name: string; readonly run: (payload: never) => void }>();
  const summaries = new Map<string, unknown>();
  const at = {
    list: loginList(first),
    prompt: {} as unknown,
    grants: OPEN as unknown,
    routes: {} as Record<string, unknown>,
  };
  const put = (id: string, over: Record<string, unknown>): void => {
    summaries.set(id, ferretSummary({ id, login: 'claude-work', runtime: 'work', ...over }));
  };
  put('f1', ferret);
  const answers: Record<string, unknown> = {
    [FERRET]: (call: Call) => summaries.get(call.params?.ferretId ?? '') ?? refusal('no such ferret', 404, 'none'),
    [PROMPT]: () => at.prompt,
    [LIST]: () => at.list,
    [GRANTS]: () => at.grants,
  };
  const client = {
    ...scripted(
      new Proxy(
        {},
        {
          has: (_, key) => String(key) in at.routes || String(key) in answers,
          get: (_, key) => at.routes[String(key)] ?? answers[String(key)],
        },
      ) as Record<string, unknown>,
      calls,
    ),
    subscribe: (event: { readonly name: string }, run: (payload: never) => void) => {
      const entry = { name: event.name, run };
      listeners.add(entry);
      return () => listeners.delete(entry);
    },
  } as unknown as Pick<PluginClient, 'call' | 'subscribe'>;
  const tell = async (name: string, payload: unknown): Promise<void> => {
    await interact(() => {
      for (const each of [...listeners]) if (each.name === name) each.run(payload as never);
    });
    await settle();
  };
  return {
    at,
    calls,
    client,
    put,
    /** One store per computer, as the app shares it between the chats on screen; its reads wait for nothing. */
    store: new HomeLogins(
      client,
      {
        now: () => Date.now(),
        schedule: run => {
          const timer = setTimeout(run, 0);
          return () => clearTimeout(timer);
        },
      },
      undefined,
    ),
    ferretMoved: async (over: Record<string, unknown>, id = 'f1') => {
      put(id, over);
      await tell(FerretsChanged.name, { ferret: id, generation: 1 });
    },
    loginMoved: async (next: ReturnType<typeof good>) => {
      at.list = loginList(next);
      await tell(LoginChanged.name, { loginId: 'claude-work', change: 'status' });
    },
    signedIn: async (next = good()) => {
      at.list = loginList(next);
      await tell(LoginSignedIn.name, {});
    },
    writes: () => calls.filter(call => !call.route.startsWith('GET ')),
  };
};

const settle = async (): Promise<void> => {
  for (let slice = 0; slice < 4; slice += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
};
const until = async (reached: () => boolean, what: string): Promise<void> => {
  for (let slice = 0; slice < 300 && !reached(); slice += 1)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!reached()) throw new Error(`never happened: ${what}`);
};

type World = ReturnType<typeof world>;
const show = async (w: World, props: Partial<Parameters<typeof FerretSignInPanel>[0]> = {}): Promise<Mounted> => {
  const view = await mount(
    <FerretSignInPanel client={w.client} ferret="f1" store={w.store} answerMs={40} pollMs={10} {...props} />,
  );
  await settle();
  return view;
};
const card = (view: Mounted): HTMLElement | null => view.container.querySelector('[data-ferret-sign-in]');
const kind = (view: Mounted): string | null => card(view)?.getAttribute('data-ferret-sign-in') ?? null;
const button = (view: Mounted, label: string): HTMLButtonElement | undefined =>
  Array.from(view.container.querySelectorAll('button')).find(each => each.textContent?.trim() === label);
const press = async (view: Mounted, label: string): Promise<void> => {
  const target = must(button(view, label), `the "${label}" button`);
  await interact(() => target.click());
  await settle();
};

/** Another device or another tab on the same computer: its own client, and nothing of what the first one remembers. */
const another = (w: World): World => ({ ...w, client: { ...w.client } });
const sendIds = (w: World): string[] =>
  w
    .writes()
    .filter(call => call.route === SEND)
    .map(call => (call.body as { readonly sendId: string }).sendId);
const requestIds = (w: World): (string | undefined)[] =>
  w
    .writes()
    .filter(call => call.route === RESTART)
    .map(call => call.headers?.['x-fy-request-id']);

describe('the sign-in card above a chat’s message box', () => {
  afterEach(() => sessionStorage.clear());

  it('draws nothing for a ferret on a good login, for no ferret, and for one that is done', async () => {
    const w = world({}, good());
    expect(card(await show(w))).toBeNull();
    expect(card(await show(w, { ferret: undefined as never }))).toBeNull();
    const done = world({ state: 'stopped', cause: { kind: 'completed' } });
    expect(card(await show(done))).toBeNull();
    // A ferret that asks for no login does not even cost the read of the logins.
    expect(done.calls.map(call => call.route)).toEqual([FERRET]);
  });

  it('says it by itself, in one line with one button, and starts nothing', async () => {
    const w = world();
    const view = await show(w);
    expect(kind(view)).toBe('needs');
    expect(card(view)?.textContent).toContain('needs signing in again');
    expect(view.container.querySelectorAll('button')).toHaveLength(1);
    await settle();
    expect(w.writes()).toEqual([]);
    expect(harnessPromptCardsOf('f1')).toEqual([
      { kind: 'login', prompt: 'sign-in' },
      { kind: 'sign-in', prompt: 'claude-work' },
    ]);
  });

  it('starts no sign-in when the chat is opened again, on this page or another', async () => {
    const w = world();
    const first = await show(w);
    await first.unmount();
    expect(harnessPromptCardsOf('f1')).toEqual([]);
    const again = await show(w);
    const elsewhere = await show({ ...w, client: { ...w.client } });
    expect([kind(again), kind(elsewhere)]).toEqual(['needs', 'needs']);
    expect(w.writes()).toEqual([]);
  });

  it('signs in here, then tells the ferret to go on once, on the person’s press only', async () => {
    const w = world();
    const flow = { ...claudeFlow('awaiting-code'), loginId: 'claude-work' };
    w.at.routes = {
      [START]: flow,
      [FLOW]: flow,
      [CODE]: () => {
        w.at.list = loginList(good());
        return { outcome: 'accepted', flow: { ...claudeFlow('complete'), loginId: 'claude-work' } };
      },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { answerMs: 60_000 });
    await press(view, 'Sign in');
    expect(w.writes().map(call => call.route)).toEqual([START]);
    const code = 'made-up-code-4711';
    await typeInto(must(view.container.querySelector('input'), 'the code box'), code);
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-sign-in-check]'), 'Check').click(),
    );
    await until(() => kind(view) === 'go-on', 'the login works again');
    expect(w.writes().filter(call => call.route === SEND)).toEqual([]);

    await press(view, 'Go on');
    const sent = w.writes().filter(call => call.route === SEND);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      params: { ferretId: 'f1' },
      body: { message: 'The login claude-work is signed in again. Go on from where you stopped.' },
    });
    // The code went to the sign-in and nowhere else.
    expect(w.calls.filter(call => JSON.stringify(call.body ?? null).includes(code)).map(call => call.route)).toEqual([
      CODE,
    ]);
    expect(kind(view)).toBe('told');
    expect(button(view, 'Go on')).toBeUndefined();

    await w.ferretMoved({ state: 'working' });
    await w.ferretMoved({ state: 'idle' });
    expect(card(view)).toBeNull();
  });

  it('a check of the login keeps the open box and what was typed in it, and calls nothing signed in', async () => {
    const w = world({}, ended({ signInCounter: 1 }));
    const flow = { ...claudeFlow('awaiting-code'), loginId: 'claude-work' };
    w.at.routes = { [START]: flow, [FLOW]: flow };
    const view = await show(w);
    await press(view, 'Sign in');
    const field = must(view.container.querySelector('input'), 'the code field');
    await typeInto(field, 'half a code');
    await w.loginMoved(good({ status: CHECKING, signInCounter: 1 }));
    expect(kind(view)).toBe('needs');
    expect(view.container.querySelector('input')).toBe(field);
    expect(field.value).toBe('half a code');
    // Signed in, and checked once more right after it: that one is known to work, so the card goes straight on.
    await w.signedIn(good({ status: CHECKING, signInCounter: 2 }));
    expect(kind(view)).toBe('go-on');
  });

  it('says nothing about a login that is checked when the chat opens, and looks again until it is known', async () => {
    const stopped = { state: 'stopped', cause: { kind: 'login_ended' } };
    const w = world(stopped, good({ status: CHECKING }));
    const view = await show(w);
    expect(card(view)).toBeNull();
    w.at.list = loginList(ended());
    await until(() => kind(view) === 'needs', 'the card, without an event');
    expect(w.writes()).toEqual([]);
  });

  it('opens the small form: the card’s own title is the only one on screen, and what the sign-in covers comes last', async () => {
    const w = world();
    const flow = { ...claudeFlow('awaiting-code'), loginId: 'claude-work' };
    w.at.routes = { [START]: flow, [FLOW]: flow };
    const view = await show(w);
    await press(view, 'Sign in');
    const form = must(view.container.querySelector('[data-claude-login]'), 'the sign-in');
    expect(must(form.querySelector('header'), 'its heading').className).toBe('sr-only');
    expect(form.className).not.toContain('kt-panel');
    expect(form.querySelector('.fy-sd-layout')?.hasAttribute('data-compact')).toBe(true);
    const covers = must(form.querySelector('[data-sign-in-coverage]'), 'what it covers');
    expect(covers.textContent).toContain('The login is kept on');
    expect(form.querySelector('[data-sign-in-code]')?.compareDocumentPosition(covers)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(form.textContent?.split('The login is kept on')).toHaveLength(2);
  });

  it('starts no sign-in by itself when the login ends again after it was signed in here', async () => {
    const w = world();
    const flow = { ...claudeFlow('awaiting-code'), loginId: 'claude-work' };
    w.at.routes = { [START]: flow, [FLOW]: flow };
    const view = await show(w);
    await press(view, 'Sign in');
    await w.signedIn();
    expect(kind(view)).toBe('go-on');
    await w.signedIn(ended());
    expect(kind(view)).toBe('needs');
    expect(view.container.querySelector('[data-login-sign-in]')).toBeNull();
    expect(w.writes().map(call => call.route)).toEqual([START]);
  });

  it('starts a ferret that stopped with its login, and offers it after a reload too', async () => {
    const w = world({ state: 'stopped', cause: { kind: 'login_ended' } }, good());
    w.at.routes = { [RESUME]: { id: 'f1' } };
    const view = await show(w);
    expect(kind(view)).toBe('go-on');
    expect(w.writes()).toEqual([]);
    await press(view, 'Go on');
    expect(w.writes()).toMatchObject([{ route: RESUME, params: { ferretId: 'f1' } }]);
    await w.ferretMoved({ state: 'working' });
    expect(card(view)).toBeNull();
  });

  it('is reported only while it is on screen, so the tool’s own “sign-in ended” card never stands back for nothing', async () => {
    const w = world({}, good());
    const reported = (): number => harnessPromptCardsOf('f1').filter(each => each.kind === 'login').length;
    const view = await show(w);
    expect([card(view), reported()]).toEqual([null, 0]);
    w.at.prompt = { dialog: { kind: 'login-ended', title: 'Login expired' } };
    await view.unmount();
    const asked = await show(w, { toolAsks: 'Login expired' });
    expect([kind(asked), reported()]).toEqual(['go-on', 1]);
    w.at.prompt = {};
    await w.ferretMoved({ state: 'working' });
    expect([card(asked), reported()]).toEqual([null, 0]);
    // The logins can not be read: this card has nothing to show, and says so by not being reported.
    const blind = world();
    blind.at.list = refusal('no', 503, 'unavailable') as never;
    expect([card(await show(blind)), reported()]).toEqual([null, 0]);
  });

  it('one sign-in moves the card of every ferret on that login, and starts none of them', async () => {
    const w = world();
    w.put('f2', { state: 'stopped', cause: { kind: 'login_ended' } });
    w.put('f3', { login: 'other', runtime: 'other' });
    w.at.list = loginList(ended(), ended({ id: 'other', label: 'other', usedBy: ['other'] }));
    const [one, two, three] = [await show(w), await show(w, { ferret: 'f2' }), await show(w, { ferret: 'f3' })];
    expect([kind(one), kind(two), kind(three)]).toEqual(['needs', 'needs', 'needs']);
    w.at.list = loginList(good(), ended({ id: 'other', label: 'other', usedBy: ['other'] }));
    await w.ferretMoved({});
    await interact(() => w.store.again());
    await settle();
    expect([kind(one), kind(two), kind(three)]).toEqual(['go-on', 'go-on', 'needs']);
    expect(w.writes()).toEqual([]);
  });

  it('offers a restart, never the same message again, when the tool ends the same way after it was told', async () => {
    const w = world({}, good());
    w.at.prompt = { turnState: 'needs-input', dialog: { kind: 'login-ended', title: 'Login expired' } };
    w.at.routes = {
      [SEND]: { ferret: 'f1', disposition: 'sent' },
      [RESTART]: { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] },
    };
    const view = await show(w, { toolAsks: 'Login expired' });
    expect(kind(view)).toBe('go-on');
    await press(view, 'Go on');
    await w.ferretMoved({ state: 'working' });
    await w.ferretMoved({ state: 'idle' });
    expect(kind(view)).toBe('stuck');
    expect(button(view, 'Go on')).toBeUndefined();
    await press(view, 'Restart and go on');
    expect(w.writes().map(call => call.route)).toEqual([SEND, RESTART, SEND]);
    expect(w.writes()[1]?.body).toEqual({ scope: 'ids', ids: ['f1'], when: 'now' });
  });

  it('counts silence as the answer after a while: the line is still there, so a restart is offered', async () => {
    const w = world({}, good());
    w.at.prompt = { dialog: { kind: 'login-ended', title: 'Login expired' } };
    w.at.routes = { [SEND]: { ferret: 'f1', disposition: 'sent' } };
    const view = await show(w, { toolAsks: 'Login expired' });
    await press(view, 'Go on');
    await until(() => kind(view) === 'stuck', 'the silence counted');
  });

  it('says why a press did not go, keeps the button, and sends a lost message as the same one', async () => {
    const w = world({ state: 'idle' }, good());
    w.at.prompt = { dialog: { kind: 'login-ended', title: 'Login expired' } };
    let answer: unknown = Object.assign(new Error('gone'), { name: 'RelaySessionError' });
    w.at.routes = { [SEND]: () => answer };
    const view = await show(w, { toolAsks: 'Login expired', answerMs: 60_000 });
    await press(view, 'Go on');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('It may still have done it');
    answer = refusal('This ferret is waiting for an answer.', 409, 'send_refused');
    await press(view, 'Go on');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('This ferret is waiting for an answer.');
    answer = { ferret: 'f1', disposition: 'sent' };
    await press(view, 'Go on');
    const ids = w.writes().map(call => (call.body as { readonly sendId: string }).sendId);
    // A refused one was taken back by the machine, so the same id may be sent again.
    expect(new Set(ids).size).toBe(1);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('a press twice in one moment is one message', async () => {
    const w = world({}, good());
    w.at.prompt = { dialog: { kind: 'login-ended', title: 'Login expired' } };
    w.at.routes = { [SEND]: { ferret: 'f1', disposition: 'sent' } };
    const view = await show(w, { toolAsks: 'Login expired' });
    const target = must(button(view, 'Go on'), 'the button');
    await interact(() => {
      target.click();
      target.click();
    });
    await settle();
    expect(w.writes()).toHaveLength(1);
  });

  it('two devices press one and the same message, and a later end of the login is another one', async () => {
    const w = world({ stateAt: FIRST }, good());
    w.at.prompt = { dialog: { kind: 'login-ended', title: 'Login expired' } };
    w.at.routes = { [SEND]: { ferret: 'f1', disposition: 'sent' } };
    const [phone, desk] = [
      await show(w, { toolAsks: 'Login expired', answerMs: 60_000 }),
      await show(another(w), { toolAsks: 'Login expired', answerMs: 60_000 }),
    ];
    await press(phone, 'Go on');
    await press(desk, 'Go on');
    expect(sendIds(w)).toHaveLength(2);
    expect(new Set(sendIds(w)).size).toBe(1);

    await phone.unmount();
    await desk.unmount();
    w.put('f1', { stateAt: LATER });
    await press(await show(another(w), { toolAsks: 'Login expired' }), 'Go on');
    expect(new Set(sendIds(w)).size).toBe(2);
  });

  it('two devices restart a ferret by one and the same request, and tell it once', async () => {
    const w = world({ harness: 'codex', stateAt: FIRST });
    w.at.routes = {
      [RESTART]: { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const [phone, desk] = [await show(w), await show(another(w))];
    await w.signedIn();
    // The other device was looked at last, before the ferret was started again: it still presses the same thing.
    await press(phone, 'Restart and go on');
    await press(desk, 'Restart and go on');
    expect(requestIds(w)).toHaveLength(2);
    expect(new Set(requestIds(w)).size).toBe(1);
    expect(new Set(sendIds(w)).size).toBe(1);
  });

  it('a restart that waits is one step: it says so, and the message goes once when it is done', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [QUEUE]: { outdated: [], queued: [{ id: 'f1' }] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { restartLookMs: 20, answerMs: 60_000 });
    await w.signedIn();
    // It says that it restarts before the press, not after it.
    expect(button(view, 'Go on')).toBeUndefined();
    await press(view, 'Restart and go on');
    expect(kind(view)).toBe('restarting');
    expect(card(view)?.textContent).toContain('Then it goes on.');
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await w.ferretMoved({ harness: 'codex', launchCount: 2, state: 'starting' });
    expect([kind(view), sendIds(w).length]).toEqual(['restarting', 0]);
    await w.ferretMoved({ harness: 'codex', launchCount: 2 });
    await settle();
    expect(w.writes().map(call => call.route)).toEqual([RESTART, SEND]);
    expect(kind(view)).toBe('told');
    await w.ferretMoved({ harness: 'codex', launchCount: 2, state: 'working' });
    await w.ferretMoved({ harness: 'codex', launchCount: 2 });
    expect(card(view)).toBeNull();
    expect(sendIds(w)).toHaveLength(1);
  });

  it('a reload while a restart waits shows the button again, and sends nothing by itself', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    noteClientDaemon(w.client, 'one-computer');
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const first = await show(w);
    await w.signedIn();
    await press(first, 'Restart and go on');
    await first.unmount();

    const reloaded = another(w);
    noteClientDaemon(reloaded.client, 'one-computer');
    const second = await show(reloaded);
    expect(button(second, 'Restart and go on')).toBeDefined();
    await press(second, 'Restart and go on');
    // The same request: the machine answers it from what it knows, or finds the ferret in its queue already.
    expect(new Set(requestIds(w)).size).toBe(1);
    await second.unmount();

    // It was restarted while nobody looked: what is left is the message, on a press.
    w.put('f1', { harness: 'codex', launchCount: 2, stateAt: LATER });
    const later = another(w);
    noteClientDaemon(later.client, 'one-computer');
    const third = await show(later);
    await settle();
    expect(sendIds(w)).toEqual([]);
    await press(third, 'Go on');
    expect(sendIds(w)).toHaveLength(1);
    expect(requestIds(w)).toHaveLength(2);
  });

  it('two ferrets on one login are each told once, by an id of their own', async () => {
    const codex = { harness: 'codex', stateAt: FIRST };
    const w = world(codex);
    w.put('f2', codex);
    w.at.routes = {
      [RESTART]: (call: Call) => {
        const [id] = (call.body as { readonly ids: string[] }).ids;
        return { restarted: [{ id }], queued: [], skipped: [], failed: [] };
      },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const views = [await show(w), await show(w, { ferret: 'f2' })];
    await w.signedIn();
    for (const view of views) await press(view, 'Restart and go on');
    expect(new Set(requestIds(w)).size).toBe(2);
    expect(new Set(sendIds(w)).size).toBe(2);
    expect(w.writes().flatMap(call => (call.route === SEND ? [call.params?.ferretId] : []))).toEqual(['f1', 'f2']);
  });

  it('the login’s own sign-in counter is the recovery, wherever the ferret stood when a device looked', async () => {
    const w = world({ stateAt: FIRST });
    w.at.routes = { [SEND]: { ferret: 'f1', disposition: 'sent' } };
    const [phone, desk] = [await show(w, { answerMs: 60_000 }), await show(another(w), { answerMs: 60_000 })];
    await w.signedIn(good({ signInCounter: 4 }));
    await press(phone, 'Go on');
    await w.ferretMoved({ stateAt: LATER });
    await press(desk, 'Go on');
    expect([sendIds(w).length, new Set(sendIds(w)).size]).toEqual([2, 1]);
    // It ends again: the next "Go on" is another message.
    await w.signedIn(ended({ signInCounter: 4 }));
    await w.signedIn(good({ signInCounter: 5 }));
    await press(phone, 'Go on');
    expect(new Set(sendIds(w)).size).toBe(2);
  });

  it('a restart that was waited for sends nothing by itself when the login was signed in again meanwhile', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { answerMs: 60_000 });
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    await w.signedIn(ended({ signInCounter: 4 }));
    expect(kind(view)).toBe('needs');
    await w.signedIn(good({ signInCounter: 5 }));
    await w.ferretMoved({ harness: 'codex', launchCount: 2 });
    await settle();
    expect(sendIds(w)).toEqual([]);
    await press(view, 'Go on');
    expect(sendIds(w)).toHaveLength(1);
    expect(requestIds(w)).toHaveLength(1);
  });

  it('a restart that was done at once sends nothing by itself either when the login is another recovery by then', async () => {
    const w = world({ harness: 'codex' });
    w.at.routes = {
      [RESTART]: async () => {
        w.at.list = loginList(good({ signInCounter: 5 }));
        await w.store.again();
        await new Promise(resolve => setTimeout(resolve, 30));
        return { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] };
      },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { answerMs: 60_000 });
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    await until(() => button(view, 'Go on') !== undefined, 'the button is back');
    expect(sendIds(w)).toEqual([]);
    await press(view, 'Go on');
    expect(sendIds(w)).toEqual([`${await goOnId('f1', { id: 'claude-work' as never }, '5')}-restarted`]);
    expect(requestIds(w)).toHaveLength(1);
  });

  const OFF = { disabled: { source: 'login' } };
  it('a login switched off while a restart waits calls the message off, also when it is switched on again', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w);
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    expect(kind(view)).toBe('restarting');
    await w.signedIn(good({ signInCounter: 4, ...OFF }));
    expect(card(view)).toBeNull();
    await w.ferretMoved({ harness: 'codex', launchCount: 2 });
    await w.signedIn(good({ signInCounter: 4 }));
    await settle();
    expect(sendIds(w)).toEqual([]);
  });

  it('a login switched off while a restart is done at once is told nothing', async () => {
    const w = world({ harness: 'codex' });
    w.at.routes = {
      [RESTART]: async () => {
        w.at.list = loginList(good({ signInCounter: 4, ...OFF }));
        return { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] };
      },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { answerMs: 60_000 });
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    expect(requestIds(w)).toHaveLength(1);
    expect(sendIds(w)).toEqual([]);
    await w.signedIn(w.at.list.logins[0] as never);
    expect(card(view)).toBeNull();
  });

  it('a ferret that is over by the time its restart is done at once is told nothing', async () => {
    const w = world({ harness: 'codex' });
    w.at.routes = {
      [RESTART]: () => {
        w.put('f1', { harness: 'codex', finishedAt: LATER });
        return { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] };
      },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { answerMs: 60_000 });
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    expect(requestIds(w)).toHaveLength(1);
    expect(sendIds(w)).toEqual([]);
  });

  it('a computer that can not be read right before the message is said, and the button sends it', async () => {
    const w = world({ harness: 'codex' });
    w.at.routes = {
      [RESTART]: () => {
        w.at.routes[LIST] = refusal('The computer did not answer.', 503, 'unavailable');
        return { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] };
      },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w, { answerMs: 60_000 });
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    expect(sendIds(w)).toEqual([]);
    expect(card(view)?.textContent).toContain('The computer did not answer.');
    delete w.at.routes[LIST];
    await press(view, 'Go on');
    expect(sendIds(w)).toHaveLength(1);
    expect(requestIds(w)).toHaveLength(1);
  });

  it('a ferret that is over by the time its restart is done is told nothing, also when it is taken up again', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w);
    await w.signedIn(good({ signInCounter: 4 }));
    await press(view, 'Restart and go on');
    await w.ferretMoved({ harness: 'codex', launchCount: 2, finishedAt: LATER });
    await settle();
    expect(card(view)).toBeNull();
    await w.ferretMoved({ harness: 'codex', launchCount: 2 });
    await settle();
    expect(sendIds(w)).toEqual([]);
  });

  it('a press after a reload speaks of the recovery that holds now, not of the one before it', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    noteClientDaemon(w.client, 'one-computer');
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const first = await show(w);
    await w.signedIn(good({ signInCounter: 4 }));
    await press(first, 'Restart and go on');
    await first.unmount();
    w.put('f1', { harness: 'codex', launchCount: 2 });
    await w.signedIn(good({ signInCounter: 5 }));
    const reloaded = another(w);
    noteClientDaemon(reloaded.client, 'one-computer');
    await press(await show(reloaded), 'Go on');
    expect(sendIds(w)).toEqual([`${await goOnId('f1', { id: 'claude-work' as never }, '5')}-restarted`]);
  });

  it('a restart after a restart that did not help is a new one', async () => {
    const w = world({ launchCount: 1 }, good({ signInCounter: 4 }));
    w.at.prompt = { dialog: { kind: 'login-ended', title: 'Login expired' } };
    w.at.routes = {
      [SEND]: { ferret: 'f1', disposition: 'sent' },
      [RESTART]: { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] },
    };
    const view = await show(w, { toolAsks: 'Login expired', answerMs: 60_000 });
    await press(view, 'Go on');
    for (const launchCount of [1, 2]) {
      await w.ferretMoved({ launchCount, state: 'working' });
      await w.ferretMoved({ launchCount });
      await press(view, 'Restart and go on');
    }
    expect(new Set(requestIds(w)).size).toBe(2);
    expect(new Set(sendIds(w)).size).toBe(3);
  });

  it('a restart that gave up says so and gives the button back, for a new request', async () => {
    const w = world({ harness: 'codex', launchCount: 1 });
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [{ id: 'f1', reason: 'blocked' }], skipped: [], failed: [] },
      [QUEUE]: { outdated: [], queued: [] },
    };
    const view = await show(w, { restartLookMs: 20 });
    await w.signedIn();
    await press(view, 'Restart and go on');
    await until(() => button(view, 'Restart and go on') !== undefined, 'the button is back');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('It was not restarted');
    await press(view, 'Restart and go on');
    expect(new Set(requestIds(w)).size).toBe(2);
    expect(sendIds(w)).toEqual([]);
  });

  it('a restart the machine refuses is said, and one whose message was lost only sends the message again', async () => {
    const w = world({ harness: 'codex' });
    w.at.routes = {
      [RESTART]: { restarted: [], queued: [], skipped: [], failed: [{ id: 'f1', reason: 'Its folder is gone.' }] },
      [SEND]: Object.assign(new Error('gone'), { name: 'RelaySessionError' }),
    };
    const view = await show(w);
    await w.signedIn();
    await press(view, 'Restart and go on');
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('Its folder is gone.');
    w.at.routes[RESTART] = { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] };
    await press(view, 'Restart and go on');
    w.at.routes[SEND] = { ferret: 'f1', disposition: 'sent' };
    await press(view, 'Go on');
    expect(w.writes().map(call => call.route)).toEqual([RESTART, RESTART, SEND, SEND]);
    expect(new Set(sendIds(w)).size).toBe(1);
  });

  it('takes a missing key here, into the secret store only', async () => {
    const environment = (missingSecrets: string[]) => ({
      variables: [
        { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['WORK_KEY'], set: missingSecrets.length === 0 },
      ],
      quotaSource: 'zai-coding-plan',
      missingSecrets,
      test: { available: true, spends: 'nothing', note: 'x' },
    });
    const keyless = ended({ store: 'environment', environment: environment(['WORK_KEY']) });
    const w = world({}, keyless);
    w.at.routes = {
      'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
      [SECRETS]: () => {
        w.at.list = loginList(good({ store: 'environment', environment: environment([]) }));
        return { name: 'WORK_KEY', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z' };
      },
      [RESTART]: { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] },
      [SEND]: { ferret: 'f1', disposition: 'sent' },
    };
    const view = await show(w);
    expect(card(view)?.textContent).toContain('needs its key');
    await press(view, 'Add key');
    const key = 'SENTINEL-made-up-words';
    await typeInto(must(view.container.querySelector('input'), 'the key box'), key);
    await until(() => button(view, 'Save key')?.disabled === false, 'the button is offered');
    await press(view, 'Save key');
    await until(() => kind(view) === 'go-on', 'the key is there');
    await press(view, 'Restart and go on');
    expect(w.writes().map(call => call.route)).toEqual([SECRETS, RESTART, SEND]);
    const carried = w.calls.filter(call => JSON.stringify(call).includes(key)).map(call => call.route);
    expect(carried).toEqual([SECRETS]);
    expect(view.container.innerHTML).not.toContain(key);
  });

  it('says where the login comes from, and offers no button, where there is nothing to sign in to here', async () => {
    const reason = 'This login reads a token file. Make a new token where that file comes from.';
    const w = world({}, ended({ signIn: { available: false, reason } }));
    const view = await show(w);
    expect(card(view)?.textContent).toContain(reason);
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });

  it('a device that may not sign in is told so, and starts nothing', async () => {
    const w = world();
    w.at.grants = SHUT;
    const view = await show(w);
    await press(view, 'Sign in');
    expect(view.container.querySelector('[data-login-sign-in="start"]')).not.toBeNull();
    expect(w.writes()).toEqual([]);
  });

  it('a sign-in the machine refuses is said in the card, and “Not now” folds it away', async () => {
    const w = world();
    w.at.routes = { [START]: refusal('Unlock this machine first.', 403, 'grant_step_up_required') };
    const view = await show(w);
    await press(view, 'Sign in');
    expect(card(view)?.textContent).toContain('Unlock this machine first.');
    await press(view, 'Not now');
    expect(button(view, 'Sign in')).toBeDefined();
    expect(view.container.querySelector('[data-login-sign-in]')).toBeNull();
  });
});

describe('what the chat says the ferret’s tool asks for', () => {
  it('is the title of its dialog, or nothing', () => {
    expect(needsInputOf({})).toBeUndefined();
    expect(needsInputOf({ needsInput: {} })).toBeUndefined();
    expect(needsInputOf({ needsInput: { harnessDialog: {} } })).toBe('');
    expect(needsInputOf({ needsInput: { harnessDialog: { title: 'Login expired' } } })).toBe('Login expired');
  });
});

describe('the box above the message field and the card a ferret asked for, at the same time', () => {
  afterEach(() => sessionStorage.clear());

  const asked = {
    id: 'row',
    kind: 'tool',
    text: '',
    fyCommands: [{ key: 'a', ts: '2026-12-23T18:00:00.000Z', words: ['show', 'sign-in'], alone: true, state: 'ended' }],
  };
  const both = async (w: World): Promise<{ readonly box: Mounted; readonly card: Mounted }> => {
    const box = await show(w);
    const cardView = await mount(
      <ShowSignInPanel client={w.client} entry={asked} ferret="f1" pollMs={10} store={w.store} />,
    );
    await settle();
    return { box, card: cardView };
  };
  /** Every enabled "Sign in" button on the page: the box's and the card's. */
  const signIns = (...views: Mounted[]): number =>
    views
      .flatMap(view => Array.from(view.container.querySelectorAll('button')))
      .filter(each => each.textContent?.trim() === 'Sign in' && !each.disabled).length;

  it('is exactly one "Sign in" for the same signed-out login, and it stays one when either of them goes', async () => {
    const w = world();
    const { box, card: cardView } = await both(w);
    // The box has the button; the card points to it and has none.
    expect(signIns(box, cardView)).toBe(1);
    expect(cardView.container.textContent).toContain('Sign in above the message box.');
    // The box goes: the card takes the button over.
    await box.unmount();
    expect(signIns(cardView)).toBe(1);
    // The box comes back: the card gives the button up again.
    const back = await show(w);
    expect(signIns(back, cardView)).toBe(1);
    // The card goes: the box still has its one.
    await cardView.unmount();
    expect(signIns(back)).toBe(1);
    await back.unmount();
  });
});
