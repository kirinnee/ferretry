/**
 * B2: the GitHub accounts screen, driven through the real surface over a scripted daemon (fake data, no network): the
 * list, the consent words BEFORE any code is asked for, the code card with its countdown and copy, the poll to done /
 * expired / denied, and Remove. Nothing in what is drawn can carry a token.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { buttonNamed, click, interact, mount, q, settle, settleUntil, useManualClock } from '../../support/app-dom.ts';
import {
  EXPIRES,
  FAKE_USER_CODE,
  type Call,
  hubot,
  NOW,
  octo,
  type ScriptOptions,
  scriptedGithub,
  stepUpRefusal,
} from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

async function open(options: ScriptOptions = {}) {
  const script = scriptedGithub(options);
  const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => NOW} />);
  mounts.push(mounted);
  await settle();
  return { ...script, root: mounted.container };
}

const posted = (calls: readonly Call[]) => calls.filter(c => c.route === 'POST /v1/git-accounts/:provider/device');

describe('the accounts list', () => {
  it('says a stopped signing key still has cleanup pending, shows its fingerprint, and says "Signing with GPG" only while it is live', async () => {
    const fingerprint = 'B'.repeat(40);
    const key = { title: 'Ferretry signing', format: 'gpg', openpgpFingerprint: fingerprint } as const;
    const stopped = await open({ accounts: [{ ...hubot, keys: { signing: { ...key, revoking: true } } }] });
    expect(stopped.root.textContent).toContain('Signing stopped. Key cleanup is pending.');
    expect(stopped.root.textContent).toContain(`Fingerprint: ${fingerprint}`);
    expect(stopped.root.textContent).not.toContain('Signing with GPG');
    const live = await open({ accounts: [{ ...hubot, keys: { signing: key } }] });
    expect(live.root.textContent).toContain('Signing with GPG.');
    expect(live.root.textContent).not.toContain('Key cleanup is pending');
    expect(live.root.textContent).not.toContain('Fingerprint:');
  });

  it('security 2: creates a GPG signing key and removes it through the account routes', async () => {
    const format = 'gpg';
    const { root, calls } = await open({ accounts: [{ ...hubot, scopes: ['admin:gpg_key'] }] });
    await click(buttonNamed(root, 'Create a GPG signing key'));
    await settle();
    expect(calls.find(call => call.route === 'POST /v1/git-accounts/:id/keys')?.init).toEqual({
      params: { id: hubot.id },
      body: { purpose: 'signing', format },
    });
    expect(root.textContent).toContain('Signing with GPG');
    await click(buttonNamed(root, 'Change signing key'));
    expect(calls.some(call => call.route === 'DELETE /v1/git-accounts/:id/keys/:purpose')).toBe(false);
    await click(buttonNamed(root, 'Remove signing key'));
    await settle();
    expect(calls.find(call => call.route === 'DELETE /v1/git-accounts/:id/keys/:purpose')?.init?.params).toEqual({
      id: hubot.id,
      purpose: 'signing',
    });
    expect(root.textContent).toContain('Create a GPG signing key');
  });

  it('spins the Create button while the key is being made, presses once, and stops on a refusal (B5-24)', async () => {
    const script = scriptedGithub({ accounts: [{ ...hubot, scopes: ['admin:gpg_key'] }] });
    const real = script.client.call.bind(script.client);
    let fail: (reason: Error) => void = () => undefined;
    let creates = 0;
    (script.client as { call: unknown }).call = (route: string, init?: unknown) => {
      if (route !== 'POST /v1/git-accounts/:id/keys') return (real as (r: string, i?: unknown) => unknown)(route, init);
      creates += 1;
      return new Promise((_resolve, reject) => {
        fail = reject;
      });
    };
    const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => NOW} />);
    mounts.push(mounted);
    await settle();
    const root = mounted.container;
    const create = () => buttonNamed(root, 'Create a GPG signing key');
    expect(create().getAttribute('aria-busy')).toBeNull();
    await interact(() => {
      create().click();
      create().click();
    });
    await settle();
    expect(creates).toBe(1);
    expect(create().getAttribute('aria-busy')).toBe('true');
    expect(create().getAttribute('aria-disabled')).toBe('true');
    expect(create().querySelector('.kt-btn__lead')).not.toBeNull();
    await interact(() => fail(new Error('GitHub did not take the key.')));
    await settle();
    expect(create().getAttribute('aria-busy')).toBeNull();
    expect(create().disabled).toBe(false);
    expect(root.textContent).toContain('GitHub did not take the key.');
  });

  it('requires a new GPG consent before allowing an SSH-only account to create a GPG key', async () => {
    const { root, calls } = await open({ accounts: [hubot] });
    expect(buttonNamed(root, 'Create a GPG signing key').disabled).toBe(true);
    expect(root.textContent).toContain('Connect @hubot-fake again below and choose GPG');
    expect(calls.some(call => call.route === 'POST /v1/git-accounts/:id/keys')).toBe(false);
  });

  it('says there are none, with a Connect button', async () => {
    const { root } = await open();
    expect(q(root, '[data-testid="git-accounts-empty"]').textContent).toContain('No GitHub account');
    expect(buttonNamed(root, 'Connect a GitHub account')).toBeTruthy();
  });

  it('lists each account by login with its project keys and signing key, and offers another connection', async () => {
    const key = {
      projectId: '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc',
      projectName: 'App',
      accountId: octo.id,
      title: 'Ferretry box · App',
      publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPUBLICPUBLICPUBLICPUBLICPUBLICPUBLICPUBLICPUBLIC',
      fingerprint: `SHA256:${'A'.repeat(43)}`,
      authKeyId: '1',
      signingKeyId: '2',
      complete: true,
      createdAt: '2026-12-14T00:00:00.000Z',
    };
    const { root } = await open({
      accounts: [octo, hubot],
      projectKeys: { keys: [key], pending: [], problems: [] },
    });
    const first = q(root, `[data-account="${octo.id}"]`);
    expect(first.textContent).toContain('@octo-fake');
    expect(first.querySelector('[data-project-keys]')?.getAttribute('data-project-keys')).toBe('1');
    expect(first.querySelector('[data-key-chip="GPG signing key"]')?.getAttribute('data-on')).toBe('yes');
    // The words the setup screen uses: what was made, and the one manual step on SAML-SSO organisations.
    expect(first.querySelector('[data-project-key-sentence]')?.textContent).toContain(
      'Ferretry made a key for this project on @octo-fake. On SAML-SSO orgs, authorise it once: github.com/settings/keys.',
    );
    expect(first.textContent).toContain('Projects: App.');
    const second = q(root, `[data-account="${hubot.id}"]`);
    expect(second.querySelector('[data-project-keys]')?.getAttribute('data-project-keys')).toBe('0');
    expect(second.querySelector('[data-project-key-sentence]')).toBeNull();
    expect(second.querySelector('[data-key-chip="GPG signing key"]')?.getAttribute('data-on')).toBe('no');
    expect(buttonNamed(root, 'Connect another GitHub account')).toBeTruthy();
    // No remote image is drawn (the app's CSP allows none), only a letter.
    expect(root.querySelector('img')).toBeNull();
  });

  it('says a failed read is a failed read, not an empty list', async () => {
    const { root } = await open({ failures: { 'GET /v1/git-accounts': new Error('daemon said no') } });
    expect(root.textContent).toContain('GitHub accounts unavailable');
    expect(root.textContent).toContain('daemon said no');
    expect(root.querySelector('[data-testid="git-accounts-empty"]')).toBeNull();
  });

  it('offers the passkey button when the read wants the step-up', async () => {
    const { root } = await open({
      failures: {
        'GET /v1/git-accounts': Object.assign(new Error('step up'), { status: 403, code: 'grant_step_up_required' }),
      },
    });
    expect(root.textContent).toContain('Confirm it’s you to see this');
  });

  it('reads the project keys again too once the person has confirmed', async () => {
    const failures: Record<string, unknown> = {
      'GET /v1/git-accounts': Object.assign(new Error('step up'), { status: 403, code: 'grant_step_up_required' }),
      'GET /v1/git-accounts/project-keys': new Error('locked'),
    };
    const { root, calls } = await open({ failures });
    for (const route of Object.keys(failures)) delete failures[route];
    await click(buttonNamed(root, 'Confirm it’s you to see this'));
    await settle();
    expect(calls.filter(call => call.route === 'GET /v1/git-accounts/project-keys')).toHaveLength(2);
  });

  it('refuses a list that carries a token field rather than draw any of it', async () => {
    const { root } = await open({ accounts: [{ ...octo, accessToken: 'gho_FAKE' } as never] });
    expect(root.textContent).toContain('GitHub accounts unavailable');
    expect(root.innerHTML).not.toContain('gho_FAKE');
  });
});

describe('connecting an account', () => {
  for (const format of ['ssh', 'gpg'] as const)
    it(`security 2: ${format} consent sends only the chosen signing format`, async () => {
      const { root, calls } = await open();
      await click(buttonNamed(root, 'Connect a GitHub account'));
      await click(q(root, `input[value="${format}"]`));
      const consent = q(root, '[data-testid="git-consent"]');
      if (format === 'gpg') expect(consent.textContent).toContain('admin:gpg_key');
      else expect(consent.textContent).not.toMatch(/(?:admin|write):gpg_key/u);
      expect(posted(calls)).toHaveLength(0);
      await click(buttonNamed(root, 'Continue to GitHub'));
      expect(posted(calls)[0]?.init?.body).toEqual({ signingFormat: format });
    });

  it('P16: instant updates are an opt-in wider consent: unticked sends no webhooks flag; ticked names admin:repo_hook and sends it', async () => {
    const { root, calls } = await open();
    await click(buttonNamed(root, 'Connect a GitHub account'));
    expect(q(root, '[data-testid="git-consent"]').textContent).not.toContain('admin:repo_hook');
    await click(q(root, '[data-testid="git-consent-webhooks"]'));
    expect(q(root, '[data-testid="git-consent"]').textContent).toContain('admin:repo_hook');
    expect(q(root, '[data-testid="git-consent"]').textContent).toContain('wider consent');
    await click(buttonNamed(root, 'Continue to GitHub'));
    expect(posted(calls)[0]?.init?.body).toEqual({ signingFormat: 'ssh', webhooks: true });
  });

  it('shows the consent words first and asks GitHub for nothing until Continue', async () => {
    const { root, calls } = await open();
    await click(buttonNamed(root, 'Connect a GitHub account'));
    const consent = q(root, '[data-testid="git-consent"]');
    expect(consent.textContent).toContain('What Ferretry asks GitHub for');
    for (const scope of ['read:user', 'user:email', 'write:public_key', 'write:ssh_signing_key', 'repo', 'read:org'])
      expect(consent.textContent, scope).toContain(scope);
    expect(consent.textContent).toContain('every repository you can reach');
    expect(posted(calls)).toHaveLength(0);
    expect(root.querySelector('[data-testid="git-user-code"]')).toBeNull();

    await click(buttonNamed(root, 'Cancel'));
    expect(root.querySelector('[data-testid="git-consent"]')).toBeNull();
    expect(posted(calls)).toHaveLength(0);
  });

  it('shows the code large with Copy code, the github link and a countdown, then connects on done', async () => {
    const copied: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    const { root, accounts } = await open({
      polls: [
        { status: 'pending', interval: 1 },
        { status: 'slow_down', interval: 2 },
        { status: 'done', accountId: hubot.id, login: hubot.login },
      ],
      connects: hubot,
    });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settle();

    expect(q(root, '[data-testid="git-user-code"]').textContent).toBe(FAKE_USER_CODE);
    expect(q(root, '[data-testid="git-countdown"]').textContent).toBe('15:00');
    // Open and Copy link are real buttons in one line; the link goes to the window and clipboard only.
    expect(root.querySelector('[data-sign-in-open]')?.textContent).toContain('Open GitHub');
    expect(root.querySelector('[data-sign-in-copy-link]')?.textContent).toContain('Copy link');
    expect(root.querySelector('[data-sign-in-open]')?.getAttribute('href')).toBe('https://github.com/login/device');

    await click(buttonNamed(root, 'Copy code'));
    await settle();
    expect(copied).toEqual([FAKE_USER_CODE]);
    expect(root.textContent).toContain('Copied');

    await settleUntil(() => root.querySelector('[data-testid="git-done"]') !== null);
    expect(q(root, '[data-testid="git-done"]').textContent).toContain('Connected @hubot-fake');
    expect(accounts.map(each => each.id)).toEqual([hubot.id]);
    expect(q(root, `[data-account="${hubot.id}"]`).textContent).toContain('@hubot-fake');
    // The page only ever held the user code, never GitHub's device code or a token.
    expect(root.innerHTML).not.toMatch(/device_code|gho_|access_token/u);
  });

  it('does not link an address that is not github.com, and says where to go instead', async () => {
    const { root } = await open({ verificationUri: 'https://github.com.evil.example/login/device' });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settle();
    expect(root.querySelector('[data-sign-in-open]')).toBeNull();
    expect(root.querySelector('a')).toBeNull();
    expect(root.textContent).toContain('github.com/login/device');
  });

  it('says so when the code expires and offers to try again', async () => {
    const { root } = await open({ polls: [{ status: 'expired' }] });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settleUntil(() => root.querySelector('[data-testid="git-expired"]') !== null);
    expect(q(root, '[data-testid="git-expired"]').textContent).toContain('ran out of time');
    expect(buttonNamed(root, 'Try again')).toBeTruthy();
  });

  it('says so when GitHub denies it, and connects nothing', async () => {
    const { root, accounts } = await open({ polls: [{ status: 'denied' }] });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settleUntil(() => root.querySelector('[data-testid="git-denied"]') !== null);
    expect(q(root, '[data-testid="git-denied"]').textContent).toContain('said no');
    expect(accounts).toHaveLength(0);
  });

  it('shows a refusal to start in the page’s words', async () => {
    const { root } = await open({
      failures: {
        'POST /v1/git-accounts/:provider/device': Object.assign(new Error('x'), { code: 'provider_unreachable' }),
      },
    });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settle();
    expect(q(root, '[data-testid="git-error"]').textContent).toContain('could not reach GitHub');
  });

  it('stops waiting when the code’s own clock has run out, without asking the daemon again', async () => {
    const script = scriptedGithub();
    let clock = NOW;
    // The code runs out DURING the first wait: the clock moves when the page asks how long to wait, never a moment later.
    const pollDelay = () => {
      clock = Date.parse(EXPIRES) + 1;
      return 5;
    };
    const mounted = await mount(<AccountsSurface client={script.client} pollDelay={pollDelay} now={() => clock} />);
    mounts.push(mounted);
    await settle();
    await click(buttonNamed(mounted.container, 'Connect a GitHub account'));
    await click(buttonNamed(mounted.container, 'Continue to GitHub'));
    await settleUntil(() => mounted.container.querySelector('[data-testid="git-expired"]') !== null);
    expect(mounted.container.querySelector('[data-testid="git-expired"]')).not.toBeNull();
    expect(script.calls.filter(c => c.route.startsWith('GET /v1/git-accounts/:provider/device'))).toHaveLength(0);
  });
});

const polls = (calls: readonly Call[]) =>
  calls.filter(c => c.route === 'GET /v1/git-accounts/:provider/device/:flowId');

/** Opens the code card on a daemon that wants the passkey for every unattended poll, and waits for the button. */
async function waitForStepUp(options: ScriptOptions) {
  const opened = await open({ pollNeedsPress: true, ...options });
  await click(buttonNamed(opened.root, 'Connect a GitHub account'));
  await click(buttonNamed(opened.root, 'Continue to GitHub'));
  await settleUntil(() => opened.root.querySelector('[data-testid="git-step-up"]') !== null);
  return opened;
}

