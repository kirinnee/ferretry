import { describe, expect, it } from 'bun:test';
import { interact, mount, must, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import { CONVERSATION_ADD_TO_CHAT_HOOK } from '@ferretry/plugin-conversation/contract';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import {
  AddProjectToChat,
  NO_ADD_TO_CHAT,
  NO_FERRET_TO_ADD_TO,
} from '../../../app/features/add-to-chat/add-project-to-chat.tsx';
import { scripted } from './support/client.ts';

const project = ProjectInfoSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ferretry',
  handle: 'ferretry',
  path: '/work/ferretry',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
});
const row = (id: string, name: string, state = 'idle') => ({
  id,
  name,
  harness: 'claude-code',
  folder: '/work/ferretry',
  state,
  stateAt: '2026-08-01T10:00:00.000Z',
});

const draw = async (ferrets: unknown[], hook: unknown) => {
  const added: [string, string][] = [];
  const provided =
    hook === undefined
      ? {}
      : {
          [CONVERSATION_ADD_TO_CHAT_HOOK]: {
            add: (ferret: string, reference: string) => {
              added.push([ferret, reference]);
              return { outcome: 'added', message: `Added ${reference} to the message box.` };
            },
          },
        };
  const mounted = await mount(
    <WithAppHooks provided={provided}>
      <AddProjectToChat
        client={scripted({ 'GET /v1/ferrets': ferrets })}
        daemon="d1"
        project={project}
        projects={[project]}
      />
    </WithAppHooks>,
  );
  return { mounted, added };
};
const press = async (mounted: { container: HTMLElement }, selector: string) =>
  interact(() => (must(mounted.container.querySelector(selector), selector) as HTMLElement).click());
const status = (mounted: { container: HTMLElement }) =>
  mounted.container.querySelector('[data-add-project-status]')?.textContent;

describe('Add to chat on a project', () => {
  it('adds +handle at once to the one ferret working in the project', async () => {
    const { mounted, added } = await draw([row('f1', 'zelda')], {});
    await press(mounted, 'button');
    await settleUntil(
      () => mounted.container.querySelector('[data-add-project-ferrets] button') !== null,
      'the ferret to list',
      interact,
    );
    if (added.length === 0) await press(mounted, '[data-add-project-ferrets] button');
    expect(added).toEqual([['f1', '+ferretry']]);
    expect(status(mounted)).toBe('Added +ferretry to the message box.');
    await mounted.unmount();
  });

  it("lets the reader choose among several ferrets, and lists only the project's working ones", async () => {
    const { mounted, added } = await draw([row('f1', 'zelda'), row('f2', 'kai'), row('f3', 'old', 'stopped')], {});
    await press(mounted, 'button');
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-add-project-ferrets] button').length === 2,
      'both working ferrets to list',
      interact,
    );
    const names = [...mounted.container.querySelectorAll('[data-add-project-ferrets] button')].map(b => b.textContent);
    expect(names.toSorted()).toEqual(['kai', 'zelda']);
    await press(mounted, '[data-add-project-ferrets] li:last-child button');
    expect(added).toHaveLength(1);
    await mounted.unmount();
  });

  it('says so when no ferret works there, and when Conversation is absent', async () => {
    const none = await draw([], {});
    await press(none.mounted, 'button');
    await settleUntil(
      () => none.mounted.container.querySelector('[data-add-project-ferrets]')?.textContent === NO_FERRET_TO_ADD_TO,
      'the no-ferret sentence',
      interact,
    );
    await none.mounted.unmount();
    const absent = await draw([row('f1', 'zelda')], undefined);
    await press(absent.mounted, 'button');
    await settleUntil(
      () =>
        absent.mounted.container.querySelector('[data-add-project-ferrets]') !== null || status(absent.mounted) !== '',
      'the ferret to list',
      interact,
    );
    if (status(absent.mounted) === '') await press(absent.mounted, '[data-add-project-ferrets] button');
    expect(status(absent.mounted)).toBe(NO_ADD_TO_CHAT);
    await absent.mounted.unmount();
  });
});
