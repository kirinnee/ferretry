/**
 * The connect card Projects mounts in its Create-a-project flow (`projects.connect-account`): Git accounts provides the
 * SAME card as its settings tab, and tells the flow which account GitHub approved.
 */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import appHalf from '../../../app/index.ts';
import { buttonNamed, click, mount, q, settle, settleUntil } from '../../support/app-dom.ts';
import { hubot, NOW, scriptedGithub } from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  setSystemTime();
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

const HOOK = 'projects.connect-account';

describe('the connect card given to Projects', () => {
  it('is provided under the name Projects offers, as a component', () => {
    const { client } = scriptedGithub();
    const given = appHalf.shell?.hooks?.[HOOK]?.({ client: client as never, daemon: 'workstation' }) as {
      panel: unknown;
    };
    expect(typeof given.panel).toBe('function');
  });

  it('draws the consent words, then the code, and reports the approved account by id', async () => {
    const { client } = scriptedGithub({
      polls: [{ status: 'done', accountId: hubot.id, login: hubot.login }],
      connects: hubot,
    });
    const given = appHalf.shell?.hooks?.[HOOK]?.({ client: client as never, daemon: 'workstation' }) as {
      panel: (props: { connected: number; onConnected: (id: string) => void }) => unknown;
    };
    const Panel = given.panel as (props: { connected: number; onConnected: (id: string) => void }) => never;
    // The scripted code runs out at a fixed instant; the card reads the real clock, so the clock is pinned before it.
    setSystemTime(new Date(NOW));
    const told: string[] = [];
    const mounted = await mount(<Panel connected={0} onConnected={id => told.push(id)} />);
    mounts.push(mounted);
    await settle();
    await click(buttonNamed(mounted.container, 'Connect a GitHub account'));
    await click(buttonNamed(mounted.container, 'Continue to GitHub'));
    await settleUntil(() => told.length > 0, 400);
    expect(told).toEqual([hubot.id]);
    expect(q(mounted.container, '[data-testid="git-done"]').textContent).toContain('Connected @hubot-fake');
  });
});

describe('the connect card for one login (B5-19 S7)', () => {
  type Props = { connected: number; expectedLogin?: string; onConnected: (id: string) => void };
  const panelOf = (client: unknown): ((props: Props) => never) => {
    const provide = appHalf.shell?.hooks?.[HOOK];
    if (provide === undefined) throw new Error('no connect hook');
    return (provide({ client: client as never, daemon: 'workstation' }) as { panel: (props: Props) => never }).panel;
  };

  it('names the login it needs, and sends it with the start', async () => {
    const { client, calls } = scriptedGithub({ connects: hubot });
    const Panel = panelOf(client);
    setSystemTime(new Date(NOW));
    const mounted = await mount(<Panel connected={0} expectedLogin="adelphi-liong" onConnected={() => undefined} />);
    mounts.push(mounted);
    await settle();
    expect(q(mounted.container, '[data-testid="git-needs-login"]').textContent).toBe(
      'Sign in to GitHub as @adelphi-liong.',
    );
    await click(buttonNamed(mounted.container, 'Connect a GitHub account'));
    await click(buttonNamed(mounted.container, 'Continue to GitHub'));
    await settleUntil(() => calls.some(call => call.route === 'POST /v1/git-accounts/:provider/device'), 400);
    const start = calls.find(call => call.route === 'POST /v1/git-accounts/:provider/device');
    expect(start?.init?.body).toEqual({ signingFormat: 'ssh', expectedLogin: 'adelphi-liong' });
    // The code card says it too, while the person signs in.
    expect(q(mounted.container, '[data-testid="git-needs-login"]').textContent).toContain('@adelphi-liong');
  });

  it('a wrong login is said in plain words, connects nothing, and offers another try', async () => {
    const { client } = scriptedGithub({
      polls: [{ status: 'wrong_login', expectedLogin: 'adelphi-liong', signedInAs: 'kirinnee' }],
      connects: hubot,
    });
    const Panel = panelOf(client);
    setSystemTime(new Date(NOW));
    const told: string[] = [];
    const mounted = await mount(
      <Panel connected={0} expectedLogin="adelphi-liong" onConnected={id => told.push(id)} />,
    );
    mounts.push(mounted);
    await settle();
    await click(buttonNamed(mounted.container, 'Connect a GitHub account'));
    await click(buttonNamed(mounted.container, 'Continue to GitHub'));
    await settleUntil(() => mounted.container.querySelector('[data-testid="git-wrong-login"]') !== null, 400);
    expect(q(mounted.container, '[data-testid="git-wrong-login"]').textContent).toBe(
      'You signed in as kirinnee; this step needs adelphi-liong. Sign out of GitHub in the browser, then try again.',
    );
    expect(told).toEqual([]);
    expect(mounted.container.querySelector('[data-testid="git-done"]')).toBeNull();
    expect(buttonNamed(mounted.container, 'Try again')).toBeDefined();
  });

  it('with no expected login the card is the card it was', async () => {
    const { client } = scriptedGithub();
    const Panel = panelOf(client);
    const mounted = await mount(<Panel connected={0} onConnected={() => undefined} />);
    mounts.push(mounted);
    await settle();
    expect(mounted.container.querySelector('[data-testid="git-needs-login"]')).toBeNull();
  });
});
