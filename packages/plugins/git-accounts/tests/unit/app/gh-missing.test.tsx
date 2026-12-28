/** "gh is missing on this computer" and its one press: beside a linked account, and in the agenda's one item (fake data, no network). */
import { afterEach, describe, expect, it } from 'bun:test';
import { createGhMissingAsk, GhMissing } from '../../../app/features/gh-missing/gh-missing.tsx';
import type { GhProgram } from '../../../contract/index.ts';
import { mount, settle } from '../../support/app-dom.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

const FLEET = { capability: 'fleet', use: true };
const GRANTS = {
  yes: { capabilities: [{ ...FLEET, configure: true, configureRefusal: 'granted' }] },
  no: { capabilities: [{ ...FLEET, configure: false, configureRefusal: 'device-not-granted' }] },
};

const clientOf = (program: GhProgram | Error, grants: keyof typeof GRANTS = 'yes') => {
  const calls: { route: string; quiet: unknown }[] = [];
  return {
    calls,
    client: {
      call: async (route: string, init?: { quiet?: boolean }) => {
        calls.push({ route, quiet: init?.quiet });
        if (route.endsWith('/grants')) return GRANTS[grants];
        if (program instanceof Error) throw program;
        return program;
      },
    } as never,
  };
};
const open = async (node: Parameters<typeof mount>[0]) => {
  const mounted = await mount(node);
  mounts.push(mounted);
  await settle();
  await settle();
  return mounted.container;
};
const press = (root: Element) => root.querySelector('[data-gh-install]');

describe('gh is missing', () => {
  it('says so and opens Computer tools of this computer; the read asks for no passkey', async () => {
    const { client, calls } = clientOf({ state: 'missing' });
    const root = await open(<GhMissing client={client} />);
    expect(root.textContent).toBe('gh is missing on this computer. Ferrets need it to open pull requests.Install gh');
    expect(press(root)?.getAttribute('href')).toEndWith('/settings/onboarding/tools');
    expect(calls.find(call => call.route === 'GET /v1/git-accounts/gh-program')?.quiet).toBe(true);
  });

  it('names a gh that is there and not used', async () => {
    const { client } = clientOf({ state: 'missing', elsewhere: '/snap/bin' });
    const root = await open(<GhMissing client={client} />);
    expect(root.textContent).toStartWith('gh is there (/snap/bin), but Ferretry uses only one from Homebrew, Nix or');
    expect(root.textContent).not.toContain('missing');
  });

  it('draws nothing while gh is here, when the look could not tell, and when the read failed', async () => {
    for (const answer of [{ state: 'here' }, { state: 'unknown' }, new Error('away')] as const)
      expect((await open(<GhMissing client={clientOf(answer).client} />)).textContent).toBe('');
  });

  it('a device that may not install reads whom to ask, and has no press', async () => {
    const root = await open(<GhMissing client={clientOf({ state: 'missing' }, 'no').client} />);
    expect(press(root)).toBeNull();
    expect(root.textContent).toContain('Ask the person who owns this computer.');
  });
});

describe('the agenda’s item', () => {
  it('says why, the way and the press, for the page leaves an item’s own words to the plugin that draws in it', async () => {
    const why = 'gh is missing on this computer. Without it ferrets cannot open pull requests in your linked projects.';
    const value = { raiseKey: 'git-accounts.no-gh', why };
    const Ask = createGhMissingAsk(clientOf({ state: 'missing' }).client);
    expect((await open(<Ask value={value} />)).textContent).toBe(
      `${why}Settings, Computer tools installs it, or shows the line to run.Install gh`,
    );
    // gh came meanwhile: the reason stands, there is nothing left to press.
    const Done = createGhMissingAsk(clientOf({ state: 'here' }).client);
    expect((await open(<Done value={value} />)).textContent).toBe(why);
  });

  it('draws nothing in another item of this plugin', async () => {
    const Ask = createGhMissingAsk(clientOf({ state: 'missing' }).client);
    expect((await open(<Ask value={{ raiseKey: 'git-accounts.signed-out:github-1:1', why: 'x' }} />)).textContent).toBe(
      '',
    );
    expect((await open(<Ask value={undefined} />)).textContent).toBe('');
  });
});