describe('failures along the way', () => {
  it('says a failed poll in the page’s words, not as a lost step-up', async () => {
    const { root } = await open({
      failures: {
        'GET /v1/git-accounts/:provider/device/:flowId': Object.assign(new Error('x'), { code: 'provider_refused' }),
      },
    });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settleUntil(() => root.querySelector('[data-testid="git-error"]') !== null);
    expect(q(root, '[data-testid="git-error"]').textContent).toContain('GitHub refused');
    expect(root.querySelector('[data-testid="git-step-up"]')).toBeNull();
  });

  it('says so when the clipboard is blocked', async () => {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => Promise.reject(new Error('blocked')) },
    });
    const { root } = await open();
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await click(buttonNamed(root, 'Copy code'));
    await settle();
    expect(root.textContent).toContain('Copy was blocked');
  });

  it('says a failed re-read after connecting as a failure, not an empty list', async () => {
    const { root } = await open({
      listReadsBeforeFailing: 1,
      polls: [{ status: 'done', accountId: hubot.id, login: hubot.login }],
      connects: hubot,
    });
    await click(buttonNamed(root, 'Connect a GitHub account'));
    await click(buttonNamed(root, 'Continue to GitHub'));
    await settleUntil(() => root.textContent?.includes('GitHub accounts unavailable') === true);
    expect(root.textContent).toContain('list gone');
  });

  it('says a failed removal', async () => {
    const { root } = await open({
      accounts: [octo],
      failures: { 'DELETE /v1/git-accounts/:id': new Error('could not remove') },
    });
    await click(buttonNamed(root, 'Remove @octo-fake'));
    await click(buttonNamed(root, 'Remove @octo-fake'));
    await settle();
    expect(q(root, '[role="alert"]').textContent).toContain('could not remove');
  });
});

