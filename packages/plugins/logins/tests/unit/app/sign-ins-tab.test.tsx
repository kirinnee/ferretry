import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { AddLoginPanel } from '../../../app/features/add-login-panel.tsx';
import { LoginSignInPanel } from '../../../app/features/login-sign-in-panel.tsx';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { typeInto } from './support/typing.ts';
import { CLAUDE_URL, claudeFlow } from './support/harness-login.ts';

// Opening a login writes its address, so the window's hash is reset around every test here: the
// tab must never start on a page a previous test happened to leave behind, nor leave one behind.
beforeEach(() => {
  window.history.pushState({}, '', '/');
});
afterEach(() => {
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const LIST = 'GET /v1/logins';
const START = 'POST /v1/logins/sign-in';
const SUBMIT = 'POST /v1/logins/sign-in/:flowId';

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

/** What the grants say about this caller: the fleet may be configured, nothing more asked. */
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const GRANTS = 'GET /v1/grants';

/** A button is clicked once it can be: a change button waits for the grants read before it is offered. */
const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await until(() => !(target as HTMLButtonElement).disabled, `${what} to be enabled`);
  await interact(() => target.click());
};

const needsSignIn = (id = 'claude-you') =>
  login({
    id,
    status: {
      word: 'needs_sign_in',
      label: 'Needs sign-in',
      reason: 'not_signed_in',
      explanation: 'Sign in to use it.',
      lastCheckInconclusive: false,
    },
  });

describe('the Sign-ins tab', () => {
  it('lists the logins by harness with status, use and usage, and opens one on a click', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(login(), login({ id: 'codex-you', harness: 'codex', harnesses: ['codex'], email: 'c@x.y' })),
      },
      calls,
    );
    const view = await mount(<SignInsTab client={client} now={() => Date.parse('2026-11-01T10:00:00.000Z')} />);
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the tab');
    const c = view.container;
    expect(c.querySelector('[data-logins-group="claude-code"]')?.textContent).toContain('you@example.com');
    expect(c.querySelector('[data-logins-group="codex"]')?.textContent).toContain('c@x.y');
    // The email is the name, so it can wrap anywhere on a narrow card; the bar sits under its label on a phone.
    expect(c.querySelector('[data-login-usage] [role="img"]')?.className).toContain('basis-full');
    expect(c.textContent).toContain('Ready · Used by 1 runtime');
    expect(c.textContent).toContain('5h12% used');
    await click(c.querySelector('[data-login-row="claude-you"]'), 'the row');
    expect(c.querySelector('[data-login-page="claude-you"]')).not.toBeNull();
    await click(c.querySelector('[data-page-back]'), 'back');
    expect(c.querySelector('[data-logins-tab]')).not.toBeNull();
    // The list reads what this caller may change once for its cards; a login's own page reads it again for itself.
    expect(calls.map(call => call.route).toSorted()).toEqual(['GET /v1/grants', 'GET /v1/grants', LIST]);
    await view.unmount();
  });

  it('says so when there are no logins, and shows a read that failed in the daemon’s words', async () => {
    const empty = await mount(<SignInsTab client={scripted({ [LIST]: loginList() })} />);
    await until(() => empty.container.querySelector('[data-logins-empty]') !== null, 'the empty state');
    expect(empty.container.textContent).toContain('No logins on box');
    await empty.unmount();

    const failing = await mount(
      <SignInsTab
        client={scripted({
          [LIST]: Object.assign(new Error('x'), {
            status: 503,
            code: 'plugin_unavailable',
            message: 'Logins is paused.',
          }),
        })}
      />,
    );
    await until(() => failing.container.querySelector('[data-logins-failed]') !== null, 'the failure');
    expect(failing.container.querySelector('[data-logins-failed]')?.textContent).toBe('Logins is paused.');
    await failing.unmount();
  });

  it('checks a login now through its own route and says what came of it', async () => {
    const calls: Call[] = [];
    const client = scripted(
      { [LIST]: loginList(login()), [GRANTS]: OPEN, 'POST /v1/logins/:loginId/check': login() },
      calls,
    );
    const view = await mount(<SignInsTab client={client} />);
    await until(() => view.container.querySelector('[data-login-row]') !== null, 'the row');
    await click(view.container.querySelector('[data-login-row]'), 'the row');
    await click(view.container.querySelector('[data-login-actions] [data-change-submit]'), 'Check now');
    await until(() => view.container.querySelector('[data-login-notice]') !== null, 'the notice');
    expect(view.container.querySelector('[data-login-notice]')?.textContent).toBe('Checked. The login works.');
    expect(calls.map(call => call.route)).toContain('POST /v1/logins/:loginId/check');
    await view.unmount();
  });

  it('shows the daemon’s own words for a dead host login, on its card and on its page', async () => {
    const dead = login({
      id: 'claude-host',
      store: 'host',
      status: {
        word: 'needs_sign_in',
        label: 'Signed out — sign in again',
        reason: 'refresh_expired',
        explanation: 'Sign in again.',
        lastCheckInconclusive: false,
      },
    });
    const view = await mount(<SignInsTab client={scripted({ [LIST]: loginList(dead), [GRANTS]: OPEN })} />);
    await until(() => view.container.querySelector('[data-login-row]') !== null, 'the row');
    const card = view.container.querySelector('[data-login-row="claude-host"]');
    expect(card?.textContent).toContain('Signed out — sign in again');
    expect(card?.textContent).not.toContain('Needs sign-in');
    await click(card, 'the row');
    const page = view.container.querySelector('[data-login-status="needs_sign_in"]');
    expect(page?.textContent).toContain('Signed out — sign in again');
    expect(page?.textContent).not.toContain('Needs sign-in');
    await view.unmount();
  });

  it('offers the sign-in on a login that needs one, shows the page address once, and takes the code back', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(needsSignIn()),
        [GRANTS]: OPEN,
        [START]: claudeFlow('awaiting-code'),
        [SUBMIT]: { outcome: 'accepted', flow: claudeFlow('complete') },
      },
      calls,
    );
    const view = await mount(<SignInsTab client={client} pollMs={60_000} />);
    await until(() => view.container.querySelector('[data-login-row]') !== null, 'the row');
    await click(view.container.querySelector('[data-login-row]'), 'the row');
    await click(
      Array.from(view.container.querySelectorAll('button')).find(
        button => button.textContent === 'Sign in to Claude Code',
      ) ?? null,
      'Sign in',
    );
    await until(() => view.container.querySelector('[data-claude-login="awaiting-code"]') !== null, 'the code step');
    expect(view.container.querySelector('[data-sign-in-open]')).not.toBeNull();
    expect(view.container.textContent).not.toContain(CLAUDE_URL);
    const field = must(
      view.container.querySelector('input[type="password"]') as HTMLInputElement | null,
      'the code field',
    );
    await interact(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(field, 'the-pasted-code');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(view.container.querySelector('[data-sign-in-check]'), 'Check');
    await until(() => calls.some(call => call.route === SUBMIT), 'the submission');
    expect(calls.find(call => call.route === START)?.body).toEqual({ loginId: 'claude-you' });
    expect(calls.find(call => call.route === SUBMIT)?.body).toEqual({ code: 'the-pasted-code' });
    // The code is never left in what the tree renders.
    expect(view.container.innerHTML).not.toContain('the-pasted-code');
    await view.unmount();
  });
});

