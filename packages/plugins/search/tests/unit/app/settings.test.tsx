/**
 * Settings › Web search, drawn over a scripted client (no daemon): a pasted key is write-only (it goes to the Vault route
 * once and is then in no DOM, no storage and no console line), reordering and removing send the WHOLE ordered list of
 * names, Test is the person's own press on one provider, and a change held for the owner says it is waiting.
 */
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { SearchSettings } from '../../../app/settings.tsx';
import type { SearchView } from '../../../contract/index.ts';

const FAKE_KEY = 'srp-fake-key-0123456789abcdef';
const TESTED = {
  provider: 'serper',
  ok: true,
  code: 'ok',
  message: 'The provider answered.',
  at: '2026-12-21T00:00:00Z',
};

const view = (providers: readonly string[], held: readonly string[] = []): SearchView =>
  ({
    providers: providers.map(provider => ({ provider })),
    dailyCap: 200,
    usedToday: 3,
    held,
  }) as SearchView;

interface Call {
  readonly route: string;
  readonly body?: unknown;
}

/** A client that records what is asked and answers `GET /v1/web-search` from `current`. */
const scripted = (current: SearchView, held: readonly string[] = []) => {
  const calls: Call[] = [];
  const client = {
    call: async (route: string, init?: { body?: unknown }): Promise<unknown> => {
      calls.push({ route, body: init?.body });
      // A held change stays out of the effective settings: the next read shows the same providers, and what waits.
      if (route === 'GET /v1/web-search')
        return calls.some(call => call.route === 'PUT /v1/web-search/setup') ? { ...current, held } : current;
      if (route === 'PUT /v1/web-search/setup') return { outcome: held.length === 0 ? 'applied' : 'held', held };
      if (route === 'POST /v1/web-search/test') return TESTED;
      return { name: 'named' };
    },
  };
  return { calls, client: client as never };
};

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    await new Promise<void>(done => setTimeout(done, 0));
  });
};
const press = async (element: Element | null): Promise<void> => {
  await interact(() =>
    must(element, 'the button').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })),
  );
  await settle();
};
const typeInto = async (element: Element | null, value: string): Promise<void> => {
  const field = must(element as HTMLInputElement | null, 'the field');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
const byLabel = (label: string): Element | null => mounted?.container.querySelector(`[aria-label="${label}"]`) ?? null;
const order = (): string[] =>
  [...(mounted?.container.querySelectorAll('[data-search-provider]') ?? [])].map(
    row => row.getAttribute('data-search-provider') ?? '',
  );

describe('Settings › Web search', () => {
  it('sends a replaced key to the Vault once under its own name, and the key is in no DOM, storage or console line', async () => {
    const { calls, client } = scripted(view(['serper', 'brave']));
    const logged = [spyOn(console, 'log'), spyOn(console, 'warn'), spyOn(console, 'error'), spyOn(console, 'info')];
    try {
      mounted = await mount(<SearchSettings client={client} />);
      await settle();
      await press(byLabel('Replace the Brave Search key'));
      const field = must(mounted.container.querySelector('input[type=password]'), 'the key field');
      await typeInto(field, FAKE_KEY);
      await press(mounted.container.querySelector('button[type=submit][data-variant=primary]'));
      expect(calls.filter(call => call.route === 'POST /v1/secrets')).toEqual([
        { route: 'POST /v1/secrets', body: { name: 'BRAVE_API_KEY', value: FAKE_KEY } },
      ]);
      // The field cleared, and the value is nowhere a page, a store or a log could keep it.
      expect(mounted.container.querySelector('input[type=password]')).toBeNull();
      expect(document.documentElement.outerHTML).not.toContain(FAKE_KEY);
      expect(JSON.stringify({ ...localStorage })).not.toContain(FAKE_KEY);
      expect(JSON.stringify({ ...sessionStorage })).not.toContain(FAKE_KEY);
      expect(JSON.stringify(logged.map(spy => spy.mock.calls))).not.toContain(FAKE_KEY);
      // A replaced key changes no list.
      expect(calls.some(call => call.route === 'PUT /v1/web-search/setup')).toBe(false);
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });

  it('adds the first provider: its key goes to the Vault once, the setup names providers only, and the key is kept nowhere', async () => {
    const { calls, client } = scripted(view([]));
    const logged = [spyOn(console, 'log'), spyOn(console, 'warn'), spyOn(console, 'error'), spyOn(console, 'info')];
    try {
      mounted = await mount(<SearchSettings client={client} />);
      await settle();
      await press(mounted.container.querySelector('[role="combobox"][aria-label="Search provider"]'));
      await press(
        [...document.querySelectorAll('[role="option"]')].find(row => row.textContent?.includes('Serper')) ?? null,
      );
      await typeInto(mounted.container.querySelector('input[type=password]'), FAKE_KEY);
      const add = must(mounted.container.querySelector('button[type=submit][data-variant=primary]'), 'the Add button');
      expect(add.textContent).toContain('Add with this key');
      await press(add);
      expect(calls.filter(call => call.route !== 'GET /v1/web-search')).toEqual([
        { route: 'POST /v1/secrets', body: { name: 'SERPER_API_KEY', value: FAKE_KEY } },
        { route: 'PUT /v1/web-search/setup', body: { providers: ['serper'] } },
      ]);
      expect([...document.querySelectorAll('input')].some(input => input.value.includes(FAKE_KEY))).toBe(false);
      expect(document.documentElement.outerHTML).not.toContain(FAKE_KEY);
      expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(FAKE_KEY);
      expect(JSON.stringify(logged.map(spy => spy.mock.calls))).not.toContain(FAKE_KEY);
    } finally {
      for (const spy of logged) spy.mockRestore();
    }
  });

  it('reorders and removes by sending the whole ordered list of names, never a value', async () => {
    const { calls, client } = scripted(view(['serper', 'brave', 'exa']));
    mounted = await mount(<SearchSettings client={client} />);
    await settle();
    expect(order()).toEqual(['serper', 'brave', 'exa']);
    // The first cannot go up and the last cannot go down.
    expect((byLabel('Move Serper up') as HTMLButtonElement).disabled).toBe(true);
    expect((byLabel('Move Exa down') as HTMLButtonElement).disabled).toBe(true);
    await press(byLabel('Move Exa up'));
    await press(byLabel('Remove Brave Search'));
    expect(calls.filter(call => call.route === 'PUT /v1/web-search/setup').map(call => call.body)).toEqual([
      { providers: ['serper', 'exa', 'brave'] },
      { providers: ['serper', 'exa'] },
    ]);
  });

  it('Test is the press of one provider alone', async () => {
    const { calls, client } = scripted(view(['serper', 'brave']));
    mounted = await mount(<SearchSettings client={client} />);
    await settle();
    await press(byLabel('Test Serper'));
    expect(calls.filter(call => call.route === 'POST /v1/web-search/test')).toEqual([
      { route: 'POST /v1/web-search/test', body: { provider: 'serper' } },
    ]);
  });

  it('a provider or a limit held for the owner says it is waiting, and the settings in effect stay on screen', async () => {
    const setups = (calls: readonly Call[]) =>
      calls.filter(call => call.route === 'PUT /v1/web-search/setup').map(call => call.body);
    const waiting = () => mounted?.container.querySelector('[data-search-held]')?.textContent;
    const added = scripted(view(['serper', 'brave']), ['the provider list gains Tavily (TAVILY_API_KEY)']);
    mounted = await mount(<SearchSettings client={added.client} />);
    await settle();
    expect(waiting()).toBeUndefined();
    await press(mounted.container.querySelector('[role="combobox"][aria-label="Search provider"]'));
    await press(
      [...document.querySelectorAll('[role="option"]')].find(row => row.textContent?.includes('Tavily')) ?? null,
    );
    await press(mounted.container.querySelector('button[type=submit][data-variant=primary]'));
    expect(setups(added.calls)).toEqual([{ providers: ['serper', 'brave', 'tavily'] }]);
    expect(waiting()).toContain('Waiting for your approval: the provider list gains Tavily (TAVILY_API_KEY).');
    expect(order(), 'Tavily is not in effect yet').toEqual(['serper', 'brave']);
    await mounted.unmount();

    const raised = scripted(view(['serper']), ['the daily limit goes from 200 to 500']);
    mounted = await mount(<SearchSettings client={raised.client} />);
    await settle();
    await typeInto(byLabel('Searches a day'), '500');
    await press(mounted.container.querySelector('form[aria-label="Daily search limit"] button[type=submit]'));
    expect(setups(raised.calls)).toEqual([{ dailyCap: 500 }]);
    expect(waiting()).toContain('Waiting for your approval: the daily limit goes from 200 to 500.');
    expect(mounted.container.textContent).toContain('3 of 200 searches used today');
  });

  it('a change held for the owner says it is waiting', async () => {
    const { client } = scripted(view(['serper'], ['the provider list gains Tavily']));
    mounted = await mount(<SearchSettings client={client} />);
    await settle();
    expect(mounted.container.querySelector('[data-search-held]')?.textContent).toContain(
      'Waiting for your approval: the provider list gains Tavily.',
    );
  });
});

it('a machine that asks for the passkey first: it says so with the way to it, and the press shows the keys', async () => {
  const quiets: unknown[] = [];
  const client = {
    call: async (_route: string, init?: { quiet?: boolean }) => {
      quiets.push(init?.quiet);
      if (init?.quiet !== false)
        throw Object.assign(new Error('needs a passkey confirmation'), { status: 403, code: 'grant_step_up_required' });
      return view(['serper']);
    },
  };
  mounted = await mount(<SearchSettings client={client as never} />);
  await settle();
  const root = mounted.container;
  expect(root.textContent).toBe(
    'This machine wants your passkey before it shows which search keys it holds.Confirm it’s you to see this',
  );
  await interact(() => must(root.querySelector<HTMLButtonElement>('[data-confirm-to-see] button'), 'the way').click());
  await settle();
  expect(root.querySelector('[data-search-provider="serper"]')).not.toBeNull();
  expect(quiets).toEqual([true, false]);
});

it('a list that stands stays when the read after a save asks for the passkey, and says that it may be old', async () => {
  let reads = 0;
  const client = {
    call: async (route: string, init?: { quiet?: boolean }) => {
      if (route !== 'GET /v1/web-search') return TESTED;
      reads += 1;
      if (reads > 1 && init?.quiet !== false)
        throw Object.assign(new Error('needs a passkey confirmation'), { status: 403, code: 'grant_step_up_required' });
      return view(['serper']);
    },
  };
  mounted = await mount(<SearchSettings client={client as never} />);
  await settle();
  const root = mounted.container;
  const test = [...root.querySelectorAll('button')].find(button => button.textContent?.includes('Test'));
  await interact(() => must(test, 'Test').click());
  await settle();
  expect(reads).toBe(2);
  expect(root.querySelector('[data-search-provider="serper"]')).not.toBeNull();
  expect(root.querySelector('[data-confirm-to-see] p')?.textContent).toBe(
    'What you see here may be old. This machine wants your passkey before it looks again.',
  );
  await interact(() => must(root.querySelector<HTMLButtonElement>('[data-confirm-to-see] button'), 'the way').click());
  await settle();
  expect(root.querySelector('[data-confirm-to-see]')).toBeNull();
});

it('a machine that gave no answer: it says so with a way to try again, and a list that stands stays with the key half typed in it', async () => {
  const answers: (() => Promise<SearchView>)[] = [];
  const fail = () => Promise.reject(new Error('no answer'));
  const client = {
    call: async (route: string) =>
      route === 'GET /v1/web-search' ? await must(answers.shift(), 'an answer')() : TESTED,
  };
  answers.push(fail, async () => view(['serper', 'tavily']));
  mounted = await mount(<SearchSettings client={client as never} />);
  await settle();
  const root = mounted.container;
  const unread = () => root.querySelector('[data-search-unread]');
  const again = () => unread()?.querySelector('button') ?? null;
  expect(unread()?.textContent).toBe(
    'This browser could not read this machine’s web search settings: no answerTry again',
  );
  await press(again());
  expect([unread(), order()]).toEqual([null, ['serper', 'tavily']]);

  // A key half typed in one row, and the look after a Test of the other one fails.
  await press(byLabel('Replace the Tavily key'));
  const field = () => root.querySelector<HTMLInputElement>('#search-key-tavily');
  await typeInto(field(), 'half-typed');
  answers.push(fail);
  await press(byLabel('Test Serper'));
  expect([order(), field()?.value]).toEqual([['serper', 'tavily'], 'half-typed']);
  expect(unread()?.textContent).toBe(
    'What you see here may be old. This browser could not read this machine’s web search settings: no answerTry again',
  );

  // While it reads the button stays and shows that it works; then the line goes, and the key is still there.
  const late = Promise.withResolvers<SearchView>();
  answers.push(() => late.promise);
  await press(again());
  expect(again()?.getAttribute('aria-busy')).toBe('true');
  await interact(() => late.resolve(view(['serper', 'tavily'])));
  await settle();
  expect([unread(), field()?.value]).toEqual([null, 'half-typed']);
});
