/** A harness's sign-in drawn inside that harness's first-run segment: which login it works on, and the one-press add. */
import { describe, expect, it } from 'bun:test';
import { HarnessSignInEmbed, harnessSignIn } from '../../../app/features/harness-sign-in-embed.tsx';
import { HARNESS_SIGN_IN_SLOTS } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { claudeFlow, codexFlow } from './support/harness-login.ts';
import { type Call, scripted } from './support/client.ts';

const LIST = 'GET /v1/logins';
const GRANTS = 'GET /v1/grants';
const STAGE = 'POST /v1/logins/changes';
const APPLY = 'POST /v1/logins/changes/:changeId/apply';
const START = 'POST /v1/logins/sign-in';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
const NEEDS = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'not_checked_yet',
  explanation: 'Sign in.',
  lastCheckInconclusive: false,
};

const settle = async (): Promise<void> => {
  for (let elapsed = 0; elapsed < 300; elapsed += 10)
    await interact(() => new Promise(resolve => setImmediate(resolve)));
};

describe('the harness sign-in embed', () => {
  it('names the two slots the onboarding Sign in page mounts', () => {
    expect([...HARNESS_SIGN_IN_SLOTS]).toEqual(['claude-code.sign-in', 'codex.sign-in']);
  });

  it('works on the login of its own harness that needs signing in, and starts nothing on its own', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(
          login({ id: 'codex', harness: 'codex', harnesses: ['codex'], status: NEEDS }),
          login({ id: 'claude-you', status: NEEDS }),
        ),
        [GRANTS]: OPEN,
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" />);
    await settle();
    expect(view.container.querySelector('[data-login-sign-in]')?.getAttribute('data-login-sign-in')).toBe('start');
    expect(calls.some(call => call.route === START)).toBe(false);
    await view.unmount();
  });

  it('autoStart: the login that needs a sign-in starts at once (the person already pressed Sign in on the page)', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(login({ id: 'claude-you', status: NEEDS })),
        [GRANTS]: OPEN,
        [START]: { ...claudeFlow('awaiting-code'), loginId: 'claude-you' },
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" autoStart />);
    await settle();
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
    await view.unmount();
  });

  it('autoStart: with no login it adds one and starts its sign-in without a second press, once', async () => {
    const calls: Call[] = [];
    let added = false;
    const client = scripted(
      {
        [LIST]: () => (added ? loginList(login({ id: 'claude-login', status: NEEDS })) : loginList()),
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) => ({
          id: 'chg1',
          change: call.body,
          summary: 'Add',
          consequences: [],
          expiresAt: '2026-11-01T10:15:00.000Z',
          state: 'pending',
        }),
        [APPLY]: () => {
          added = true;
          return { outcome: 'applied' };
        },
        [START]: { ...claudeFlow('awaiting-code'), loginId: 'claude-login' },
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" autoStart />);
    await settle();
    expect(calls.filter(call => call.route === STAGE)).toHaveLength(1);
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
    await view.unmount();
  });

  it('says it is signed in when the harness has a login and none needs a sign-in', async () => {
    const client = scripted({ [LIST]: loginList(login()), [GRANTS]: OPEN });
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" />);
    await settle();
    expect(view.container.querySelector('[data-harness-sign-in="done"]')).not.toBeNull();
    await view.unmount();
  });

  it('on a machine with no login of the harness, one press adds one and starts its sign-in', async () => {
    const calls: Call[] = [];
    let added = false;
    const client = scripted(
      {
        [LIST]: () => (added ? loginList(login({ id: 'claude-login', status: NEEDS })) : loginList()),
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) => ({
          id: 'chg1',
          change: call.body,
          summary: 'Add',
          consequences: [],
          expiresAt: '2026-11-01T10:15:00.000Z',
          state: 'pending',
        }),
        [APPLY]: () => {
          added = true;
          return { outcome: 'applied' };
        },
        [START]: { ...claudeFlow('awaiting-code'), loginId: 'claude-login' },
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" />);
    await settle();
    const press = must(view.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'the sign-in button');
    expect(press.textContent).toBe('Sign in to Claude Code');
    await interact(() => press.click());
    await settle();
    expect(calls.find(call => call.route === STAGE)?.body).toEqual({
      kind: 'login.add',
      id: 'claude-login',
      harness: 'claude-code',
    });
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
    await view.unmount();
  });

  it('tells the page what the first read found, once: a usable login lets it skip, otherwise it is shown', async () => {
    for (const [logins, expected] of [
      [loginList(login()), ['already']],
      [loginList(login({ status: NEEDS })), ['shown']],
      [loginList(), ['shown']],
    ] as const) {
      const told: string[] = [];
      const view = await mount(
        <HarnessSignInEmbed
          client={scripted({ [LIST]: logins, [GRANTS]: OPEN })}
          harness="claude-code"
          onShown={() => told.push('shown')}
          onAlreadySignedIn={() => told.push('already')}
        />,
      );
      await settle();
      expect(told).toEqual([...expected]);
      await view.unmount();
    }
  });

  it("O9-6 tells the page WHICH login it found usable, so the Ready page can name that login's runtime", async () => {
    const told: (string | undefined)[] = [];
    const view = await mount(
      <HarnessSignInEmbed
        client={scripted({ [LIST]: loginList(login({ id: 'work' })), [GRANTS]: OPEN })}
        harness="claude-code"
        onAlreadySignedIn={id => told.push(id)}
      />,
    );
    await settle();
    expect(told).toEqual(['work']);
    await view.unmount();
  });

  it('does not count a switched-off login as signed in: the page is shown, and the Add action stays', async () => {
    const told: string[] = [];
    const disabled = login({ disabled: { source: 'login' } });
    const view = await mount(
      <HarnessSignInEmbed
        client={scripted({ [LIST]: loginList(disabled), [GRANTS]: OPEN })}
        harness="claude-code"
        onShown={() => told.push('shown')}
        onAlreadySignedIn={() => told.push('already')}
      />,
    );
    await settle();
    expect(told).toEqual(['shown']);
    expect(view.container.querySelector('[data-harness-sign-in="done"]')).toBeNull();
    expect(view.container.querySelector('[data-harness-sign-in-blocked]')?.textContent).toContain('switched off');
    expect(view.container.querySelector('[data-change-submit]')?.textContent).toBe('Sign in to Claude Code');
    await view.unmount();
  });

  it('shows a row still being checked as checking, not signed in, and a retry reads again', async () => {
    const told: string[] = [];
    let ready = false;
    const calls: Call[] = [];
    const checkingRow = login({ status: { ...NEEDS, word: 'checking', label: 'Checking' } });
    const client = scripted({ [LIST]: () => loginList(ready ? login() : checkingRow), [GRANTS]: OPEN }, calls);
    const view = await mount(
      <HarnessSignInEmbed
        client={client}
        harness="claude-code"
        onShown={() => told.push('shown')}
        onAlreadySignedIn={() => told.push('already')}
        onSignedIn={() => told.push('signed-in')}
      />,
    );
    await settle();
    expect(told).toEqual(['shown']);
    expect(view.container.querySelector('[data-harness-sign-in="checking"]')?.textContent).toContain('Checking');
    expect(view.container.querySelector('[data-harness-sign-in="done"]')).toBeNull();
    ready = true;
    const before = calls.filter(call => call.route === LIST).length;
    await interact(() =>
      must(
        view.container.querySelector<HTMLButtonElement>('[data-harness-sign-in="checking"] button'),
        'retry',
      ).click(),
    );
    await settle();
    expect(calls.filter(call => call.route === LIST).length).toBe(before + 1);
    expect(view.container.querySelector('[data-harness-sign-in="done"]')).not.toBeNull();
    expect(told).toEqual(['shown', 'signed-in']);
    await view.unmount();
  });

  it('keeps the Add action when the only login that needs a sign-in cannot be signed in here', async () => {
    const stuck = login({
      status: NEEDS,
      signIn: { available: false, reason: 'The claude command is not installed.' },
    });
    const view = await mount(
      <HarnessSignInEmbed client={scripted({ [LIST]: loginList(stuck), [GRANTS]: OPEN })} harness="claude-code" />,
    );
    await settle();
    expect(view.container.querySelector('[data-harness-sign-in-blocked]')?.textContent).toContain(
      'The claude command is not installed.',
    );
    expect(view.container.querySelector('[data-change-submit]')).not.toBeNull();
    await view.unmount();
  });

  it('works on a switched-on login that needs signing in, even when a switched-off one is listed first', async () => {
    const off = login({ id: 'old', status: NEEDS, disabled: { source: 'login' } });
    const on = login({ id: 'claude-you', status: NEEDS });
    const view = await mount(
      <HarnessSignInEmbed client={scripted({ [LIST]: loginList(off, on), [GRANTS]: OPEN })} harness="claude-code" />,
    );
    await settle();
    expect(view.container.querySelector('[data-login-sign-in]')?.getAttribute('data-login-sign-in')).toBe('start');
    await view.unmount();
  });

  it('after one press, the sign-in it starts is the login it just made, not the first signable one listed', async () => {
    const calls: Call[] = [];
    let added = false;
    const other = login({ id: 'codex-older', harness: 'codex', harnesses: ['codex'], status: NEEDS });
    const client = scripted(
      {
        [LIST]: () =>
          added
            ? loginList(other, login({ id: 'codex-login', harness: 'codex', harnesses: ['codex'], status: NEEDS }))
            : loginList(login({ id: 'claude-x' })),
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) => ({
          id: 'chg1',
          change: call.body,
          summary: 'Add',
          consequences: [],
          expiresAt: '2026-11-01T10:15:00.000Z',
          state: 'pending',
        }),
        [APPLY]: () => {
          added = true;
          return { outcome: 'applied' };
        },
        [START]: { ...claudeFlow('awaiting-code'), loginId: 'codex-login' },
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="codex" />);
    await settle();
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'the sign-in button').click(),
    );
    await settle();
    const starts = calls.filter(call => call.route === START);
    expect(starts).toHaveLength(1);
    expect(starts[0]?.body).toMatchObject({ loginId: 'codex-login' });
    await view.unmount();
  });

  it('when the link sign-in of the login it just made fails, the device-code fallback restarts that same login', async () => {
    const calls: Call[] = [];
    let added = false;
    let starts = 0;
    const client = scripted(
      {
        [LIST]: () =>
          added
            ? loginList(login({ id: 'codex-login', harness: 'codex', harnesses: ['codex'], status: NEEDS }))
            : loginList(login({ id: 'claude-x' })),
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) => ({
          id: 'chg1',
          change: call.body,
          summary: 'Add',
          consequences: [],
          expiresAt: '2026-11-01T10:15:00.000Z',
          state: 'pending',
        }),
        [APPLY]: () => {
          added = true;
          return { outcome: 'applied' };
        },
        // The first start (the link) fails; the restart is answered with a device code.
        [START]: () => {
          starts += 1;
          return starts === 1
            ? { ...codexFlow('failed'), loginId: 'codex-login' }
            : { ...codexFlow('awaiting-approval'), loginId: 'codex-login' };
        },
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="codex" />);
    await settle();
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'the sign-in button').click(),
    );
    await settle();
    expect(view.container.querySelector('[data-codex-login="failed"]')).not.toBeNull();
    await interact(() =>
      must(
        view.container.querySelector<HTMLButtonElement>('[data-codex-login-use-device-code]'),
        'the device-code fallback',
      ).click(),
    );
    await settle();
    expect(view.container.querySelector('[data-codex-login="awaiting-approval"]')).not.toBeNull();
    // Exactly two starts, both on the login just made: the link, then ONE restart that carries no `method` (the daemon's
    // default is the device code) and does carry `restart`.
    expect(calls.filter(call => call.route === START).map(call => call.body)).toEqual([
      { loginId: 'codex-login', method: 'link' },
      { loginId: 'codex-login', restart: true },
    ]);
    await view.unmount();
  });

  it('as a slot panel it checks its untyped props and still draws without a callback', () => {
    const client = scripted({});
    expect(harnessSignIn(client, 'codex', {}).props).toMatchObject({ harness: 'codex' });
    expect(
      (harnessSignIn(client, 'codex', { onSignedIn: () => undefined }).props as { onSignedIn?: unknown }).onSignedIn,
    ).toBeFunction();
  });
});

