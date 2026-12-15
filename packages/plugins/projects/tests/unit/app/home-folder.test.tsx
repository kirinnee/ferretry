/**
 * P17 — the home folder as a project: the warning with its two choices, the same warning on a project page that already is
 * the home folder, and the Files view's "Show hidden" switch and its footer.
 */
import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { HOME_FOLDER_WARNING, type RegisterProjectRequest } from '../../../contract/index.ts';
import { NameStep } from '../../../app/features/create-project/name-step.tsx';
import { createProgress, CREATE_STEPS } from '../../../app/features/create-project/create-project-model.ts';
import { FileFinder } from '../../../app/features/file-finder/file-finder.tsx';
import { isHomeFolderRefusal } from '../../../app/lib/projects-api.ts';
import { emptyProjectRegistrationDraft, type ProjectRegistrationStatus } from '../../../app/lib/registration-model.ts';
import { AddProjectForm } from '../../../app/views/add-project-form.tsx';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { type Call, clickEvent, PROJECT, refusal, scripted, SWITCH_OFF } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';

const press = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(clickEvent()));
};
const button = (root: ParentNode, text: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(each => (each.textContent ?? '').includes(text)),
    `the "${text}" button`,
  );

const REQUEST: RegisterProjectRequest = { kind: 'existing-folder', path: '/home/sam' };
const REFUSED_HOME: ProjectRegistrationStatus = {
  phase: 'refused',
  request: REQUEST,
  message: HOME_FOLDER_WARNING,
  home: true,
};

describe('the daemon’s home-folder refusal is told apart by its code', () => {
  it('reads home_folder, and nothing else', () => {
    expect(isHomeFolderRefusal(refusal(422, HOME_FOLDER_WARNING, 'home_folder'))).toBe(true);
    expect(isHomeFolderRefusal(refusal(422, 'x', 'project_registration_failed'))).toBe(false);
    expect(isHomeFolderRefusal(new Error('no code'))).toBe(false);
    expect(isHomeFolderRefusal(undefined)).toBe(false);
  });
});

describe('AddProjectForm: a refused home folder', () => {
  const form = (onSubmit: (request: RegisterProjectRequest) => void, status: ProjectRegistrationStatus | null) => (
    <AddProjectForm
      draft={{ ...emptyProjectRegistrationDraft, path: '/home/sam' }}
      onDraftChange={() => {}}
      onSubmit={onSubmit}
      onCancel={() => {}}
      status={status}
    />
  );

  it('says the owner’s sentence with "Pick a folder inside" first and as the primary choice', async () => {
    const mounted = await mount(form(() => {}, REFUSED_HOME));
    const warning = must(mounted.container.querySelector('[data-home-folder-warning]'), 'the warning');
    expect(warning.textContent).toContain(HOME_FOLDER_WARNING);
    const buttons = [...warning.querySelectorAll('button')];
    expect(buttons.map(each => each.textContent)).toEqual(['Pick a folder inside', 'Use my home folder anyway']);
    expect(buttons[0]?.getAttribute('data-variant')).toBe('primary');
    expect(buttons[1]?.getAttribute('data-variant')).toBeNull();
    await mounted.unmount();
  });

  it('"Use my home folder anyway" sends the same request again with the person’s confirmation, and only that button does', async () => {
    const sent: RegisterProjectRequest[] = [];
    const mounted = await mount(form(request => sent.push(request), REFUSED_HOME));
    await press(button(mounted.container, 'Pick a folder inside'));
    expect(sent).toEqual([]);
    await press(button(mounted.container, 'Use my home folder anyway'));
    expect(sent).toEqual([{ ...REQUEST, confirmHome: true }]);
    await mounted.unmount();
  });

  it('an ordinary refusal keeps its own sentence and offers no home choice', async () => {
    const mounted = await mount(
      form(() => {}, { phase: 'refused', request: REQUEST, message: 'That folder does not exist.' }),
    );
    expect(mounted.container.querySelector('[data-home-folder-warning]')).toBeNull();
    expect(mounted.container.textContent).toContain('That folder does not exist.');
    await mounted.unmount();
  });
});

