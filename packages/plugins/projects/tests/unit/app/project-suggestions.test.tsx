import { describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import type { SuggestionStopReason } from '../../../contract/index.ts';
import type { ProjectRegistrationStatus } from '../../../app/lib/registration-model.ts';
import type { SuggestedRow } from '../../../app/lib/suggestions-model.ts';
import { ProjectSuggestions } from '../../../app/views/project-suggestions.tsx';
import { clickEvent } from './support/client.ts';

const NOW = Date.parse('2026-08-06T12:00:00.000Z');

const repo = (path: string, extra: Partial<SuggestedRow> = {}): SuggestedRow => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  kind: 'repo',
  tier: 'git',
  repoCount: 1,
  repoNames: [path.slice(path.lastIndexOf('/') + 1)],
  ferretsRan: false,
  ...extra,
});
const folder = (path: string, repoNames: string[], repoCount = repoNames.length): SuggestedRow => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  kind: 'folder',
  tier: 'git',
  repoCount,
  repoNames,
  ferretsRan: false,
});

const scratch = repo('/home/k/scratch', { ferretsRan: true, lastActivity: '2026-08-06T10:00:00.000Z' });
const nitroso = folder('/home/k/Workspace/nitroso', ['a', 'b', 'c', 'd']);

const view = (
  rows: readonly SuggestedRow[] | null,
  options: {
    readonly unreadReason?: string | null;
    readonly status?: ProjectRegistrationStatus | null;
    readonly scanning?: boolean;
    readonly stoppedBy?: SuggestionStopReason;
    readonly onConfirm?: (path: string) => void;
    readonly onNotNow?: (path: string) => void;
    readonly onLookAgain?: () => void;
  } = {},
) => (
  <ProjectSuggestions
    rows={rows}
    unreadReason={options.unreadReason ?? null}
    status={options.status ?? null}
    scanning={options.scanning ?? false}
    stoppedBy={options.stoppedBy}
    onConfirm={options.onConfirm ?? (() => undefined)}
    onNotNow={options.onNotNow ?? (() => undefined)}
    onLookAgain={options.onLookAgain ?? (() => undefined)}
    now={NOW}
  />
);

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};
const rowButton = (container: Element, path: string, label: string): Element =>
  must(
    [...container.querySelectorAll(`[data-project-suggestion="${path}"] button`)].find(
      button => button.textContent?.trim() === label,
    ),
    `${label} on ${path}`,
  );