describe('a daemon that wants the passkey for every step (per-action confirmation)', () => {
  it('keeps the code on screen, stops polling, and finishes the SAME flow on a press', async () => {
    const { root, calls, accounts } = await waitForStepUp({
      polls: [{ status: 'done', accountId: hubot.id, login: hubot.login }],
      connects: hubot,
    });
    // The unattended poll was refused: the code, its countdown and the one button are still there.
    expect(q(root, '[data-testid="git-user-code"]').textContent).toBe(FAKE_USER_CODE);
    expect(root.querySelector('[data-testid="git-error"]')).toBeNull();
    expect(buttonNamed(root, 'Confirm with your passkey to finish')).toBeTruthy();
    expect(buttonNamed(root, 'Copy code')).toBeTruthy();

    // Polling has stopped: no second unattended poll, however long the page waits, and no passkey dialog was asked.
    await settle(40);
    expect(polls(calls)).toHaveLength(1);
    expect(polls(calls)[0]?.init?.quiet).toBe(true);

    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    await settleUntil(() => root.querySelector('[data-testid="git-done"]') !== null);
    expect(q(root, '[data-testid="git-done"]').textContent).toContain('Connected @hubot-fake');
    // One flow, ever: the press polled the flow it had, it never started another.
    expect(posted(calls)).toHaveLength(1);
    expect(polls(calls)).toHaveLength(2);
    expect(polls(calls)[1]?.init).toEqual({
      params: { provider: 'github', flowId: 'flow_0123456789abcdef' },
      quiet: false,
    });
    expect(accounts.map(each => each.id)).toEqual([hubot.id]);
  });

  it('keeps polling the same flow after the press while GitHub is still waiting', async () => {
    const { root, calls } = await waitForStepUp({ polls: [{ status: 'pending', interval: 1 }] });
    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    // The press was answered `pending`: the code stays, and unattended polling resumes. It resumes only once the button has gone. The daemon
    // refuses that next unattended poll at once and the button is back, so the time without it is too short to be looked for.
    await settleUntil(() => polls(calls).length >= 3);
    expect(polls(calls).map(call => call.init?.quiet)).toEqual([true, false, true]);
    expect(q(root, '[data-testid="git-user-code"]').textContent).toBe(FAKE_USER_CODE);
    expect(posted(calls)).toHaveLength(1);
  });

  it('leaves the code and the button where they were when the prompt is cancelled', async () => {
    const { root, calls } = await waitForStepUp({
      cancelledPresses: 1,
      polls: [{ status: 'done', accountId: hubot.id, login: hubot.login }],
      connects: hubot,
    });
    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    await settle();
    expect(q(root, '[data-testid="git-user-code"]').textContent).toBe(FAKE_USER_CODE);
    expect(buttonNamed(root, 'Confirm with your passkey to finish')).toBeTruthy();
    expect(root.querySelector('[data-testid="git-error"]')).toBeNull();
    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    await settleUntil(() => root.querySelector('[data-testid="git-done"]') !== null);
    expect(posted(calls)).toHaveLength(1);
  });

  it('says a failed press in the page’s words', async () => {
    const { root } = await waitForStepUp({
      pressedFailure: Object.assign(new Error('x'), { code: 'provider_unreachable' }),
    });
    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    await settleUntil(() => root.querySelector('[data-testid="git-error"]') !== null);
    expect(q(root, '[data-testid="git-error"]').textContent).toContain('could not reach GitHub');
  });

  it('ignores a press that answers after the person cancelled the connection', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { root } = await waitForStepUp({
      pressedGate: gate,
      polls: [{ status: 'done', accountId: hubot.id, login: hubot.login }],
      connects: hubot,
    });
    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    await click(buttonNamed(root, 'Cancel'));
    release();
    await settle(10);
    expect(root.querySelector('[data-testid="git-done"]')).toBeNull();
    expect(root.querySelector('[data-testid="git-code-card"]')).toBeNull();
  });

  it('ignores a press that FAILS after the person cancelled the connection', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { root } = await waitForStepUp({ pressedGate: gate, pressedFailure: stepUpRefusal() });
    await click(buttonNamed(root, 'Confirm with your passkey to finish'));
    await click(buttonNamed(root, 'Cancel'));
    release();
    await settle(10);
    expect(root.querySelector('[data-testid="git-step-up"]')).toBeNull();
    expect(root.querySelector('[data-testid="git-error"]')).toBeNull();
  });

  it('drops the code at its own expiry while the page waits for the press', async () => {
    useManualClock();
    let clock = NOW;
    const script = scriptedGithub({ pollNeedsPress: true });
    const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => clock} />);
    mounts.push(mounted);
    await settle();
    await click(buttonNamed(mounted.container, 'Connect a GitHub account'));
    // The code is good for another 60ms when it arrives.
    clock = Date.parse(EXPIRES) - 60;
    await click(buttonNamed(mounted.container, 'Continue to GitHub'));
    await settleUntil(() => mounted.container.querySelector('[data-testid="git-step-up"]') !== null, 5);
    await settleUntil(() => mounted.container.querySelector('[data-testid="git-expired"]') !== null);
    expect(mounted.container.querySelector('[data-testid="git-user-code"]')).toBeNull();
    expect(mounted.container.querySelector('[data-testid="git-step-up"]')).toBeNull();
    expect(q(mounted.container, '[data-testid="git-expired"]').textContent).toContain('ran out of time');
    expect(buttonNamed(mounted.container, 'Try again')).toBeTruthy();
  });
});

