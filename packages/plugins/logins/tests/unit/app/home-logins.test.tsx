import { describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { HomeLeftPanel } from '../../../app/home/home-left-panel.tsx';
import { HomeSignedOutPanel } from '../../../app/home/home-signed-out-panel.tsx';
import { chipNames } from '../../../contract/index.ts';
import { signedOutLines } from '../../../app/lib/home-logins-model.ts';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const NOW = Date.parse('2026-11-01T10:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const out = (id: string, extra: Record<string, unknown> = {}) =>
  login({
    id,
    email: undefined,
    label: id,
    store: 'ferretry',
    status: {
      word: 'needs_sign_in',
      label: 'Needs sign-in',
      reason: 'not_signed_in',
      explanation: 'x',
      lastCheckInconclusive: false,
    },
    ...extra,
  });
/** A login that is a key, and has none yet: nothing to sign in to. */
const keyless = (id: string) => out(id, { store: 'environment' });
const used = (id: string, five: number | undefined, week?: number, extra: Record<string, unknown> = {}) =>
  login({
    id,
    email: undefined,
    label: id,
    store: 'environment',
    usage: {
      fiveHour: five === undefined ? {} : { usedPercent: five },
      weekly: week === undefined ? {} : { usedPercent: week },
    },
    ...extra,
  });
const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
};
/** An environment the refresh never has to wait in. */
const env = {
  now: () => Date.now(),
  schedule: (run: () => void) => {
    const h = setTimeout(run, 0);
    return () => clearTimeout(h);
  },
};

describe('the words', () => {
  it('names a login by its harness or label and never by its email', () => {
    const names = chipNames([login({ email: 'someone@example.com' }), login({ label: 'studio' })]);
    expect(names).toEqual(['Claude', 'Claude · studio']);
    // A Codex sign-in is its account; an environment login is still its preset or its own label.
    const codex = chipNames([
      login({ harness: 'codex', harnesses: ['codex'], store: 'host', label: 'kirin', email: 'k@example.com' }),
      login({ harness: 'codex', harnesses: ['codex'], store: 'host', email: 'k@example.com' }),
      login({ harness: 'codex', harnesses: ['codex'], store: 'host' }),
      login({
        harness: 'codex',
        harnesses: ['codex'],
        store: 'environment',
        environment: { preset: { label: 'OpenRouter' } },
      }),
    ]);
    expect(codex).toEqual(['ChatGPT · kirin', 'ChatGPT', 'ChatGPT 2', 'OpenRouter']);
    expect(codex.join(' ')).not.toContain('@');
  });
});

describe('signedOutLines', () => {
  it('draws one line per signed-out login, never twice, and none for a login that is fine or switched off', () => {
    const lines = signedOutLines([out('a'), used('b', 5), out('c', { disabled: { source: 'login' } })]);
    expect(lines).toEqual([{ kind: 'login', id: 'a', title: 'Claude · a is signed out', needs: 'sign-in' }]);
  });

  it('says a login that is a key needs a key, never that it is signed out, also in the line that counts the rest', () => {
    expect(signedOutLines([keyless('GLM')])).toEqual([
      { kind: 'login', id: 'GLM', title: 'GLM needs a key', needs: 'key' },
    ]);
    const lines = signedOutLines([...['a', 'b', 'c', 'd'].map(id => out(id)), keyless('GLM')]);
    expect(lines[3]).toEqual({
      kind: 'more',
      count: 2,
      title: '2 more logins need a sign-in or a key',
      needs: 'either',
    });
  });

  it('folds everything past four into one line that counts the rest', () => {
    const lines = signedOutLines(['a', 'b', 'c', 'd', 'e', 'f'].map(id => out(id)));
    expect(lines).toHaveLength(4);
    expect(lines[3]).toEqual({ kind: 'more', count: 3, title: '3 more logins are signed out', needs: 'sign-in' });
    expect(signedOutLines(['a', 'b', 'c', 'd'].map(id => out(id)))).toHaveLength(4);
  });
});

describe('the shared read', () => {
  it('reads once for both panels, again on a login event, a sign-in and when the page is shown again, and stops when both leave', async () => {
    let calls = 0;
    const heard = new Map<string, () => void>();
    const client = {
      call: async () => {
        calls += 1;
        return loginList(out('claude'), used('glm', 20, 30));
      },
      subscribe: (event: { name: string }, listener: () => void) => {
        heard.set(event.name, listener);
        return () => heard.delete(event.name);
      },
    } as never;
    const store = new HomeLogins(client, env, document);
    const view = await mount(
      <NeedsBoard>
        <HomeLeftPanel client={client} now={() => NOW} store={store} />
        <HomeSignedOutPanel client={client} store={store} />
      </NeedsBoard>,
    );
    await settle();
    expect(calls).toBe(1);
    expect(view.container.textContent).toContain('claude is signed out');
    expect(view.container.textContent).toContain('70%');
    expect([...heard.keys()].sort()).toEqual(['logins.changed', 'logins.signed-in']);
    heard.get('logins.changed')?.();
    await settle();
    expect(calls).toBe(2);
    heard.get('logins.signed-in')?.();
    await settle();
    expect(calls).toBe(3);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(calls).toBe(4);
    await view.unmount();
    expect(heard.size).toBe(0);
  });

  it('keeps the last good list when a later read fails', async () => {
    let fail = false;
    const client = {
      call: async () => {
        if (fail) throw new Error('down');
        return loginList(used('glm', 20, 30));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const view = await mount(<HomeLeftPanel client={client} now={() => NOW} store={store} />);
    await settle();
    expect(view.container.textContent).toContain('70%');
    fail = true;
    await interact(() => store.watch());
    await store.snapshot();
    expect(view.container.textContent).toContain('70%');
    await view.unmount();
  });
});

function Count() {
  const total = useNeedsTotal();
  return <p data-count>{`${String(total.count)}|${total.reading ? 'reading' : 'done'}|${total.failed.join(',')}`}</p>;
}
const withBoard = (client: never, store: HomeLogins) => (
  <NeedsBoard>
    <HomeSignedOutPanel client={client} store={store} />
    <Count />
  </NeedsBoard>
);

describe('Signed out (home.needs)', () => {
  it('says nothing before the first read, then counts its lines', async () => {
    let release: (() => void) | undefined;
    const client = scripted({
      'GET /v1/logins': () =>
        new Promise(resolve => {
          release = () => resolve(loginList(out('claude'), out('codex'), used('ok', 5)));
        }),
    }) as never;
    noteClientDaemon(client, 'alpha');
    const view = await mount(withBoard(client, new HomeLogins(client, env, undefined)));
    await settle();
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('0|reading|');
    release?.();
    await settle();
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('2|done|');
    expect(view.container.textContent).toContain('claude is signed out');
    expect(view.container.textContent).toContain('No ferret can start on it.');
    expect(view.container.textContent).toContain('Sign in');
    await view.unmount();
  });

  it('asks for the key of a login that is a key, with Add key and no Sign in', async () => {
    const client = scripted({ 'GET /v1/logins': loginList(keyless('glm'), used('ok', 5)) }) as never;
    const view = await mount(withBoard(client, new HomeLogins(client, env, undefined)));
    await settle();
    expect(view.container.textContent).toContain('glm needs a key');
    expect(view.container.querySelector('.fy-need button')?.textContent).toBe('Add key');
    expect(view.container.textContent).not.toContain('signed out');
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('1|done|');
    await view.unmount();
  });

  it('answers 0 and draws nothing when no login is signed out', async () => {
    const client = scripted({ 'GET /v1/logins': loginList(used('ok', 5)) }) as never;
    const view = await mount(withBoard(client, new HomeLogins(client, env, undefined)));
    await settle();
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('0|done|');
    expect(view.container.querySelector('.fy-need')).toBeNull();
    await view.unmount();
  });

  it('says it could not check sign-ins when the first read fails', async () => {
    const client = scripted({}) as never;
    const view = await mount(withBoard(client, new HomeLogins(client, env, undefined)));
    await settle();
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('0|done|sign-ins');
    await view.unmount();
  });

  it('folds more than four into a fourth line with Open Logins', async () => {
    const client = scripted({
      'GET /v1/logins': loginList(...['a', 'b', 'c', 'd', 'e', 'f'].map(id => out(id))),
    }) as never;
    const view = await mount(withBoard(client, new HomeLogins(client, env, undefined)));
    await settle();
    expect(view.container.querySelectorAll('.fy-need')).toHaveLength(4);
    expect(view.container.textContent).toContain('3 more logins are signed out');
    expect(view.container.textContent).toContain('Open Logins');
    expect(view.container.querySelector('[data-count]')?.textContent).toBe('4|done|');
    await view.unmount();
  });
});

describe('The Status card (home.left)', () => {
  const left = async (answer: unknown, extra: { fail?: boolean } = {}) => {
    const client = (extra.fail === true ? scripted({}) : scripted({ 'GET /v1/logins': answer })) as never;
    noteClientDaemon(client, 'alpha');
    const view = await mount(
      <HomeLeftPanel client={client} now={() => NOW} store={new HomeLogins(client, env, undefined)} />,
    );
    return { view, text: () => view.container.textContent ?? '' };
  };

  it('says the credits where the sizes are known, the same number Status draws, and "N of M logins" where some are not counted', async () => {
    // ada Ultra 40 used (6 of 10 credits left), bea Max 20 used (4 of 5): 10 of 15 = 67 %. cal has no plan word: apart, in no total.
    // dee is signed out: in no total either, but one of the maker's logins: "2 of 4 logins", whatever the reason someone is missing.
    const plan = (id: string, planType: string | undefined, usedPercent: number) => {
      const base = login({
        id,
        email: undefined,
        label: id,
        store: 'ferretry',
        usage: { fiveHour: {}, weekly: { usedPercent, resetsAt: iso(NOW + 2 * 86_400_000) } },
      });
      return { ...base, status: { ...base.status, planType } };
    };
    const { view, text } = await left(
      loginList(plan('ada', 'ultra', 40), plan('bea', 'max', 20), plan('cal', undefined, 10), out('dee')),
    );
    await settle();
    expect(text()).toContain('67%');
    expect(text()).toContain('2 of 4 logins');
    await view.unmount();
  });

  it('says it is reading before the first answer', async () => {
    const client = scripted({ 'GET /v1/logins': () => new Promise(() => undefined) }) as never;
    const view = await mount(
      <HomeLeftPanel client={client} now={() => NOW} store={new HomeLogins(client, env, undefined)} />,
    );
    expect(view.container.textContent).toContain('Reading your logins');
    await view.unmount();
  });

  it('draws the one number with its bar and leads to Status', async () => {
    const { view, text } = await left(
      loginList(
        login({
          id: 'a',
          email: undefined,
          label: 'a',
          store: 'ferretry',
          usage: { fiveHour: {}, weekly: { usedPercent: 64, resetsAt: iso(NOW + 2 * 86_400_000) } },
        }),
      ),
    );
    await settle();
    expect(text()).toContain('Status');
    expect(text()).toContain('36%');
    expect(view.container.querySelector('[data-status-glance]')).not.toBeNull();
    expect(view.container.querySelector('a.fy-status__link')?.getAttribute('href')).toEndWith('/status');
    await view.unmount();
  });

  it('offers to add a login when there is none, and says when the first read fails', async () => {
    const none = await left(loginList());
    await settle();
    expect(none.text()).toContain('No logins yet');
    await none.view.unmount();
    const failed = await left(undefined, { fail: true });
    await settle();
    expect(failed.text()).toContain('Could not read your logins');
    await failed.view.unmount();
  });
});
