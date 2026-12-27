/**
 * "Choose from GitHub" under a project's repositories, against a stand-in daemon (made-up names): the press clones each ticked
 * repository by its address one after the other; each row goes copying then here, or failed with Try again; no Cancel is offered.
 */
import { describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { ChooseFromGithub } from '../../../app/features/repository-pick/choose-from-github.tsx';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { type Call, clickEvent, PROJECT, scripted } from './support/client.ts';

const READ = 'GET /v1/git-accounts/:id/repositories';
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

const PLACEMENT = 'POST /v1/git-accounts/:id/repositories/placement';
const COPY = 'POST /v1/git-accounts/:id/repositories/copy';
const STATE = 'GET /v1/git-accounts/:id/repositories/copy-state/:project';

const placement = (folderName = 'harbour') => ({
  base: '/home/anna/work/harbour',
  mode: 'own-folder',
  facts: { taken: [], inProject: [], onComputer: [] },
  rows: [{ id: 1, path: `/home/anna/work/harbour/${folderName}`, folderName }],
  key: { present: false, linked: false },
});
const job = (state: string, words = 'The repository is here.') => ({
  id: '6f1f6b0e-0a37-4a53-9d8a-0d8f1cd3a111',
  repositoryId: 1,
  state,
  words,
  path: '/home/anna/work/harbour/harbour',
});

const open = async (routes: Record<string, unknown>, extra?: Record<string, unknown>, memory?: unknown) => {
  // The ticks are kept in the tab's session memory: one test's tick must not reach the next.
  ensureDom();
  window.sessionStorage.clear();
  if (memory !== undefined) window.sessionStorage.setItem(`fy.repopick.project-${PROJECT.id}`, JSON.stringify(memory));
  const calls: Call[] = [];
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
      [PLACEMENT]: placement(),
      ...routes,
    },
    calls,
  );
  const mounted = await mount(
    <ChooseFromGithub
      client={client}
      daemon="workstation"
      project={PROJECT}
      onCloned={() => undefined}
      wait={bounded()}
      {...(extra ?? {})}
    />,
  );
  const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
  await press(must(mounted.container.querySelector('[data-project-choose-github]'), 'the button'));
  await settleUntil(() => mounted.container.querySelector('[data-choice="1"]') !== null, 'the rows', interact);
  await interact(async () =>
    must(mounted.container.querySelector<HTMLInputElement>('[data-choice="1"] input'), 'one').click(),
  );
  await settleUntil(
    () => !(mounted.container.querySelector<HTMLButtonElement>('[data-repo-add]')?.disabled ?? true),
    'the button',
    interact,
  );
  await press(must(mounted.container.querySelector('[data-repo-add]'), 'the press'));
  return { mounted, calls, press };
};

/**
 * A pause that ends at once for its first rounds and then never: a follow that only ever gets the same answer must not go round for ever in
 * microtasks alone (the event loop would never take a turn, and every round adds a call and a state update).
 */
const bounded = (rounds = 40): ((ms: number) => Promise<void>) => {
  let used = 0;
  return () => (++used <= rounds ? Promise.resolve() : new Promise<void>(() => undefined));
};

