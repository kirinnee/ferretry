import '@ferretry/app/testing';
import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { ensureDom, interact, mount, must, runAsync, settleUntil } from '@ferretry/app/testing';
import { LimitsSurface, limitsBadge } from '../../../../../app/features/settings/limits-settings.tsx';
import { LIMITS_COMMAND, limitsCommands } from '../../../../../app/features/settings/limits-command.ts';

ensureDom();

interface LimitsEntry {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  readonly run: () => void;
}

/** S-0137 "Ferret limits": a read-only panel from the daemon's own `GET /v1/cgroups/config` view. */
const view = (over: Record<string, unknown> = {}) => ({
  switchedOn: true,
  enforcement: 'cgroups',
  explicit: false,
  platform: 'linux',
  budget: { ceilingBytes: 64e9, physicalBytes: 64e9, swapBytes: 0, cpus: 8, source: 'the RAM', reserveBytes: 4e9 },
  fleet: {},
  perFerret: {},
  disk: { ionice: true, effect: 'full' },
  throttled: [{ sessionId: 's-1', callsign: 'hadi' }],
  killed: [],
  overBudget: [],
  file: 'limits.yaml',
  lines: ['ferrets together may use 56 GB of memory; the daemon keeps 4 GB', 'hadi is slowed for memory now'],
  warnings: ['disk priority has no effect on this disk'],
  ...over,
});

const apiOf = (answer: unknown | Error, calls: string[] = []) => ({
  limits: async () => {
    calls.push('GET /v1/cgroups/config');
    if (answer instanceof Error) throw answer;
    return answer as never;
  },
});

const settled = async (root: HTMLElement, selector: string): Promise<void> => {
  await settleUntil(() => root.querySelector(selector) !== null, selector, runAsync);
};

describe('S-0137 the badge', () => {
  it('S-0137 says switched off, enforced, priority only or not enforced', () => {
    expect(limitsBadge(view({ switchedOn: false }) as never)).toEqual({ text: 'switched off', good: false });
    expect(limitsBadge(view() as never)).toEqual({ text: 'enforced', good: true });
    expect(limitsBadge(view({ enforcement: 'priority' }) as never)).toEqual({ text: 'priority only', good: true });
    expect(limitsBadge(view({ enforcement: 'none' }) as never)).toEqual({ text: 'not enforced', good: false });
  });
});