describe('finding a login and signing it in from its card', () => {
  it('names each card by its email, with the file name under it', async () => {
    const client = scripted({
      [LIST]: loginList(login(), login({ id: 'claude-login', email: 'second@example.com' })),
    });
    const view = await mount(<SignInsTab client={client} />);
    await until(() => view.container.querySelector('[data-login-card-wrap="claude-login"]') !== null, 'the card');
    const card = must(view.container.querySelector('[data-login-card-wrap="claude-login"]'), 'the card');
    expect(card.querySelector('[data-login-name]')?.textContent).toBe('second@example.com');
    expect(card.querySelector('[data-login-email]')).toBeNull();
    expect(card.querySelector('[data-login-file]')?.textContent).toBe('claude-login');
    await click(card.querySelector('[data-login-row]'), 'the card');
    expect(view.container.querySelector('[data-login-page] h3')?.textContent).toBe('second@example.com');
    await view.unmount();
  });

  it('starts the sign-in on the card in one press, and never opens the login’s page', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(login(), needsSignIn('claude-login')),
        [GRANTS]: OPEN,
        [START]: claudeFlow('awaiting-code'),
        'DELETE /v1/logins/sign-in/:flowId': {},
      },
      calls,
    );
    const view = await mount(<SignInsTab client={client} pollMs={60_000} />);
    await until(() => view.container.querySelector('[data-login-card-sign-in]') !== null, 'the button');
    const cards = [...view.container.querySelectorAll('[data-login-card-wrap]')];
    expect(cards.map(card => card.getAttribute('data-login-card-wrap'))).toEqual(['claude-login', 'claude-you']);
    expect(cards[1]?.querySelector('[data-login-card-sign-in]')).toBeNull();
    await click(cards[0]?.querySelector('[data-login-card-sign-in]') ?? null, 'Sign in');
    await until(() => view.container.querySelector('[data-claude-login="awaiting-code"]') !== null, 'the code step');
    expect(calls.filter(call => call.route === START).map(call => call.body)).toEqual([{ loginId: 'claude-login' }]);
    expect(view.container.querySelector('[data-login-page]')).toBeNull();
    // Cancelling folds the card back to its button.
    await click(
      Array.from(view.container.querySelectorAll('button')).find(button => button.textContent === 'Cancel') ?? null,
      'Cancel',
    );
    await until(() => view.container.querySelector('[data-login-card-sign-in]') !== null, 'the button again');
    expect(view.container.querySelector('[data-login-sign-in]')).toBeNull();
    await view.unmount();
  });

  it('lets go of a sign-in that failed, so the other cards work again', async () => {
    const client = scripted({
      [LIST]: loginList(needsSignIn('one'), needsSignIn('two')),
      [GRANTS]: OPEN,
      [START]: claudeFlow('failed'),
    });
    const view = await mount(<SignInsTab client={client} pollMs={60_000} />);
    const button = (id: string) => view.container.querySelector<HTMLButtonElement>(`[data-login-card-sign-in="${id}"]`);
    await until(() => button('one') !== null, 'the button');
    await click(button('one'), 'Sign in');
    await until(() => view.container.querySelector('[data-login-sign-in="failed"]') !== null, 'the failure');
    expect(button('two')?.disabled).toBe(true);
    await click(view.container.querySelector('[data-login-sign-in-close]'), 'Not now');
    expect(view.container.querySelector('[data-login-sign-in]')).toBeNull();
    expect(button('two')?.disabled).toBe(false);
    await view.unmount();
  });

  it('says on the list that the sign-in worked, and why a login without the button waits', async () => {
    let done = false;
    const noSecret = { ...needsSignIn('no-key'), signIn: { available: false as const, reason: 'Store its secret.' } };
    const client = scripted({
      [LIST]: () => loginList(done ? login({ id: 'one' }) : needsSignIn('one'), noSecret),
      [GRANTS]: OPEN,
      [START]: () => {
        done = true;
        return claudeFlow('complete');
      },
    });
    const view = await mount(<SignInsTab client={client} pollMs={60_000} />);
    await until(() => view.container.querySelector('[data-login-card-sign-in="one"]') !== null, 'the button');
    expect(view.container.querySelector('[data-login-card-sign-in="no-key"]')).toBeNull();
    expect(view.container.querySelector('[data-login-card-wrap="no-key"] [data-login-card-why]')?.textContent).toBe(
      'Sign in to use it.',
    );
    await click(view.container.querySelector('[data-login-card-sign-in="one"]'), 'Sign in');
    await until(() => view.container.querySelector('[data-login-signed-in]') !== null, 'the sentence');
    expect(view.container.querySelector('[data-login-signed-in]')?.textContent).toMatch(
      /^you@example\.com[^:]*: Signed in\./u,
    );
    await until(
      () => view.container.querySelector('[data-logins-group="claude-code"] [data-login-card-wrap="one"]') !== null,
      'the card in its own group',
    );
    await view.unmount();
  });

  it('says a refused sign-in on the card, with a way back', async () => {
    const client = scripted({ [LIST]: loginList(needsSignIn()), [GRANTS]: OPEN });
    const view = await mount(<SignInsTab client={client} pollMs={60_000} />);
    await until(() => view.container.querySelector('[data-login-card-sign-in]') !== null, 'the button');
    await click(view.container.querySelector('[data-login-card-sign-in]'), 'Sign in');
    await until(() => view.container.querySelector('[data-change-refusal]') !== null, 'the refusal');
    await click(view.container.querySelector('[data-login-sign-in-close]'), 'Not now');
    expect(view.container.querySelector('[data-login-sign-in]')).toBeNull();
    await view.unmount();
  });
});