describe('a code that expires between two polls', () => {
  it('goes at its own expiry, not at the next scheduled poll, and offers Try again', async () => {
    let clock = NOW;
    const script = scriptedGithub();
    // The poll interval (an hour) far outlasts the code's last 50ms.
    const mounted = await mount(
      <AccountsSurface client={script.client} pollDelay={() => 3_600_000} now={() => clock} />,
    );
    mounts.push(mounted);
    await settle();
    await click(buttonNamed(mounted.container, 'Connect a GitHub account'));
    clock = Date.parse(EXPIRES) - 50;
    await click(buttonNamed(mounted.container, 'Continue to GitHub'));
    expect(mounted.container.querySelector('[data-testid="git-user-code"]')).not.toBeNull();
    await settleUntil(() => mounted.container.querySelector('[data-testid="git-expired"]') !== null);
    expect(mounted.container.querySelector('[data-testid="git-user-code"]')).toBeNull();
    expect(q(mounted.container, '[data-testid="git-expired"]').textContent).toContain('ran out of time');
    expect(buttonNamed(mounted.container, 'Try again')).toBeTruthy();
    expect(polls(script.calls)).toHaveLength(0);
  });
});

describe('removing an account', () => {
  it('shows an uncertain upload fingerprint for ownership checks without deletion instructions', async () => {
    const fingerprint = 'A'.repeat(40);
    const { root } = await open({ accounts: [octo], gpgUploadsToCheck: [fingerprint] });
    await click(buttonNamed(root, 'Remove @octo-fake'));
    await click(buttonNamed(root, 'Remove @octo-fake'));
    await settle();
    const answer = q(root, '[data-testid="git-removed"]').textContent ?? '';
    expect(answer).toContain(fingerprint);
    expect(answer).toContain('confirm who registered each key before taking any action');
    expect(answer).not.toContain('delete them there');
  });

  it('asks twice, says what it deletes, then removes it and says how to revoke the app', async () => {
    const { root, calls, accounts } = await open({ accounts: [octo, hubot], keysLeftOnProvider: ['Ferretry laptop'] });
    await click(buttonNamed(root, 'Remove @octo-fake'));
    expect(root.textContent).toContain('deletes the keys Ferretry registered');
    expect(calls.some(c => c.route === 'DELETE /v1/git-accounts/:id')).toBe(false);

    await click(buttonNamed(root, 'Keep it'));
    expect(root.textContent).not.toContain('deletes the keys Ferretry registered');

    await click(buttonNamed(root, 'Remove @octo-fake'));
    await interact(async () => {
      buttonNamed(root, 'Remove @octo-fake').click();
    });
    await settle();
    const removed = q(root, '[data-testid="git-removed"]');
    expect(removed.textContent).toContain('Removed @octo-fake');
    expect(removed.textContent).toContain('Ferretry laptop');
    expect(removed.textContent).toContain('github.com/settings/applications');
    // Revoking on GitHub ends the sign-in on EVERY computer: the page says so, or a person ends their other computers by surprise.
    expect(removed.textContent).toContain('on EVERY computer you use with this GitHub account');
    expect(accounts.map(each => each.id)).toEqual([hubot.id]);
    expect(root.querySelector(`[data-account="${octo.id}"]`)).toBeNull();
    expect(calls.find(c => c.route === 'DELETE /v1/git-accounts/:id')?.init?.params).toEqual({ id: octo.id });
  });
});

