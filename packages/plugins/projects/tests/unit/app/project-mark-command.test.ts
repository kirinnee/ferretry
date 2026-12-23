import { describe, expect, it } from 'bun:test';
import type { PluginCommandContext } from '@ferretry/app';
import type { CommandBarAnswer, CommandBarEntry, CommandBarListSource } from '@ferretry/app/ui';
import { projectMarkSource } from '../../../app/lib/project-mark-command.ts';
import { scripted } from './support/client.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const row = (id: string, name: string, handle: string | undefined, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  ...(handle === undefined ? {} : { handle }),
  path: `/work/${name.toLowerCase()}`,
  source: 'existing-folder',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

const harness = () => {
  const navigated: string[] = [];
  let changed = 0;
  const context = {
    client: scripted({
      'GET /v1/projects': [
        row(A, 'Ferretry', 'ferretry'),
        row(B, 'New Name', 'new-name', { aliases: ['old-name'], archivedAt: '2026-12-02T00:00:00.000Z' }),
        row('33333333-3333-4333-8333-333333333333', 'Old Record', undefined),
      ],
    }),
    daemon: 'workstation',
    navigate: (href: string) => void navigated.push(href),
    screenHref: () => undefined,
    changed: () => {
      changed += 1;
    },
  } as unknown as PluginCommandContext;
  const source = projectMarkSource(context) as CommandBarListSource;
  return { source, navigated, changes: () => changed };
};
const entriesOf = (answer: readonly CommandBarEntry[] | CommandBarAnswer): readonly CommandBarEntry[] =>
  Array.isArray(answer) ? answer : (answer as CommandBarAnswer).entries;
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('+ in the command bar', () => {
  it('lists nothing for text that does not start with +', () => {
    const { source } = harness();
    expect(entriesOf(source.list('ferretry', {}))).toEqual([]);
    expect(entriesOf(source.list('', {}))).toEqual([]);
  });

  it('reads the list once, asks the bar to list again, then lists the projects by handle', async () => {
    const { source, changes } = harness();
    expect(entriesOf(source.list('+', {}))).toEqual([]);
    await settle();
    expect(changes()).toBe(1);
    const all = entriesOf(source.list('+', {}));
    expect(all.map(entry => entry.label)).toEqual(['+ferretry', '+new-name']);
    expect(all[0]).toMatchObject({ group: 'Projects', description: 'Ferretry', detail: '/work/ferretry' });
    expect(changes()).toBe(1);
  });

  it('narrows by handle, name, old handle and folder; an archived project is faded, not hidden', async () => {
    const { source } = harness();
    source.list('+', {});
    await settle();
    expect(entriesOf(source.list('+fer', {})).map(entry => entry.label)).toEqual(['+ferretry']);
    expect(entriesOf(source.list('+old-name', {})).map(entry => entry.label)).toEqual(['+new-name']);
    expect(entriesOf(source.list('+new name', {})).map(entry => entry.label)).toEqual(['+new-name']);
    expect(entriesOf(source.list('+/work/new', {})).map(entry => entry.label)).toEqual(['+new-name']);
    expect(entriesOf(source.list('+new', {}))[0]?.muted).toBe(true);
    expect(entriesOf(source.list('+zzz', {}))).toEqual([]);
  });

  it('opens the project page of this machine, built from the id', async () => {
    const { source, navigated } = harness();
    source.list('+', {});
    await settle();
    entriesOf(source.list('+fer', {}))[0]?.run();
    expect(navigated).toEqual([`/d/workstation/projects/${A}`]);
  });
});
