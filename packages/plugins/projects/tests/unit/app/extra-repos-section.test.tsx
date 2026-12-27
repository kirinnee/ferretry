import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import { ExtraReposSection } from '../../../app/features/extra-repos/extra-repos-section.tsx';
import { type Call, clickEvent, refusal, scripted, typeInto } from './support/client.ts';

const LIST = 'GET /v1/projects/folders';
const ADD = 'POST /v1/projects/:id/repos/extra';
const REMOVE = 'DELETE /v1/projects/:id/repos/extra';
const ID = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-14T09:00:00.000Z';

const project = (paths: readonly string[]): ProjectInfo =>
  ProjectInfoSchema.parse({
    id: ID,
    name: 'App',
    path: '/home/k/app',
    source: 'existing-folder',
    createdAt: AT,
    ...(paths.length === 0
      ? {}
      : { extraRepos: paths.map(path => ({ path, commonDirectory: `${path}/.git`, addedAt: AT })) }),
  });

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const find = (mounted: Mounted, selector: string): Element => must(mounted.container.querySelector(selector), selector);

describe('ExtraReposSection', () => {
  it('lists the repos from elsewhere, and Remove sends the folder and tells the page', async () => {
    const calls: Call[] = [];
    let changed = 0;
    const client = scripted({ [REMOVE]: project([]) }, calls);
    const mounted = await mount(
      <ExtraReposSection client={client} project={project(['/srv/lib'])} onChanged={() => (changed += 1)} />,
    );
    expect(find(mounted, '[data-extra-repo-row]').textContent).toContain('/srv/lib');
    await press(find(mounted, '[data-extra-repo-remove]'));
    await settleUntil(() => changed === 1, 'the page told', interact);
    expect(calls.map(call => [call.route, call.params, call.body])).toEqual([
      [REMOVE, { id: ID }, { path: '/srv/lib' }],
    ]);
    await mounted.unmount();
  });

  it('says there are none, then Add opens the explorer and choosing a folder adds it', async () => {
    const calls: Call[] = [];
    let changed = 0;
    const client = scripted(
      {
        [LIST]: { path: '/srv/lib', crumbs: [{ name: 'lib', path: '/srv/lib' }], entries: [], truncated: false },
        [ADD]: project(['/srv/lib']),
      },
      calls,
    );
    const mounted = await mount(
      <ExtraReposSection client={client} project={project([])} onChanged={() => (changed += 1)} />,
    );
    expect(mounted.container.querySelector('[data-extra-repos-empty]')).not.toBeNull();
    await press(find(mounted, '[data-extra-repos-add]'));
    await settleUntil(
      () => mounted.container.querySelector('[data-explorer-state="ready"]') !== null,
      'the explorer',
      interact,
    );
    const choose = must(
      [...mounted.container.querySelectorAll('button')].find(
        node => (node.textContent ?? '').trim() === 'Add this repo',
      ),
      'the choose button',
    );
    await press(choose);
    await settleUntil(() => changed === 1, 'the page told', interact);
    expect(calls.find(call => call.route === ADD)?.body).toEqual({ path: '/srv/lib' });
    await mounted.unmount();
  });

  it('quotes the daemon’s refusal and keeps the explorer open for another try', async () => {
    const client = scripted({
      [LIST]: { path: '/srv/lib', crumbs: [{ name: 'lib', path: '/srv/lib' }], entries: [], truncated: false },
      [ADD]: refusal(422, 'lib already belongs to the project Other. Remove it there first.', 'repo_clash'),
    });
    const mounted = await mount(<ExtraReposSection client={client} project={project([])} onChanged={() => {}} />);
    await press(find(mounted, '[data-extra-repos-add]'));
    await settleUntil(
      () => mounted.container.querySelector('[data-explorer-state="ready"]') !== null,
      'the explorer',
      interact,
    );
    await press(
      must(
        [...mounted.container.querySelectorAll('button')].find(
          node => (node.textContent ?? '').trim() === 'Add this repo',
        ),
        'the choose button',
      ),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-extra-repos-refusal]') !== null,
      'the refusal',
      interact,
    );
    expect(find(mounted, '[data-extra-repos-refusal]').textContent).toContain('already belongs to the project Other');
    expect(mounted.container.querySelector('[data-extra-repos-picker]')).not.toBeNull();
    await mounted.unmount();
  });

  it('a typed path that is refused adds nothing and says why (never the old folder in silence)', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [LIST]: (call: Call) => {
          if (call.query?.path === '/etc')
            throw refusal(403, 'that folder is not there, or cannot be listed', 'folder_refused');
          return { path: '/srv/lib', crumbs: [{ name: 'lib', path: '/srv/lib' }], entries: [], truncated: false };
        },
        [ADD]: project([]),
      },
      calls,
    );
    const mounted = await mount(<ExtraReposSection client={client} project={project([])} onChanged={() => {}} />);
    await press(find(mounted, '[data-extra-repos-add]'));
    await settleUntil(
      () => mounted.container.querySelector('[data-explorer-state="ready"]') !== null,
      'the explorer',
      interact,
    );
    await press(find(mounted, '[data-explorer-bar-switch]'));
    await interact(() => typeInto(find(mounted, '[data-explorer-bar] input') as HTMLInputElement, '/etc'));
    await press(
      must(
        [...mounted.container.querySelectorAll('button')].find(
          node => (node.textContent ?? '').trim() === 'Add this repo',
        ),
        'the choose button',
      ),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-explorer-path-error]') !== null,
      'the sentence',
      interact,
    );
    expect(find(mounted, '[data-explorer-path-error]').textContent).toContain('Nothing was chosen');
    expect(calls.some(call => call.route === ADD)).toBe(false);
    await mounted.unmount();
  });
});