describe('NameStep (Create a project): a refused home folder', () => {
  const step = (created: (confirm?: boolean) => void, back: () => void, status: ProjectRegistrationStatus | null) => (
    <NameStep
      draft={{ source: 'folder', folder: '/home/sam', url: '', name: '' }}
      progress={createProgress('name', CREATE_STEPS)}
      onDraftChange={() => {}}
      status={status}
      onBack={back}
      onCreate={created}
    />
  );

  it('shows the warning; "Pick a folder inside" goes back to Where, "Use my home folder anyway" creates with the confirmation', async () => {
    const calls: string[] = [];
    const mounted = await mount(
      step(
        confirm => calls.push(`create ${String(confirm)}`),
        () => calls.push('back'),
        REFUSED_HOME,
      ),
    );
    expect(must(mounted.container.querySelector('[data-home-folder-warning]'), 'the warning').textContent).toContain(
      HOME_FOLDER_WARNING,
    );
    await press(must(mounted.container.querySelector('[data-home-pick-inside]'), 'pick inside'));
    await press(must(mounted.container.querySelector('[data-home-use-anyway]'), 'use anyway'));
    expect(calls).toEqual(['back', 'create true']);
    await mounted.unmount();
  });

  it('no warning before anything is refused', async () => {
    const mounted = await mount(
      step(
        () => {},
        () => {},
        null,
      ),
    );
    expect(mounted.container.querySelector('[data-home-folder-warning]')).toBeNull();
    await mounted.unmount();
  });
});

describe('a project page for a project that already is the home folder', () => {
  const HOME_PROJECT = { ...PROJECT, name: 'sam', path: '/home/sam' };
  const page = (project: typeof PROJECT) => (
    <RouterProvider>
      <ProjectDetailPage
        client={scripted({
          'GET /v1/projects': [project],
          'GET /v1/ferrets': [],
          'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
          [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
        })}
        daemon="workstation"
        projectId={project.id}
      />
    </RouterProvider>
  );
  const shown = async (mounted: Mounted): Promise<void> =>
    await settleUntil(
      () => mounted.container.querySelector(`[data-project-detail="${PROJECT.id}"]`) !== null,
      'the project page',
      interact,
    );

  it('shows the same warning (computed from the folder, with no choices: the project already exists)', async () => {
    const mounted = await mount(page(HOME_PROJECT));
    await shown(mounted);
    const warning = must(mounted.container.querySelector('[data-home-folder-warning]'), 'the warning');
    expect(warning.textContent).toContain(HOME_FOLDER_WARNING);
    expect(warning.querySelectorAll('button')).toHaveLength(0);
    await mounted.unmount();
  });

  it('an ordinary project page has none', async () => {
    const mounted = await mount(page(PROJECT));
    await shown(mounted);
    expect(mounted.container.querySelector('[data-home-folder-warning]')).toBeNull();
    await mounted.unmount();
  });
});

describe('FileFinder: Show hidden', () => {
  const FAST = { debounceMs: 5, pollMs: 5 } as const;
  const until = async (mounted: Mounted, ready: (container: HTMLElement) => boolean, what: string) =>
    await settleUntil(
      () => ready(mounted.container),
      what,
      callback =>
        interact(async () => {
          await callback();
          await new Promise<void>(resolve => setTimeout(resolve, 2));
        }),
    );

  it('is off by default (nothing in the query), says private files are never listed, and asks showHidden=true once switched on', async () => {
    const calls: Call[] = [];
    const client = scripted(
      { [FILES]: (call: Call) => answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)) },
      calls,
    );
    const mounted = await mount(<FileFinder client={client} project={PROJECT} timings={FAST} />);
    await until(mounted, c => c.querySelector('[data-finder-row]') !== null, 'the first rows');

    const toggle = must(mounted.container.querySelector<HTMLInputElement>('[data-finder-show-hidden]'), 'the switch');
    expect(toggle.checked).toBe(false);
    expect(calls[0]?.query).toEqual({ limit: '50' });
    expect(must(mounted.container.querySelector('[data-finder-private]'), 'the footer').textContent).toBe(
      'Private files are never listed here.',
    );

    await interact(() => toggle.dispatchEvent(clickEvent()));
    await until(mounted, () => calls.some(call => call.query?.showHidden === 'true'), 'a read with the switch on');
    expect(calls.at(-1)?.query).toEqual({ limit: '50', showHidden: 'true' });
    await mounted.unmount();
  });
});
