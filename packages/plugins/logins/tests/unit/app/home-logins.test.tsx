import { describe, expect, it } from 'bun:test';
import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { HomeLeftPanel } from '../../../app/home/home-left-panel.tsx';
import { HomeSignedOutPanel } from '../../../app/home/home-signed-out-panel.tsx';
import { chipNames } from '../../../contract/index.ts';
import { quotaOf } from '../../../app/lib/login-glance.ts';
import {
  fullAgain,
  leftCard,
  percentLeft,
  signedOutLines,
  unmeasuredWords,
} from '../../../app/lib/home-logins-model.ts';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const NOW = Date.parse('2026-11-01T10:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const MIN = 60_000;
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
const provider = (extra: Record<string, unknown>) => ({
  source: 'deepseek-balance',
  via: 'endpoint',
  windows: [],
  exhausted: false,
  unverified: false,
  at: iso(NOW),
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
  it('says percent LEFT and when it is full, in short words', () => {
    expect(percentLeft(18.4)).toBe(82);
    expect(percentLeft(130)).toBe(0);
    expect(fullAgain(iso(NOW + 100 * MIN), NOW)).toBe('refills in 1 h 40 min');
    expect(fullAgain(iso(NOW + 180 * MIN), NOW)).toBe('refills in 3 h');
    expect(fullAgain(iso(NOW + 22 * MIN), NOW)).toBe('refills in 22 min');
    expect(fullAgain(iso(NOW + 3 * 86_400_000), NOW)).toMatch(/^refills (Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
    expect(fullAgain(iso(NOW - MIN), NOW)).toBeUndefined();
    expect(fullAgain(undefined, NOW)).toBeUndefined();
  });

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
    expect(quotaOf(used('x', undefined))).toBeNull();
    expect(quotaOf(out('x'))).toEqual({ authOk: false });
  });
});

describe('leftCard: what is left', () => {
  it('has nothing to say about no logins, and one line when every login is signed out', () => {
    expect(leftCard([], NOW)).toEqual({ kind: 'none' });
    expect(leftCard([out('a'), out('b')], NOW)).toEqual({ kind: 'all-signed-out' });
  });

  it('orders at limit first, then lowest by the tighter window, then money; leaves signed-out logins out', () => {
    const card = leftCard(
      [
        used('plenty', 10, 20),
        used('tight-week', 10, 90, {
          usage: { fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 90, resetsAt: iso(NOW + 3 * 86_400_000) } },
        }),
        login({
          id: 'cash',
          label: 'cash',
          email: undefined,
          usage: { fiveHour: {}, weekly: {}, provider: provider({ balance: { amount: 12.4, currency: 'USD' } }) },
        }),
        used('full', 100, 40),
        out('gone'),
        used('mid', 60, 30),
      ],
      NOW,
    );
    expect(card.kind).toBe('rows');
    if (card.kind !== 'rows') return;
    expect(card.rows.map(row => row.id)).toEqual(['full', 'tight-week', 'mid', 'plenty', 'cash']);
    expect(card.rows[0]).toMatchObject({ fiveHour: { left: 0 } });
    // "0% left" is said once: the words stand only where the number does not show the limit.
    expect(card.rows[0]?.state).toBeUndefined();
    expect(card.rows[1]?.week).toMatchObject({ left: 10 });
    expect(card.rows[1]?.week?.resets).toMatch(/^refills /);
    expect(card.rows[4]).toMatchObject({ money: '$12.40 left' });
    expect(card.rows[4]?.fiveHour).toBeUndefined();
  });

  it('does not draw a bar for a login nobody measured, and names it at the end', () => {
    const card = leftCard([used('a', 50), used('OpenRouter', undefined), used('ElevenLabs', undefined)], NOW);
    expect(card).toMatchObject({ kind: 'rows', unmeasured: ['OpenRouter', 'ElevenLabs'] });
    if (card.kind === 'rows') expect(card.rows.map(row => row.id)).toEqual(['a']);
    expect(unmeasuredWords(['OpenRouter', 'ElevenLabs'])).toBe('No usage data: OpenRouter, ElevenLabs');
  });

  it('says so when a budget holds a login, even with nothing measured', () => {
    const budget = { timeZone: 'UTC', timeZoneSet: true, level: 'over_trigger', unpriced: 0, measured: true };
    const card = leftCard([used('held', undefined, undefined, { budget })], NOW);
    expect(card).toMatchObject({ kind: 'rows', rows: [{ id: 'held', state: 'Paused by your limit' }] });
  });

  it('says "Out of quota" where the provider says it is spent and no window shows 0', () => {
    const spent = login({
      id: 'spent',
      label: 'spent',
      email: undefined,
      usage: { fiveHour: {}, weekly: {}, provider: provider({ exhausted: true }) },
    });
    expect(leftCard([spent], NOW)).toMatchObject({ kind: 'rows', rows: [{ id: 'spent', state: 'Out of quota' }] });
  });

  it('says "Switched off" for a login that is switched off, with no number, after the others', () => {
    const card = leftCard([used('off', 10, 20, { disabled: { source: 'login' } }), used('on', 40, 50)], NOW);
    expect(card).toMatchObject({ kind: 'rows', rows: [{ id: 'on' }, { id: 'off', state: 'Switched off' }] });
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
    expect(view.container.textContent).toContain('glm');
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
        return loginList(used('glm', 20));
      },
    } as never;
    const store = new HomeLogins(client, env, undefined);
    const view = await mount(<HomeLeftPanel client={client} now={() => NOW} store={store} />);
    await settle();
    expect(view.container.textContent).toContain('glm');
    fail = true;
    await interact(() => store.watch());
    await store.snapshot();
    expect(view.container.textContent).toContain('glm');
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

describe('What is left (home.left)', () => {
  const left = async (answer: unknown, extra: { fail?: boolean } = {}) => {
    const client = (extra.fail === true ? scripted({}) : scripted({ 'GET /v1/logins': answer })) as never;
    noteClientDaemon(client, 'alpha');
    const view = await mount(
      <HomeLeftPanel client={client} now={() => NOW} store={new HomeLogins(client, env, undefined)} />,
    );
    return { view, text: () => view.container.textContent ?? '' };
  };

  it('puts one number per kind first, then its next refresh and the coming ones, over the rows', async () => {
    const week = (usedPercent: number, days: number) => ({
      fiveHour: {},
      weekly: { usedPercent, resetsAt: iso(NOW + days * 86_400_000) },
    });
    const { view, text } = await left(
      loginList(
        used('a', undefined, undefined, { store: 'ferretry', label: 'ada', usage: week(60, 1) }),
        used('b', undefined, undefined, { store: 'ferretry', label: 'bea', usage: week(20, 2) }),
        used('c', undefined, undefined, { store: 'ferretry', label: 'cy', usage: week(50, 3) }),
        used('d', undefined, undefined, { store: 'ferretry', label: 'dee', usage: week(50, 4) }),
        out('e'),
      ),
    );
    await settle();
    expect(view.container.querySelector('.fy-together__num')?.textContent).toBe('55%');
    expect(text()).toContain('4 of 5 logins counted');
    // Only the next refresh, and ONE button for the rest of the block.
    const next = [...(view.container.querySelector('.fy-together__row[data-next]')?.children ?? [])].map(
      c => c.textContent,
    );
    expect(next[1]).toBe('ada');
    expect(next[2]).toMatch(/^Room back: \+\d+%$/);
    expect(view.container.querySelectorAll('.fy-together__row')).toHaveLength(1);
    expect(view.container.querySelector('.fy-together__more')?.textContent).toBe('Show all 4 refreshes');
    expect(view.container.querySelector('.fy-together__rows-head')?.textContent).toBe('Each login');
    expect(text()).toContain('Every login counts the same. Plan sizes are not known.');
    // The rows are still there, under the number.
    expect(view.container.querySelectorAll('.fy-hm__logins > li').length).toBeGreaterThan(0);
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

  it('draws one row per login with ONE number, and links to Settings › Logins', async () => {
    const { view, text } = await left(
      loginList(
        used('glm', 15, 9),
        login({
          id: 'cash',
          label: 'cash',
          email: undefined,
          usage: { fiveHour: {}, weekly: {}, provider: provider({ balance: { amount: 12.4, currency: 'USD' } }) },
        }),
      ),
    );
    await settle();
    expect(view.container.querySelectorAll('.fy-hm__logins > li')).toHaveLength(2);
    expect(view.container.querySelectorAll('.fy-hm__logins .fy-login-usage__money[data-tone]')).toHaveLength(1);
    expect(text()).toContain('85% left');
    expect(text()).toContain('$12.40 left');
    expect(view.container.querySelector('a.fy-hm__link')?.getAttribute('href')).toEndWith('/settings/logins/logins');
    expect(text()).not.toContain('Show all');
    await view.unmount();
  });

  it('shows six, and the rest in place behind "Show all 8"', async () => {
    const { view, text } = await left(
      loginList(...Array.from({ length: 8 }, (_, at) => used(`l${String(at)}`, at * 5))),
    );
    await settle();
    expect(view.container.querySelectorAll('.fy-hm__logins > li')).toHaveLength(6);
    expect(text()).toContain('Show all 8');
    const button = [...view.container.querySelectorAll('button')].find(b => b.textContent === 'Show all 8');
    await interact(() => button?.click());
    expect(view.container.querySelectorAll('.fy-hm__logins > li')).toHaveLength(8);
    expect(text()).not.toContain('Show all');
    await view.unmount();
  });

  it("one Claude and one Codex of the computer's own with no usage at all: one calm line each, then 64 used: 36%", async () => {
    const own = (id: string, extra: Record<string, unknown> = {}) =>
      used(id, undefined, undefined, { store: 'host', ...extra });
    const codex = { harness: 'codex', harnesses: ['codex'] };
    const none = await left(loginList(own('main'), own('desk', codex)));
    await settle();
    expect(none.text().split('Not known yet').length - 1).toBe(2);
    for (const loud of ['%', '0 of', 'No usage data', 'No login of this kind', 'Every login counts']) {
      expect(none.text()).not.toContain(loud);
    }
    await none.view.unmount();
    const week = { fiveHour: {}, weekly: { usedPercent: 64, resetsAt: iso(NOW + 86_400_000) } };
    const measured = await left(loginList(own('main', { usage: week })));
    await settle();
    expect(measured.text()).toContain('36%');
    await measured.view.unmount();
  });

  it('names the unmeasured only when there is nothing else to say', async () => {
    const { view, text } = await left(loginList(used('glm', 15), used('openrouter', undefined)));
    await settle();
    expect(view.container.querySelectorAll('.fy-hm__logins > li')).toHaveLength(1);
    expect(text()).not.toContain('openrouter');
    await view.unmount();
    const alone = await left(loginList(used('openrouter', undefined)));
    await settle();
    expect(alone.text()).toContain('No usage data: openrouter');
    await alone.view.unmount();
  });

  it('says to sign in when every login is signed out, and offers to add one when there is none', async () => {
    const signed = await left(loginList(out('a'), out('b')));
    await settle();
    expect(signed.text()).toContain('Sign in to see what is left.');
    await signed.view.unmount();
    const none = await left(loginList());
    await settle();
    expect(none.text()).toContain('No logins yet.');
    expect(none.text()).toContain('Add one');
    await none.view.unmount();
  });

  it('says it could not read when the first read fails', async () => {
    const failed = await left(undefined, { fail: true });
    await settle();
    expect(failed.text()).toContain('Could not read your logins');
    await failed.view.unmount();
  });

  it('says a second row is the same sign-in as the first, and drops the aside where the five hours are said', async () => {
    const host = (id: string, label: string, five: number) =>
      used(id, five, 20, {
        store: 'host',
        label,
        usage: {
          fiveHour: { usedPercent: five, resetsAt: iso(NOW + 100 * MIN) },
          weekly: { usedPercent: 20, resetsAt: iso(NOW + 86_400_000) },
        },
      });
    const { view, text } = await left(loginList(host('main', 'terminal', 92), host('copy', 'terminal copy', 92)));
    await settle();
    expect(text()).toContain('same sign-in as Claude · terminal, counted once');
    expect(view.container.querySelectorAll('.fy-together__kind')).toHaveLength(1);
    expect(text()).toContain('5 h, refills in 1 h 40 min · week 80% left');
    // The number is said once, on the row's line, not again under it.
    expect(text()).not.toContain('5 h: 8% left');
    // The five hours are said once: the row's own aside is gone.
    expect(view.container.querySelector('.fy-hm__logins > li .fy-login-usage__aside')).not.toBeNull();
    expect(
      view.container.querySelectorAll('.fy-hm__logins > li')[0]?.querySelector('.fy-login-usage__aside'),
    ).toBeNull();
    await view.unmount();
  });

  it('says a login is paused by its budget', async () => {
    const budget = { timeZone: 'UTC', timeZoneSet: true, level: 'over_hard', unpriced: 0, measured: true };
    const { view, text } = await left(loginList(used('held', 10, undefined, { budget })));
    await settle();
    expect(text()).toContain('Paused by your limit');
    await view.unmount();
  });

  it('says a login its budget holds still counts, once its week is measured', async () => {
    const budget = { timeZone: 'UTC', timeZoneSet: true, level: 'over_hard', unpriced: 0, measured: true };
    const { view, text } = await left(loginList(used('held', 10, 20, { budget })));
    await settle();
    expect(text()).toContain('Paused by your limit, counted');
    expect(text()).toContain('week 80% left');
    await view.unmount();
  });
});

describe('Check now under a kind with no number (home.left, NOON round)', () => {
  const week = (usedPercent: number) => ({
    fiveHour: {},
    weekly: { usedPercent, resetsAt: iso(NOW + 86_400_000) },
  });
  const own = (id: string, extra: Record<string, unknown> = {}) =>
    used(id, undefined, undefined, { store: 'ferretry', label: id, ...extra });
  const codexOwn = (id: string) => own(id, { harness: 'codex', harnesses: ['codex'] });

  /** The list the daemon would answer now; a check changes it the way a real one does. */
  const setup = async (
    first: readonly unknown[],
    checks: Readonly<Record<string, unknown>>,
    after: (checked: readonly string[]) => readonly unknown[] = () => first,
  ) => {
    const calls: { route: string; params: Readonly<Record<string, string>> | undefined }[] = [];
    const checked: string[] = [];
    const client = scripted({
      'GET /v1/logins': () => loginList(...((checked.length === 0 ? first : after(checked)) as never[])),
      'POST /v1/logins/:loginId/check': (call: { params?: Readonly<Record<string, string>> }) => {
        const id = call.params?.loginId ?? '';
        checked.push(id);
        calls.push({ route: 'check', params: call.params });
        return checks[id] ?? new Error(`no check for ${id}`);
      },
    }) as never;
    noteClientDaemon(client, 'alpha');
    const view = await mount(
      <HomeLeftPanel client={client} now={() => NOW} store={new HomeLogins(client, env, undefined)} />,
    );
    await settle();
    const buttons = () => [...view.container.querySelectorAll<HTMLButtonElement>('.fy-together__check')];
    return { view, checked, calls, buttons, text: () => view.container.textContent ?? '' };
  };

  it('calls no check on opening the page', async () => {
    const run = await setup([own('ada'), own('bea')], {});
    expect(run.checked).toEqual([]);
    expect(run.buttons().map(b => b.textContent)).toEqual(['Check now']);
    await run.view.unmount();
  });

  it('reads each unknown login of that kind once and no login of another kind, then the number stands', async () => {
    const ada = own('ada');
    const bea = own('bea');
    const run = await setup(
      [ada, bea, codexOwn('quill')],
      { ada: own('ada', { usage: week(60) }), bea: own('bea', { usage: week(20) }) },
      () => [own('ada', { usage: week(60) }), own('bea', { usage: week(20) }), codexOwn('quill')],
    );
    expect(run.buttons()).toHaveLength(2);
    await interact(() => run.buttons()[0]?.click());
    await settle();
    // Claude's two logins, once each, in order; the Codex login is not asked.
    expect(run.checked).toEqual(['ada', 'bea']);
    expect(run.view.container.querySelector('.fy-together__num')?.textContent).toBe('60%');
    // The Codex kind still has its own button.
    expect(run.buttons()).toHaveLength(1);
    await run.view.unmount();
  });

  const refusedCheck = {
    available: false,
    reason: 'This login comes from environment variables, so there is nothing to check.',
  };
  const glmKey = (id: string) =>
    own(id, {
      store: 'environment',
      checkNow: refusedCheck,
      environment: {
        preset: { id: 'glm', label: 'GLM', docs: 'https://example.invalid/docs' },
        variables: [],
        quotaSource: 'zai-coding-plan',
        missingSecrets: [],
        test: { available: false, reason: 'no' },
      },
    });

  it('draws no button and calls no check for a kind of keys only, and promises nothing in its line', async () => {
    const run = await setup([glmKey('glm-a'), glmKey('glm-b')], {});
    expect(run.buttons()).toHaveLength(0);
    expect(run.checked).toEqual([]);
    expect(run.text()).toContain('Not known yet.');
    expect(run.text()).not.toContain('Check now');
    await run.view.unmount();
  });

  it('asks only the login a check can reach when a key and a signed-in login stand in one kind', async () => {
    const key = own('api', { store: 'environment', provider: 'anthropic', checkNow: refusedCheck });
    const run = await setup([key, own('ada')], { ada: own('ada', { usage: week(60) }) }, () => [
      key,
      own('ada', { usage: week(60) }),
    ]);
    await interact(() => run.buttons()[0]?.click());
    await settle();
    expect(run.checked).toEqual(['ada']);
    expect(run.view.container.querySelector('.fy-together__num')?.textContent).toBe('40%');
    expect(run.view.container.querySelector('[data-check-said]')).toBeNull();
    await run.view.unmount();
  });

  it('goes on to the second login when the first refuses for itself, and says no error when a number came', async () => {
    const aboutIt = Object.assign(new Error('nothing to check'), { status: 409, code: 'fleet_credential_unavailable' });
    const run = await setup([own('ada'), own('bea')], { ada: aboutIt, bea: own('bea', { usage: week(60) }) }, () => [
      own('ada'),
      own('bea', { usage: week(60) }),
    ]);
    await interact(() => run.buttons()[0]?.click());
    await settle();
    expect(run.checked).toEqual(['ada', 'bea']);
    expect(run.view.container.querySelector('.fy-together__num')?.textContent).toBe('40%');
    expect(run.text()).not.toContain('nothing to check');
    await run.view.unmount();
  });

  it('stops at once when this device must unlock: one call, one sentence', async () => {
    const unlock = Object.assign(new Error('Unlock this computer with your passkey first.'), {
      status: 401,
      code: 'step_up_required',
    });
    const run = await setup([own('ada'), own('bea')], { ada: unlock, bea: own('bea', { usage: week(60) }) });
    await interact(() => run.buttons()[0]?.click());
    await settle();
    expect(run.checked).toEqual(['ada']);
    expect(run.view.container.querySelectorAll('[data-check-said]')).toHaveLength(1);
    expect(run.text()).toContain('Unlock this computer with your passkey first.');
    await run.view.unmount();
  });

  it('does nothing on a second press while the first is out, and says "Checking…"', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const checked: string[] = [];
    const client = scripted({
      'GET /v1/logins': loginList(own('ada')),
      'POST /v1/logins/:loginId/check': async (call: { params?: Readonly<Record<string, string>> }) => {
        checked.push(call.params?.loginId ?? '');
        await gate;
        return own('ada');
      },
    }) as never;
    noteClientDaemon(client, 'alpha');
    const view = await mount(
      <HomeLeftPanel client={client} now={() => NOW} store={new HomeLogins(client, env, undefined)} />,
    );
    await settle();
    const button = () => view.container.querySelector<HTMLButtonElement>('.fy-together__check');
    await interact(() => button()?.click());
    await interact(() => button()?.click());
    expect(checked).toEqual(['ada']);
    expect(button()?.textContent).toBe('Checking…');
    expect(button()?.disabled).toBe(true);
    await interact(async () => {
      release();
      await gate;
    });
    await settle();
    expect(checked).toEqual(['ada']);
    expect(button()?.textContent).toBe('Check now');
    await view.unmount();
  });

  it('says what to do when no number came, with the link to Logins inside the sentence, never the calm line alone', async () => {
    const run = await setup([own('ada', { store: 'host' })], { ada: own('ada', { store: 'host' }) });
    await interact(() => run.buttons()[0]?.click());
    await settle();
    const said = run.view.container.querySelector('[data-check-said="claude"]');
    // What to do, never a list of guesses; the link is INSIDE the sentence.
    expect(said?.textContent).toBe('No number came. Try again later, or sign in again in Logins.');
    expect(said?.textContent).not.toContain('usual place');
    const link = said?.querySelector('a');
    expect(link?.textContent).toBe('Logins');
    expect(link?.getAttribute('href')).toContain('/settings/logins');
    await run.view.unmount();
  });

  it('a login whose week refilled and was not read since keeps its row AND its Check now button', async () => {
    const refilled = own('ada', {
      store: 'host',
      usage: { fiveHour: {}, weekly: { usedPercent: 90, resetsAt: iso(NOW - 3 * 3_600_000) } },
    });
    const run = await setup([refilled], { ada: refilled });
    expect(run.buttons().map(b => b.textContent)).toEqual(['Check now']);
    expect(run.text()).toContain('refilled');
    expect(run.text()).toContain('not read since');
    await interact(() => run.buttons()[0]?.click());
    await settle();
    expect(run.checked).toEqual(['ada']);
    await run.view.unmount();
  });

  it('a login of the kind signed out: its own line with no link here, and the answer to a press does not send to Logins again', async () => {
    const run = await setup([own('ember', { store: 'host' }), out('atlas')], {
      ember: own('ember', { store: 'host' }),
    });
    const lines = [...run.view.container.querySelectorAll('.fy-together__signed > li')].map(li => li.textContent);
    expect(lines).toEqual(['atlas: signed out']);
    expect(run.view.container.querySelector('.fy-together__signed a')).toBeNull();
    expect(run.text()).not.toContain('No login of this kind');
    expect(run.text()).toContain('Not known yet.');
    // Only ember is asked: atlas is signed out and a press cannot read it.
    await interact(() => run.buttons()[0]?.click());
    await settle();
    expect(run.checked).toEqual(['ember']);
    const said = run.view.container.querySelector('[data-check-said="claude"]');
    expect(said?.textContent).toBe('No number came. Try again later.');
    expect(said?.querySelector('a')).toBeNull();
    await run.view.unmount();
  });

  it('says a refusal the way the Logins button does, with no number invented', async () => {
    const refused = Object.assign(new Error('Unlock this computer with your passkey first.'), {
      status: 403,
      code: 'step_up_required',
    });
    const run = await setup([own('ada')], { ada: refused });
    await interact(() => run.buttons()[0]?.click());
    await settle();
    expect(run.view.container.querySelector('[data-check-said="claude"]')?.textContent).toContain(
      'Unlock this computer with your passkey first.',
    );
    expect(run.view.container.querySelector('.fy-together__num')).toBeNull();
    await run.view.unmount();
  });
});
