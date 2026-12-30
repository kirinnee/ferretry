/**
 * The quiet line on an account's row about the renewal of its key: said only where the daemon says that Ferretry renews it
 * (`renewsItself`), in the words of the contract, never beside a refusal, and nothing for an account that says nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { KEY_RENEWS_WORDS, type GitAccountListed } from '../../../contract/index.ts';
import { mount, settle } from '../../support/app-dom.ts';
import { hubot, NOW, scriptedGithub } from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

async function rowOf(account: GitAccountListed): Promise<string> {
  const script = scriptedGithub({ accounts: [account] });
  const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => NOW} />);
  mounts.push(mounted);
  await settle();
  return mounted.container.textContent ?? '';
}

describe('what a row says about the renewal of its key', () => {
  it('says that Ferretry renews the key, when the daemon says so', async () => {
    expect(await rowOf({ ...hubot, renewsItself: true })).toContain(KEY_RENEWS_WORDS);
  });

  it('says nothing when it does not say so: a token typed by hand, a key with no renewal key', async () => {
    expect(await rowOf({ ...hubot, connectedBy: 'token' })).not.toContain(KEY_RENEWS_WORDS);
    expect(await rowOf(hubot)).not.toContain(KEY_RENEWS_WORDS);
  });

  it('says nothing beside a refusal', async () => {
    expect(await rowOf({ ...hubot, renewsItself: true, needsReconnect: true })).not.toContain(KEY_RENEWS_WORDS);
  });
});
