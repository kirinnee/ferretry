/**
 * P14: "Use a token instead" — the connect path for an organisation that blocks apps. The token is typed into a password
 * field, sent once to the token route, and never drawn back: not in the page text, not in a field after the answer.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { GITHUB_NEW_TOKEN_URL, GITHUB_TOKEN_SCOPES } from '../../../contract/index.ts';
import { buttonNamed, click, mount, q, settle, typeInto } from '../../support/app-dom.ts';
import { type Call, hubot, NOW, scriptedGithub, type ScriptOptions } from '../../support/scripted-github.ts';

const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const tokenAccount = { ...hubot, connectedBy: 'token' as const, scopes: [...GITHUB_TOKEN_SCOPES] };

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

const tokenCalls = (calls: readonly Call[]) => calls.filter(c => c.route === 'POST /v1/git-accounts/:provider/token');
const refusal = (message: string, code: string) => Object.assign(new Error(message), { status: 400, code });

describe('Use a token instead', () => {
  it('sits under the sign-in button with one line of why, and opens a password field and a pre-filled GitHub link', async () => {
    const { root } = await open();
    expect(buttonNamed(root, 'Connect a GitHub account')).toBeTruthy();
    expect(root.textContent).toContain('for orgs that block apps');
    await click(q(root, '[data-testid="git-use-token"]'));
    const input = q<HTMLInputElement>(root, '[data-testid="git-token-input"]');
    expect(input.type).toBe('password');
    expect(input.autocomplete).toBe('off');
    const link = [...root.querySelectorAll('a')].find(each => each.textContent?.includes('Make a classic token'));
    expect(link?.getAttribute('href')).toBe(GITHUB_NEW_TOKEN_URL);
    const scopes = new URL(GITHUB_NEW_TOKEN_URL).searchParams.get('scopes')?.split(',');
    expect(scopes).toEqual([...GITHUB_TOKEN_SCOPES]);
    expect(root.textContent).toContain('Configure SSO');
  });

  it('sends the token once, files the account, and shows it nowhere', async () => {
    const { root, calls } = await open({ tokenResults: [{ connects: tokenAccount }] });
    await click(q(root, '[data-testid="git-use-token"]'));
    await typeInto(q(root, '[data-testid="git-token-input"]'), TOKEN);
    expect(buttonNamed(root, 'Connect with this token').disabled).toBe(false);
    await click(buttonNamed(root, 'Connect with this token'));
    await settle();
    expect(tokenCalls(calls)).toHaveLength(1);
    expect(tokenCalls(calls)[0]?.init).toEqual({
      params: { provider: 'github' },
      body: { token: TOKEN, replace: false },
    });
    // The row says how it was connected, the form is gone, and the token is in no text and no field.
    expect(root.textContent).toContain('@hubot-fake');
    expect(root.textContent).toContain('by token');
    expect(root.querySelector('[data-testid="git-token-form"]')).toBeNull();
    expect(root.textContent).not.toContain(TOKEN);
    expect(root.innerHTML).not.toContain(TOKEN);
  });

  it('says what is wrong in the daemon’s own sentence and keeps the token out of the page', async () => {
    const words =
      'That token cannot do everything Ferretry needs. It is missing: repo. Make a new one with the link below.';
    const { root } = await open({ tokenResults: [{ fail: refusal(words, 'token_missing_scopes') }] });
    await click(q(root, '[data-testid="git-use-token"]'));
    await typeInto(q(root, '[data-testid="git-token-input"]'), TOKEN);
    await click(buttonNamed(root, 'Connect with this token'));
    await settle();
    expect(q(root, '[data-testid="git-token-error"]').textContent).toBe(words);
    // Not echoed as text; typing again clears the message so the next try starts clean.
    expect(root.textContent).not.toContain(TOKEN);
    await typeInto(q(root, '[data-testid="git-token-input"]'), `${TOKEN}x`);
    expect(root.querySelector('[data-testid="git-token-error"]')).toBeNull();
  });

  it('an account already connected asks to Replace, and Replace sends replace: true with the same token', async () => {
    const { root, calls } = await open({
      accounts: [{ ...hubot, connectedBy: 'device' }],
      tokenResults: [
        {
          fail: Object.assign(new Error('@hubot-fake is already connected by sign-in. Replace it.'), {
            code: 'already_connected',
          }),
        },
        { connects: tokenAccount },
      ],
    });
    await click(q(root, '[data-testid="git-use-token"]'));
    await typeInto(q(root, '[data-testid="git-token-input"]'), TOKEN);
    await click(buttonNamed(root, 'Connect with this token'));
    await settle();
    expect(q(root, '[data-testid="git-token-replace"]').textContent).toContain('already connected');
    await click(buttonNamed(root, 'Replace'));
    await settle();
    expect(tokenCalls(calls).map(call => (call.init as { body: { replace: boolean } }).body.replace)).toEqual([
      false,
      true,
    ]);
    expect(root.textContent).toContain('by token');
    expect(root.textContent).not.toContain(TOKEN);
  });

  it('Cancel closes the form and forgets what was typed', async () => {
    const { root, calls } = await open();
    await click(q(root, '[data-testid="git-use-token"]'));
    await typeInto(q(root, '[data-testid="git-token-input"]'), TOKEN);
    await click(buttonNamed(root, 'Cancel'));
    expect(root.querySelector('[data-testid="git-token-form"]')).toBeNull();
    await click(q(root, '[data-testid="git-use-token"]'));
    expect(q<HTMLInputElement>(root, '[data-testid="git-token-input"]').value).toBe('');
    expect(tokenCalls(calls)).toEqual([]);
  });
});

describe('an account whose token stopped working, and one that is disconnected', () => {
  it('says "Token expired or revoked. Add a new one." and the new token replaces it for that login', async () => {
    const { root, calls } = await open({
      accounts: [{ ...tokenAccount, needsReconnect: true }],
      tokenResults: [{ connects: tokenAccount }],
    });
    expect(q(root, '[data-testid="git-needs-reconnect"]').textContent).toContain(
      'Token expired or revoked. Add a new one.',
    );
    await click(buttonNamed(root, 'Add a new token'));
    await typeInto(q(root, '[data-testid="git-token-input"]'), TOKEN);
    await click(buttonNamed(root, 'Connect with this token'));
    await settle();
    expect(tokenCalls(calls)[0]?.init?.body).toEqual({ token: TOKEN, replace: true, expectedLogin: 'hubot-fake' });
    expect(root.querySelector('[data-testid="git-needs-reconnect"]')).toBeNull();
  });

  it('a sign-in account that GitHub refuses says to connect again, with no token button', async () => {
    const { root } = await open({ accounts: [{ ...hubot, connectedBy: 'device', needsReconnect: true }] });
    expect(q(root, '[data-testid="git-needs-reconnect"]').textContent).toContain('Connect the account again');
    expect(root.textContent).not.toContain('Add a new token');
  });

  it('disconnecting a token account says to delete the token on GitHub too, and never points at the apps page', async () => {
    const { root } = await open({ accounts: [tokenAccount] });
    await click(buttonNamed(root, 'Remove @hubot-fake'));
    expect(root.textContent).toContain('GitHub keeps the token itself');
    expect(root.textContent).not.toContain('github.com/settings/applications');
    await click(
      [...root.querySelectorAll('button')].find(
        b => b.textContent === 'Remove @hubot-fake' && !b.getAttribute('aria-label'),
      ) ?? null,
    );
    await settle();
    const done = q(root, '[data-testid="git-removed-token"]');
    expect(done.textContent).toContain('delete the token there too');
    expect(done.querySelector('a')?.getAttribute('href')).toBe('https://github.com/settings/tokens');
    expect(root.textContent).not.toContain('github.com/settings/applications');
  });
});
