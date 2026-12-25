import { describe, expect, it } from 'bun:test';
import { reportHarnessPromptCard } from '@ferretry/app';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { goOnId } from '../../../app/lib/ferret-login.ts';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { signInCommandsOf } from '../../../app/lib/show-sign-in.ts';
import { ShowSignInPanel } from '../../../app/views/show-sign-in-panel.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, type Mounted, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { claudeFlow } from './support/harness-login.ts';
import { typeInto } from './support/typing.ts';

const START = 'POST /v1/logins/sign-in';
const FLOW = 'GET /v1/logins/sign-in/:flowId';
const SEND = 'POST /v1/ferrets/:ferretId/send';
const FERRET = 'GET /v1/ferrets/:ferretId';
const SINCE = '2026-11-01T10:00:00.000Z';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const ENDED = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'refresh_expired',
  explanation: 'The sign-in ended.',
  lastCheckInconclusive: false,
};
const CHECKING = { ...ENDED, word: 'checking', label: 'Checking', reason: 'check_in_flight' };
const good = (id = 'claude-work') => login({ id, label: id, email: undefined });
const ended = (id = 'claude-work') => login({ id, label: id, email: undefined, status: ENDED });

const command = (key: string, words: readonly string[], minute = 0, over: Record<string, unknown> = {}) => ({
  key,
  ts: `2026-12-23T18:${String(minute).padStart(2, '0')}:00.000Z`,
  words,
  alone: true,
  state: 'ended',
  ...over,
});
const row = (...fyCommands: unknown[]) => ({ id: 'row', kind: 'tool', text: '', fyCommands });

