/** Settings › GitHub: the rows a ferret would meet, one press at a time, over a scripted daemon (fake data, no network). */
import { afterEach, describe, expect, it } from 'bun:test';
import { GhPage } from '../../../app/features/github/gh-page.tsx';
import { GH_ROWS, type GhActsView, type GhRow } from '../../../contract/index.ts';
import { buttonNamed, click, mount, settle } from '../../support/app-dom.ts';
import { stepUpRefusal } from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

const startRows = () =>
  Object.fromEntries((Object.keys(GH_ROWS) as GhRow[]).map(row => [row, GH_ROWS[row].start])) as GhActsView['rows'];

interface Call {
  readonly route: string;
  readonly init?: { readonly body?: unknown };
}

function world(first: Partial<GhActsView> = {}, then: (body: Record<string, string>) => unknown = () => undefined) {
  let view: GhActsView = { etag: 'e1', rows: startRows(), damaged: false, problem: false, waiting: [], ...first };
  const calls: Call[] = [];
  const client = {
    call: async (route: string, init?: Call['init']) => {
      calls.push({ route, ...(init === undefined ? {} : { init }) });
      if (route === 'GET /v1/git-accounts/gh-acts') return view;
      if (route === 'PATCH /v1/git-accounts/gh-acts') {
        const answer = then(init?.body as Record<string, string>);
        if (answer instanceof Error) throw answer;
        if (answer !== undefined) view = answer as GhActsView;
        return { ...view, outcome: 'applied' };
      }
      return { confirmed: true };
    },
  };
  return { client: client as never, calls };
}

async function open(setup: ReturnType<typeof world>) {
  const mounted = await mount(<GhPage client={setup.client} />);
  mounts.push(mounted);
  await settle();
  return mounted.container;
}

const rowOf = (root: Element, row: GhRow) => root.querySelector(`[data-gh-row="${row}"]`) as HTMLElement;
const chosen = (root: Element, row: GhRow) =>
  rowOf(root, row).querySelector('[role="radio"][aria-checked="true"]')?.textContent ??
  rowOf(root, row).querySelector('[data-gh-word]')?.textContent;
const wordsOf = (root: Element, row: GhRow) =>
  [...rowOf(root, row).querySelectorAll('[role="radio"]')].map(each => each.textContent);

describe('the page', () => {
  it('draws four groups in order, every row at its start word, and only the words a row has', async () => {
    const root = await open(world());
    expect([...root.querySelectorAll('[data-gh-group]')].map(each => each.getAttribute('data-gh-group'))).toEqual([
      'visible',
      'undone',
      'everyday',
      'looking',
    ]);
    expect(chosen(root, 'release')).toBe('Ask me');
    expect(wordsOf(root, 'release')).toEqual(['Off', 'Ask me', 'On']);
    expect(wordsOf(root, 'delete')).toEqual(['Off', 'Ask me']);
    expect(wordsOf(root, 'read')).toEqual(['Off', 'On']);
    expect(chosen(root, 'gist')).toBe('Off');
    expect(chosen(root, 'label')).toBe('On');
    // Merge has no choice: its word, and its own gate said in a line.
    expect(wordsOf(root, 'merge')).toEqual([]);
    expect(rowOf(root, 'merge').textContent).toContain('Ask me');
    expect(rowOf(root, 'merge').textContent).toContain('Its own gate decides');
  });

  it('says what Ask me means now, and that it is for Ferretry’s own gh', async () => {
    const root = await open(world());
    // Two short lines; the rest opens.
    const how = root.querySelector('[data-testid="gh-acts-how"]') as HTMLDetailsElement;
    expect(how.open).toBe(false);
    expect(how.previousElementSibling?.textContent).toBe(
      'What ferrets may do with Ferretry’s own gh.“Ask me” sends you a question first.',
    );
    expect(how.textContent).toContain('Allow once lets that one command through');
    expect(root.textContent).toContain('Everyday commands can also be allowed for an hour or for today');
    expect(root.textContent).toContain('What has no question yet is refused, and the ferret is told to ask you');
    expect(root.textContent).not.toContain('no question reaches you yet');
    expect(root.textContent).toContain('is not stopped by them');
    expect(root.textContent).toContain('Making a row looser asks for your passkey');
  });

  it('says that On works only through gh api for a secret, and offers no choice where nothing a ferret does is allowed yet', async () => {
    const root = await open(world());
    expect(
      [...root.querySelectorAll('[data-gh-not-yet]')].map(each => each.getAttribute('data-gh-not-yet')).sort(),
    ).toEqual(['gist', 'project', 'repository', 'secret']);
    expect(rowOf(root, 'secret').textContent).toContain('On works only for a gh api request');
    expect(wordsOf(root, 'secret')).toEqual(['Off', 'Ask me', 'On']);
    for (const row of ['repository', 'gist', 'project'] as const) {
      expect(rowOf(root, row).textContent).toContain('Not open yet: a ferret cannot do this on GitHub.');
      // No On (nor any other word) is offered: the standing word is drawn as it is.
      expect(wordsOf(root, row)).toEqual([]);
    }
    // Release, workflow and variable are plain commands now: nothing is said against their On.
    for (const row of ['release', 'workflow', 'variable'] as const) {
      expect(rowOf(root, row).querySelector('[data-gh-not-yet]')).toBeNull();
      expect(wordsOf(root, row)).toEqual(['Off', 'Ask me', 'On']);
    }
  });

  it('shows the amber risk only while a row is On', async () => {
    const off = await open(world());
    expect(off.querySelector('[data-gh-risk]')).toBeNull();
    const on = await open(world({ rows: { ...startRows(), release: 'on', gist: 'on' } }));
    expect([...on.querySelectorAll('[data-gh-risk]')].map(each => each.getAttribute('data-gh-risk')).sort()).toEqual([
      'release',
    ]);
    // A gist On does nothing yet, so no amber line says somebody can see it.
  });

  it('shows a word the page does not offer, as it stands', async () => {
    const root = await open(world({ rows: { ...startRows(), read: 'ask' } }));
    expect(chosen(root, 'read')).toBe('Ask me');
  });
});

