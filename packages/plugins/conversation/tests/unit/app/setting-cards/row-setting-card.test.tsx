/**
 * THE ROW THAT DRAWS THE SETTING CARDS: the reader and the card can both be right while no card stands in the chat, so this
 * mounts the row itself, over the settings the shell lists.
 */
<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
import { afterEach, describe, expect, test } from 'bun:test';
=======
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
import { interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { type SettingAnswer, settingAnswerLine } from '@ferretry/kernel/manifest';
import type { ComponentProps } from 'react';
import { RowSlotProvider } from '../../../../app/chat/row-slots.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { RowSettingCard } from '../../../../app/setting-cards/setting-card.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { AT_ONCE } from './card-kit.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

/** As much of a shell as the list of settings reads: one plugin that declares one. */
const shell = {
  runtime: {
    surfaces: [{ id: 'packs', manifest: { id: 'packs', title: 'Packs', ui: { settables: [AT_ONCE.decl] } } }],
    client: () => undefined,
    subscribe: () => () => undefined,
    settingBindings: () => ({}),
  },
} as unknown as ComponentProps<typeof ShellContext.Provider>['value'];

<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
const row = (command: string, printed: string): TranscriptEntry =>
  ({
    id: 'row-1',
    kind: 'tool',
    text: '',
    at: 1,
    tools: [{ key: 'call-1', use: { name: 'Bash', input: { command } }, result: { text: printed } }],
  }) as unknown as TranscriptEntry;

const draw = async (entry: TranscriptEntry): Promise<HTMLElement> => {
  const client = fakeClient({
    'GET /v1/config/file': () => ({
      path: 'packs.yaml',
      text: 'limits:\n  interactiveChildren: 3\n',
      state: 'ok',
      etag: 'e1',
    }),
=======
const START = '2027-01-02T03:04:05.000Z';
const row = (name: string, input: unknown, printed = '', id = 'call-1', ts = START): TranscriptEntry =>
  ({
    id,
    kind: 'tool',
    text: '',
    at: Date.parse(ts),
    tools: [{ key: id, ts, use: { name, input }, result: { text: printed } }],
  }) as unknown as TranscriptEntry;
const bash = (command: string, printed: string): TranscriptEntry => row('Bash', { command }, printed);

const settle = () =>
  interact(async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });

/** What the daemon says of the last change of `packs.yaml`. */
type Changed = Readonly<Record<string, unknown>>;

const draw = async (entries: readonly TranscriptEntry[], changed?: Changed) => {
  const file = { changed, text: 'limits:\n  interactiveChildren: 3\n', etag: 'e1' };
  const client = fakeClient({
    'GET /v1/config/file': () => ({ path: 'packs.yaml', state: 'ok', ...file }),
    'PUT /v1/config/file': ({ body }) => {
      Object.assign(file, { text: (body as { readonly text: string }).text, etag: 'e2' });
      return { path: 'packs.yaml', etag: 'e2', outcome: 'applied' };
    },
>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
  });
  const view = await mount(
    <ShellContext.Provider value={shell}>
      <ConversationClientProvider client={client}>
<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
        <RowSlotProvider daemon="desk" ferret="f1">
          <RowSettingCard entry={entry} />
=======
        <RowSlotProvider daemon="desk" ferret={ferret}>
          {entries.map(entry => (
            <div data-row={entry.id} key={entry.id}>
              <RowSettingCard entry={entry} />
            </div>
          ))}
>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
        </RowSlotProvider>
      </ConversationClientProvider>
    </ShellContext.Provider>,
  );
  mounted.push(view);
<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
  await interact(async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return view.container;
};

=======
  await settle();
  return {
    client,
    file,
    text: () => view.container.textContent ?? '',
    button: () => view.container.querySelector('button'),
    cards: () => [...view.container.querySelectorAll('[data-setting-card]')].map(card => card.closest<HTMLElement>('[data-row]')?.dataset['row']),
    moved: async (next: Changed | undefined, text = file.text) => {
      Object.assign(file, { changed: next, text });
      await interact(async () => client.emit('kernel.config-changed', { plugin: 'packs', path: 'packs.yaml', state: 'valid', etag: 'x' }));
      await settle();
    },
  };
};

/** Every test has a chat of its own: what a row noted stays for the life of the page. */
let chats = 0;
let ferret = '';
beforeEach(() => {
  chats += 1;
  ferret = `f${String(chats)}`;
});

>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
const said = (answer: SettingAnswer): string => settingAnswerLine(answer);

describe('RowSettingCard', () => {
  test.each([
    ['a plain command', 'fy setting set helpers.at-once 3'],
    ['a command whose value came from the shell', 'fy setting set helpers.at-once "$(cat new.txt)"'],
    ['a script that ran it', './change.sh'],
  ])('draws what %s changed on the computer, with its Undo', async (_what, command) => {
<<<<<<< 8129fb505b00ae8446bc7271708ff0fb31c66854
    const container = await draw(row(command, said({ name: 'helpers.at-once', old: '5', value: '3' })));
    expect(container.textContent).toContain('Helpers at once');
    expect(container.querySelector('button')?.textContent).toBe('Undo: back to 5');
  });

  test('draws nothing for a row that changed nothing', async () => {
    expect((await draw(row('ls', 'fy-setting is a word here'))).childElementCount).toBe(0);
=======
    const { text, button, cards } = await draw([bash(command, said({ name: 'helpers.at-once', old: '5', value: '3' }))]);
    expect(cards()).toEqual(['call-1']);
    expect(text()).toContain('Helpers at once');
    expect(button()?.textContent).toBe('Undo: back to 5');
  });

  test('draws nothing for a row that changed nothing', async () => {
    const { cards, client } = await draw([bash('ls', 'fy-setting is a word here')]);
    expect(cards()).toEqual([]);
    expect(client.calls).toEqual([]);
  });
});

describe('a file a ferret wrote another way', () => {
  const at = '2027-01-02T03:04:07.000Z';
  const settings = [{ name: 'helpers.at-once', before: '5' }];
  const edit = (id = 'call-1', ts = START) => row('Edit', { file_path: '/home/me/.ferretry/config/packs.yaml' }, 'ok', id, ts);
  const door = () => row('mcp__ferretry__config_write', { path: 'packs.yaml', text: 'limits:\n  interactiveChildren: 3\n' });

  test('with its config tool: the same card, and Undo writes the old value on the press alone', async () => {
    const { text, button, client, file, moved } = await draw([door()], { at, ferret, settings });
    expect(text()).toContain('Helpers at once');
    expect(text()).toContain('was 5');
    expect(text()).not.toContain('Changed in the file');
    expect(client.callsTo('PUT /v1/config/file')).toHaveLength(0);
    await interact(async () => button()?.click());
    await settle();
    expect(file.text).toContain('interactiveChildren: 5');
    // The Undo is the last change now, and the person's: the card stays and says so.
    await moved({ at: '2027-01-02T03:04:09.000Z', settings: [{ name: 'helpers.at-once', before: '3' }] });
    expect(text()).toContain('Back at 5.');
    expect(button()).toBeNull();
  });

  test.each([
    ['an editor', edit()],
    ['a shell command', row('Bash', { command: 'sed -i s/5/3/ ~/.ferretry/config/packs.yaml' })],
    ['a patch', row('apply_patch', '*** Begin Patch\n*** Update File: /home/me/.ferretry/config/packs.yaml\n@@\n')],
  ])('with %s: the card says it was the file', async (_what, entry) => {
    const { text, button } = await draw([entry], { at, found: true, settings });
    expect(text()).toContain('Changed in the file packs.yaml.');
    expect(button()?.textContent).toBe('Undo: back to 5');
  });

  test('a card comes when the daemon finds the change, and a later change by somebody else takes its Undo', async () => {
    const { cards, text, button, moved } = await draw([edit()]);
    expect(cards()).toEqual([]);
    await moved({ at, found: true, settings });
    expect(cards()).toEqual(['call-1']);
    await moved({ at: '2027-01-02T03:05:00.000Z', settings: [{ name: 'helpers.at-once', before: '3' }] }, 'limits:\n  interactiveChildren: 9\n');
    expect(text()).toContain('Now 9: it was changed again since.');
    expect(button()).toBeNull();
  });

  test('of two rows that name the file, the later one before the change has the card', async () => {
    const rows = [edit('first', '2027-01-02T03:04:01.000Z'), edit('second'), edit('third', '2027-01-02T03:04:30.000Z')];
    expect((await draw(rows, { at, found: true, settings })).cards()).toEqual(['second']);
  });

  test('an old value the daemon can not say gives a card without Undo', async () => {
    const { text, button } = await draw([edit()], { at, found: true, settings: [{ name: 'helpers.at-once' }] });
    expect(text()).toContain('Helpers at once');
    expect(button()).toBeNull();
  });

  test.each([
    ['another ferret wrote it', () => door(), () => ({ at, ferret: 'somebody', settings })],
    ['the person saved it', () => edit(), () => ({ at, settings })],
    ['it changed before this call began', () => edit(), () => ({ at: '2027-01-02T03:04:04.000Z', found: true, settings })],
    ['it changed long after', () => edit(), () => ({ at: '2027-01-02T04:04:05.000Z', found: true, settings })],
    ['the ferret only read it', () => bash('cat ~/.ferretry/config/packs.yaml', ''), () => ({ at, found: true, settings })],
    ['it is a file of some project', () => row('Edit', { file_path: '/work/app/packs.yaml' }), () => ({ at, found: true, settings })],
    ['the setting is none this app knows', () => edit(), () => ({ at, found: true, settings: [{ name: 'a.b', before: '1' }] })],
    ['the daemon says nothing', () => edit(), () => undefined],
  ])('draws nothing when %s', async (_what, entry, changed) => {
    expect((await draw([entry()], changed())).cards()).toEqual([]);
>>>>>>> 976de0a67812c1e6e920f220e15ad401783d87d7
  });
});
