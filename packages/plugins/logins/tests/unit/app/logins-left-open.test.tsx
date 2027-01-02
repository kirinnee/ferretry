import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { LoginEnvironment } from '../../../contract/index.ts';
import { LoginSignIn } from '../../../app/features/login-sign-in.tsx';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { scripted } from './support/client.ts';
import { claudeFlow } from './support/harness-login.ts';
import { typeInto } from './support/typing.ts';

// The page LOGINS and a login's own page, left open while the computer reads the numbers again and says nothing of it.

const MIN = 60_000;
const START = Date.parse('2026-10-13T08:00:00.000Z');
const LIST = 'GET /v1/logins';
const real = globalThis.setInterval;
const realTimeout = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;

/** The waits of `every` ms the page begins: held here, so a test sees one begin anew and lets it run out itself. */
const holdWaits = (every: number) => {
  const begun: { readonly run: () => void; over: boolean }[] = [];
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== every) return realTimeout(run, ms, ...(rest as []));
    begun.push({ run, over: false });
    return -begun.length;
  }) as never;
  globalThis.clearTimeout = ((id?: number) => {
    const held = typeof id === 'number' && id < 0 ? begun[-id - 1] : undefined;
    if (held === undefined) realClear(id);
    else held.over = true;
  }) as never;
  return {
    begun,
    letGo: () => {
      globalThis.setTimeout = realTimeout;
      globalThis.clearTimeout = realClear;
    },
  };
};

let looks: (() => void)[] = [];
beforeEach(() => {
  looks = [];
  window.history.pushState({}, '', '/');
  globalThis.setInterval = ((look: () => void, every: number) => {
    if (every !== 30_000) return real(look, every);
    looks.push(look);
    return 0;
  }) as never;
});
afterEach(() => {
  globalThis.setInterval = real;
  globalThis.setTimeout = realTimeout;
  globalThis.clearTimeout = realClear;
  window.history.pushState({}, '', '/');
});

const needsKey: LoginEnvironment = {
  preset: { id: 'zai-glm', label: 'GLM / Z.ai', docs: 'https://docs.example.test' },
  variables: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['GLM_WORK'], set: false }],
  quotaSource: 'zai-coding-plan',
  missingSecrets: ['GLM_WORK'],
  test: { available: true, spends: 'nothing', note: 'Reads your quota. Spends nothing.' },
};
const keyBox = {
  store: 'environment' as const,
  email: undefined,
  environment: needsKey,
  status: {
    word: 'needs_sign_in' as const,
    label: 'Needs a key',
    reason: 'not_signed_in' as const,
    explanation: 'A secret this login names is not stored yet.',
    lastCheckInconclusive: false,
  },
};

/** The page over a computer whose clock reads the number anew by itself: `number` is what it holds, read at `readAt`. */
const open = async (more: Parameters<typeof login>[0] = {}) => {
  const world = { at: START, number: 45, readAt: START, reads: 0, down: false };
  const row = (id: string) =>
    login({
      id,
      ...more,
      usage: {
        fiveHour: { usedPercent: world.number, resetsAt: new Date(START + 180 * MIN).toISOString() as never },
        weekly: {},
        at: new Date(world.readAt).toISOString() as never,
        // A login with a key of its own says its provider's windows instead.
        ...(more.environment === undefined
          ? {}
          : {
              provider: {
                source: 'zai-coding-plan' as const,
                via: 'endpoint' as const,
                windows: [{ label: '5h' as const, usedPercent: world.number }],
                exhausted: false,
                unverified: false,
                at: new Date(world.readAt).toISOString() as never,
              },
            }),
      },
    });
  const client = scripted({
    [LIST]: () => {
      world.reads += 1;
      if (world.down) throw new Error('down');
      return loginList(row('one'), row('two'));
    },
  });
  const view = await mount(<SignInsTab client={client} now={() => world.at} />);
  const settle = () => interact(() => new Promise(resolve => setTimeout(resolve, 5)));
  const c = view.container;
  const until = async (shown: () => boolean, what: string) => {
    for (let tries = 0; tries < 300 && !shown(); tries += 1) await settle();
    if (!shown()) throw new Error(`never shown: ${what}`);
  };
  await until(() => c.querySelector('[data-login-row="one"]') !== null, 'the list');
  return {
    world,
    c,
    until,
    /** What each login on the page says of its five hours. */
    bars: () =>
      [...c.querySelectorAll('[data-login-usage] [role="img"]')]
        .map(bar => bar.getAttribute('aria-label') ?? '')
        .filter(words => words.startsWith('5h')),
    provider: () => c.querySelector('[data-provider-quota]')?.textContent ?? '',
    /** Time goes by and the page looks at its clock, as it does every half minute. */
    pass: async (ms: number) => {
      world.at += ms;
      await interact(() => {
        for (const look of looks) look();
      });
      await settle();
      return world.reads;
    },
    /** The computer reads the number again, and tells nobody. */
    round: (number: number) => {
      world.number = number;
      world.readAt = world.at;
    },
    openPage: async () => {
      await interact(() => must(c.querySelector<HTMLElement>('[data-login-row="one"]'), 'the row').click());
      await until(() => c.querySelector('[data-login-row="two"]') === null, 'the login’s own page');
    },
    unmount: () => view.unmount(),
  };
};