describe('the setup page’s sign-in is prepared as it opens (the button rule)', () => {
  const STEP_UP = {
    capabilities: [{ capability: 'fleet', use: true, configure: false, configureRefusal: 'step-up-required' }],
  };

  it('setup: adds the login and starts the sign-in by itself, once, with no press in the body and nothing for the footer', async () => {
    const calls: Call[] = [];
    let added = false;
    const client = scripted(
      {
        [LIST]: () => (added ? loginList(login({ id: 'claude-login', status: NEEDS })) : loginList()),
        [GRANTS]: OPEN,
        [STAGE]: (call: Call) => ({
          id: 'chg1',
          change: call.body,
          summary: 'Add',
          consequences: [],
          expiresAt: '2026-11-01T10:15:00.000Z',
          state: 'pending',
        }),
        [APPLY]: () => {
          added = true;
          return { outcome: 'applied' };
        },
        [START]: { ...claudeFlow('awaiting-code'), loginId: 'claude-login' },
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" setup />);
    await settle();
    await settle();
    expect(view.container.querySelector('[data-change-submit]')).toBeNull();
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
    expect(view.container.querySelector('[data-sign-in-open]')).not.toBeNull();
    expect(view.container.querySelector('[data-sign-in-copy-link]')).not.toBeNull();
    await view.unmount();
  });

  it('setup: a login that already needs signing in is started by itself, once', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: loginList(login({ id: 'claude-you', status: NEEDS })),
        [GRANTS]: OPEN,
        [START]: claudeFlow('awaiting-code'),
      },
      calls,
    );
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" setup />);
    await settle();
    await settle();
    expect(calls.filter(call => call.route === START)).toHaveLength(1);
    await view.unmount();
  });

  it('setup: where a passkey would be asked, nothing starts and the ordinary press stays in the body', async () => {
    const calls: Call[] = [];
    const client = scripted({ [LIST]: loginList(), [GRANTS]: STEP_UP }, calls);
    const view = await mount(<HarnessSignInEmbed client={client} harness="claude-code" setup />);
    await settle();
    await settle();
    expect(calls.some(call => call.route === START || call.route === STAGE)).toBe(false);
    expect(view.container.querySelector('[data-change-submit]')?.textContent).toBe('Sign in to Claude Code');
    await view.unmount();
  });

  it('outside the setup nothing starts by itself: the panel keeps its own press', async () => {
    const calls: Call[] = [];
    const view = await mount(
      <HarnessSignInEmbed client={scripted({ [LIST]: loginList(), [GRANTS]: OPEN }, calls)} harness="claude-code" />,
    );
    await settle();
    await settle();
    expect(view.container.querySelector('[data-change-submit]')?.textContent).toBe('Sign in to Claude Code');
    expect(calls.some(call => call.route === START || call.route === STAGE)).toBe(false);
    await view.unmount();
  });

  it('names the account that came in, and says plain "Signed in" where the tool does not tell', async () => {
    const named = await mount(
      <HarnessSignInEmbed
        client={scripted({ [LIST]: loginList(login({ id: 'claude-you', email: 'anna@example.com' })), [GRANTS]: OPEN })}
        harness="claude-code"
      />,
    );
    await settle();
    expect(named.container.querySelector('[data-harness-sign-in-who]')?.textContent).toBe(
      'Signed in as anna@example.com',
    );
    await named.unmount();
    const plain = await mount(
      <HarnessSignInEmbed
        client={scripted({ [LIST]: loginList(login({ id: 'claude-you', email: undefined })), [GRANTS]: OPEN })}
        harness="claude-code"
      />,
    );
    await settle();
    expect(plain.container.querySelector('[data-harness-sign-in-who]')?.textContent).toBe('Signed in');
    await plain.unmount();
  });
});