const settle = async (): Promise<void> => {
  for (let slice = 0; slice < 4; slice += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
};

const world = (first = loginList(ended())) => {
  const calls: Call[] = [];
  const at = { list: first, routes: {} as Record<string, unknown> };
  const base: Record<string, unknown> = {
    'GET /v1/logins': () => at.list,
    'GET /v1/grants': OPEN,
    [FERRET]: ferretSummary({ id: 'f1', stateAt: SINCE }),
  };
  const client = {
    ...scripted(
      new Proxy(
        {},
        {
          has: (_, key) => String(key) in at.routes || String(key) in base,
          get: (_, key) => at.routes[String(key)] ?? base[String(key)],
        },
      ) as Record<string, unknown>,
      calls,
    ),
    subscribe: () => () => undefined,
  } as unknown as Pick<PluginClient, 'call' | 'subscribe'>;
  const store = new HomeLogins(
    client,
    {
      now: () => Date.now(),
      schedule: run => {
        const timer = setTimeout(run, 0);
        return () => clearTimeout(timer);
      },
    },
    undefined,
  );
  const draw = async (entry: unknown): Promise<Mounted> => {
    const view = await mount(<ShowSignInPanel client={client} entry={entry} ferret="f1" pollMs={10} store={store} />);
    await settle();
    return view;
  };
  return {
    at,
    calls,
    draw,
    change: async (list: ReturnType<typeof loginList>) => {
      at.list = list;
      await interact(() => store.again());
      await settle();
    },
    writes: () => calls.filter(call => !call.route.startsWith('GET ')),
  };
};
const kind = (view: Mounted): string | null =>
  view.container.querySelector('[data-show-sign-in]')?.getAttribute('data-show-sign-in') ?? null;
const labels = (view: Mounted): readonly string[] =>
  Array.from(view.container.querySelectorAll('button')).map(each => each.textContent?.trim() ?? '');
const press = async (view: Mounted, label: string): Promise<void> => {
  const found = Array.from(view.container.querySelectorAll('button')).find(each => each.textContent?.trim() === label);
  await interact(() => must(found, `the "${label}" button`).click());
  await settle();
};

describe('the commands a row holds', () => {
  it('are the `show sign-in` ones that ran, by their words', () => {
    const keys = signInCommandsOf(
      row(
        command('a', ['show', 'sign-in']),
        command('b', ['show', 'sign-in', 'Work', 'Claude']),
        command('c', ['show', 'settings', 'voice']),
        command('d', ['setting', 'set', 'x']),
        command('e', ['show', 'sign-in', '--help']),
        command('f', ['show', 'sign-in', 'nobody'], 0, { state: 'failed' }),
        command('g', ['show', 'sign-in'], 0, { state: 'failed', alone: false }),
        command('h', ['show', 'sign-in'], 0, { state: 'running' }),
        'not a command',
      ),
    );
    expect(keys.map(each => [each.key, each.named])).toEqual([
      ['a', ''],
      ['b', 'Work Claude'],
      ['g', ''],
    ]);
    for (const none of [undefined, null, {}, { fyCommands: 'x' }, row()]) expect(signInCommandsOf(none)).toEqual([]);
  });
});

describe('the sign-in card a ferret asked for', () => {
  it('shows the login with a button, and starts nothing by itself: not now, not when the chat is opened again', async () => {
    const w = world();
    const entry = row(command('a', ['show', 'sign-in', 'claude-work']));
    const first = await w.draw(entry);
    expect([kind(first), labels(first)]).toEqual(['open', ['Sign in']]);
    await first.unmount();
    const later = await w.draw(entry);
    expect(labels(later)).toEqual(['Sign in']);
    expect(w.writes()).toEqual([]);
  });

  it('draws nothing, and reads nothing, for any other row', async () => {
    const w = world();
    const view = await w.draw(row(command('a', ['show', 'settings'])));
    expect(view.container.textContent).toBe('');
    expect(w.calls).toEqual([]);
  });

  it('only the newest is open; an older one is a line, and “Open again” starts nothing either', async () => {
    const w = world();
    const old = await w.draw(row(command('old', ['show', 'sign-in'], 1)));
    expect(kind(old)).toBe('open');
    const fresh = await w.draw(row(command('new', ['show', 'sign-in'], 2)));
    expect([kind(old), kind(fresh)]).toEqual(['old', 'open']);
    // Scrolling back to an even older one does not take the place of the newest.
    const oldest = await w.draw(row(command('oldest', ['show', 'sign-in'], 0)));
    expect([kind(oldest), kind(fresh)]).toEqual(['old', 'open']);
    await press(old, 'Open again');
    expect(labels(old)).toEqual(['Sign in']);
    expect(w.writes()).toEqual([]);
  });

  it('beside setting commands: only the sign-in ones draw here, and a newer setting command folds none of them', async () => {
    const w = world();
    const setting = (key: string, minute: number) => command(key, ['setting', 'set', 'layout.menu', 'bottom'], minute);
    const ask = (key: string, minute: number) => command(key, ['show', 'sign-in'], minute);
    const view = await w.draw(row(setting('s0', 0), ask('old', 1), setting('s2', 2), ask('new', 3), setting('s4', 4)));
    const kinds = (): readonly (string | null)[] =>
      Array.from(view.container.querySelectorAll('[data-show-sign-in]')).map(each =>
        each.getAttribute('data-show-sign-in'),
      );
    expect([kinds(), labels(view)]).toEqual([
      ['old', 'open'],
      ['Open again', 'Sign in'],
    ]);
    const newer = await w.draw(row(setting('s5', 5)));
    expect(newer.container.textContent).toBe('');
    expect(kinds()).toEqual(['old', 'open']);
    expect(view.container.textContent).not.toContain('menu');
    expect(w.writes()).toEqual([]);
  });

  it('every box of the card stands as chat chrome, so the chat puts its normal gap above it', async () => {
    const w = world();
    const ask = (key: string, minute: number) => command(key, ['show', 'sign-in'], minute);
    const view = await w.draw(row(ask('old', 0), ask('new', 1)));
    const boxes = Array.from(view.container.querySelectorAll('[data-show-sign-in]'));
    expect(boxes.map(each => each.getAttribute('data-show-sign-in'))).toEqual(['old', 'open']);
    expect(boxes.map(each => each.getAttribute('data-transcript-density'))).toEqual(['chrome', 'chrome']);
  });

  it('a card in use keeps its box, and what was typed in it, when the ferret asks again', async () => {
    const w = world();
    const flow = { ...claudeFlow('awaiting-code'), loginId: 'claude-work' };
    w.at.routes = { [START]: flow, [FLOW]: flow };
    const used = await w.draw(row(command('old', ['show', 'sign-in'], 1)));
    await press(used, 'Sign in');
    const field = must(used.container.querySelector('input'), 'the code field');
    await typeInto(field, 'half a code');
    const fresh = await w.draw(row(command('new', ['show', 'sign-in'], 2)));
    expect([kind(used), kind(fresh)]).toEqual(['open', 'open']);
    expect(used.container.querySelector('input')).toBe(field);
    // Nor does a check of the login that runs in between.
    await w.change(loginList(login({ id: 'claude-work', email: undefined, status: CHECKING })));
    expect(used.container.querySelector('input')).toBe(field);
    expect(field.value).toBe('half a code');
    expect(used.container.textContent).toContain('needs signing in again');
  });

  it('says that a login is switched off and where to turn it on, with no button, also when its sign-in ended', async () => {
    for (const status of [good().status, ENDED]) {
      const off = login({ id: 'claude-work', email: undefined, status, disabled: { source: 'login' } });
      const view = await world(loginList(off)).draw(row(command('a', ['show', 'sign-in', 'claude-work'])));
      expect(view.container.textContent).toContain('is switched off');
      expect(view.container.textContent).toContain('Turn it on in Settings › Logins.');
      expect(view.container.textContent).not.toContain('signed in');
      expect(labels(view)).toEqual([]);
    }
  });

  it('claims nothing about a login that is still being checked, and looks again until it knows', async () => {
    for (const named of [['claude-work'], []]) {
      const w = world(loginList(login({ id: 'claude-work', email: undefined, status: CHECKING })));
      const view = await w.draw(row(command('a', ['show', 'sign-in', ...named])));
      expect(view.container.textContent).toContain('Still checking');
      expect(labels(view)).toEqual([]);
      // No event comes for a check that changed nothing: the card asks by itself.
      w.at.list = loginList(ended());
      await settle();
      await settle();
      expect(labels(view)).toEqual(['Sign in']);
    }
  });

  it('signs in here, then “Done, go on” sends one ordinary message naming the login, the same one however often', async () => {
    const w = world();
    const flow = { ...claudeFlow('awaiting-code'), loginId: 'claude-work' };
    w.at.routes = { [START]: flow, [FLOW]: flow, [SEND]: { ferret: 'f1', disposition: 'sent' } };
    const entry = row(command('toolu_1#0', ['show', 'sign-in', 'claude-work']));
    const view = await w.draw(entry);
    await press(view, 'Sign in');
    expect(w.writes().map(call => call.route)).toEqual([START]);
    await w.change(loginList(good()));
    await press(view, 'Done, go on');
    expect(labels(view)).toEqual(['Sign in again']);
    const again = await w.draw(entry);
    await press(again, 'Done, go on');
    const sends = w.writes().filter(call => call.route === SEND);
    expect(sends).toHaveLength(2);
    expect(new Set(sends.map(call => JSON.stringify(call.body)))).toEqual(
      new Set([
        JSON.stringify({
          message: 'The login claude-work is signed in again. Go on from where you stopped.',
          sendId: await goOnId('f1', { id: 'claude-work' as never }, `toolu_1#0 0 since ${SINCE}`),
        }),
      ]),
    );
    expect(again.container.textContent).toContain('Told the ferret to go on.');
  });

  it('offers to go on again after another end of the same login, by another message', async () => {
    const kept = (over: Record<string, unknown>) => loginList(login({ id: 'claude-work', email: undefined, ...over }));
    const w = world(kept({ status: ENDED, signInCounter: 3 }));
    w.at.routes = { [SEND]: { ferret: 'f1', disposition: 'sent' } };
    const view = await w.draw(row(command('a', ['show', 'sign-in', 'claude-work'])));
    for (const signInCounter of [4, 5]) {
      await w.change(kept({ signInCounter }));
      await press(view, 'Done, go on');
      await w.change(kept({ status: ENDED, signInCounter }));
    }
    const ids = w.writes().map(call => (call.body as { readonly sendId: string }).sendId);
    expect(new Set(ids).size).toBe(2);
  });

  it('keeps a login that was signed in elsewhere meanwhile, to say so and to go on', async () => {
    const w = world(loginList(ended('one'), ended('two')));
    const view = await w.draw(row(command('a', ['show', 'sign-in'])));
    expect(labels(view)).toEqual(['Sign in', 'Sign in']);
    await w.change(loginList(good('one'), ended('two')));
    expect(view.container.textContent).toContain('one is signed in');
    expect(labels(view)).toEqual(['Done, go on', 'Sign in again', 'Sign in']);
  });

  it('says that nothing waits, and why there is no button where a login has no sign-in here', async () => {
    const none = await world(loginList(good())).draw(row(command('a', ['show', 'sign-in'])));
    expect(none.container.textContent).toContain('No login needs a sign-in');
    const reason = 'It reads a token file.';
    const w = world(loginList(login({ id: 'claude-work', status: ENDED, signIn: { available: false, reason } })));
    const view = await w.draw(row(command('a', ['show', 'sign-in'])));
    expect(view.container.textContent).toContain(reason);
    expect(labels(view)).toEqual([]);
  });

  it('points to the card above the message box when that one is about the same login', async () => {
    const w = world();
    const view = await w.draw(row(command('a', ['show', 'sign-in'])));
    let gone = (): void => undefined;
    await interact(() => {
      gone = reportHarnessPromptCard('f1', 'sign-in', 'claude-work');
    });
    expect(view.container.textContent).toContain('Sign in above the message box.');
    expect(labels(view)).toEqual([]);
    await interact(() => gone());
    expect(labels(view)).toEqual(['Sign in']);
  });
});