describe('a press', () => {
  it('sends ONE row with the word it stood at and the etag it read, then draws what the ANSWER says', async () => {
    const setup = world({}, body => ({
      etag: 'e2',
      rows: { ...startRows(), [body.row as string]: body.setting },
      damaged: false,
      problem: false,
      waiting: [],
    }));
    const root = await open(setup);
    await click([...rowOf(root, 'label').querySelectorAll('button')].find(b => b.textContent === 'Off') ?? null);
    await settle();
    expect(setup.calls.find(call => call.route === 'PATCH /v1/git-accounts/gh-acts')?.init?.body).toEqual({
      row: 'label',
      setting: 'off',
      etag: 'e1',
      from: 'on',
    });
    expect(chosen(root, 'label')).toBe('Off');
  });

  it('changes nothing and says so when the passkey is not given', async () => {
    const setup = world({}, () => stepUpRefusal());
    const root = await open(setup);
    await click([...rowOf(root, 'release').querySelectorAll('button')].find(b => b.textContent === 'On') ?? null);
    await settle();
    expect(chosen(root, 'release')).toBe('Ask me');
    expect(root.querySelector('[data-testid="gh-acts-note"]')?.textContent).toContain('Nothing was changed');
  });

  it('reads again and says so when the row moved since the page was read (a 409)', async () => {
    let conflict = true;
    const setup = world({}, () => {
      if (!conflict) return undefined;
      conflict = false;
      return Object.assign(new Error('moved'), { status: 409, code: 'config_conflict' });
    });
    const root = await open(setup);
    await click([...rowOf(root, 'label').querySelectorAll('button')].find(b => b.textContent === 'Off') ?? null);
    await settle();
    expect(root.querySelector('[data-testid="gh-acts-note"]')?.textContent).toContain('changed while you were looking');
    expect(setup.calls.filter(call => call.route === 'GET /v1/git-accounts/gh-acts').length).toBeGreaterThan(1);
  });
});

describe('a file that waits or is broken', () => {
  it('shows ALL that waits above Confirm, confirms the etag it came with, and says Discard drops it all', async () => {
    const setup = world({
      etag: 'e9',
      waiting: ['"Release" goes from Ask me to On', 'a different GitHub OAuth app would be asked'],
    });
    const root = await open(setup);
    const waiting = root.querySelector('[data-testid="gh-acts-waiting"]') as HTMLElement;
    expect(waiting.textContent).toContain('ALL of the waiting file');
    expect(waiting.textContent).toContain('a different GitHub OAuth app');
    expect(waiting.textContent).toContain('Discard drops everything that waits');
    await click(buttonNamed(root, 'Confirm'));
    await settle();
    expect(setup.calls.find(call => call.route === 'POST /v1/config/confirm')?.init?.body).toEqual({
      path: 'git-accounts.yaml',
      etag: 'e9',
    });
  });

  it('offers no looser word while the file does not check, and names the file', async () => {
    const root = await open(world({ problem: true, rows: { ...startRows(), release: 'ask', work: 'off' } }));
    expect(root.querySelector('[data-testid="gh-acts-problem"]')?.textContent).toContain('config/git-accounts.yaml');
    expect(wordsOf(root, 'release')).toEqual(['Off', 'Ask me']);
    expect(wordsOf(root, 'work')).toEqual([]);
    expect(chosen(root, 'work')).toBe('Off');
  });

  it('closes every row that writes, draws it as a plain word, and names the file, when nothing of it is in effect', async () => {
    const rows = { ...startRows(), work: 'off', label: 'off', release: 'off' } as GhActsView['rows'];
    const root = await open(world({ damaged: true, rows }));
    expect(root.querySelector('[data-testid="gh-acts-damaged"]')?.textContent).toContain('config/git-accounts.yaml');
    expect(wordsOf(root, 'work')).toEqual([]);
    expect(rowOf(root, 'work').textContent).toContain('Closed');
    // The looks stand as they start and may still be turned Off, never looser.
    expect(wordsOf(root, 'read')).toEqual(['Off', 'On']);
  });
});

describe('confirm and discard that did not take', () => {
  it('says the reason when the daemon answers confirmed: false with one, else that the waiting change is another one now', async () => {
    for (const [answer, words] of [
      [{ confirmed: false, reason: 'You cannot allow this here.' }, 'You cannot allow this here.'],
      [{ confirmed: false }, 'The waiting change is another one now. Look again.'],
    ] as const) {
      const setup = world({ waiting: ['"Labels" goes from Off to On for ferrets on GitHub'] });
      const call = (setup.client as unknown as { call: (route: string, init?: unknown) => Promise<unknown> }).call;
      const root = await open({
        client: {
          call: async (route: string, init?: unknown) =>
            route === 'POST /v1/config/confirm' ? answer : call(route, init),
        } as never,
        calls: setup.calls,
      });
      await click(buttonNamed(root, 'Confirm'));
      await settle();
      expect(root.querySelector('[data-testid="gh-acts-note"]')?.textContent).toBe(words);
    }
  });
});