describe('ProjectSuggestions', () => {
  it('draws one row per suggestion with what is in it, and both buttons', async () => {
    const mounted = await mount(view([scratch, nitroso]));

    const rows = [...mounted.container.querySelectorAll('[data-project-suggestion]')];
    expect(rows.map(row => row.getAttribute('data-project-suggestion'))).toEqual([
      '/home/k/scratch',
      '/home/k/Workspace/nitroso',
    ]);
    expect(must(rows[0], 'the first row').textContent).toContain('Git repo · ferrets ran here, last 2h ago');
    expect(must(rows[1], 'the second row').textContent).toContain('4 repos: a, b, c, d');
    expect(must(mounted.container.querySelector('h2'), 'the heading').textContent).toBe('Suggested (2)');
    expect([...mounted.container.querySelectorAll('button')].map(button => button.textContent?.trim())).toEqual([
      'Look again',
      'Make a project',
      'Not now',
      'Make a project',
      'Not now',
    ]);
    await mounted.unmount();
  });

  it('says how many more repositories a folder holds than it names', async () => {
    const mounted = await mount(view([folder('/home/k/big', ['a', 'b', 'c', 'd', 'e'], 9)]));
    expect(mounted.container.textContent).toContain('9 repos: a, b, c, d, e +4');
    await mounted.unmount();
  });

  it('offers no bulk action, because a make-all is a scan with a delay in front of it', async () => {
    const mounted = await mount(view([scratch, nitroso]));
    const labels = [...mounted.container.querySelectorAll('button')].map(button => button.textContent ?? '');
    expect(labels.some(label => /all/iu.test(label))).toBe(false);
    await mounted.unmount();
  });

  it('makes a project from exactly the row that was pressed, and puts off exactly that one', async () => {
    const made: string[] = [];
    const off: string[] = [];
    const mounted = await mount(
      view([scratch, nitroso], { onConfirm: path => made.push(path), onNotNow: path => off.push(path) }),
    );

    await press(rowButton(mounted.container, '/home/k/Workspace/nitroso', 'Make a project'));
    await press(rowButton(mounted.container, '/home/k/scratch', 'Not now'));

    expect(made).toEqual(['/home/k/Workspace/nitroso']);
    expect(off).toEqual(['/home/k/scratch']);
    await mounted.unmount();
  });

  it('shows five rows and a button for the rest', async () => {
    const many = Array.from({ length: 8 }, (_, n) => repo(`/home/k/r${n}`));
    const mounted = await mount(view(many));
    expect(mounted.container.querySelectorAll('[data-project-suggestion]')).toHaveLength(5);
    await press(
      must(
        [...mounted.container.querySelectorAll('button')].find(b => b.textContent === 'Show all 8'),
        'Show all',
      ),
    );
    expect(mounted.container.querySelectorAll('[data-project-suggestion]')).toHaveLength(8);
    await mounted.unmount();
  });

  it('distinguishes nothing read from nothing to suggest', async () => {
    const unread = await mount(view(null));
    expect(
      must(unread.container.querySelector('[data-project-suggestions-state="unread"]'), 'the unread state').textContent,
    ).toContain('has not read the suggested folders yet');
    await unread.unmount();

    const none = await mount(view([]));
    expect(none.container.querySelector('[data-project-suggestions-state="empty"]')?.textContent).toContain(
      'No folders to suggest',
    );
    await none.unmount();
  });

  it('with nothing found it still offers Look again and says why the look stopped early (finding 4)', async () => {
    let asked = 0;
    const mounted = await mount(view([], { stoppedBy: 'names', onLookAgain: () => (asked += 1) }));
    expect(
      must(mounted.container.querySelector('[data-project-suggestions-stopped="names"]'), 'the note').textContent,
    ).toContain('more names than it looks through');
    const again = must(
      mounted.container.querySelector<HTMLButtonElement>('[aria-label="Look for folders again"]'),
      'the button',
    );
    expect(again.disabled).toBe(false);
    await press(again);
    expect(asked).toBe(1);
    await mounted.unmount();
  });

  it('with nothing found and nothing missed it offers Look again with no stop note', async () => {
    const mounted = await mount(view([]));
    expect(mounted.container.querySelector('[aria-label="Look for folders again"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-project-suggestions-stopped]')).toBeNull();
    await mounted.unmount();
  });

  it('names the reason when nothing could be read', async () => {
    const mounted = await mount(view(null, { unreadReason: 'daemon is offline' }));
    expect(
      must(mounted.container.querySelector('[data-project-suggestions-state="unread"]'), 'the state').textContent,
    ).toContain('could not read the suggested folders (daemon is offline)');
    await mounted.unmount();
  });

  it('says it is looking while a scan runs, and disables Look again meanwhile', async () => {
    const mounted = await mount(view([], { scanning: true }));
    expect(mounted.container.textContent).toContain('Looking for folders that hold repos');
    const again = must(
      mounted.container.querySelector<HTMLButtonElement>('[aria-label="Look for folders again"]'),
      'the button',
    );
    expect(again.disabled).toBe(true);
    expect(again.textContent).toContain('Looking…');
    await mounted.unmount();
  });

  it('Look again asks for a scan', async () => {
    let asked = 0;
    const mounted = await mount(view([scratch], { onLookAgain: () => (asked += 1) }));
    await press(must(mounted.container.querySelector('[aria-label="Look for folders again"]'), 'the button'));
    expect(asked).toBe(1);
    await mounted.unmount();
  });

  it('says so when the last look did not see everything', async () => {
    const mounted = await mount(view([scratch], { stoppedBy: 'time' }));
    expect(
      must(mounted.container.querySelector('[data-project-suggestions-stopped="time"]'), 'the note').textContent,
    ).toContain('stopped early');
    await mounted.unmount();
  });

  it('shows the wait on the row being made and disables every row while any write is open', async () => {
    const mounted = await mount(
      view([scratch, nitroso], {
        status: { phase: 'submitting', request: { kind: 'confirmed-discovery', path: '/home/k/Workspace/nitroso' } },
      }),
    );
    expect(rowButton(mounted.container, '/home/k/Workspace/nitroso', 'Making…')).toBeDefined();
    expect(rowButton(mounted.container, '/home/k/scratch', 'Make a project')).toHaveProperty('disabled', true);
    await mounted.unmount();
  });

  it('states a refused confirmation, and stays silent about a refusal from the form', async () => {
    const refused = await mount(
      view([scratch], {
        status: {
          phase: 'refused',
          request: { kind: 'confirmed-discovery', path: '/home/k/scratch' },
          message: 'project path is not an existing directory',
        },
      }),
    );
    expect(must(refused.container.querySelector('[role="alert"]'), 'the refusal').textContent).toContain(
      'project path is not an existing directory',
    );
    await refused.unmount();

    const elsewhere = await mount(
      view([scratch], {
        status: {
          phase: 'refused',
          request: { kind: 'new-folder', path: '/work/a/b', initializeGit: false },
          message: 'ENOENT',
        },
      }),
    );
    expect(elsewhere.container.querySelector('[role="alert"]')).toBeNull();
    await elsewhere.unmount();
  });
});
