import { describe, expect, it, spyOn } from 'bun:test';
import { LoginSignIn } from '../../../app/features/login-sign-in.tsx';
import type { HarnessLoginFlow } from '../../../contract/index.ts';
import { login as loginFixture } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { claudeFlow as baseClaudeFlow } from './support/harness-login.ts';

const LOGIN = 'POST /v1/logins/sign-in';
const FLOW_GET = 'GET /v1/logins/sign-in/:flowId';
const FLOW_POST = 'POST /v1/logins/sign-in/:flowId';
const FLOW_DELETE = 'DELETE /v1/logins/sign-in/:flowId';
const GRANTS = 'GET /v1/grants';
const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };

/** A refusal as the shell's client throws it: a status and a code, the daemon's sentence as the message. */
const refusal = (message: string, status: number, code: string): Error =>
  Object.assign(new Error(message), { status, code });

/** A login as the list gives it, by the fields these suites vary. */
const login = (overrides: Record<string, unknown> = {}) =>
  loginFixture({ id: 'claude-work', label: 'work', usedBy: ['claude-work'], ...overrides });

const WORK = login();
const CODEX = login({
  id: 'codex',
  label: undefined,
  harness: 'codex',
  harnesses: ['codex'],
  usedBy: ['codex-default'],
});

/** The daemon's Claude flow, for the login these suites sign in. */
const claudeFlow = (state: Parameters<typeof baseClaudeFlow>[0]): HarnessLoginFlow =>
  ({ ...baseClaudeFlow(state), loginId: 'claude-work' }) as unknown as HarnessLoginFlow;

const codexFlow = (state: 'awaiting-approval' | 'complete', loginId = 'codex'): HarnessLoginFlow => {
  const base = {
    harness: 'codex' as const,
    flowId: 'flow-1',
    loginId,
    identity: 'codex:you@example.com',
    startedAt: '2026-10-13T08:00:00.000Z',
    expiresAt: '2026-10-13T08:10:00.000Z',
  };
  return (state === 'complete'
    ? { ...base, state }
    : {
        ...base,
        state,
        verificationUrl: 'https://auth.openai.com/codex/device',
        userCode: '0IER-FFQW6',
      }) as unknown as HarnessLoginFlow;
};

