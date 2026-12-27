/** The sign-up link lives once, in the connect card: only while nothing is connected and nothing is running. */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { buttonNamed, click, mount, q, settle } from '../../support/app-dom.ts';
import { hubot, NOW, scriptedGithub, type ScriptOptions } from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

async function open(options: ScriptOptions = {}) {
  const script = scriptedGithub(options);
  const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => NOW} />);
  mounts.push(mounted);
  await settle();
  return mounted.container;
}

describe('"Create one on GitHub"', () => {
  it('is in the card while no account is connected, and opens GitHub itself', async () => {
    const root = await open();
    const link = q(root, '[data-testid="git-signup"] a');
    expect(link.getAttribute('href')).toBe('https://github.com/signup');
  });

  it('is gone once an account is connected', async () => {
    const root = await open({ accounts: [hubot] });
    expect(root.querySelector('[data-testid="git-signup"]')).toBeNull();
  });

  it('is gone while the consent words are on screen (a flow is running)', async () => {
    const root = await open();
    await click(buttonNamed(root, 'Connect a GitHub account'));
    expect(root.querySelector('[data-testid="git-signup"]')).toBeNull();
  });
});