describe('the page Logins, left open', () => {
  it('shows the number of a second round with no reload, by one request for all cards', async () => {
    const page = await open();
    expect(page.bars()).toEqual(Array(2).fill('5h: 45% used, read just now · resets in 3h'));
    page.world.at += 14 * MIN;
    page.round(52);
    expect(await page.pass(MIN)).toBe(2);
    expect(page.bars()).toEqual(Array(2).fill('5h: 52% used, read 1 min ago · resets in 2h'));
    await page.unmount();
  });

  it('says how old the number is while it stands: 5 minutes later it is not "just now", though the list was read again', async () => {
    const page = await open();
    expect(await page.pass(2 * MIN - 1)).toBe(1);
    expect(await page.pass(3 * MIN + 1)).toBe(2);
    expect(page.bars()[0]).toContain('45% used, read 5 min ago');
    await page.unmount();
  });

  it('with the computer away keeps the number with its growing age, and asks once a minute', async () => {
    const page = await open();
    page.world.down = true;
    expect(await page.pass(15 * MIN)).toBe(2);
    expect(page.bars()[0]).toContain('45% used, read 15 min ago');
    expect(await page.pass(30_000)).toBe(2);
    expect(await page.pass(30_000)).toBe(3);
    expect(page.bars()[0]).toContain('45% used, read 16 min ago');
    page.world.down = false;
    page.round(52);
    expect(await page.pass(MIN)).toBe(4);
    expect(page.bars()[0]).toContain('52% used, read 1 min ago');
    await page.unmount();
  });

  it('a list that could not be read at all comes by itself a minute later', async () => {
    const calls = { reads: 0, at: START };
    const client = scripted({
      [LIST]: () => {
        calls.reads += 1;
        if (calls.reads === 1) throw new Error('down');
        return loginList(login({ id: 'one' }));
      },
    });
    const view = await mount(<SignInsTab client={client} now={() => calls.at} />);
    const look = async (ms: number) => {
      calls.at += ms;
      await interact(() => {
        for (const each of looks) each();
      });
      await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    };
    await look(0);
    expect(view.container.querySelector('[data-logins-failed]')).not.toBeNull();
    await look(MIN);
    expect(view.container.querySelector('[data-login-row="one"]')).not.toBeNull();
    expect(calls.reads).toBe(2);
    await view.unmount();
  });
});