// One act per slice: a state change inside an act only commits (and so re-arms the poll) when that act ends.
const wait = async (ms: number): Promise<void> => {
  for (let elapsed = 0; elapsed < ms; elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
};

/** Waits for what an answer draws, up to a bound that only a hung screen reaches: the condition is the event, not the time. */
const until = async (reached: () => boolean): Promise<void> => {
  for (let slice = 0; slice < 300 && !reached(); slice += 1) await wait(10);
};

const settle = async (): Promise<void> => {
  await wait(30);
};

const type = async (field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** A click waits for the button to be offered: a change button is held until the grants say what this caller may do. */
const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  for (let elapsed = 0; elapsed < 2_000 && (target as HTMLButtonElement).disabled; elapsed += 10) await wait(10);
  await interact(() => target.click());
};

const button = (container: HTMLElement, label: string): HTMLElement =>
  must(
    Array.from(container.querySelectorAll<HTMLElement>('button, a[data-sign-in-open]')).find(
      candidate => candidate.textContent?.trim() === label,
    ),
    `the "${label}" button`,
  );

const text = (container: HTMLElement, selector: string): string | undefined =>
  container.querySelector(selector)?.textContent ?? undefined;

const state = (container: HTMLElement): string | null | undefined =>
  container.querySelector('[data-login-sign-in]')?.getAttribute('data-login-sign-in');

interface OpenProps {
  readonly login?: ReturnType<typeof login>;
  readonly pollMs?: number;
  /** A setup page: the sign-in is prepared as it opens. */
  readonly setup?: boolean;
  /** The clock the end of a sign-in is read on; the default stands before every fixture's end. */
  readonly clock?: () => number;
  /** What a press takes a window with, and writes to the clipboard with. */
  readonly openWindow?: (url?: string) => { go: (url: string) => void; close: () => void } | null;
  readonly copy?: (text: string) => Promise<void>;
}

const open = async (routes: Record<string, unknown>, props: OpenProps = {}) => {
  const calls: Call[] = [];
  const signedIn: string[] = [];
  // A screen waiting on a sign-in re-reads it on its own clock. Unless a test scripts that read, the daemon answers it with
  // the flow it started, so a read that lands after the test's own step can never replace what the test is looking at.
  const startAnswer = routes[LOGIN];
  let latest: unknown = new Error('no sign-in was started');
  const remembered: Record<string, unknown> =
    LOGIN in routes
      ? {
          [LOGIN]: async (call: Call) => {
            const answer =
              typeof startAnswer === 'function' ? await (startAnswer as (call: Call) => unknown)(call) : startAnswer;
            if (!(answer instanceof Error)) latest = answer;
            return answer;
          },
        }
      : {};
  const client = scripted({ [GRANTS]: OPEN, [FLOW_GET]: () => latest, ...routes, ...remembered }, calls);
  const view = await mount(
    <LoginSignIn
      login={props.login ?? WORK}
      machineName="studio-mac"
      client={client}
      onSignedIn={() => signedIn.push('signed-in')}
      clock={props.clock ?? (() => 0)}
      {...(props.setup === true ? { setup: true } : {})}
      {...(props.openWindow === undefined ? {} : { openWindow: props.openWindow })}
      {...(props.copy === undefined ? {} : { copy: props.copy })}
      {...(props.pollMs === undefined ? {} : { pollMs: props.pollMs })}
    />,
  );
  await settle();
  return { view, calls, signedIn };
};

const only = (calls: readonly Call[], key: string): Call[] => calls.filter(call => call.route === key);

describe('LoginSignIn', () => {
  it('draws neither harness’s panel for a flow of a harness the wire refuses, and says the copy does not understand', async () => {
    const { view } = await open({ [LOGIN]: { ...claudeFlow('awaiting-code'), harness: 'gemni' } });

    await click(view.container.querySelector('[data-change-submit]'), 'the start button');

    expect(view.container.querySelector('[data-change-refusal]')?.textContent).toContain('doesn’t understand');
    expect(view.container.querySelector('input[type="password"]')).toBeNull();
    await view.unmount();
  });

  it('says why a sign-in does not apply, and offers none', async () => {
    const env = login({
      id: 'claude-env',
      signIn: {
        available: false,
        reason: 'This login comes from an environment variable, so there is nothing to sign in to.',
      },
    });
    const { view } = await open({}, { login: env });
    expect(state(view.container)).toBe('unavailable');
    expect(view.container.textContent).toBe(
      'This login comes from an environment variable, so there is nothing to sign in to.',
    );
    expect(view.container.querySelector('button')).toBeNull();
    await view.unmount();
  });

  it('starts with nothing owed, takes the code back, and tells the caller once', async () => {
    const { view, calls, signedIn } = await open({
      [LOGIN]: claudeFlow('awaiting-code'),
      [FLOW_POST]: { outcome: 'accepted', flow: claudeFlow('complete') },
    });
    expect(state(view.container)).toBe('start');
    expect(text(view.container, 'p.font-semibold')).toBe('Sign in to Claude Code');
    expect(view.container.textContent).toContain(
      'The login is kept on studio-mac. Every runtime that uses it (1 runtime) can launch once it is done.',
    );
    expect(view.container.querySelector('[data-change-step-up]')).toBeNull();
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(only(calls, LOGIN)).toHaveLength(1);
    expect(only(calls, LOGIN)[0]?.body).toEqual({ loginId: 'claude-work' });

    expect(state(view.container)).toBe('awaiting-code');
    // The link is two buttons in its line, never text on the page.
    expect(view.container.querySelector('[data-sign-in-open]')).not.toBeNull();
    expect(view.container.querySelector('[data-sign-in-copy-link]')).not.toBeNull();
    expect(view.container.textContent).not.toContain('oauth/authorize');
    expect(
      view.container.querySelector('[data-claude-login-identity]')?.getAttribute('data-claude-login-identity'),
    ).toBe('claude-work');
    expect(view.container.querySelector('h3')?.textContent).toBe('Claude · work');
    const field = must(view.container.querySelector<HTMLInputElement>('input[type="password"]'), 'the code field');
    await type(field, 'the-code-on-the-page');
    await click(button(view.container, 'Check'), 'Check');

    expect(only(calls, FLOW_POST)).toHaveLength(1);
    expect(only(calls, FLOW_POST)[0]?.body).toEqual({ code: 'the-code-on-the-page' });
    expect(state(view.container)).toBe('complete');
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe('Signed in. 1 runtime can launch now.');
    expect(view.container.textContent).not.toContain('the-code-on-the-page');
    expect(signedIn).toEqual(['signed-in']);
    await view.unmount();
  });

  it('names how many runtimes one sign-in fixes, and shows a refused code and a conflict as the daemon worded them', async () => {
    const shared = login({ id: 'claude-work', usedBy: ['claude-a', 'claude-b', 'claude-c'] });
    let answer: unknown = { outcome: 'refused', reason: 'Claude didn’t take that code. Copy all of it.' };
    const { view, signedIn } = await open(
      { [LOGIN]: claudeFlow('awaiting-code'), [FLOW_GET]: claudeFlow('awaiting-code'), [FLOW_POST]: () => answer },
      { login: shared },
    );
    expect(view.container.textContent).toContain('(3 runtimes)');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    // The box is here again after each answer, empty and ready for the next one.
    const field = () =>
      must(view.container.querySelector<HTMLInputElement>('input[type="password"]'), 'the code field');
    await type(field(), 'wrong');
    await click(button(view.container, 'Check'), 'Check');
    expect(text(view.container, '[data-sign-in-code-said]')).toBe('Claude didn’t take that code. Copy all of it.');
    expect(state(view.container)).toBe('awaiting-code');
    expect(field().value).toBe('');

    answer = { outcome: 'conflict', reason: 'Another sign-in already finished this login.' };
    await type(field(), 'again');
    await click(button(view.container, 'Check'), 'Check');
    expect(text(view.container, '[data-sign-in-code-said]')).toBe('Another sign-in already finished this login.');

    answer = refusal('This machine could not reach Claude.', 502, 'fleet_login_failed');
    await type(field(), 'third');
    await click(button(view.container, 'Check'), 'Check');
    expect(text(view.container, '[data-sign-in-code-said]')).toBe('This machine could not reach Claude.');
    expect(signedIn).toEqual([]);
    await view.unmount();
  });

  it('says a start that fails, and starts again from the harness’s own failed panel', async () => {
    let answer: unknown = refusal('Claude Code is not installed on studio-mac.', 409, 'fleet_login_unavailable');
    const { view, calls } = await open({ [LOGIN]: () => answer });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(state(view.container)).toBe('start');
    expect(text(view.container, '[data-change-refusal]')).toBe('Claude Code is not installed on studio-mac.');

    answer = claudeFlow('failed');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(only(calls, LOGIN)).toHaveLength(2);
    expect(state(view.container)).toBe('failed');
    expect(view.container.textContent).toContain(
      'this host’s claude did not offer a sign-in that can be driven from a browser',
    );
    expect(view.container.textContent).toContain('sign this login in on the host');
    await click(button(view.container, 'Start a new sign-in'), 'Start a new sign-in');
    // One press starts the new sign-in over the failed one: no idle card in between.
    expect(only(calls, LOGIN).map(call => call.body)).toEqual([
      { loginId: 'claude-work' },
      { loginId: 'claude-work' },
      { loginId: 'claude-work', restart: true },
    ]);
    expect(state(view.container)).toBe('failed');
    await view.unmount();
  });

  it('offers Look again, and no terminal command, when the tool is not on the machine', async () => {
    const { view, calls } = await open({
      [LOGIN]: {
        ...claudeFlow('complete'),
        state: 'failed',
        reason: 'Claude Code is not on this machine yet.',
        remedy: 'Install Claude Code, then look again.',
        missingTool: true,
      },
    });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(view.container.textContent).toContain('Claude Code is not on this machine yet.');
    expect(view.container.textContent).not.toContain('Start a new sign-in');

    await click(button(view.container, 'Look again'), 'Look again');

    expect(only(calls, LOGIN)).toHaveLength(2);
    await view.unmount();
  });

  describe('a sign-in that finished but whose login was not found', () => {
    const NOT_FOUND = 'the sign-in finished, but no usable login was found for this credential.';
    const missing = (finding: string): HarnessLoginFlow =>
      ({
        harness: 'claude-code',
        flowId: 'flow-1',
        loginId: 'claude-work',
        identity: 'claude:you@example.com',
        startedAt: '2026-10-13T08:00:00.000Z',
        expiresAt: '2026-10-13T08:10:00.000Z',
        state: 'failed',
        reason: `${NOT_FOUND} Checked ${finding}.`,
        remedy: 'Run fy credential signin claude-work.',
        recheck: true,
      }) as unknown as HarnessLoginFlow;
    const ITEM = 'the keychain item "Claude Code-credentials" (account "sam") — nothing there';

    it('says where it looked, and finishes on a second look that finds the login', async () => {
      const { view, calls, signedIn } = await open({
        [LOGIN]: missing(ITEM),
        [FLOW_POST]: { outcome: 'accepted', flow: claudeFlow('complete') },
      });
      await click(view.container.querySelector('[data-change-submit]'), 'the start button');
      expect(state(view.container)).toBe('failed');
      expect(view.container.textContent).toContain(ITEM);

      await click(view.container.querySelector('[data-sign-in-recheck]'), 'Look for the login again');

      expect(only(calls, FLOW_POST)[0]?.body).toEqual({ method: 'recheck' });
      expect(only(calls, LOGIN)).toHaveLength(1);
      expect(state(view.container)).toBe('complete');
      expect(signedIn).toEqual(['signed-in']);
      await view.unmount();
    });

    it('says a second look found nothing again, and shows what that look found', async () => {
      const LATER = 'the file /Users/sam/.claude/.credentials.json — nothing there';
      const { view, calls } = await open({
        [LOGIN]: missing(ITEM),
        [FLOW_POST]: { outcome: 'refused', reason: `${NOT_FOUND} Checked ${LATER}.` },
        [FLOW_GET]: missing(LATER),
      });
      await click(view.container.querySelector('[data-change-submit]'), 'the start button');

      await click(view.container.querySelector('[data-sign-in-recheck]'), 'Look for the login again');

      expect(only(calls, FLOW_GET)).toHaveLength(1);
      expect(state(view.container)).toBe('failed');
      expect(view.container.textContent).toContain('Looked again just now, and there is still no usable login.');
      expect(view.container.textContent).toContain(LATER);
      expect(view.container.querySelector('[data-sign-in-recheck]')).not.toBeNull();
      await view.unmount();
    });

    it('says a second look the machine could not answer', async () => {
      const { view } = await open({
        [LOGIN]: missing(ITEM),
        [FLOW_POST]: refusal('This machine could not look.', 500, 'internal'),
      });
      await click(view.container.querySelector('[data-change-submit]'), 'the start button');

      await click(view.container.querySelector('[data-sign-in-recheck]'), 'Look for the login again');

      expect(view.container.textContent).toContain('This machine could not look.');
      expect(state(view.container)).toBe('failed');
      await view.unmount();
    });

    it('offers no second look on any other ending', async () => {
      const { view } = await open({ [LOGIN]: claudeFlow('failed') });
      await click(view.container.querySelector('[data-change-submit]'), 'the start button');

      expect(view.container.querySelector('[data-sign-in-recheck]')).toBeNull();
      await view.unmount();
    });

    it('offers a second look on a Codex sign-in too', async () => {
      const { view } = await open(
        {
          [LOGIN]: { ...missing(ITEM), harness: 'codex', loginId: 'codex', identity: 'codex:you@example.com' },
          [FLOW_POST]: { outcome: 'accepted', flow: codexFlow('complete') },
        },
        { login: CODEX },
      );
      await click(view.container.querySelector('[data-change-submit]'), 'the start button');

      await click(view.container.querySelector('[data-sign-in-recheck]'), 'Look for the login again');

      expect(state(view.container)).toBe('complete');
      await view.unmount();
    });
  });

  it('shows Codex’s link and device code, re-reads while it waits, and finishes by itself', async () => {
    let reads = 0;
    const { view, calls, signedIn } = await open(
      {
        [LOGIN]: codexFlow('awaiting-approval'),
        [FLOW_GET]: () => {
          reads += 1;
          return reads === 1 ? codexFlow('awaiting-approval') : codexFlow('complete');
        },
      },
      { login: CODEX, pollMs: 5 },
    );
    expect(text(view.container, 'p.font-semibold')).toBe('Sign in to Codex');
    await click(button(view.container, 'Use a device code instead'), 'the device choice');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(only(calls, LOGIN)[0]?.body).toEqual({ loginId: 'codex' });
    expect(text(view.container, '[data-codex-login-user-code]')).toBe('0IER-FFQW6');
    expect(view.container.querySelector('[data-sign-in-open]')).not.toBeNull();
    expect(view.container.textContent).not.toContain('auth.openai.com');
    expect(view.container.textContent).toContain('Waiting for the provider.');
    expect(view.container.querySelector('input[type="password"]')).toBeNull();

    await wait(80);
    expect(only(calls, FLOW_GET)).toHaveLength(2);
    expect(state(view.container)).toBe('complete');
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe('Signed in. 1 runtime can launch now.');
    expect(signedIn).toEqual(['signed-in']);

    await wait(40);
    expect(only(calls, FLOW_GET)).toHaveLength(2);
    expect(signedIn).toEqual(['signed-in']);
    await view.unmount();
  });

  it('a read that fails while waiting says so and leaves the panel where it was', async () => {
    const { view, calls, signedIn } = await open(
      {
        [LOGIN]: codexFlow('awaiting-approval'),
        [FLOW_GET]: refusal('This machine lost the sign-in.', 404, 'fleet_login_unknown'),
      },
      { login: CODEX, pollMs: 5 },
    );
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await wait(40);
    expect(only(calls, FLOW_GET)).toHaveLength(1);
    expect(state(view.container)).toBe('awaiting-approval');
    expect(text(view.container, '[role="alert"]')).toBe('This machine lost the sign-in.');
    expect(signedIn).toEqual([]);
    await view.unmount();
  });

  it('cancel ends the flow on the machine and goes back to the start, even when the machine does not answer', async () => {
    const { view, calls } = await open({
      [LOGIN]: claudeFlow('awaiting-code'),
      [FLOW_DELETE]: claudeFlow('failed'),
    });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(view.container, 'Cancel'), 'Cancel');
    expect(only(calls, FLOW_DELETE)).toHaveLength(1);
    expect(state(view.container)).toBe('start');
    await view.unmount();

    const silent = await open({ [LOGIN]: claudeFlow('awaiting-code') });
    await click(silent.view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(silent.view.container, 'Cancel'), 'Cancel');
    expect(only(silent.calls, FLOW_DELETE)).toHaveLength(1);
    expect(state(silent.view.container)).toBe('start');
    await silent.view.unmount();
  });
});