describe('the refresher’s renewal on the card and on the login’s page', () => {
  const NOW = Date.parse('2026-12-19T20:00:00.000Z');

  it('shows the next renewal, and a due Claude login says it needs you to sign in', async () => {
    const client = scripted({
      [LIST]: loginList(
        login({
          renewal: { nextAt: '2026-12-19T20:30:00.000Z', last: { at: '2026-12-19T19:00:00.000Z', result: 'renewed' } },
        }),
        login({
          id: 'claude-due',
          email: 'due@example.com',
          renewal: {
            nextAt: '2026-12-19T19:50:00.000Z',
            last: { at: '2026-12-19T19:50:00.000Z', result: 'needs_you' },
          },
        }),
        login({ id: 'claude-plain', email: 'plain@example.com' }),
      ),
    });
    const view = await mount(<SignInsTab client={client} now={() => NOW} />);
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the tab');
    const card = (id: string) => view.container.querySelector(`[data-login-card-wrap="${id}"]`)?.textContent ?? '';
    expect(card('claude-you')).toContain('Renewed 1 h ago. Next renewal in 30 min.');
    expect(card('claude-due')).toContain('Needs you to sign in again');
    expect(
      view.container.querySelector('[data-login-card-wrap="claude-due"] [data-login-renewal="needs_you"]'),
    ).not.toBeNull();
    expect(card('claude-plain')).not.toContain('renewal');
    await click(view.container.querySelector('[data-login-row="claude-due"]'), 'the row');
    expect(view.container.querySelector('[data-login-page="claude-due"] [data-login-renewal]')?.textContent).toContain(
      'Needs you to sign in again',
    );
    await view.unmount();
  });
});

describe('an idle Claude login that holds its renewal token', () => {
  const NOW = Date.parse('2026-12-19T20:00:00.000Z');
  const resting = (id: string, harness: string) =>
    login({
      id,
      harness,
      harnesses: [harness],
      email: `${id}@example.com`,
      status: {
        word: 'refresh_due',
        label: 'Refresh due',
        reason: 'access_expired_refreshable',
        explanation: 'The access token has expired. It renews itself the next time it is used.',
        lastCheckInconclusive: false,
      },
      usage: {
        at: '2026-12-19T11:00:00.000Z',
        fiveHour: { usedPercent: 18, resetsAt: '2026-12-19T14:00:00.000Z' },
        weekly: { usedPercent: 99, resetsAt: '2026-12-22T14:00:00.000Z' },
      },
      renewal: { nextAt: '2026-12-19T19:50:00.000Z', last: { at: '2026-12-19T19:50:00.000Z', result: 'needs_you' } },
    });

  it('says it rests, draws no brown line and no half circle, and keeps its quota; Codex keeps its own words', async () => {
    const client = scripted({
      [LIST]: loginList(resting('claude-idle', 'claude-code'), resting('codex-due', 'codex')),
    });
    const view = await mount(<SignInsTab client={client} now={() => NOW} />);
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the tab');
    const card = (id: string) => view.container.querySelector(`[data-login-card-wrap="${id}"]`);
    const idle = card('claude-idle')?.textContent ?? '';
    expect(idle).toContain('Resting. It renews itself when a ferret uses it.');
    expect(idle).not.toContain('Needs you to sign in');
    expect(idle).not.toContain('Refresh due');
    // Its last number, with its age; the five hours refilled since, so their old number is not said.
    expect(idle).toContain('99% used');
    expect(idle).toContain('Read 9 hours ago');
    expect(idle).toContain('refilled since, as far as we know');
    expect(idle).not.toContain('18% used');
    expect(card('claude-idle')?.querySelector('[data-status-shape="refresh_due"]')).toBeNull();
    expect(card('claude-idle')?.querySelector('[data-login-renewal="needs_you"]')).toBeNull();
    expect(card('codex-due')?.textContent ?? '').toContain('Refresh due');
    await view.unmount();
  });
});