describe('a login’s own page, left open', () => {
  it('takes the new number while half a key is typed in its box, and the box and the words stand', async () => {
    const page = await open(keyBox);
    await page.openPage();
    const box = () => page.c.querySelector<HTMLInputElement>('[data-login-missing-key="GLM_WORK"] input');
    const field = must(box(), 'the key box');
    await typeInto(field, 'half a ma');
    expect(page.provider()).toContain('45% used');
    const before = page.world.reads;
    page.round(52);
    expect(await page.pass(15 * MIN)).toBe(before + 1);
    expect(page.provider()).toContain('52% used');
    expect(page.provider()).not.toContain('45% used');
    expect(box()).toBe(field);
    expect(field.value).toBe('half a ma');
    await page.unmount();
  });

  it('takes it while half a nickname is typed, and neither the field nor Save goes', async () => {
    const page = await open();
    await page.openPage();
    const box = () => page.c.querySelector<HTMLInputElement>('[data-login-label] input');
    const field = must(box(), 'the nickname');
    await typeInto(field, 'half a ni');
    page.round(52);
    await page.pass(15 * MIN);
    expect(page.bars()[0]).toContain('52% used, read 15 min ago');
    expect(box()).toBe(field);
    expect(field.value).toBe('half a ni');
    expect(page.c.querySelector('[data-login-label] [data-change-submit]')).not.toBeNull();
    await page.unmount();
  });

  it('goes on waiting for a sign-in while the page is drawn again and again: the next reading still comes', async () => {
    const POLL = 4_321;
    const waits = holdWaits(POLL);
    let readings = 0;
    const client = scripted({
      [LIST]: loginList(login({ id: 'one', status: { ...keyBox.status, label: 'Needs sign-in' } })),
      'GET /v1/grants': {
        capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }],
      },
      'POST /v1/logins/sign-in': claudeFlow('awaiting-code'),
      'GET /v1/logins/sign-in/:flowId': () => {
        readings += 1;
        return claudeFlow('awaiting-code');
      },
    });
    const view = await mount(<SignInsTab client={client} pollMs={POLL} />);
    const c = view.container;
    // Every look draws the page again.
    const draw = () =>
      interact(async () => {
        for (const look of looks) look();
        await new Promise(resolve => setTimeout(resolve, 10));
      });
    const until = async (shown: () => boolean, what: string) => {
      for (let tries = 0; tries < 400 && !shown(); tries += 1) await draw();
      if (!shown()) throw new Error(`never shown: ${what}`);
    };
    await until(() => c.querySelector('[data-login-row]') !== null, 'the row');
    await interact(() => must(c.querySelector<HTMLElement>('[data-login-row]'), 'the row').click());
    const press = () =>
      [...c.querySelectorAll('button')].find(
        button => button.textContent === 'Sign in to Claude Code' && !button.disabled,
      );
    await until(() => press() !== undefined, 'Sign in');
    await interact(() => must(press() ?? null, 'Sign in').click());
    await until(() => c.querySelector('[data-claude-login="awaiting-code"]') !== null, 'the code step');
    await draw();
    const begun = waits.begun.length;
    for (let times = 0; times < 6; times += 1) await draw();
    // Six draws later the very same wait stands: none was broken off, none began anew.
    expect(waits.begun.length).toBe(begun);
    const [standing, ...others] = waits.begun.filter(wait => !wait.over);
    expect(others).toEqual([]);
    expect(readings).toBe(0);
    await interact(() => must(standing ?? null, 'the wait').run());
    await until(() => readings === 1, 'the reading of the sign-in');
    await view.unmount();
    waits.letGo();
  });

  it('tells the page of the last draw that the sign-in is done, not the one the wait began with', async () => {
    const POLL = 4_321;
    const waits = holdWaits(POLL);
    const told: string[] = [];
    const client = scripted({
      'GET /v1/grants': {
        capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }],
      },
      'POST /v1/logins/sign-in': claudeFlow('awaiting-code'),
      'GET /v1/logins/sign-in/:flowId': claudeFlow('complete'),
    });
    const asked = login({ id: 'one', status: { ...keyBox.status, label: 'Needs sign-in' } });
    const drawn = (by: string) => (
      <LoginSignIn
        autoStart
        client={client}
        clock={() => 0}
        login={asked}
        machineName="box"
        onSignedIn={() => void told.push(by)}
        pollMs={POLL}
      />
    );
    const turn = () => interact(() => new Promise(resolve => setTimeout(resolve, 5)));
    const view = await mount(drawn('the first draw'));
    for (let tries = 0; tries < 100 && waits.begun.every(wait => wait.over); tries += 1) await turn();
    await view.render(drawn('the last draw'));
    await interact(() => must(waits.begun.find(wait => !wait.over) ?? null, 'the wait').run());
    for (let tries = 0; tries < 100 && told.length === 0; tries += 1) await turn();
    expect(told).toEqual(['the last draw']);
    await view.unmount();
    waits.letGo();
  });

  it('says its age as it grows, and with the computer away too', async () => {
    const page = await open();
    await page.openPage();
    page.world.down = true;
    await page.pass(5 * MIN);
    expect(page.bars()[0]).toContain('45% used, read 5 min ago');
    await page.pass(15 * MIN);
    expect(page.bars()[0]).toContain('45% used, read 20 min ago');
    await page.unmount();
  });
});