describe('the keys made for projects, on the account screen', () => {
  it('says a deletion GitHub has not taken yet is waiting, and names what could not be made; a failed read of the keys never hides the accounts', async () => {
    const { root } = await open({
      accounts: [octo],
      projectKeys: {
        keys: [],
        pending: [
          {
            projectId: '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc',
            publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPUBLICPUBLICPUBLICPUBLICPUBLICPUBLICPUBLICPUBLIC',
            fingerprint: `SHA256:${'A'.repeat(43)}`,
            localClosed: true,
            accountId: octo.id,
            kind: 'auth',
            hostKeyId: '9',
            title: 'Ferretry box · Gone',
            projectName: 'Gone',
            since: '2026-12-14T00:00:00.000Z',
          },
        ],
        problems: [
          { projectId: '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc', accountId: octo.id, message: 'GitHub answered 502' },
        ],
      },
    });
    const first = q(root, `[data-account="${octo.id}"]`);
    expect(first.querySelector('[data-project-key-waiting]')?.textContent).toContain(
      'could not be deleted on GitHub yet',
    );
    expect(first.querySelector('[data-project-key-waiting]')?.textContent).toContain('Ferretry box · Gone');
    expect(first.querySelector('[data-project-key-problem]')?.textContent).toContain('GitHub answered 502');

    const failed = await open({
      accounts: [octo],
      failures: { 'GET /v1/git-accounts/project-keys': new Error('keys gone') },
    });
    expect(q(failed.root, `[data-account="${octo.id}"]`).textContent).toContain('@octo-fake');
  });
});