describe('the page the address names', () => {
  /** Set the address the way a browser does, and tell the tab it changed. */
  const address = async (hash: string): Promise<void> => {
    await interact(() => {
      window.location.hash = hash;
      window.dispatchEvent(new Event('hashchange'));
    });
  };

  it('opens on the login a #machines/<m>/sign-ins/<loginId> link names, when the tab mounts', async () => {
    window.location.hash = '#machines/box/sign-ins/claude-you';
    const view = await mount(<SignInsTab client={scripted({ [LIST]: loginList(login()) })} />);
    await until(() => view.container.querySelector('[data-login-page="claude-you"]') !== null, 'the page');
    expect(view.container.querySelector('[data-login-page]')?.getAttribute('data-login-page')).toBe('claude-you');
    expect(view.container.querySelector('[data-logins-tab]')).toBeNull();
    await view.unmount();
  });

  it('follows the address while it is open, and a bare sign-ins address opens the list', async () => {
    window.location.hash = '#machines/box/sign-ins';
    const view = await mount(<SignInsTab client={scripted({ [LIST]: loginList(login()) })} />);
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the list');
    await address('#machines/box/sign-ins/claude-you');
    await until(() => view.container.querySelector('[data-login-page="claude-you"]') !== null, 'the page');
    await address('#machines/box/sign-ins');
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the list');
    expect(view.container.querySelector('[data-login-missing]')).toBeNull();
    // Another tab's address names no login: the list stays, and says nothing.
    await address('#machines/box/runtimes/claude-default');
    await until(() => view.container.querySelector('[data-login-page]') === null, 'no page');
    expect(view.container.querySelector('[data-logins-tab]')).not.toBeNull();
    expect(view.container.querySelector('[data-login-missing]')).toBeNull();
    await view.unmount();
  });

  it('keeps today’s notice when the address names a login that is not on the machine', async () => {
    window.location.hash = '#machines/box/sign-ins/claude-gone';
    const view = await mount(<SignInsTab client={scripted({ [LIST]: loginList(login()) })} />);
    await until(() => view.container.querySelector('[data-login-missing]') !== null, 'the notice');
    expect(view.container.querySelector('[data-login-missing]')?.textContent).toBe(
      'That login is not on box any more.',
    );
    expect(view.container.querySelectorAll('[data-login-row]')).toHaveLength(1);
    await view.unmount();
  });

  it('writes the address when the tab itself opens a page, and closes it back to the list', async () => {
    window.location.hash = '#machines/box/sign-ins';
    const view = await mount(<SignInsTab client={scripted({ [LIST]: loginList(login()) })} />);
    await until(() => view.container.querySelector('[data-login-row]') !== null, 'the row');
    await click(view.container.querySelector('[data-login-row="claude-you"]'), 'the row');
    expect(window.location.hash).toBe('#machines/box/sign-ins/claude-you');
    await click(view.container.querySelector('[data-page-back]'), 'back');
    expect(window.location.hash).toBe('#machines/box/sign-ins');
    await view.unmount();
  });

  it('lands on the page of the login the add screen added, at the address that names it', async () => {
    const calls: Call[] = [];
    // The list read before the add is empty; the reload after it carries the login the change made.
    const client = scripted(
      {
        'GET /v1/logins/presets': { presets: [PRESET] },
        [LIST]: () =>
          calls.some(call => call.route === APPLY) ? loginList(login({ id: 'claude-zai-glm' })) : loginList(),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.add', id: 'claude-zai-glm', harness: 'claude-code' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const view = await mount(<SignInsTab client={client} />);
    await until(() => view.container.querySelector('[data-add-login]') !== null, 'the add button');
    await click(view.container.querySelector('[data-add-login]'), 'Add a login');
    await until(() => view.container.querySelector('[data-provider-grid]') !== null, 'the provider');
    await click(view.container.querySelector('[data-provider-tile="zai-glm"]'), 'Use this provider');
    // A key-only provider opens the quick form first; More fields… is today's full form.
    await click(view.container.querySelector('[data-quick-key-more]'), 'More fields…');
    await click(view.container.querySelector('[data-add-login-form="zai-glm"] [data-change-submit]'), 'Add');
    await until(() => view.container.querySelector('[data-login-page="claude-zai-glm"]') !== null, 'the new page');
    expect(view.container.querySelector('[data-logins-adding]')).toBeNull();
    expect(window.location.hash).toBe('#machines/box/sign-ins/claude-zai-glm');
    await view.unmount();
  });
});

describe('the sign-in panel mounted by itself', () => {
  it('draws the sign-in for the login its subject names, and refuses one of the other harness', async () => {
    const client = scripted({ [LIST]: loginList(needsSignIn()) });
    const view = await mount(<LoginSignInPanel client={client} harness="claude-code" subject="claude-you" />);
    await until(() => view.container.querySelector('[data-login-sign-in]') !== null, 'the sign-in');
    expect(view.container.querySelector('[data-login-sign-in="start"]')).not.toBeNull();
    await view.unmount();

    const other = await mount(<LoginSignInPanel client={client} harness="codex" subject="claude-you" />);
    await until(() => other.container.querySelector('[data-login-sign-in-panel="none"]') !== null, 'the refusal');
    expect(other.container.textContent).toContain('There is no Codex login claude-you on box.');
    await other.unmount();
  });
});

const STAGE = 'POST /v1/logins/changes';
const APPLY = 'POST /v1/logins/changes/:changeId/apply';
const staged = (change: unknown, extra: Record<string, unknown> = {}) => ({
  id: 'chg1',
  change,
  summary: 'Do it',
  consequences: ['It changes something.'],
  expiresAt: '2026-11-01T10:15:00.000Z',
  state: 'pending',
  ...extra,
});

const PRESET = {
  id: 'zai-glm',
  label: 'GLM / Z.ai',
  harness: 'claude-code',
  summary: 'Claude Code on GLM.',
  docs: 'https://docs.example.test',
  origin: 'built-in',
  variables: [
    {
      name: 'ZAI_KEY',
      kind: 'secret',
      secret: 'ZAI_KEY',
      required: true,
      allowEmpty: false,
      harnesses: ['claude-code'],
    },
  ],
  models: [],
  test: { available: true, spends: 'nothing', note: 'Free.' },
  quota: { source: 'none', note: 'n/a' },
  unverified: [],
  verified: '2026-10-16',
  offered: { available: true },
  halves: [{ harness: 'claude-code', offered: { available: true }, models: [] }],
};

describe('the add-login panel', () => {
  it('shows the providers as a grid of tiles, and says why one is not offered instead of opening it', async () => {
    const client = scripted({
      'GET /v1/logins/presets': {
        presets: [
          { ...PRESET, group: 'popular' },
          { ...PRESET, id: 'nope', label: 'Nope', offered: { available: false, reason: 'not yet' } },
          { ...PRESET, id: 'custom-gateway', label: 'Custom', group: 'self-hosted' },
        ],
      },
    });
    const view = await mount(<AddLoginPanel client={client} />);
    const c = view.container;
    await until(() => c.querySelector('[data-provider-grid]') !== null, 'the grid');
    expect(c.querySelector('[data-provider-tile="zai-glm"]')?.textContent).toContain('GLM / Z.ai');
    expect(c.querySelector('[data-provider-tile-note="zai-glm"]')?.textContent).toBe(PRESET.summary);
    // A preset names its heading; one that names none is under "More providers", the custom gateway last.
    expect(
      Array.from(c.querySelectorAll('[data-provider-section]')).map(s => s.getAttribute('data-provider-section')),
    ).toEqual(['popular', 'other', 'self-hosted']);
    // Not offered: focusable, flagged, and a tap shows the reason rather than opening a form.
    const nope = c.querySelector('[data-provider-tile="nope"]') as HTMLButtonElement;
    expect(nope.getAttribute('aria-disabled')).toBe('true');
    expect(c.querySelector('[data-provider-tile-note="nope"]')?.className).toContain('hidden');
    await click(nope, 'a tile that is not offered');
    expect(c.querySelector('[data-provider-tile-note="nope"]')?.className).not.toContain('hidden');
    expect(c.querySelector('[data-provider-tile-reason]')?.textContent).toBe('Not offered here: not yet');
    expect(c.querySelector('[data-add-login-form]')).toBeNull();
    // Pointer and focus show a tile's note too, and leaving or blurring hides it again.
    const zai = c.querySelector('[data-provider-tile="zai-glm"]') as HTMLButtonElement;
    const note = () => c.querySelector('[data-provider-tile-note="zai-glm"]')?.className ?? '';
    await interact(() => zai.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    expect(note()).not.toContain('hidden');
    await interact(() => zai.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
    expect(note()).toContain('hidden');
    await interact(() => zai.focus());
    expect(note()).not.toContain('hidden');
    await interact(() => zai.blur());
    expect(note()).toContain('hidden');
    await view.unmount();
  });

  it('folds the grid to the tile that was picked, and Cancel brings the grid back', async () => {
    const client = scripted({ 'GET /v1/logins/presets': { presets: [PRESET] } });
    const view = await mount(<AddLoginPanel client={client} />);
    const c = view.container;
    await until(() => c.querySelector('[data-provider-grid]') !== null, 'the grid');
    await click(c.querySelector('[data-provider-tile="zai-glm"]'), 'GLM');
    expect(c.querySelector('[data-provider-grid]')).toBeNull();
    await click(c.querySelector('[data-quick-key-more]'), 'More fields…');
    expect(c.querySelector('[data-add-login-preset="zai-glm"] [data-add-login-form="zai-glm"]')).not.toBeNull();
    await click(c.querySelector('[data-add-login-form] button:not([data-change-submit])'), 'Cancel');
    expect(c.querySelector('[data-provider-grid]')).not.toBeNull();
    await view.unmount();
  });

  it('searches a grid of more than eight providers by name, id or summary, and says when nothing matches', async () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      ...PRESET,
      id: `p${index}`,
      label: index === 3 ? 'Moonshot' : `Provider ${index}`,
      summary: index === 4 ? 'Fast open models' : 'A gateway',
    }));
    const client = scripted({ 'GET /v1/logins/presets': { presets: many } });
    const view = await mount(<AddLoginPanel client={client} />);
    const c = view.container;
    await until(() => c.querySelector('[data-provider-search]') !== null, 'the search box');
    const type = (text: string) => typeInto(c.querySelector('[data-provider-search]') as HTMLInputElement, text);
    await type('moon');
    expect(c.querySelectorAll('[data-provider-tile-cell]')).toHaveLength(1);
    await type('FAST models');
    expect(c.querySelector('[data-provider-tile-cell="p4"]')).not.toBeNull();
    expect(c.querySelectorAll('[data-provider-tile-cell]')).toHaveLength(1);
    await type('zzz');
    expect(c.querySelector('[data-provider-no-match]')?.textContent).toContain('No provider matches “zzz”');
    expect(c.querySelector('[data-provider-tile="paste"]')).not.toBeNull();
    await view.unmount();
  });

  it('gives a grid of eight providers or fewer no search box', async () => {
    const client = scripted({ 'GET /v1/logins/presets': { presets: [PRESET] } });
    const view = await mount(<AddLoginPanel client={client} />);
    await until(() => view.container.querySelector('[data-provider-grid]') !== null, 'the grid');
    expect(view.container.querySelector('[data-provider-search]')).toBeNull();
    await view.unmount();
  });

  it('adds a sign-in login through the change routes and tells the screen which one', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const client = scripted(
      {
        'GET /v1/logins/presets': {
          presets: [],
          tools: [
            { key: 'claude-code', label: 'Claude Code' },
            { key: 'codex', label: 'Codex' },
          ],
        },
        [LIST]: loginList(login({ id: 'claude-login' })),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.add', id: 'claude-login-2', harness: 'claude-code' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const view = await mount(<AddLoginPanel client={client} onAdded={id => added.push(id)} />);
    await click(
      view.container.querySelector('[data-other-tool="claude-code"] [data-add-login-sign-in] [data-change-submit]'),
      'Add',
    );
    await until(() => added.length > 0, 'the login to be added');
    expect(added).toEqual(['claude-login-2']);
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.add',
      id: 'claude-login-2',
      harness: 'claude-code',
    });
    expect(calls.find(call => call.route === APPLY)?.params).toEqual({ changeId: 'chg1' });
    await view.unmount();
  });

  it('adds a login from a provider with its secret as a reference, never a value', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const client = scripted(
      {
        'GET /v1/logins/presets': { presets: [PRESET] },
        [LIST]: loginList(),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.enable', id: 'x' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const view = await mount(<AddLoginPanel client={client} onAdded={id => added.push(id)} />);
    await until(() => view.container.querySelector('[data-provider-tile]') !== null, 'the provider');
    await click(view.container.querySelector('[data-provider-tile="zai-glm"]'), 'Use this provider');
    // A key-only provider opens the quick form first; More fields… is today's full form.
    await click(view.container.querySelector('[data-quick-key-more]'), 'More fields…');
    const field = must(
      view.container.querySelector<HTMLInputElement>('[data-add-login-form="zai-glm"] input'),
      'the secret variable',
    );
    expect(field.value).toBe(`\${secret:ZAI_KEY}`);
    await click(view.container.querySelector('[data-add-login-form="zai-glm"] [data-change-submit]'), 'Add');
    await until(() => added.length > 0, 'the login to be added');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.add',
      id: 'claude-zai-glm',
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      env: { ZAI_KEY: `\${secret:ZAI_KEY}` },
    });
    await view.unmount();
  });

  it('reads a pasted block, prefills the provider it recognised, and keeps the key out of everything', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const client = scripted(
      {
        'GET /v1/logins/presets': {
          presets: [
            {
              ...PRESET,
              variables: [
                {
                  name: 'ANTHROPIC_BASE_URL',
                  kind: 'plain',
                  required: true,
                  allowEmpty: false,
                  harnesses: ['claude-code'],
                },
                {
                  name: 'ANTHROPIC_AUTH_TOKEN',
                  kind: 'secret',
                  secret: 'ZAI_API_KEY',
                  required: true,
                  allowEmpty: false,
                  harnesses: ['claude-code'],
                },
              ],
              detect: { hosts: ['api.z.ai'], variables: ['ZAI_API_KEY'], keyPrefixes: [] },
            },
          ],
        },
        [LIST]: loginList(),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.enable', id: 'x' }),
        [APPLY]: { outcome: 'applied' },
        'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
        'POST /v1/secrets': { name: 'ZAI_API_KEY' },
      },
      calls,
    );
    const view = await mount(<AddLoginPanel client={client} onAdded={id => added.push(id)} />);
    await until(() => view.container.querySelector('[data-provider-grid]') !== null, 'the preset');
    await interact(() =>
      must(
        view.container.querySelector('[data-provider-tile="paste"]') as HTMLButtonElement | null,
        'Paste variables…',
      ).click(),
    );
    const box = must(view.container.querySelector('[data-paste-input]') as HTMLTextAreaElement | null, 'the box');
    await interact(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(
        box,
        'export ANTHROPIC_BASE_URL=https://api.z.ai/api/paas/v4\nexport ZAI_API_KEY=sk-zai-very-secret',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() =>
      must(view.container.querySelector('[data-paste-read]') as HTMLButtonElement | null, 'Read').click(),
    );
    await interact(() =>
      must(view.container.querySelector('[data-paste-continue]') as HTMLButtonElement | null, 'Continue').click(),
    );
    await until(() => view.container.querySelector('[data-add-login-form="zai-glm"]') !== null, 'the prefilled form');
    const form = must(view.container.querySelector('[data-add-login-form="zai-glm"]'), 'the prefilled form');
    // The plain value the paste carried fills its field; the secret stays a reference to a NAME.
    const fields = Array.from(form.querySelectorAll('input'));
    expect(fields.map(field => field.value)).toEqual([
      'https://api.z.ai/api/paas/v4',
      `\${secret:ZAI_API_KEY}`,
      '',
      '',
    ]);
    expect(form.querySelector('[data-paste-secrets]')?.textContent).toContain(
      'Your pasted ZAI_API_KEY is in the secret store',
    );
    // The pasted key went to the Vault under the preset's secret name, and reaches nothing else.
    expect(calls.find(call => call.route === 'POST /v1/secrets')?.body).toEqual({
      name: 'ZAI_API_KEY',
      value: 'sk-zai-very-secret',
      onlyNew: true,
    });
    expect(JSON.stringify(calls.filter(call => call.route !== 'POST /v1/secrets'))).not.toContain('sk-zai-very-secret');
    expect(view.container.innerHTML).not.toContain('sk-zai-very-secret');
    await click(form.querySelector('[data-change-submit]'), 'Add');
    await until(() => added.length > 0, 'the login to be added');
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.add',
      id: 'claude-zai-glm',
      harness: 'claude-code',
      store: 'environment',
      preset: 'zai-glm',
      env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/paas/v4', ANTHROPIC_AUTH_TOKEN: `\${secret:ZAI_API_KEY}` },
    });
    await view.unmount();
  });

  it('keeps a pasted gateway key and a user:password address out of every field and out of the staged change', async () => {
    const calls: Call[] = [];
    const added: string[] = [];
    const gateway = {
      ...PRESET,
      id: 'custom-gateway',
      label: 'Custom gateway',
      variables: [
        { name: 'ANTHROPIC_BASE_URL', kind: 'plain', required: true, allowEmpty: false, harnesses: ['claude-code'] },
        {
          name: 'ANTHROPIC_API_KEY',
          kind: 'plain',
          value: '',
          required: true,
          allowEmpty: true,
          harnesses: ['claude-code'],
        },
      ],
    };
    const client = scripted(
      {
        'GET /v1/logins/presets': { presets: [gateway] },
        [LIST]: loginList(),
        [GRANTS]: OPEN,
        [STAGE]: staged({ kind: 'login.enable', id: 'x' }),
        [APPLY]: { outcome: 'applied' },
      },
      calls,
    );
    const view = await mount(<AddLoginPanel client={client} onAdded={id => added.push(id)} />);
    await until(() => view.container.querySelector('[data-provider-grid]') !== null, 'the preset');
    await interact(() =>
      must(view.container.querySelector('[data-provider-tile="paste"]') as HTMLButtonElement | null, 'Paste').click(),
    );
    const box = must(view.container.querySelector('[data-paste-input]') as HTMLTextAreaElement | null, 'the box');
    await interact(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(
        box,
        'export ANTHROPIC_BASE_URL=https://bob:hunter2pass@llm.corp.example\nexport ANTHROPIC_API_KEY=sk-1234',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() =>
      must(view.container.querySelector('[data-paste-read]') as HTMLButtonElement | null, 'Read').click(),
    );
    await interact(() =>
      must(view.container.querySelector('[data-paste-continue]') as HTMLButtonElement | null, 'Continue').click(),
    );
    const form = must(view.container.querySelector('[data-add-login-form="custom-gateway"]'), 'the form');
    // Neither value is in a field or anywhere on screen, and the sentence names the variables only.
    expect(Array.from(form.querySelectorAll('input')).map(field => field.value)).toEqual(['', '', '']);
    expect(form.querySelector('[data-paste-withheld]')?.textContent).toBe(
      'ANTHROPIC_API_KEY reads as a key, so it was not filled in: a key is stored in the secret store, never typed into a field. ANTHROPIC_BASE_URL carried a user, a password or a query string, so it was not filled in: type the plain address.',
    );
    expect(view.container.innerHTML).not.toContain('sk-1234');
    expect(view.container.innerHTML).not.toContain('hunter2pass');
    // Typing the plain address and adding sends the deliberate empty key, and neither pasted value.
    await interact(() => {
      const address = must(form.querySelector('input') as HTMLInputElement | null, 'the address');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(address, 'https://llm.corp.example');
      address.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(form.querySelector('[data-change-submit]'), 'Add');
    await until(() => added.length > 0, 'the login to be added');
    const body = calls.find(call => call.route === STAGE)?.body;
    expect(body).toEqual({
      kind: 'login.add',
      id: 'claude-custom-gateway',
      harness: 'claude-code',
      store: 'environment',
      preset: 'custom-gateway',
      env: { ANTHROPIC_BASE_URL: 'https://llm.corp.example', ANTHROPIC_API_KEY: '' },
    });
    expect(JSON.stringify(calls)).not.toContain('sk-1234');
    expect(JSON.stringify(calls)).not.toContain('hunter2pass');
    await view.unmount();
  });

  it('forgets a paste when its form is cancelled or the paste screen is left', async () => {
    const zai = {
      ...PRESET,
      detect: { hosts: ['api.z.ai'], variables: ['ZAI_API_KEY'], keyPrefixes: [] },
      variables: [
        { name: 'ANTHROPIC_BASE_URL', kind: 'plain', required: true, allowEmpty: false, harnesses: ['claude-code'] },
        {
          name: 'ANTHROPIC_AUTH_TOKEN',
          kind: 'secret',
          secret: 'ZAI_API_KEY',
          required: true,
          allowEmpty: false,
          harnesses: ['claude-code'],
        },
        // A value only the person knows (not an address): the tile opens the full form, as a paste does.
        { name: 'ANTHROPIC_MODEL', kind: 'plain', required: true, allowEmpty: false, harnesses: ['claude-code'] },
      ],
    };
    const client = scripted({
      'GET /v1/logins/presets': { presets: [zai] },
      [LIST]: loginList(),
      [GRANTS]: OPEN,
      'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
      'POST /v1/secrets': { name: 'ZAI_API_KEY' },
    });
    const view = await mount(<AddLoginPanel client={client} />);
    await until(() => view.container.querySelector('[data-provider-grid]') !== null, 'the preset');
    const press = (selector: string, name: string) =>
      interact(() => must(view.container.querySelector(selector) as HTMLButtonElement | null, name).click());
    // A paste that carries a secret NAME: its form says which key to paste into the secret store.
    const pasteIntoForm = async (): Promise<void> => {
      await press('[data-provider-tile="paste"]', 'Paste');
      const box = must(view.container.querySelector('[data-paste-input]') as HTMLTextAreaElement | null, 'the box');
      await interact(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(
          box,
          'export ANTHROPIC_BASE_URL=https://api.z.ai/api/paas/v4\nexport ZAI_API_KEY=sk-zai-very-secret',
        );
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await press('[data-paste-read]', 'Read');
      await press('[data-paste-continue]', 'Continue');
      await until(
        () => view.container.querySelector('[data-add-login-form="zai-glm"] [data-paste-secrets]') !== null,
        'the prefilled form',
      );
    };
    // The next form opened by hand starts from the preset: no paste note, no pasted address.
    const expectFreshForm = async (): Promise<void> => {
      await click(view.container.querySelector('[data-provider-tile="zai-glm"]'), 'Use this provider');
      const form = must(view.container.querySelector('[data-add-login-form="zai-glm"]'), 'the form');
      expect(form.querySelector('[data-paste-secrets]')).toBeNull();
      expect(Array.from(form.querySelectorAll('input')).map(field => field.value)).toEqual([
        '',
        `\${secret:ZAI_API_KEY}`,
        '',
        '',
        '',
      ]);
      await interact(() =>
        must(
          Array.from(form.querySelectorAll('button')).find(b => b.textContent === 'Cancel') ?? null,
          'Cancel',
        ).click(),
      );
    };
    // Cancelling the prefilled form forgets the paste.
    await pasteIntoForm();
    await interact(() =>
      must(
        Array.from(view.container.querySelectorAll<HTMLButtonElement>('[data-add-login-form] button')).find(
          b => b.textContent === 'Cancel',
        ) ?? null,
        'Cancel',
      ).click(),
    );
    await expectFreshForm();
    // Leaving the paste screen with Back forgets it too.
    await press('[data-provider-tile="paste"]', 'Paste');
    await press('[data-paste-back]', 'Back');
    await expectFreshForm();
    await view.unmount();
  });

  it('keeps a paste for the preset it picked: another preset opened from the list starts from its own defaults', async () => {
    const baseUrl = (value?: string) => ({
      name: 'ANTHROPIC_BASE_URL',
      kind: 'plain',
      ...(value === undefined ? {} : { value }),
      required: true,
      allowEmpty: false,
      harnesses: ['claude-code'],
    });
    const zai = {
      ...PRESET,
      detect: { hosts: ['api.z.ai'], variables: ['ZAI_API_KEY'], keyPrefixes: [] },
      variables: [
        baseUrl(),
        {
          name: 'ANTHROPIC_AUTH_TOKEN',
          kind: 'secret',
          secret: 'ZAI_API_KEY',
          required: true,
          allowEmpty: false,
          harnesses: ['claude-code'],
        },
      ],
    };
    const openrouter = {
      ...PRESET,
      id: 'openrouter',
      label: 'OpenRouter',
      variables: [
        baseUrl('https://openrouter.ai/api'),
        {
          name: 'ANTHROPIC_AUTH_TOKEN',
          kind: 'secret',
          secret: 'OPENROUTER_API_KEY',
          required: true,
          allowEmpty: false,
          harnesses: ['claude-code'],
        },
      ],
    };
    const client = scripted({
      'GET /v1/logins/presets': { presets: [zai, openrouter] },
      [LIST]: loginList(),
      [GRANTS]: OPEN,
      'GET /v1/secrets': { v: 1, health: 'ready', secrets: [], references: [] },
      'POST /v1/secrets': { name: 'ZAI_API_KEY' },
    });
    const view = await mount(<AddLoginPanel client={client} />);
    await until(() => view.container.querySelector('[data-provider-grid]') !== null, 'the presets');
    await click(view.container.querySelector('[data-provider-tile="paste"]'), 'Paste');
    const box = must(view.container.querySelector('[data-paste-input]') as HTMLTextAreaElement | null, 'the box');
    await interact(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(
        box,
        'export ANTHROPIC_BASE_URL=https://api.z.ai/api/paas/v4\nexport ZAI_API_KEY=sk-zai-very-secret',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(view.container.querySelector('[data-paste-read]'), 'Read');
    await click(view.container.querySelector('[data-paste-continue]'), 'Continue');
    await until(
      () => view.container.querySelector('[data-add-login-form="zai-glm"] [data-paste-secrets]') !== null,
      'the prefilled form',
    );
    // Change of mind: leave the form, then open the OTHER provider by hand.
    await click(view.container.querySelector('[data-add-login-form] button:not([data-change-submit])'), 'Cancel');
    await click(view.container.querySelector('[data-provider-tile="openrouter"]'), 'Use this provider');
    // A key-only provider opens the quick form first; More fields… is today's full form.
    await click(view.container.querySelector('[data-quick-key-more]'), 'More fields…');
    const form = must(view.container.querySelector('[data-add-login-form="openrouter"]'), 'the form');
    expect(form.querySelector('[data-paste-secrets]')).toBeNull();
    expect(form.querySelector('[data-paste-withheld]')).toBeNull();
    expect(Array.from(form.querySelectorAll('input')).map(field => field.value)).toEqual([
      'https://openrouter.ai/api',
      `\${secret:OPENROUTER_API_KEY}`,
      '',
      '',
    ]);
    await view.unmount();
  });

  it('shows the daemon’s refusal in its own words and adds nothing when it refuses', async () => {
    const added: string[] = [];
    const refused = Object.assign(new Error('claude-login is already a login on this machine. Use claude-login-2?'), {
      status: 409,
      code: 'login_change_refused',
    });
    const client = scripted({
      'GET /v1/logins/presets': {
        presets: [],
        tools: [
          { key: 'claude-code', label: 'Claude Code' },
          { key: 'codex', label: 'Codex' },
        ],
      },
      [LIST]: loginList(),
      [GRANTS]: OPEN,
      [STAGE]: refused,
    });
    const view = await mount(<AddLoginPanel client={client} onAdded={id => added.push(id)} />);
    await click(
      view.container.querySelector('[data-other-tool="claude-code"] [data-add-login-sign-in] [data-change-submit]'),
      'Add',
    );
    await until(() => view.container.querySelector('[data-change-refusal]') !== null, 'the refusal');
    expect(view.container.querySelector('[data-change-refusal]')?.textContent).toContain('is already a login');
    expect(added).toEqual([]);
    await view.unmount();
  });
});