const LINK_URL =
  'https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=s';
const ADDRESS = 'http://localhost:1455/auth/callback?code=code-TESTONLY&state=s';

const codexLink = (state: 'awaiting-callback' | 'finishing' | 'failed', extra: Record<string, unknown> = {}) =>
  ({
    ...codexFlow('complete'),
    state,
    ...(state === 'awaiting-callback' ? { verificationUrl: LINK_URL } : {}),
    ...(state === 'failed' ? { reason: 'the sign-in exited with code 1', remedy: 'try again' } : {}),
    ...extra,
  }) as unknown as HarnessLoginFlow;

describe('LoginSignIn with a Codex link', () => {
  it('offers a link on the start screen and starts with one when chosen', async () => {
    const { view, calls } = await open({ [LOGIN]: codexLink('awaiting-callback') }, { login: CODEX });
    // A link is the default (r11 O6): the start button already says so, and the other way is the offered switch.
    expect(view.container.textContent).toContain('Sign in to Codex with a link');
    expect(view.container.textContent).toContain('You’ll paste back the address');
    await click(button(view.container, 'Use a device code instead'), 'the device choice');
    expect(view.container.querySelector('[data-login-sign-in-method]')?.getAttribute('data-login-sign-in-method')).toBe(
      'device-code',
    );
    await click(button(view.container, 'Sign in with a link instead'), 'the link choice');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');

    expect(only(calls, LOGIN)[0]?.body).toEqual({ loginId: 'codex', method: 'link' });
    expect(state(view.container)).toBe('awaiting-callback');
    await view.unmount();
  });

  it('starts a Codex sign-in with a link by default, with no choice made', async () => {
    const { view, calls } = await open({ [LOGIN]: codexLink('awaiting-callback') }, { login: CODEX });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(only(calls, LOGIN)[0]?.body).toEqual({ loginId: 'codex', method: 'link' });
    expect(state(view.container)).toBe('awaiting-callback');
    await view.unmount();
  });

  it('never offers a link for Claude, and never sends a method for it', async () => {
    const { view, calls } = await open({ [LOGIN]: claudeFlow('awaiting-code') });
    expect(view.container.querySelector('[data-login-sign-in-method]')).toBeNull();
    // The Codex default (a link) never leaks into Claude's start button.
    expect(view.container.querySelector('[data-change-submit]')?.textContent).toBe('Sign in to Claude Code');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(only(calls, LOGIN)[0]?.body).toEqual({ loginId: 'claude-work' });
    await view.unmount();
  });

  it('moves a device code to a link in the same flow, then hands the address over and finishes', async () => {
    // The daemon's answer to a re-read follows what was sent, so the poll can never run ahead of the person: once the
    // address is handed over, it answers nothing until the test has seen the finishing panel and says so.
    let stage: HarnessLoginFlow = codexFlow('awaiting-approval');
    let finish: () => void = () => undefined;
    const finishing = new Promise<void>(resolve => {
      finish = resolve;
    });
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => spyOn(console, level));
    const { view, calls, signedIn } = await open(
      {
        [LOGIN]: codexFlow('awaiting-approval'),
        [FLOW_POST]: (call: Call) => {
          stage = 'method' in (call.body as object) ? codexLink('awaiting-callback') : codexLink('finishing');
          return { outcome: 'accepted', flow: stage };
        },
        [FLOW_GET]: async () => {
          if (stage.state !== 'finishing') return stage;
          await finishing;
          return codexFlow('complete');
        },
      },
      { login: CODEX, pollMs: 5 },
    );
    await click(button(view.container, 'Use a device code instead'), 'the device choice');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(view.container, 'Sign in with a link instead'), 'the switch');
    expect(only(calls, FLOW_POST)[0]?.body).toEqual({ method: 'link' });
    expect(state(view.container)).toBe('awaiting-callback');

    await type(must(view.container.querySelector('input'), 'the address field'), ADDRESS);
    await click(button(view.container, 'Check'), 'Check');
    expect(only(calls, FLOW_POST)[1]?.body).toEqual({ code: ADDRESS });
    expect(view.container.textContent).toContain('Got it. Asking ChatGPT');
    expect(view.container.innerHTML).not.toContain('code-TESTONLY');

    // The daemon now answers, and the outcome is waited for rather than for a fixed time, so a slow machine cannot outrun it.
    finish();
    for (let slice = 0; slice < 300 && state(view.container) !== 'complete'; slice += 1) await wait(10);
    expect(state(view.container)).toBe('complete');
    expect(signedIn).toEqual(['signed-in']);
    // One Finish press is ONE callback post: every post to the flow, in order, is the method switch and then the address once.
    expect(only(calls, FLOW_POST).map(call => call.body)).toEqual([{ method: 'link' }, { code: ADDRESS }]);
    // The code went to the daemon once and is kept nowhere: no browser store, no console line.
    const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, logged.map(spy => spy.mock.calls)]);
    for (const spy of logged) spy.mockRestore();
    expect(kept).not.toContain('code-TESTONLY');
    expect(kept).not.toContain('localhost:1455');
    await view.unmount();
  });

  it('keeps what is half typed in the field while the sign-in is read again and again', async () => {
    const { view, calls } = await open({ [LOGIN]: codexLink('awaiting-callback') }, { login: CODEX, pollMs: 5 });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    const field = must(view.container.querySelector('input'), 'the address field');
    await type(field, 'http://localhost:1455/auth');
    const before = only(calls, FLOW_GET).length;
    await until(() => only(calls, FLOW_GET).length > before + 4);
    expect(view.container.querySelector('input')).toBe(field);
    expect(field.value).toBe('http://localhost:1455/auth');
    await view.unmount();
  });

  it('reads on after a reading that did not get through, and takes its sentence away', async () => {
    let reads = 0;
    const { view, signedIn } = await open(
      {
        [LOGIN]: codexLink('finishing'),
        [FLOW_GET]: () => {
          reads += 1;
          if (reads <= 2) return refusal('This machine did not answer.', 503, 'unavailable');
          return reads < 5 ? codexLink('finishing') : codexFlow('complete');
        },
      },
      { login: CODEX, pollMs: 5 },
    );
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await until(() => state(view.container) === 'complete');
    expect(state(view.container)).toBe('complete');
    expect(signedIn).toEqual(['signed-in']);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    await view.unmount();
  });

  it('waits no longer when the machine has no such sign-in any more', async () => {
    const { view, calls } = await open(
      {
        [LOGIN]: codexLink('finishing'),
        [FLOW_GET]: refusal('This machine lost the sign-in.', 404, 'fleet_login_unknown'),
      },
      { login: CODEX, pollMs: 5 },
    );
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await until(() => state(view.container) === 'start');
    await wait(30);
    expect(only(calls, FLOW_GET)).toHaveLength(1);
    expect(state(view.container)).toBe('start');
    expect(text(view.container, '[data-change-refusal]')).toBe('This machine lost the sign-in.');
    await view.unmount();
  });

  it('says signed in when a Cancel finds the login saved already', async () => {
    const { view, signedIn } = await open(
      { [LOGIN]: codexLink('finishing'), [FLOW_DELETE]: codexFlow('complete') },
      { login: CODEX },
    );
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(view.container, 'Cancel'), 'Cancel');
    await until(() => state(view.container) === 'complete');
    expect(state(view.container)).toBe('complete');
    expect(signedIn).toEqual(['signed-in']);
    await view.unmount();
  });

  it('shows a refused or failed switch in the daemon’s words', async () => {
    const refused = await open(
      {
        [LOGIN]: codexFlow('awaiting-approval'),
        [FLOW_POST]: { outcome: 'conflict', reason: 'this sign-in is already using a link' },
      },
      { login: CODEX },
    );
    await click(refused.view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(refused.view.container, 'Sign in with a link instead'), 'the switch');
    expect(refused.view.container.textContent).toContain('this sign-in is already using a link');
    await refused.view.unmount();

    const broken = await open(
      {
        [LOGIN]: codexFlow('awaiting-approval'),
        [FLOW_POST]: refusal('This machine could not switch.', 500, 'internal'),
      },
      { login: CODEX },
    );
    await click(broken.view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(broken.view.container, 'Sign in with a link instead'), 'the switch');
    expect(broken.view.container.querySelector('[role="alert"]')).not.toBeNull();
    await broken.view.unmount();
  });

  it('keeps a link for the next start once a flow moved to one by itself, or a device code failed', async () => {
    const moved = await open(
      {
        [LOGIN]: codexLink('awaiting-callback', { deviceCode: 'unavailable' }),
        [FLOW_DELETE]: codexLink('failed'),
      },
      { login: CODEX },
    );
    await click(moved.view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(moved.view.container.textContent).toContain('This account doesn’t allow device codes');
    await click(button(moved.view.container, 'Cancel'), 'Cancel');
    expect(moved.view.container.textContent).toContain('Sign in to Codex with a link');
    await moved.view.unmount();

    const failed = await open({ [LOGIN]: codexLink('failed') }, { login: CODEX });
    await click(button(failed.view.container, 'Use a device code instead'), 'the device choice');
    await click(failed.view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(failed.view.container, 'Sign in with a link instead'), 'the link restart');
    // One press restarts as a link sign-in; there is no idle card to press a second time.
    expect(only(failed.calls, LOGIN).map(call => call.body)).toEqual([
      { loginId: 'codex' },
      { loginId: 'codex', method: 'link', restart: true },
    ]);
    await failed.view.unmount();
  });

  it('picks up a sign-in already running, says so, and starts it over in one press', async () => {
    let started = 0;
    const { view, calls } = await open({
      [LOGIN]: () => {
        started += 1;
        return started === 1
          ? { ...claudeFlow('awaiting-code'), resumed: true }
          : {
              ...claudeFlow('awaiting-code'),
              flowId: 'flow-2',
              verificationUrl: 'https://claude.ai/oauth/authorize?code=fresh',
            };
      },
      [FLOW_DELETE]: claudeFlow('failed'),
    });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(state(view.container)).toBe('awaiting-code');
    expect(text(view.container, '[data-sign-in-resumed]')).toBe(
      'You started this sign-in earlier, so it carries on from where you left it.',
    );
    expect(view.container.textContent).not.toContain('flow-1');

    await click(button(view.container, 'Start over'), 'Start over');
    expect(only(calls, FLOW_DELETE)).toHaveLength(1);
    expect(only(calls, LOGIN).map(call => call.body)).toEqual([
      { loginId: 'claude-work' },
      { loginId: 'claude-work', restart: true },
    ]);
    expect(view.container.textContent).not.toContain('oauth/authorize');
    expect(view.container.querySelector('[data-sign-in-resumed]')).toBeNull();
    await view.unmount();
  });

  it('says a start-over the machine refused, and leaves the running sign-in on screen', async () => {
    let started = 0;
    const { view } = await open({
      [LOGIN]: () => {
        started += 1;
        return started === 1
          ? claudeFlow('awaiting-code')
          : refusal('This machine is stopping.', 409, 'fleet_login_unavailable');
      },
      [FLOW_DELETE]: refusal('gone', 409, 'fleet_login_unknown'),
    });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(view.container, 'Start over'), 'Start over');
    expect(text(view.container, '[data-sign-in-code-said]')).toBe('This machine is stopping.');
    expect(state(view.container)).toBe('awaiting-code');
    await view.unmount();
  });

  it('starts over after a sign-in failed, so a leftover holding the port is cleared on the way', async () => {
    let started = 0;
    const { view, calls } = await open({
      [LOGIN]: () => {
        started += 1;
        return started === 1 ? claudeFlow('failed') : claudeFlow('awaiting-code');
      },
    });
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await click(button(view.container, 'Start a new sign-in'), 'Start a new sign-in');
    expect(only(calls, LOGIN).map(call => call.body)).toEqual([
      { loginId: 'claude-work' },
      { loginId: 'claude-work', restart: true },
    ]);
    expect(only(calls, FLOW_DELETE)).toHaveLength(0);
    expect(state(view.container)).toBe('awaiting-code');
    await view.unmount();
  });

  it('starts a new sign-in with an empty code field after a pasted, unsent code was left on the failed one', async () => {
    let started = 0;
    let reads = 0;
    // The first flow's failure is held until the code is pasted: the person types, then the daemon says it failed.
    let pasted: () => void = () => undefined;
    const pastedFirst = new Promise<void>(resolve => {
      pasted = resolve;
    });
    const { view } = await open(
      {
        [LOGIN]: () => {
          started += 1;
          return started === 1 ? claudeFlow('awaiting-code') : { ...claudeFlow('awaiting-code'), flowId: 'flow-2' };
        },
        // Only the first flow fails: the new one must stay awaiting-code however fast the poll reads it.
        [FLOW_GET]: async (call: Call) => {
          reads += 1;
          if (call.params?.flowId === 'flow-2') return { ...claudeFlow('awaiting-code'), flowId: 'flow-2' };
          await pastedFirst;
          return claudeFlow('failed');
        },
      },
      { pollMs: 5 },
    );
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    await until(() => view.container.querySelector('input[type="password"]') !== null);
    await type(
      must(view.container.querySelector<HTMLInputElement>('input[type="password"]'), 'the code field'),
      'fake-unsent-code',
    );
    pasted();
    // Waits for the failure to show rather than for a fixed time, so a slow machine cannot outrun it.
    await until(() => state(view.container) === 'failed');
    expect(reads).toBeGreaterThan(0);
    expect(state(view.container)).toBe('failed');
    await click(button(view.container, 'Start a new sign-in'), 'Start a new sign-in');
    await until(() => state(view.container) === 'awaiting-code');
    expect(state(view.container)).toBe('awaiting-code');
    expect(must(view.container.querySelector<HTMLInputElement>('input[type="password"]'), 'the code field').value).toBe(
      '',
    );
    await view.unmount();
  });

  it('offers a link sign-in as a real outlined button, never a bare ghost', async () => {
    const { view } = await open({ [LOGIN]: codexFlow('awaiting-approval') }, { login: CODEX });
    await click(button(view.container, 'Use a device code instead'), 'the device choice');
    expect(button(view.container, 'Sign in with a link instead').getAttribute('data-variant')).toBeNull();
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(button(view.container, 'Sign in with a link instead').getAttribute('data-variant')).toBeNull();
    expect(button(view.container, 'Start over').getAttribute('data-variant')).toBe('quiet');
    await view.unmount();
  });
});

