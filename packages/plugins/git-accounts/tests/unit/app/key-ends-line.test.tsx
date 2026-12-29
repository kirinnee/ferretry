/**
 * The quiet line on an account's row about its key's end: said only where the daemon knows it (`keyEnds`), in the words of the contract,
 * never beside a refusal, and nothing for an account that says nothing (a token typed by hand, an older key).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { KEY_NO_END_WORDS, KEY_RENEWS_WORDS, type GitAccount } from '../../../contract/index.ts';
import { mount, settle } from '../../support/app-dom.ts';
import { hubot, NOW, scriptedGithub } from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

async function rowOf(account: GitAccount): Promise<string> {
  const script = scriptedGithub({ accounts: [account] });
  const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => NOW} />);
  mounts.push(mounted);
  await settle();
  return mounted.container.textContent ?? '';
}

describe('what a row says about its key’s end', () => {
  it('says that Ferretry renews the key, when the daemon says renews', async () => {
    const text = await rowOf({ ...hubot, keyEnds: 'renews' });
    expect(text).toContain(KEY_RENEWS_WORDS);
    expect(text).not.toContain(KEY_NO_END_WORDS);
  });

  it('says that the key has no end date, when the daemon says never', async () => {
    const text = await rowOf({ ...hubot, keyEnds: 'never' });
    expect(text).toContain(KEY_NO_END_WORDS);
    expect(text).not.toContain(KEY_RENEWS_WORDS);
  });

  it('says nothing about it when it is not known: a token typed by hand, an older key', async () => {
    const text = await rowOf({ ...hubot, connectedBy: 'token' });
    expect(text).not.toContain(KEY_RENEWS_WORDS);
    expect(text).not.toContain(KEY_NO_END_WORDS);
  });

  it('says nothing about it beside a refusal', async () => {
    const text = await rowOf({ ...hubot, keyEnds: 'renews', needsReconnect: true });
    expect(text).not.toContain(KEY_RENEWS_WORDS);
  });
});
