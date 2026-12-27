/**
 * "Choose from GitHub" under a project's repositories, against a stand-in daemon (made-up names): the press clones each ticked
 * repository by its address one after the other; each row goes copying then here, or failed with Try again; no Cancel is offered.
 */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { ChooseFromGithub } from '../../../app/features/repository-pick/choose-from-github.tsx';
import { type Call, clickEvent, PROJECT, scripted } from './support/client.ts';

const READ = 'GET /v1/git-accounts/:id/repositories';
const CLONE = 'POST /v1/projects/:id/repos';
const ACCOUNTS = 'GET /v1/git-accounts';

const repo = (id: number, name: string) => ({
  id,
  owner: 'anna',
  name,
  private: false,
  fork: false,
  archived: false,
  pushedAt: '2026-12-26T10:00:00.000Z',
  defaultBranch: 'main',
  address: `https://github.com/anna/${name}`,
  affiliation: 'owner',
});

describe('Choose from GitHub', () => {
  it('clones the ticked repositories one after the other and shows each row, with no Cancel', async () => {
    const calls: Call[] = [];
    let first = true;
    const client = scripted(
      {
        [ACCOUNTS]: [{ id: 'github-1', login: 'anna', keys: {} }],
        [READ]: {
          account: 'github-1',
          login: 'anna',
          repositories: [repo(1, 'harbour'), repo(2, 'tide')],
          complete: true,
          limit: 1000,
          search: false,
          readAt: '2026-12-27T10:00:00.000Z',
          organisations: [],
        },
        [CLONE]: () => {
          if (first) {
            first = false;
            return { repos: [], truncated: false };
          }
          throw new Error('the daemon refused it');
        },
      },
      calls,
    );
    const mounted = await mount(<ChooseFromGithub client={client} project={PROJECT} onCloned={() => undefined} />);
    const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
    await press(must(mounted.container.querySelector('[data-project-choose-github]'), 'the button'));
    await settleUntil(() => mounted.container.querySelector('[data-choice="2"]') !== null, 'the rows', interact);
    await interact(async () =>
      must(mounted.container.querySelector<HTMLInputElement>('[data-choice="1"] input'), 'one').click(),
    );
    await interact(async () =>
      must(mounted.container.querySelector<HTMLInputElement>('[data-choice="2"] input'), 'two').click(),
    );
    await press(must(mounted.container.querySelector('[data-repo-add]'), 'the press'));
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="2"][data-repo-copy-state="failed"]') !== null,
      'the second row failed',
      interact,
    );
    expect(mounted.container.querySelector('[data-repo-copy="1"]')?.getAttribute('data-repo-copy-state')).toBe('here');
    expect(mounted.container.querySelector('[data-repo-cancel]')).toBeNull();
    expect(mounted.container.querySelector('[data-repo-try-again="2"]')).not.toBeNull();
    const clones = calls.filter(call => call.route === CLONE);
    expect(clones.map(call => (call.body as { url: string }).url)).toEqual([
      'https://github.com/anna/harbour',
      'https://github.com/anna/tide',
    ]);
    await mounted.unmount();
  });
});
