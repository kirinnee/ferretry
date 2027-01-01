/** A form begins with the machine's own words of now, never with words this device remembers from an earlier opening. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { keepsAnswers } from '@ferretry/app/testing';
import { ProfilesTab } from '../../../../../../app/features/fleet/profiles/profiles-tab.tsx';
import { componentCatalog, instructions, studioCatalog } from '../components/catalog-fixture.ts';
import {
  click,
  machineClient,
  mountSettled,
  scriptedMachine,
  settle,
  stagedChanges,
  submit,
  TAB_PATH,
  tabProps,
  type,
} from '../components/view-support.tsx';

beforeEach(() => window.history.replaceState(null, '', TAB_PATH));
afterEach(() => window.history.replaceState(null, '', '/'));

const withText = (text: string) => {
  const base = componentCatalog();
  const item = { ...instructions, content: { form: 'text' as const, text, redacted: false } };
  const kinds = base.kinds.map(group => (group.kind === 'instructions' ? { ...group, components: [item] } : group));
  return studioCatalog({ components: { ...base, kinds } as never });
};

test('instructions changed elsewhere since this page was open last are what Edit begins with and what Save keeps', async () => {
  const machine = scriptedMachine({ catalog: withText('OLD WORDS') });
  const base = machineClient(machine);
  let gate: Promise<void> = Promise.resolve();
  const client = {
    ...base,
    call: async (route: string, init?: never) => {
      if (route.startsWith('GET ')) await gate;
      return await base.call(route, init);
    },
  } as typeof base;
  keepsAnswers(client);
  const first = await mountSettled(<ProfilesTab {...tabProps(machine, { client })} />);
  await first.unmount();

  machine.catalog = withText('NEW WORDS FROM ELSEWHERE');
  let answer = (): void => undefined;
  gate = new Promise<void>(done => {
    answer = done;
  });
  const view = await mountSettled(<ProfilesTab {...tabProps(machine, { client })} />);
  const root = view.container;
  expect(root.textContent).not.toContain('OLD WORDS');
  expect(
    root.querySelector('[data-built-from="instructions"]'),
    'no form can begin before the machine answered',
  ).toBeNull();
  answer();
  await settle();
  await click(root, '[data-built-from="instructions"]');
  await click(root, '[data-component-row="instructions/Main instructions"]');
  await click(root, '[data-component-edit]');
  await settle();
  const field = root.querySelector('[data-component-field="body"]') as HTMLTextAreaElement;
  expect(field.value).toBe('NEW WORDS FROM ELSEWHERE');
  await type(root, '[data-component-field="body"]', `${field.value}\n- one line of mine`);
  await submit(root);
  await settle();
  expect(stagedChanges(machine).at(-1)).toMatchObject({ content: 'NEW WORDS FROM ELSEWHERE\n- one line of mine' });
  await view.unmount();
});