describe('S-0137 Settings › Ferret limits', () => {
  it('S-0137 does not say ferrets are kept below a limit while the machine cannot keep one', async () => {
    const noMemoryLimit = {
      because: 'no user manager (Failed to connect to bus)',
      say: 'Sign in as this user, then run:',
      command: 'fy daemon install',
      also: 'Not in a container.',
      order: 'The system is asked.',
    };
    const lines = ['1', '2', '3', 'Not in a container.', 'The system is asked.', 'killed for memory: hadi'];
    const shown = await mount(<LimitsSurface api={apiOf(view({ enforcement: 'none', noMemoryLimit, lines }))} />);
    await settled(shown.container, '[data-testid="limits-card"]');
    expect(shown.container.textContent).toContain('Limits are on, but this computer cannot keep them.');
    expect(shown.container.textContent).not.toContain('Ferrets are kept below');
    const block = shown.container.querySelector('[data-no-memory-limit]');
    expect(block?.textContent).toContain('Ferrets have no memory limit on this computer.');
    expect(block?.textContent).toContain('No user manager (Failed to connect to bus)');
    // The command stands alone, to copy; what the block says is not said again in the list below it.
    expect(block?.querySelector('code')?.textContent).toBe('fy daemon install');
    expect(block?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy the command');
    expect([...shown.container.querySelectorAll('ul ul li')].map(li => li.textContent)).toEqual([
      'killed for memory: hadi',
    ]);
    await shown.unmount();
  });

  it('S-0137 does not say ferrets are kept below a limit while a person has switched limits off', async () => {
    const shown = await mount(<LimitsSurface api={apiOf(view({ switchedOn: false, enforcement: 'none' }))} />);
    await settled(shown.container, '[data-testid="limits-card"]');
    expect(shown.container.textContent).toContain('Limits are switched off: ferrets may take all of this computer.');
    expect(shown.container.textContent).toContain('Ferretry may not answer until some is free again.');
    expect(shown.container.textContent).not.toContain('Ferrets are kept below');
    await shown.unmount();
  });

  it('S-0137 says the limit is a guard, not a lock, where it is in force', async () => {
    const shown = await mount(<LimitsSurface api={apiOf(view({}))} />);
    await settled(shown.container, '[data-testid="limits-card"]');
    expect(shown.container.textContent).toContain('A guard against accidents, not a lock.');
    await shown.unmount();
  });

  it('S-0137 says only what there is: no command, no list, when the machine has neither', async () => {
    const noMemoryLimit = { because: 'this Mac has neither', say: 'Start fewer ferrets at once.' };
    const shown = await mount(
      <LimitsSurface api={apiOf(view({ enforcement: 'none', noMemoryLimit, lines: ['1', '2', '3'] }))} />,
    );
    await settled(shown.container, '[data-testid="limits-card"]');
    expect(shown.container.querySelector('[data-no-memory-limit]')?.textContent).toContain('Start fewer ferrets');
    expect(shown.container.querySelector('[data-no-memory-limit] code')).toBeNull();
    expect(shown.container.textContent).not.toContain('What is in force');
    await shown.unmount();
  });

  it('a raised limit that waits is one line with one Decide, and what is in force is read again after the answer', async () => {
    const calls: string[] = [];
    const shown = await mount(<LimitsSurface api={apiOf(view(), calls)} daemon="limits-machine" />);
    await settled(shown.container, '[data-testid="limits-card"]');
    await interact(() => publishHeldFiles('limits-machine', new Map([['limits.yaml', 'A3']])));
    expect(shown.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    expect(shown.container.textContent).not.toMatch(/confirm/iu);
    await interact(() => shown.container.querySelector<HTMLElement>('[data-held-decide-button]')?.click());
    expect(requestOpens.take('limits-machine')).toBe('A3');
    await interact(() => publishHeldFiles('limits-machine', new Map()));
    expect(calls).toHaveLength(2);
    await interact(() => publishHeldFiles('limits-machine', undefined));
    await shown.unmount();
  });

  it('S-0137 draws the daemon’s own lines, its warnings and where to change it, with no editor', async () => {
    const calls: string[] = [];
    const shown = await mount(<LimitsSurface api={apiOf(view(), calls)} />);
    await settled(shown.container, '[data-testid="limits-card"]');
    const root = shown.container;
    expect(calls).toEqual(['GET /v1/cgroups/config']);
    // The tab's title is the Settings shell's one heading; the card is named for assistive tech and draws none.
    expect(root.querySelector('[data-testid="limits-card"]')?.getAttribute('aria-label')).toBe('Ferret limits');
    expect(root.querySelector('[data-limits-badge]')?.textContent).toBe('enforced');
    expect(
      [...root.querySelectorAll('[data-setting-group="What is in force"] ul ul li')].map(li => li.textContent),
    ).toEqual(['ferrets together may use 56 GB of memory; the daemon keeps 4 GB', 'hadi is slowed for memory now']);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('disk priority has no effect on this disk');
    expect(root.textContent).toContain('edit limits.yaml in Settings › Files');
    // Read-only on purpose: limits change only through limits.yaml.
    expect(root.querySelectorAll('input, select, textarea, button')).toHaveLength(0);
    await shown.unmount();
  });

  it('S-0137 says it will not assume when the daemon did not answer', async () => {
    const shown = await mount(<LimitsSurface api={apiOf(new Error('daemon down'))} />);
    await settled(shown.container, '[aria-label="Ferret limits unavailable"]');
    expect(shown.container.textContent).toContain('will not assume they are on or off');
    expect(shown.container.textContent).toContain('daemon down');
    await shown.unmount();
  });
});

describe('S-0137 the palette entry', () => {
  it('S-0137 finds Ferret limits by the words a person types when the machine is slow, and opens its tab', () => {
    const visited: string[] = [];
    const source = limitsCommands({
      client: {} as never,
      daemon: 'alpha',
      navigate: href => visited.push(href),
      screenHref: (() => '') as never,
      changed: () => undefined,
    }) as (query: string) => readonly LimitsEntry[];
    const entries = source('');
    const entry = must(
      entries.find(candidate => candidate.id === `${LIMITS_COMMAND}-alpha`),
      'the Ferret limits entry',
    );
    expect(entry.label).toBe('Ferret limits');
    expect(entry.description).toContain('How much of the machine the ferrets may take');
    for (const word of ['cpu', 'ram', 'memory', 'oom', 'limits.yaml', 'slow']) expect(entry.keywords).toContain(word);
    entry.run();
    expect(visited).toEqual(['/d/alpha/settings/terminals/limits']);
    void interact;
  });
});