describe('Choose from GitHub', () => {
  it('asks, presses with the exact placement, follows the jobs until here', async () => {
    let asked = 0;
    const { mounted, calls } = await open({
      [COPY]: { project: PROJECT.id, jobs: [job('next', 'Next.')], words: 'x' },
      [STATE]: () => {
        asked += 1;
        return { project: PROJECT.id, jobs: [job(asked < 2 ? 'copying' : 'here')], words: 'x' };
      },
    });
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'the row is here',
      interact,
    );
    expect(mounted.container.querySelector('[data-repo-cancel="1"]')).toBeNull();
    const copy = calls.find(call => call.route === COPY);
    const body = copy?.body as { ids: number[]; placement: { base: string } };
    expect(body.ids).toEqual([1]);
    expect(body.placement.base).toBe('/home/anna/work/harbour');
    await mounted.unmount();
  });

  it('a 409 shows where it will lie now, copies nothing, and Try again sends that new promise', async () => {
    let pressed = 0;
    const { mounted, calls, press } = await open({
      [COPY]: (call: Call) => {
        pressed += 1;
        if (pressed === 1)
          throw Object.assign(new Error('The place changed.'), {
            status: 409,
            body: { code: 'placement_changed', placement: placement('anna-harbour') },
          });
        return {
          project: PROJECT.id,
          jobs: [job('here')],
          words: 'x',
          seen: (call.body as { placement: unknown }).placement,
        };
      },
    });
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="failed"]') !== null,
      'the new promise',
      interact,
    );
    expect(mounted.container.textContent).toContain('anna-harbour');
    await press(must(mounted.container.querySelector('[data-repo-try-again="1"]'), 'try again'));
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'here after the second press',
      interact,
    );
    const second = calls.filter(call => call.route === COPY)[1];
    const sent = second?.body as { placement: { rows: { folderName: string }[] } };
    expect(sent.placement.rows.map(row => row.folderName)).toEqual(['anna-harbour']);
    await mounted.unmount();
  });

  it("keeps the rows of the others after the first is here, and finds the daemon's jobs again after a reload", async () => {
    const working: boolean[] = [];
    const calls: Call[] = [];
    const client = scripted({ [ACCOUNTS]: [], [STATE]: { jobs: [], words: 'x' } }, calls);
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [
          { ...job('here'), id: 'a', repositoryId: 1, path: '/w/harbour' },
          { ...job('next', 'Next.'), id: 'b', repositoryId: 2, path: undefined },
          {
            ...job('not-copied', 'The key was refused.'),
            id: 'c',
            repositoryId: 3,
            path: undefined,
            account: 'github-1',
            login: 'anna',
          },
        ],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
        onWorking={on => working.push(on)}
      />,
    );
    await settleUntil(() => mounted.container.querySelector('[data-repo-copy="3"]') !== null, 'the rows', interact);
    expect(mounted.container.querySelector('[data-repo-copy="1"]')?.getAttribute('data-repo-copy-state')).toBe('here');
    expect(mounted.container.querySelector('[data-repo-copy="2"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-repo-try-again="3"]')).not.toBeNull();
    expect(working.at(-1)).toBe(true);
    await mounted.unmount();
  });

  it('a failed ask of the jobs keeps the rows, says so once, and the copy goes on', async () => {
    let asked = 0;
    const calls: Call[] = [];
    const client = scripted(
      {
        [ACCOUNTS]: [],
        [STATE]: () => {
          asked += 1;
          if (asked === 1) throw new Error('offline');
          return { jobs: [{ ...job('here'), id: 'a', repositoryId: 1 }], words: 'x' };
        },
      },
      calls,
    );
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [{ ...job('copying', 'Copying.'), id: 'a', repositoryId: 1, account: 'github-1', login: 'anna' }],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'here after the ask failed once',
      interact,
    );
    expect(asked).toBeGreaterThanOrEqual(2);
    await mounted.unmount();
  });

  it('shows the daemon words as they are for an incomplete copy, the newest job of one repository, and no "still linked" unless it says so', async () => {
    const client = scripted({ [ACCOUNTS]: [], [STATE]: { jobs: [], words: 'x' } });
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [
          {
            ...job('incomplete', 'The repository is in the folder, but not all files are.'),
            owner: 'anna',
            name: 'harbour',
            id: 'b',
            repositoryId: 1,
            account: 'github-1',
            login: 'anna',
          },
          { ...job('not-copied', 'old failure'), id: 'a', repositoryId: 1, account: 'github-1', login: 'anna' },
        ],
        words: 'Half copied in /w/x. Try again starts new.',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(() => mounted.container.querySelector('[data-repo-copy="1"]') !== null, 'the row', interact);
    expect(mounted.container.querySelectorAll('[data-repo-copy="1"]')).toHaveLength(1);
    expect(mounted.container.querySelector('[data-repo-copy="1"]')?.textContent).toContain('anna/harbour');
    expect(mounted.container.textContent).toContain('The repository is in the folder, but not all files are.');
    expect(mounted.container.textContent).not.toContain('Not copied: The repository');
    expect(mounted.container.querySelector('[data-repo-try-again="1"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-repo-copy-words]')?.textContent).toContain('Half copied in /w/x.');
    expect(mounted.container.querySelector('[data-repo-still-linked]')).toBeNull();
    await mounted.unmount();
  });

  it('a single Try again asks anew, and presses at once only when the path is the one the row showed', async () => {
    for (const [folderName, pressed] of [
      ['harbour', true],
      ['anna-harbour', false],
    ] as const) {
      const calls: Call[] = [];
      const client = scripted(
        {
          [ACCOUNTS]: [],
          [PLACEMENT]: placement(folderName),
          [COPY]: { jobs: [{ ...job('here'), id: 'z', repositoryId: 1 }], words: 'x' },
          [STATE]: { jobs: [], words: 'x' },
        },
        calls,
      );
      const resume = {
        accountId: 'github-1',
        answer: {
          jobs: [
            { ...job('not-copied', 'The net dropped.'), id: 'a', repositoryId: 1, account: 'github-1', login: 'anna' },
          ],
          words: 'x',
        },
      };
      const mounted = await mount(
        <ChooseFromGithub
          client={client}
          daemon="workstation"
          project={PROJECT}
          onCloned={() => undefined}
          wait={bounded()}
          resume={resume as never}
        />,
      );
      await settleUntil(
        () => mounted.container.querySelector('[data-repo-try-again="1"]') !== null,
        'try again',
        interact,
      );
      await interact(async () =>
        must(mounted.container.querySelector('[data-repo-try-again="1"]'), 'button').dispatchEvent(clickEvent()),
      );
      await settleUntil(
        () =>
          calls.some(call => call.route === PLACEMENT) &&
          (pressed ? calls.some(call => call.route === COPY) : (mounted.container.textContent ?? '').includes('now.')),
        'the answer to Try again',
        interact,
      );
      expect(calls.some(call => call.route === COPY)).toBe(pressed);
      if (!pressed)
        expect(mounted.container.textContent).toContain('It will lie in /home/anna/work/harbour/anna-harbour now.');
      await mounted.unmount();
    }
  });

  it('Cancel names the job and its own account, then shows the daemon words; a limit gets its time in the person own zone', async () => {
    const calls: Call[] = [];
    const CANCEL = 'DELETE /v1/git-accounts/:id/repositories/copy/:job';
    const cancelledJob = {
      ...job('cancelled', 'A part of the copy is left in /w/x/harbour. Nothing else was changed.'),
      account: 'github-2',
      login: 'bea',
    };
    let cancelled = false;
    const client = scripted(
      {
        [ACCOUNTS]: [],
        [CANCEL]: () => {
          cancelled = true;
          return cancelledJob;
        },
        // The computer keeps the order: once the copy is cancelled it answers the cancelled job (the first of its repository).
        [STATE]: () => ({
          jobs: [
            cancelled ? cancelledJob : { ...job('copying', 'Copying.'), account: 'github-2', login: 'bea' },
            {
              ...job('not-copied', "GitHub's limit for @bea is used up, so the copies still waiting were not started."),
              id: '7a1f6b0e-0a37-4a53-9d8a-0d8f1cd3a222',
              repositoryId: 2,
              account: 'github-2',
              login: 'bea',
              until: '2026-12-27T20:30:00.000Z',
            },
          ],
          words: 'Nothing is running.',
        }),
      },
      calls,
    );
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [
          { ...job('copying', 'Copying.'), account: 'github-2', login: 'bea' },
          {
            ...job('not-copied', "GitHub's limit for @bea is used up, so the copies still waiting were not started."),
            id: '7a1f6b0e-0a37-4a53-9d8a-0d8f1cd3a222',
            repositoryId: 2,
            account: 'github-2',
            login: 'bea',
            until: '2026-12-27T20:30:00.000Z',
          },
        ],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(() => mounted.container.querySelector('[data-repo-cancel="1"]') !== null, 'Cancel', interact);
    expect(mounted.container.textContent).toMatch(/It opens again at \d{1,2}:30/u);
    await interact(async () =>
      must(mounted.container.querySelector('[data-repo-cancel="1"]'), 'Cancel').dispatchEvent(clickEvent()),
    );
    await settleUntil(
      () => (mounted.container.textContent ?? '').includes('A part of the copy is left in /w/x/harbour'),
      'the words',
      interact,
    );
    const call = calls.find(one => one.route === CANCEL);
    expect(call).toBeDefined();
    expect(JSON.stringify(call)).toContain('github-2');
    expect(JSON.stringify(call)).toContain('6f1f6b0e-0a37-4a53-9d8a-0d8f1cd3a111');
    await mounted.unmount();
  });

  it('presses EVERY account group before it follows: the second press goes out while the first job still copies', async () => {
    window.sessionStorage.clear();
    window.sessionStorage.setItem(
      `fy.repopick.project-${PROJECT.id}`,
      JSON.stringify([
        [1, 'github-1'],
        [2, 'github-2'],
      ]),
    );
    const calls: Call[] = [];
    const placementOf = (id: number, owner: string) => ({
      base: '/home/anna/work/harbour',
      mode: 'own-folder',
      facts: { taken: [], inProject: [], onComputer: [] },
      rows: [{ id, path: `/home/anna/work/harbour/r${id}`, folderName: `r${id}` }],
      key: { present: false, linked: false },
      owner,
    });
    let presses = 0;
    const client = scripted(
      {
        [ACCOUNTS]: [
          { id: 'github-1', login: 'anna', keys: {} },
          { id: 'github-2', login: 'bea', keys: {} },
        ],
        [READ]: (call: Call) => ({
          account: call.params?.id,
          login: call.params?.id === 'github-1' ? 'anna' : 'bea',
          repositories: [call.params?.id === 'github-1' ? repo(1, 'r1') : { ...repo(2, 'r2'), owner: 'bea' }],
          complete: true,
          limit: 1000,
          search: false,
          readAt: '2026-12-27T10:00:00.000Z',
          organisations: [],
        }),
        [PLACEMENT]: (call: Call) => (call.params?.id === 'github-1' ? placementOf(1, 'anna') : placementOf(2, 'bea')),
        [COPY]: (call: Call) => {
          presses += 1;
          const ids = (call.body as { ids: number[] }).ids;
          return {
            project: PROJECT.id,
            jobs: ids.map(id => ({
              ...job('copying', 'Copying.'),
              id: `6f1f6b0e-0a37-4a53-9d8a-0d8f1cd3a1${id}${id}`,
              repositoryId: id,
              account: call.params?.id,
              login: call.params?.id === 'github-1' ? 'anna' : 'bea',
            })),
            words: 'x',
          };
        },
        [STATE]: () => ({ project: PROJECT.id, jobs: [], words: 'Nothing is running.' }),
      },
      calls,
    );
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
      />,
    );
    const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
    await press(must(mounted.container.querySelector('[data-project-choose-github]'), 'the button'));
    await settleUntil(
      () => !(mounted.container.querySelector<HTMLButtonElement>('[data-repo-add]')?.disabled ?? true),
      'the button',
      interact,
    );
    await press(must(mounted.container.querySelector('[data-repo-add]'), 'the press'));
    await settleUntil(() => presses === 2, 'both presses', interact);
    // The project has no account: the first group's account (@anna) is the one used later, said before the press and sent in the second group's placement.
    const copyCalls = calls.filter(call => call.route === COPY);
    const laterOf = (call: Call | undefined): string =>
      call === undefined
        ? 'no call'
        : ((call.body as { placement: { laterUses?: string } }).placement.laterUses ?? 'none');
    expect(laterOf(copyCalls[1])).toBe('anna');
    expect(laterOf(copyCalls[0])).toBe('none');
    const firstState = calls.findIndex(call => call.route === STATE);
    const secondPress = calls.map(call => call.route).lastIndexOf(COPY);
    expect(firstState === -1 || secondPress < firstState).toBe(true);
    await mounted.unmount();
  });

  it('a Cancel the daemon refused is not a failed copy: the row stays, the page says so and asks again', async () => {
    const CANCEL = 'DELETE /v1/git-accounts/:id/repositories/copy/:job';
    const calls: Call[] = [];
    const client = scripted(
      {
        [ACCOUNTS]: [],
        [CANCEL]: new Error('The daemon could not be reached.'),
        [STATE]: {
          project: PROJECT.id,
          jobs: [{ ...job('copying', 'Copying.'), account: 'github-1', login: 'anna' }],
          words: 'x',
        },
      },
      calls,
    );
    const resume = {
      accountId: 'github-1',
      answer: { jobs: [{ ...job('copying', 'Copying.'), account: 'github-1', login: 'anna' }], words: 'x' },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={() => new Promise<void>(() => undefined)}
        resume={resume as never}
      />,
    );
    await settleUntil(() => mounted.container.querySelector('[data-repo-cancel="1"]') !== null, 'Cancel', interact);
    await interact(async () =>
      must(mounted.container.querySelector('[data-repo-cancel="1"]'), 'Cancel').dispatchEvent(clickEvent()),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-cancel-failed]') !== null,
      'the note',
      interact,
    );
    expect(mounted.container.textContent).toContain('The copying goes on.');
    expect(mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="copying"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-repo-try-again="1"]')).toBeNull();
    expect(calls.some(call => call.route === STATE)).toBe(true);
    await mounted.unmount();
  });

  it("after Try again the answer holds [new: copying, old: not copied] (the computer's order): the new job counts, with Cancel, and it is followed", async () => {
    let asked = 0;
    const client = scripted({
      [ACCOUNTS]: [],
      [STATE]: () => {
        asked += 1;
        return { jobs: [{ ...job('here'), id: 'n', account: 'github-1', login: 'anna' }], words: 'x' };
      },
    });
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [
          { ...job('copying', 'Copying.'), id: 'n', account: 'github-1', login: 'anna' },
          { ...job('not-copied', 'old failure'), id: 'o', account: 'github-1', login: 'anna' },
        ],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'the new job is followed to its end',
      interact,
    );
    expect(asked).toBeGreaterThanOrEqual(1);
    expect(mounted.container.textContent).not.toContain('old failure');
    await mounted.unmount();
  });

  it('a pressed id leaves the ticks; an id the facts name as in the project never counts', async () => {
    const { mounted } = await open(
      {
        [PLACEMENT]: {
          ...placement(),
          facts: { taken: [], inProject: [2], onComputer: [] },
          rows: [{ id: 1, path: '/home/anna/work/harbour/harbour', folderName: 'harbour' }],
        },
        [COPY]: { project: PROJECT.id, jobs: [{ ...job('here'), account: 'github-1', login: 'anna' }], words: 'x' },
        [STATE]: { project: PROJECT.id, jobs: [{ ...job('here'), account: 'github-1', login: 'anna' }], words: 'x' },
      },
      undefined,
      [[2, 'github-1']],
    );
    // The id 2 is in the project: it was dropped from the ticks, so only id 1 went out.
    await settleUntil(() => mounted.container.querySelector('[data-repo-copy="1"]') !== null, 'the row', interact);
    const kept = JSON.parse(window.sessionStorage.getItem(`fy.repopick.project-${PROJECT.id}`) ?? '[]') as number[][];
    expect(kept.map(entry => entry[0])).toEqual([]);
    await mounted.unmount();
  });

  it('an empty project with a running copy, loaded again: the rows stand there (percent, Cancel), not the open list', async () => {
    const client = scripted({
      [ACCOUNTS]: [{ id: 'github-1', login: 'anna', keys: {} }],
      [STATE]: { project: PROJECT.id, jobs: [], words: 'x' },
    });
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [{ ...job('copying', 'Copying.'), progress: 32, account: 'github-1', login: 'anna' }],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        initiallyOpen
        wait={() => new Promise<void>(() => undefined)}
        resume={resume as never}
      />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-cancel="1"]') !== null,
      'the row with Cancel',
      interact,
    );
    expect(mounted.container.textContent).toContain('32%');
    expect(mounted.container.querySelector('[data-project-choose-github]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-choose-open]')).toBeNull();
    await mounted.unmount();
  });

  it("the computer's words after a restart stand there when no row does", async () => {
    const client = scripted({ [ACCOUNTS]: [], [STATE]: { project: PROJECT.id, jobs: [], words: 'x' } });
    const resume = {
      accountId: 'github-1',
      answer: { jobs: [], words: 'Half copied in /w/x/.fy-copy-1. Try again starts new.' },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        initiallyOpen
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(() => mounted.container.querySelector('[data-repo-copy-words]') !== null, 'the words', interact);
    expect(mounted.container.querySelector('[data-repo-copy-words]')?.textContent).toContain(
      'Half copied in /w/x/.fy-copy-1.',
    );
    expect(mounted.container.querySelector('[data-project-choose-open]')).toBeNull();
    await mounted.unmount();
  });

  it('a row that was copying and is no longer among the computer jobs ends: cut short, with its words and Try again', async () => {
    const client = scripted({
      [ACCOUNTS]: [],
      'GET /v1/projects': [PROJECT],
      [STATE]: { project: PROJECT.id, jobs: [], words: 'Half copied in /w/x/.fy-copy-1. Try again starts new.' },
    });
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [{ ...job('copying', 'Copying.'), progress: 40, account: 'github-1', login: 'anna' }],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-try-again="1"]') !== null,
      'Try again',
      interact,
    );
    expect(mounted.container.textContent).toContain('This copy is not running any more (Ferretry was restarted).');
    expect(mounted.container.textContent).toContain('Half copied in /w/x/.fy-copy-1.');
    expect(mounted.container.querySelector('[data-repo-copy-state="copying"]')).toBeNull();
    await mounted.unmount();
  });

  it('a job the computer forgot is a good copy when the project holds the repository: Here, not broken', async () => {
    const withRepo = ProjectInfoSchema.parse({ ...PROJECT, repos: [{ path: 'harbour' }] });
    const client = scripted({
      [ACCOUNTS]: [],
      'GET /v1/projects': [withRepo],
      [STATE]: { project: PROJECT.id, jobs: [], words: 'Nothing is running.' },
    });
    const resume = {
      accountId: 'github-1',
      answer: {
        jobs: [{ ...job('copying', 'Copying.'), progress: 90, account: 'github-1', login: 'anna' }],
        words: 'x',
      },
    };
    const mounted = await mount(
      <ChooseFromGithub
        client={client}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'the row is here',
      interact,
    );
    expect(mounted.container.textContent).not.toContain('not running any more');
    await mounted.unmount();
  });

  it('a straight copy (the project folder itself, path ".") is found by the repository remote; a failed ask is not a no', async () => {
    const jobs = [
      {
        ...job('copying', 'Copying.'),
        progress: 90,
        account: 'github-1',
        login: 'anna',
        owner: 'anna',
        name: 'harbour',
      },
    ];
    const resume = { accountId: 'github-1', answer: { jobs, words: 'x' } };
    const straight = ProjectInfoSchema.parse({
      ...PROJECT,
      repos: [{ path: '.', remote: 'https://github.com/anna/harbour', provider: 'github' }],
    });
    const found = await mount(
      <ChooseFromGithub
        client={scripted({
          [ACCOUNTS]: [],
          'GET /v1/projects': [straight],
          [STATE]: { jobs: [], words: 'Nothing is running.' },
        })}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(
      () => found.container.querySelector('[data-repo-copy="1"][data-repo-copy-state="here"]') !== null,
      'the straight copy is here',
      interact,
    );
    await found.unmount();

    // The ask for the project fails: the row is not called broken (it waits and asks again).
    let asked = 0;
    const lost = await mount(
      <ChooseFromGithub
        client={scripted({
          [ACCOUNTS]: [],
          'GET /v1/projects': () => {
            asked += 1;
            throw new Error('offline');
          },
          [STATE]: { jobs: [], words: 'Nothing is running.' },
        })}
        daemon="workstation"
        project={PROJECT}
        onCloned={() => undefined}
        wait={bounded()}
        resume={resume as never}
      />,
    );
    await settleUntil(() => asked >= 2, 'asked again', interact);
    expect(lost.container.textContent).not.toContain('not running any more');
    await lost.unmount();
  });

  it('a project whose folder is itself a repository shows one line in the place of the list and the button', async () => {
    const itselfProject = ProjectInfoSchema.parse({ ...PROJECT, repos: [{ path: '.' }] });
    const own = ProjectInfoSchema.parse({ ...PROJECT, repos: [{ path: 'harbour' }] });
    const one = await mount(
      <ChooseFromGithub
        client={scripted({ [ACCOUNTS]: [] })}
        daemon="workstation"
        project={itselfProject}
        onCloned={() => undefined}
        initiallyOpen
      />,
    );
    expect(one.container.querySelector('[data-project-is-repository]')?.textContent).toContain(
      "This project is itself a repository, so no other goes into it. Make a project for the other one, or add its folder in this project's settings, under Repos from elsewhere.",
    );
    expect(one.container.querySelector('[data-project-choose-github]')).toBeNull();
    expect(one.container.querySelector('[data-project-choose-open]')).toBeNull();
    await one.unmount();
    const two = await mount(
      <ChooseFromGithub
        client={scripted({ [ACCOUNTS]: [] })}
        daemon="workstation"
        project={own}
        onCloned={() => undefined}
      />,
    );
    expect(two.container.querySelector('[data-project-choose-github]')).not.toBeNull();
    expect(two.container.querySelector('[data-project-is-repository]')).toBeNull();
    await two.unmount();
  });
});