// THE BUTTON RULE, in the setup (docs/design/button-rule.md): the sign-in is prepared as the page opens and the page's footer is only Next.
const NEEDS = login({
  status: {
    word: 'needs_sign_in',
    label: 'Needs sign in',
    reason: 'refresh_expired',
    explanation: 'Sign in again.',
    lastCheckInconclusive: false,
  },
});
const STEP_UP = {
  capabilities: [{ capability: 'fleet', use: true, configure: false, configureRefusal: 'step-up-required' }],
};
const bodies = (calls: readonly Call[]): unknown[] => only(calls, LOGIN).map(call => call.body);

/** The window a press takes: it records where it was sent. */
const windows = () => {
  const went: string[] = [];
  const opener = (url?: string) => {
    if (url !== undefined) went.push(url);
    return { go: (next: string) => went.push(next), close: () => undefined };
  };
  return { went, opener };
};

describe('LoginSignIn in the setup (the button rule)', () => {
  it('prepares the sign-in as the page opens, once, and draws Open and Copy link in its line', async () => {
    const { view, calls } = await open({ [LOGIN]: claudeFlow('awaiting-code') }, { login: NEEDS, setup: true });
    expect(only(calls, LOGIN)).toHaveLength(1);
    expect(state(view.container)).toBe('awaiting-code');
    expect(view.container.querySelector('[data-change-submit]')).toBeNull();
    expect(button(view.container, 'Open Claude').tagName).toBe('A');
    expect(button(view.container, 'Copy link').tagName).toBe('BUTTON');
    await view.unmount();
  });

  it('asks no passkey by itself: a device that needs one sees the card and the press asks', async () => {
    const { view, calls } = await open(
      { [GRANTS]: STEP_UP, [LOGIN]: claudeFlow('awaiting-code') },
      { login: NEEDS, setup: true },
    );
    expect(only(calls, LOGIN)).toHaveLength(0);
    expect(state(view.container)).toBe('start');
    await click(view.container.querySelector('[data-change-submit]'), 'the start button');
    expect(only(calls, LOGIN)).toHaveLength(1);
    await view.unmount();
  });

  it('starts nothing for a login that already works', async () => {
    const { view, calls } = await open({ [LOGIN]: claudeFlow('awaiting-code') }, { login: WORK, setup: true });
    expect(only(calls, LOGIN)).toHaveLength(0);
    await view.unmount();
  });

  it('starts at most once for a visit: a failed start says why with Try again, and waits for the press', async () => {
    let answer: unknown = refusal('This machine is stopping.', 409, 'fleet_login_unavailable');
    const { view, calls } = await open({ [LOGIN]: () => answer }, { login: NEEDS, setup: true, pollMs: 5 });
    await wait(200);
    expect(only(calls, LOGIN)).toHaveLength(1);
    expect(view.container.querySelector('[data-sign-in-refusal]')?.textContent).toBe('This machine is stopping.');
    answer = claudeFlow('awaiting-code');
    await click(button(view.container, 'Try again'), 'Try again');
    expect(only(calls, LOGIN)).toHaveLength(2);
    expect(state(view.container)).toBe('awaiting-code');
    await view.unmount();
  });

  it('leaving ends the sign-in this visit began', async () => {
    const { view, calls } = await open(
      { [LOGIN]: claudeFlow('awaiting-code'), [FLOW_DELETE]: claudeFlow('failed') },
      { login: NEEDS, setup: true },
    );
    await view.unmount();
    expect(only(calls, FLOW_DELETE)).toHaveLength(1);
  });

  it('leaving does NOT end a sign-in picked up from elsewhere, as after a reload: it runs out by itself', async () => {
    const { view, calls } = await open(
      { [LOGIN]: { ...claudeFlow('awaiting-code'), resumed: true }, [FLOW_DELETE]: claudeFlow('failed') },
      { login: NEEDS, setup: true },
    );
    await view.unmount();
    expect(only(calls, FLOW_DELETE)).toHaveLength(0);
  });

  it('leaving after the sign-in finished cancels nothing', async () => {
    const { view, calls } = await open({ [LOGIN]: claudeFlow('complete') }, { login: NEEDS, setup: true });
    await view.unmount();
    expect(only(calls, FLOW_DELETE)).toHaveLength(0);
  });

  it('a prepared sign-in nobody used ends QUIETLY, and a press on Open makes a new link and opens only that', async () => {
    let now = 0;
    const win = windows();
    let started = 0;
    const { view, calls } = await open(
      {
        [LOGIN]: () => {
          started += 1;
          return started === 1
            ? claudeFlow('awaiting-code')
            : {
                ...claudeFlow('awaiting-code'),
                flowId: 'flow-2',
                verificationUrl: 'https://claude.com/cai/oauth/authorize?code=true&state=new',
              };
        },
        [FLOW_GET]: () => (now === 0 ? claudeFlow('awaiting-code') : claudeFlow('failed')),
        [FLOW_DELETE]: claudeFlow('failed'),
      },
      { login: NEEDS, setup: true, pollMs: 5, clock: () => now, openWindow: win.opener },
    );
    now = Date.parse('2026-08-19T10:11:00.000Z');
    await wait(200);
    // No red line, no "failed", no worried notice: the line is still there.
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(state(view.container)).toBe('awaiting-code');
    expect(view.container.textContent).not.toContain('did not offer a sign-in');
    await click(button(view.container, 'Open Claude'), 'Open Claude');
    await until(() => win.went.length > 0);
    expect(bodies(calls)).toEqual([{ loginId: 'claude-work' }, { loginId: 'claude-work', restart: true }]);
    expect(win.went).toEqual(['https://claude.com/cai/oauth/authorize?code=true&state=new']);
    await view.unmount();
  });

  it('copies the whole link of the running sign-in, and the new one after Start over', async () => {
    const copied: string[] = [];
    let started = 0;
    const { view } = await open(
      {
        [LOGIN]: () => {
          started += 1;
          return started === 1
            ? claudeFlow('awaiting-code')
            : {
                ...claudeFlow('awaiting-code'),
                flowId: 'flow-2',
                verificationUrl: 'https://claude.com/cai/oauth/authorize?code=true&state=new',
              };
        },
        [FLOW_DELETE]: claudeFlow('failed'),
      },
      { login: NEEDS, setup: true, copy: async text => void copied.push(text) },
    );
    await click(view.container.querySelector('[data-sign-in-copy-link]'), 'Copy link');
    await click(button(view.container, 'Start over'), 'Start over');
    await click(view.container.querySelector('[data-sign-in-copy-link]'), 'Copy link');
    expect(copied).toEqual([
      'https://claude.com/cai/oauth/authorize?code=true&code_challenge_method=S256&state=fixture',
      'https://claude.com/cai/oauth/authorize?code=true&state=new',
    ]);
    await view.unmount();
  });

  it('sends one request however many presses reach the code, and never the code of an earlier link', async () => {
    let started = 0;
    const { view, calls } = await open(
      {
        [LOGIN]: () => {
          started += 1;
          return started === 1
            ? claudeFlow('awaiting-code')
            : {
                ...claudeFlow('awaiting-code'),
                flowId: 'flow-2',
                verificationUrl: 'https://claude.com/cai/oauth/authorize?code=true&state=new',
              };
        },
        [FLOW_DELETE]: claudeFlow('failed'),
        [FLOW_POST]: { outcome: 'accepted', flow: claudeFlow('complete') },
      },
      { login: NEEDS, setup: true, openWindow: () => ({ go: () => undefined, close: () => undefined }) },
    );
    // Start over stands only after something was opened, failed or ran out.
    expect(view.container.querySelector('[data-sign-in-start-over]')).toBeNull();
    await click(button(view.container, 'Open Claude'), 'Open Claude');
    await click(button(view.container, 'Start over'), 'Start over');
    const field = must(view.container.querySelector<HTMLInputElement>('input[type="password"]'), 'the code field');
    await type(field, 'abc123#fixture');
    await click(button(view.container, 'Check'), 'Check');
    expect(only(calls, FLOW_POST)).toHaveLength(0);
    expect(view.container.textContent).toContain('earlier link');
    await type(field, 'abc123#new');
    await interact(() => {
      const check = button(view.container, 'Check');
      check.click();
      check.click();
    });
    await settle();
    expect(only(calls, FLOW_POST)).toHaveLength(1);
    expect(only(calls, FLOW_POST)[0]?.body).toEqual({ code: 'abc123#new' });
    await view.unmount();
  });
});
